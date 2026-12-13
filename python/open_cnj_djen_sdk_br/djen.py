"""Cliente publico DJEN somente leitura com backoff, circuit breaker e deduplicacao."""

from __future__ import annotations

import email.utils
import hashlib
import json
import math
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, timezone
from typing import Any, Callable, Mapping

from .cnj import buscar_tribunal_por_sigla, validar_cnj_res65

DJEN_PUBLIC_ORIGIN = "https://comunicaapi.pje.jus.br"
DJEN_COMUNICACAO_PATH = "/api/v1/comunicacao"
DJEN_PUBLIC_ENDPOINT = f"{DJEN_PUBLIC_ORIGIN}{DJEN_COMUNICACAO_PATH}"
MAX_DJEN_RESPONSE_BYTES = 5 * 1024 * 1024
MAX_SAFE_JS_INTEGER = 9_007_199_254_740_991

UFS_VALIDAS = {
    "AC", "AL", "AP", "AM", "BA", "CE", "DF", "ES", "GO", "MA", "MT", "MS", "MG",
    "PA", "PB", "PR", "PE", "PI", "RJ", "RN", "RS", "RO", "RR", "SC", "SE", "SP", "TO",
}
FORBIDDEN_CIENCIA_RE = re.compile(
    r"(?:/ciencia\b|/confirmar\b|/intimac(?:ao|oes)/abrir|registrar[_-]?ciencia|confirmar[_-]?leitura|tomar[_-]?ciencia)",
    re.IGNORECASE,
)
FORBIDDEN_HEADERS = {"authorization", "cookie", "x-pje-session", "x-auth-token", "proxy-authorization"}
ALLOWED_HEADERS = {"accept", "user-agent", "accept-language"}
ALLOWED_QUERY_PARAMS = {
    "numeroOab",
    "ufOab",
    "dataDisponibilizacaoInicio",
    "dataDisponibilizacaoFim",
    "siglaTribunal",
    "pagina",
    "itensPorPagina",
}
RETRYABLE_STATUS = {429, 500, 502, 503, 504}
PERCENT_ESCAPE_RE = re.compile(r"%([0-9A-Fa-f]{2})?")
IMF_FIXDATE_RE = re.compile(
    r"^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), [0-9]{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) [0-9]{4} [0-9]{2}:[0-9]{2}:[0-9]{2} GMT$",
    re.ASCII,
)
RFC850_DATE_RE = re.compile(
    r"^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), [0-9]{2}-(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2} GMT$",
    re.ASCII,
)
ASCTIME_DATE_RE = re.compile(
    r"^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) [ 0-9][0-9] [0-9]{2}:[0-9]{2}:[0-9]{2} [0-9]{4}$",
    re.ASCII,
)
_TRIM_SPACES_RE = re.compile(
    r"^[\t\n\v\f\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+|[\t\n\v\f\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+$"
)
_COLLAPSE_SPACES_RE = re.compile(r"[\t\n\v\f\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+")
_HTML_ENTITY_RE = re.compile(r"&(?:#([0-9]{1,7})|#[xX]([0-9a-fA-F]{1,6})|(nbsp|amp|lt|gt|quot|apos));", re.IGNORECASE)
_NAMED_HTML_ENTITIES = {
    "nbsp": " ",
    "amp": "&",
    "lt": "<",
    "gt": ">",
    "quot": '"',
    "apos": "'",
}


def _strip_espacos(texto: str) -> str:
    return _TRIM_SPACES_RE.sub("", texto)


def _primeiro_texto_valido(*valores: Any) -> str:
    for valor in valores:
        if valor is None or isinstance(valor, bool):
            continue
        if isinstance(valor, str):
            limpo = _strip_espacos(valor)
        elif isinstance(valor, (int, float)):
            if isinstance(valor, float) and not math.isfinite(valor):
                continue
            limpo = _strip_espacos(str(int(valor)) if isinstance(valor, float) and valor.is_integer() else str(valor))
        else:
            continue
        if limpo:
            return limpo
    return ""


def _as_finite_safe_int(value: Any) -> int | None:
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, int):
        return value if abs(value) <= MAX_SAFE_JS_INTEGER else None
    if isinstance(value, float):
        if math.isfinite(value) and value.is_integer() and abs(int(value)) <= MAX_SAFE_JS_INTEGER:
            return int(value)
    return None


def _reject_json_constant(token: str) -> Any:
    raise ValueError(f"Constante JSON nao permitida pela RFC 8259: {token}")


def _get_header_case_insensitive(headers: Any, name: str) -> str | None:
    if headers is None:
        return None
    target = name.lower()
    if isinstance(headers, Mapping):
        for k, v in headers.items():
            if isinstance(k, str) and k.lower() == target:
                return v if isinstance(v, str) else str(v)
        return None
    if isinstance(headers, (list, tuple)):
        for pair in headers:
            if isinstance(pair, (list, tuple)) and len(pair) == 2:
                k, v = pair
                if isinstance(k, str) and k.lower() == target:
                    return v if isinstance(v, str) else str(v)
    return None


class DjenReadOnlyViolationError(Exception):
    code = "DJEN_READONLY_VIOLATION"


class DjenCircuitOpenError(Exception):
    code = "DJEN_CIRCUIT_OPEN"

    def __init__(self, retry_after_ms: int) -> None:
        super().__init__("Circuit breaker DJEN aberto apos falhas consecutivas.")
        self.retry_after_ms = retry_after_ms


class DjenRetryBudgetExceededError(Exception):
    code = "DJEN_RETRY_BUDGET_EXCEEDED"

    def __init__(self, retry_after_ms: int, max_delay_ms: int) -> None:
        super().__init__("Cabecalho Retry-After excede o orcamento maximo de espera configurado.")
        self.retry_after_ms = retry_after_ms
        self.max_delay_ms = max_delay_ms


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise DjenReadOnlyViolationError("Redirects HTTP sao bloqueados no cliente publico DJEN.")


def _assert_finite_int(value: Any, campo: str, min_val: int, max_val: int) -> int:
    iv = _as_finite_safe_int(value)
    if iv is None:
        raise ValueError(f"{campo} deve ser um numero inteiro finito.")
    if iv < min_val or iv > max_val:
        raise ValueError(f"{campo} deve estar entre {min_val} e {max_val}.")
    return iv


def _parse_iso_date(value: Any, campo: str) -> date:
    if not isinstance(value, str) or not re.match(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$", value, re.ASCII):
        raise ValueError(f"{campo} deve seguir o formato YYYY-MM-DD.")
    try:
        return date.fromisoformat(value)
    except ValueError as exc:
        raise ValueError(f"{campo} representa data inexistente.") from exc


def _decode_strict_component(value: str, *, plus_as_space: bool = False) -> str:
    for m in PERCENT_ESCAPE_RE.finditer(value):
        if m.group(1) is None:
            raise DjenReadOnlyViolationError("Parametro ou caminho URL com codificacao invalida.")
    return urllib.parse.unquote_plus(value) if plus_as_space else urllib.parse.unquote(value)


def _iterar_cabecalhos(headers: Any) -> list[tuple[Any, Any]]:
    if headers is None:
        return []
    if isinstance(headers, Mapping):
        return list(headers.items())
    if isinstance(headers, (list, tuple)):
        out: list[tuple[Any, Any]] = []
        for pair in headers:
            if not isinstance(pair, (list, tuple)) or len(pair) != 2:
                raise DjenReadOnlyViolationError("Formato de cabecalhos invalido.")
            out.append((pair[0], pair[1]))
        return out
    raise DjenReadOnlyViolationError("Formato de cabecalhos invalido.")


def validar_requisicao_somente_leitura_djen(
    *, url: Any, method: str = "GET", headers: Any = None
) -> str:
    if str(method).strip().upper() != "GET":
        raise DjenReadOnlyViolationError("Cliente DJEN publico aceita estritamente metodo GET somente leitura.")
    if not isinstance(url, str) or not url or len(url) > 2048 or any(c in url for c in ("\r", "\n", "\0")):
        raise DjenReadOnlyViolationError("URL DJEN invalida.")
    try:
        parsed = urllib.parse.urlsplit(url)
        port = parsed.port
    except ValueError as exc:
        raise DjenReadOnlyViolationError("URL DJEN malformada.") from exc
    if parsed.scheme != "https":
        raise DjenReadOnlyViolationError("Endpoint DJEN exige HTTPS.")
    if (parsed.hostname or "").lower() != "comunicaapi.pje.jus.br":
        raise DjenReadOnlyViolationError("Host fora da allowlist publica comunicaapi.pje.jus.br.")
    if port not in (None, 443):
        raise DjenReadOnlyViolationError("Porta nao permitida para o endpoint publico DJEN.")
    if parsed.username or parsed.password:
        raise DjenReadOnlyViolationError("Credenciais em URL sao proibidas no cliente publico DJEN.")
    if parsed.fragment:
        raise DjenReadOnlyViolationError("Fragmentos de URL nao sao permitidos na consulta DJEN.")
    decoded_path = _decode_strict_component(parsed.path)
    if decoded_path != DJEN_COMUNICACAO_PATH or parsed.path != DJEN_COMUNICACAO_PATH or ".." in decoded_path:
        raise DjenReadOnlyViolationError("Somente o caminho publico /api/v1/comunicacao e permitido.")
    if FORBIDDEN_CIENCIA_RE.search(url):
        raise DjenReadOnlyViolationError("Operacao bloqueada pela trava contra ciencia processual indevida.")

    if parsed.query:
        vistos_params: set[str] = set()
        for token in parsed.query.split("&"):
            eq_idx = token.find("=")
            if eq_idx <= 0:
                raise DjenReadOnlyViolationError("Parametro de consulta DJEN malformado.")
            key = _decode_strict_component(token[:eq_idx], plus_as_space=True)
            val = _decode_strict_component(token[eq_idx + 1 :], plus_as_space=True)
            if FORBIDDEN_CIENCIA_RE.search(key) or FORBIDDEN_CIENCIA_RE.search(val):
                raise DjenReadOnlyViolationError("Operacao bloqueada pela trava contra ciencia processual indevida.")
            if key not in ALLOWED_QUERY_PARAMS:
                raise DjenReadOnlyViolationError("Parametro fora da allowlist publica somente leitura DJEN.")
            if key in vistos_params:
                raise DjenReadOnlyViolationError("Parametros duplicados nao sao permitidos na consulta DJEN.")
            if not val:
                raise DjenReadOnlyViolationError("Parametro de consulta DJEN vazio nao e permitido.")
            vistos_params.add(key)

    for raw_key, raw_val in _iterar_cabecalhos(headers):
        if (
            not isinstance(raw_key, str)
            or not isinstance(raw_val, str)
            or any(c in raw_key for c in ("\r", "\n", "\0"))
            or any(c in raw_val for c in ("\r", "\n", "\0"))
        ):
            raise DjenReadOnlyViolationError("Cabecalho HTTP invalido.")
        key = raw_key.strip().lower()
        if key in FORBIDDEN_HEADERS:
            raise DjenReadOnlyViolationError("Cabecalhos de autenticacao ou sessao sao proibidos para impedir ciencia indevida.")
        if key not in ALLOWED_HEADERS:
            raise DjenReadOnlyViolationError("Cabecalho fora da allowlist publica somente leitura DJEN.")
    return f"{DJEN_PUBLIC_ENDPOINT}?{parsed.query}" if parsed.query else DJEN_PUBLIC_ENDPOINT


def construir_url_consulta_djen_oab(
    *,
    numero_oab: Any,
    uf_oab: Any,
    data_disponibilizacao_inicio: str | None = None,
    data_disponibilizacao_fim: str | None = None,
    sigla_tribunal: str | None = None,
    pagina: int = 1,
    itens_por_pagina: int = 100,
) -> str:
    if isinstance(numero_oab, bool) or numero_oab is None:
        raise ValueError("numeroOab deve conter de 1 a 7 digitos.")
    num_int = _as_finite_safe_int(numero_oab)
    if num_int is not None:
        num_bruto = str(num_int) if num_int >= 0 else ""
    elif isinstance(numero_oab, str):
        num_bruto = _strip_espacos(numero_oab)
    else:
        num_bruto = ""
    if not re.match(r"^[0-9][0-9.]*$", num_bruto, re.ASCII):
        raise ValueError("numeroOab deve conter de 1 a 7 digitos.")
    num_str = num_bruto.replace(".", "")
    if not re.match(r"^[0-9]{1,7}$", num_str, re.ASCII):
        raise ValueError("numeroOab deve conter de 1 a 7 digitos.")
    uf = _strip_espacos(str(uf_oab or "")).upper()
    if uf not in UFS_VALIDAS:
        raise ValueError("ufOab deve ser uma sigla de UF brasileira valida.")

    params: list[tuple[str, str]] = [("numeroOab", num_str), ("ufOab", uf)]
    if data_disponibilizacao_inicio or data_disponibilizacao_fim:
        if not (data_disponibilizacao_inicio and data_disponibilizacao_fim):
            raise ValueError("Informe dataDisponibilizacaoInicio e dataDisponibilizacaoFim em conjunto.")
        ini = _parse_iso_date(data_disponibilizacao_inicio, "dataDisponibilizacaoInicio")
        fim = _parse_iso_date(data_disponibilizacao_fim, "dataDisponibilizacaoFim")
        span = (fim - ini).days
        if span < 0:
            raise ValueError("dataDisponibilizacaoFim anterior ao inicio.")
        if span > 90:
            raise ValueError("Intervalo maximo de consulta DJEN e de 90 dias.")
        params.append(("dataDisponibilizacaoInicio", data_disponibilizacao_inicio))
        params.append(("dataDisponibilizacaoFim", data_disponibilizacao_fim))

    if sigla_tribunal:
        trib = buscar_tribunal_por_sigla(sigla_tribunal)
        if not trib:
            raise ValueError("siglaTribunal nao reconhecida no catalogo CNJ.")
        params.append(("siglaTribunal", trib["djenSigla"]))

    pagina_int = _as_finite_safe_int(pagina)
    if pagina_int is None or pagina_int < 1 or pagina_int > 1000:
        raise ValueError("pagina deve ser inteiro entre 1 e 1000.")
    itens_int = _as_finite_safe_int(itens_por_pagina)
    if itens_int is None or itens_int < 1 or itens_int > 100:
        raise ValueError("itensPorPagina deve ser inteiro entre 1 e 100.")
    params.append(("pagina", str(pagina_int)))
    params.append(("itensPorPagina", str(itens_int)))

    url = f"{DJEN_PUBLIC_ENDPOINT}?{urllib.parse.urlencode(params)}"
    return validar_requisicao_somente_leitura_djen(url=url, method="GET")


def _is_ascii_alpha(ch: str) -> bool:
    code = ord(ch)
    return (65 <= code <= 90) or (97 <= code <= 122)


def _is_tag_name_char(ch: str) -> bool:
    code = ord(ch)
    return (65 <= code <= 90) or (97 <= code <= 122) or (48 <= code <= 57) or code in (45, 58)


def _is_ascii_space(ch: str) -> bool:
    return ch in (" ", "\t", "\n", "\r", "\f", "\v")


def _decode_html_entities_linear(texto: str) -> str:
    def _replace(match: re.Match[str]) -> str:
        dec, hex_val, named = match.groups()
        if named is not None:
            return _NAMED_HTML_ENTITIES.get(named.lower(), match.group(0))
        cp = int(dec, 10) if dec is not None else int(hex_val, 16)
        if cp <= 0 or cp > 0x10FFFF or (0xD800 <= cp <= 0xDFFF):
            return match.group(0)
        return chr(cp)

    return _HTML_ENTITY_RE.sub(_replace, texto)


def limpar_html_linear(texto: Any) -> str:
    if not isinstance(texto, str) or not texto:
        return ""
    n = len(texto)
    parts: list[str] = []
    no_more_comment_close = False
    i = 0

    while i < n:
        ch = texto[i]
        if ch != "<":
            nxt = texto.find("<", i + 1)
            if nxt == -1:
                parts.append(texto[i:])
                break
            parts.append(texto[i:nxt])
            i = nxt
            continue

        if texto.startswith("<!--", i):
            if not no_more_comment_close:
                end = texto.find("-->", i + 4)
                if end != -1:
                    parts.append(" ")
                    i = end + 3
                    continue
                no_more_comment_close = True
            parts.append("<")
            i += 1
            continue

        if i + 1 >= n:
            parts.append("<")
            i += 1
            continue

        c1 = texto[i + 1]
        if _is_ascii_alpha(c1):
            p = i + 2
            while p < n and _is_tag_name_char(texto[p]):
                p += 1
            if p < n and (texto[p] in (">", "/") or _is_ascii_space(texto[p])):
                j = p
                quote = ""
                closed_at = -1
                while j < n:
                    cj = texto[j]
                    if cj == "<":
                        break
                    if quote:
                        if cj == quote:
                            quote = ""
                    elif cj in ('"', "'"):
                        quote = cj
                    elif cj == ">":
                        closed_at = j
                        break
                    j += 1
                if closed_at != -1:
                    parts.append(" ")
                    i = closed_at + 1
                    continue
                parts.append(texto[i:j])
                i = j
                continue
            parts.append("<")
            i += 1
            continue

        if c1 == "/" and i + 2 < n and _is_ascii_alpha(texto[i + 2]):
            p = i + 3
            while p < n and _is_tag_name_char(texto[p]):
                p += 1
            while p < n and _is_ascii_space(texto[p]):
                p += 1
            if p < n and texto[p] == ">":
                parts.append(" ")
                i = p + 1
                continue
            parts.append("<")
            i += 1
            continue

        if c1 in ("!", "?") and i + 2 < n:
            j = i + 2
            closed_at = -1
            while j < n:
                cj = texto[j]
                if cj == "<":
                    break
                if cj == ">":
                    closed_at = j
                    break
                j += 1
            if closed_at != -1:
                parts.append(" ")
                i = closed_at + 1
                continue
            parts.append(texto[i:j])
            i = j
            continue

        parts.append("<")
        i += 1

    decoded = _decode_html_entities_linear("".join(parts))
    return _strip_espacos(_COLLAPSE_SPACES_RE.sub(" ", decoded))


def _extrair_prazo(texto: str) -> int | None:
    m = re.search(
        r"\bprazo\s+(?:de\s+|legal\s+de\s+|comum\s+de\s+)?([0-9]{1,3})\s*(?:\([^)]{1,25}\)\s*)?dias?\b",
        texto,
        re.IGNORECASE | re.ASCII,
    )
    return int(m.group(1)) if m else None


def _normalizar_id_publico(raw_id: Any) -> str | None:
    if raw_id is None:
        return None
    if isinstance(raw_id, bool):
        raise ValueError("id publico DJEN invalido.")
    if isinstance(raw_id, int):
        if abs(raw_id) > MAX_SAFE_JS_INTEGER:
            raise ValueError("id numerico excede limite seguro; informe o id como string.")
        return str(raw_id)
    if isinstance(raw_id, float):
        if not math.isfinite(raw_id) or not raw_id.is_integer() or abs(int(raw_id)) > MAX_SAFE_JS_INTEGER:
            raise ValueError("id numerico excede limite seguro; informe o id como string.")
        return str(int(raw_id))
    if isinstance(raw_id, str):
        limpo = _strip_espacos(raw_id)
        return limpo or None
    raise ValueError("id publico DJEN invalido.")


def parsear_e_deduplicar_comunicacoes_djen(payload: Any) -> dict[str, Any]:
    if isinstance(payload, list):
        items = payload
    elif isinstance(payload, dict) and isinstance(payload.get("items"), list):
        items = payload["items"]
    else:
        raise ValueError("Payload DJEN deve ser uma lista ou objeto com array items.")

    vistos_sem_id: set[str] = set()
    vistos_por_id: dict[str, set[str]] = {}
    primeiro_indice_por_id: dict[str, int] = {}
    comunicacoes: list[dict[str, Any]] = []
    duplicatas = 0
    conflitos_id = 0
    itens_rejeitados = 0

    for item in items:
        if not isinstance(item, dict):
            itens_rejeitados += 1
            continue
        sigla_raw = _primeiro_texto_valido(item.get("siglaTribunal"), item.get("tribunal")).upper()
        trib = buscar_tribunal_por_sigla(sigla_raw)
        sigla_trib = trib["djenSigla"] if trib else (sigla_raw or "DESCONHECIDO")

        num_raw = _primeiro_texto_valido(item.get("numero_processo"), item.get("numeroprocessocommascara"))
        cnj = validar_cnj_res65(num_raw) if num_raw else None
        raw_texto = item.get("texto")
        texto_limpo = limpar_html_linear(raw_texto if isinstance(raw_texto, str) else ("" if raw_texto is None else str(raw_texto)))
        data_disp_raw = _primeiro_texto_valido(item.get("data_disponibilizacao"), item.get("datadisponibilizacao"))
        data_disp = data_disp_raw[:10] if data_disp_raw else None
        tipo_com = _primeiro_texto_valido(item.get("tipoComunicacao"), item.get("tipo_comunicacao")) or None
        classe = _primeiro_texto_valido(item.get("nomeClasse"), item.get("classe")) or None
        orgao_nome = _primeiro_texto_valido(item.get("nomeOrgao"), item.get("nome_orgao")) or None
        id_pub = _normalizar_id_publico(item.get("id"))
        raw_ativo = item.get("ativo")
        ativo = raw_ativo if isinstance(raw_ativo, bool) else None
        meio = _primeiro_texto_valido(item.get("meio"), item.get("meiocompleto")) or None
        numero_comunicacao = _primeiro_texto_valido(item.get("numeroComunicacao"), item.get("numero_comunicacao")) or None
        status_comunicacao = _primeiro_texto_valido(item.get("status")) or None
        hash_origem = _primeiro_texto_valido(item.get("hash")) or None

        cnj_canon = cnj["numeroCanonico"] if cnj else None
        base_hash = "\x1f".join(
            [
                sigla_trib,
                cnj_canon or num_raw,
                data_disp or "",
                tipo_com or "",
                classe or "",
                orgao_nome or "",
                texto_limpo,
                "" if ativo is None else ("true" if ativo else "false"),
                meio or "",
                numero_comunicacao or "",
                status_comunicacao or "",
                hash_origem or "",
            ]
        )
        hash_conteudo = hashlib.sha256(base_hash.encode("utf-8")).hexdigest()

        conflito_id = False
        if id_pub:
            id_key = f"djen:{sigla_trib}:id:{id_pub}"
            chave_documento = id_key
            chave_versao = f"{id_key}:rev:{hash_conteudo[:12]}"
            existentes = vistos_por_id.get(id_key)
            if existentes is None:
                vistos_por_id[id_key] = {hash_conteudo}
                primeiro_indice_por_id[id_key] = len(comunicacoes)
                chave = id_key
            elif hash_conteudo in existentes:
                duplicatas += 1
                continue
            else:
                existentes.add(hash_conteudo)
                conflito_id = True
                conflitos_id += 1
                chave = chave_versao
                primeiro_idx = primeiro_indice_por_id.get(id_key)
                if primeiro_idx is not None:
                    comunicacoes[primeiro_idx]["conflitoIdDetectado"] = True
                    comunicacoes[primeiro_idx]["chaveDeduplicacao"] = comunicacoes[primeiro_idx]["chaveVersao"]
        else:
            chave_sem_id = f"{sigla_trib}\x1f{hash_conteudo}"
            if chave_sem_id in vistos_sem_id:
                duplicatas += 1
                continue
            vistos_sem_id.add(chave_sem_id)
            chave_documento = f"djen:{sigla_trib}:sha:{hash_conteudo[:24]}"
            chave_versao = chave_documento
            chave = chave_documento

        comunicacoes.append(
            {
                "chaveDeduplicacao": chave,
                "chaveDocumento": chave_documento,
                "chaveVersao": chave_versao,
                "hashConteudo": hash_conteudo,
                "conflitoIdDetectado": conflito_id,
                "idPublico": id_pub,
                "ativo": ativo,
                "siglaTribunal": sigla_trib,
                "numeroProcessoCanonico": cnj["numeroCanonico"] if (cnj and cnj["valido"]) else None,
                "cnjValido": bool(cnj and cnj["valido"]),
                "dataDisponibilizacao": data_disp,
                "tipoComunicacao": tipo_com,
                "classe": classe,
                "nomeOrgao": orgao_nome,
                "prazoDiasSinalizado": _extrair_prazo(texto_limpo),
                "resumoTexto": texto_limpo[:400],
                "somenteLeituraSemCiencia": True,
            }
        )

    if len(items) > 0 and itens_rejeitados == len(items):
        raise ValueError("Payload DJEN contem apenas itens invalidos.")

    return {
        "totalBruto": len(items),
        "totalUnico": len(comunicacoes),
        "duplicatasRemovidas": duplicatas,
        "conflitosIdDetectados": conflitos_id,
        "itensRejeitados": itens_rejeitados,
        "guardaCienciaIndevida": "ativa_somente_leitura_djen_publico",
        "comunicacoes": comunicacoes,
    }


def _parse_retry_after_ms(retry_after: str | None, now_ms: int) -> int | None:
    if retry_after is None:
        return None
    trimmed = str(retry_after).strip()
    if not trimmed:
        return None
    if re.match(r"^[0-9]+$", trimmed, re.ASCII):
        return int(trimmed) * 1000
    if IMF_FIXDATE_RE.match(trimmed) or RFC850_DATE_RE.match(trimmed) or ASCTIME_DATE_RE.match(trimmed):
        try:
            dt = email.utils.parsedate_to_datetime(trimmed)
        except (TypeError, ValueError):
            return None
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        target_ms = int(dt.timestamp() * 1000)
        return max(0, target_ms - now_ms)
    return None


def _default_transport(url: str, headers: dict[str, str], timeout_s: float, max_bytes: int) -> tuple[int, dict[str, str], str]:
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())
    req = urllib.request.Request(url, headers=headers, method="GET")
    deadline = time.monotonic() + timeout_s
    try:
        with opener.open(req, timeout=timeout_s) as resp:
            if 300 <= resp.status < 400:
                raise DjenReadOnlyViolationError("Redirects HTTP sao bloqueados no cliente publico DJEN.")
            cl_raw = resp.headers.get("Content-Length")
            if cl_raw and re.match(r"^[0-9]+$", cl_raw.strip(), re.ASCII):
                if int(cl_raw.strip()) > max_bytes:
                    raise ValueError("Resposta DJEN excedeu o limite maximo permitido.")
            chunks: list[bytes] = []
            total = 0
            read_fn = getattr(resp, "read1", None) or resp.read
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError("Tempo limite da consulta DJEN excedido.")
                raw_fp = getattr(resp, "fp", None)
                sock = getattr(getattr(raw_fp, "raw", None), "_sock", None)
                if sock is not None and hasattr(sock, "settimeout"):
                    sock.settimeout(remaining)
                to_read = min(65_536, (max_bytes - total) + 1)
                chunk = read_fn(to_read)
                if time.monotonic() > deadline:
                    raise TimeoutError("Tempo limite da consulta DJEN excedido.")
                if not chunk:
                    break
                total += len(chunk)
                if total > max_bytes:
                    raise ValueError("Corpo DJEN excedeu o limite maximo permitido.")
                chunks.append(chunk)
            raw = b"".join(chunks)
            decoded = raw.decode("utf-8")
            if decoded.startswith("\ufeff"):
                decoded = decoded[1:]
            return resp.status, {k.lower(): v for k, v in resp.headers.items()}, decoded
    except urllib.error.HTTPError as err:
        return err.code, {k.lower(): v for k, v in (err.headers.items() if err.headers else [])}, ""


class DjenPublicClient:
    def __init__(
        self,
        *,
        transport: Callable[[str, dict[str, str], float, int], tuple[int, dict[str, str], str]] = _default_transport,
        sleep_fn: Callable[[float], None] = time.sleep,
        clock_ms: Callable[[], int] | None = None,
        wall_clock_ms: Callable[[], int] | None = None,
        max_retries: int = 3,
        base_delay_ms: int = 250,
        max_delay_ms: int = 5000,
        timeout_ms: int = 10_000,
        failure_threshold: int = 5,
        cooldown_ms: int = 30_000,
        max_response_bytes: int = MAX_DJEN_RESPONSE_BYTES,
        user_agent: str = "open-cnj-djen-sdk-br/1.0.0 (read-only)",
    ) -> None:
        if not isinstance(user_agent, str) or not user_agent.strip() or any(c in user_agent for c in ("\r", "\n", "\0")):
            raise ValueError("userAgent invalido.")
        self._transport = transport
        self._sleep = sleep_fn
        self._clock = clock_ms if clock_ms is not None else (lambda: int(time.monotonic() * 1000))
        if wall_clock_ms is not None:
            self._wall_clock = wall_clock_ms
        elif clock_ms is not None:
            self._wall_clock = clock_ms
        else:
            self._wall_clock = lambda: int(time.time() * 1000)
        self._max_retries = _assert_finite_int(max_retries, "maxRetries", 0, 10)
        self._base_delay_ms = _assert_finite_int(base_delay_ms, "baseDelayMs", 1, 300_000)
        self._max_delay_ms = _assert_finite_int(max_delay_ms, "maxDelayMs", self._base_delay_ms, 300_000)
        self._timeout_ms = _assert_finite_int(timeout_ms, "timeoutMs", 50, 120_000)
        self._failure_threshold = _assert_finite_int(failure_threshold, "failureThreshold", 1, 100)
        self._cooldown_ms = _assert_finite_int(cooldown_ms, "cooldownMs", 100, 600_000)
        self._max_bytes = _assert_finite_int(max_response_bytes, "maxResponseBytes", 1024, MAX_DJEN_RESPONSE_BYTES)
        self._user_agent = user_agent.strip()

        self._lock = threading.Lock()
        self._state = "closed"
        self._failures = 0
        self._opened_at = 0
        self._half_open_in_flight = False
        self._generation = 0
        self._rate_limit_until_ms = 0

    @property
    def circuit_state(self) -> str:
        with self._lock:
            if self._state == "open" and (self._clock() - self._opened_at) >= self._cooldown_ms:
                return "half_open"
            return self._state

    def _acquire(self) -> tuple[int, bool]:
        with self._lock:
            now = self._clock()
            if self._state == "open":
                elapsed = now - self._opened_at
                if elapsed < self._cooldown_ms:
                    raise DjenCircuitOpenError(self._cooldown_ms - elapsed)
                if self._half_open_in_flight:
                    raise DjenCircuitOpenError(self._base_delay_ms)
                self._state = "half_open"
                self._half_open_in_flight = True
                return self._generation, True
            if self._state == "half_open":
                if self._half_open_in_flight:
                    raise DjenCircuitOpenError(self._base_delay_ms)
                self._half_open_in_flight = True
                return self._generation, True
            return self._generation, False

    def _ensure_generation_active(self, gen: int) -> None:
        with self._lock:
            if gen != self._generation or self._state == "open":
                elapsed = self._clock() - self._opened_at
                remaining = max(0, self._cooldown_ms - elapsed)
                raise DjenCircuitOpenError(remaining)

    def _record_success(self, gen: int) -> None:
        with self._lock:
            if gen != self._generation:
                return
            self._failures = 0
            self._state = "closed"
            self._opened_at = 0

    def _record_failure(self, gen: int) -> None:
        with self._lock:
            if gen != self._generation:
                return
            self._failures += 1
            if self._state == "half_open" or self._failures >= self._failure_threshold:
                self._state = "open"
                self._opened_at = self._clock()
                self._generation += 1

    def _register_rate_limit(self, parsed_retry_ms: int | None) -> None:
        if parsed_retry_ms is not None and parsed_retry_ms > 0:
            with self._lock:
                until = self._clock() + parsed_retry_ms
                if until > self._rate_limit_until_ms:
                    self._rate_limit_until_ms = until

    def _pending_rate_limit_ms(self) -> int:
        with self._lock:
            return max(0, self._rate_limit_until_ms - self._clock())

    def _delay_ms(self, attempt: int, retry_after: str | None) -> int:
        parsed_retry = _parse_retry_after_ms(retry_after, self._wall_clock())
        self._register_rate_limit(parsed_retry)
        if parsed_retry is not None:
            if parsed_retry > self._max_delay_ms:
                raise DjenRetryBudgetExceededError(parsed_retry, self._max_delay_ms)
            return parsed_retry
        return min(self._max_delay_ms, self._base_delay_ms * (2**attempt))

    def consultar_por_oab(self, **kwargs: Any) -> dict[str, Any]:
        url = construir_url_consulta_djen_oab(**kwargs)
        headers = {"Accept": "application/json", "User-Agent": self._user_agent}
        validar_requisicao_somente_leitura_djen(url=url, method="GET", headers=headers)
        gen, is_probe = self._acquire()
        last_err: Exception | None = None
        settled = False

        def record_failure_once() -> None:
            nonlocal settled
            if not settled:
                settled = True
                self._record_failure(gen)

        try:
            pending_rate_limit_ms = self._pending_rate_limit_ms()
            if pending_rate_limit_ms > 0:
                if pending_rate_limit_ms > self._max_delay_ms:
                    if is_probe:
                        record_failure_once()
                    raise DjenRetryBudgetExceededError(pending_rate_limit_ms, self._max_delay_ms)
                self._sleep(pending_rate_limit_ms / 1000.0)
                self._ensure_generation_active(gen)

            max_attempts = 1 if is_probe else (self._max_retries + 1)
            for attempt in range(max_attempts):
                self._ensure_generation_active(gen)
                next_delay_ms: int | None = None
                try:
                    status, resp_headers, body = self._transport(url, headers, self._timeout_ms / 1000.0, self._max_bytes)
                    if 300 <= status < 400:
                        raise DjenReadOnlyViolationError("Redirects HTTP sao bloqueados no cliente publico DJEN.")
                    if status in RETRYABLE_STATUS:
                        retry_after = _get_header_case_insensitive(resp_headers, "retry-after")
                        last_err = RuntimeError(f"DJEN respondeu HTTP {status}.")
                        if attempt + 1 < max_attempts:
                            next_delay_ms = self._delay_ms(attempt, retry_after)
                        else:
                            parsed_retry = _parse_retry_after_ms(retry_after, self._wall_clock())
                            self._register_rate_limit(parsed_retry)
                            if status == 429 and parsed_retry is not None and parsed_retry > self._max_delay_ms:
                                raise DjenRetryBudgetExceededError(parsed_retry, self._max_delay_ms)
                    elif status < 200 or status >= 300:
                        if is_probe:
                            record_failure_once()
                        raise RuntimeError(f"DJEN rejeitou requisicao com HTTP {status}.")
                    else:
                        if isinstance(body, (bytes, bytearray)):
                            if len(body) > self._max_bytes:
                                raise ValueError("Corpo DJEN excedeu o limite maximo permitido.")
                            body_text = bytes(body).decode("utf-8")
                        elif isinstance(body, str):
                            if len(body.encode("utf-8")) > self._max_bytes:
                                raise ValueError("Corpo DJEN excedeu o limite maximo permitido.")
                            body_text = body
                        else:
                            raise ValueError("Corpo DJEN invalido.")
                        if body_text.startswith("\ufeff"):
                            body_text = body_text[1:]
                        parsed = json.loads(body_text, parse_constant=_reject_json_constant)
                        resultado = parsear_e_deduplicar_comunicacoes_djen(parsed)
                        self._record_success(gen)
                        settled = True
                        return {
                            "url": url,
                            "tentativas": attempt + 1,
                            "circuitState": self.circuit_state,
                            **resultado,
                        }
                except DjenCircuitOpenError:
                    raise
                except DjenRetryBudgetExceededError:
                    record_failure_once()
                    raise
                except DjenReadOnlyViolationError:
                    if is_probe:
                        record_failure_once()
                    raise
                except (ValueError, json.JSONDecodeError):
                    record_failure_once()
                    raise
                except RuntimeError as err:
                    if str(err).startswith("DJEN rejeitou requisicao com HTTP"):
                        raise
                    last_err = err
                    if attempt + 1 < max_attempts:
                        next_delay_ms = self._delay_ms(attempt, None)
                except Exception as err:
                    last_err = err
                    if attempt + 1 < max_attempts:
                        next_delay_ms = self._delay_ms(attempt, None)

                if next_delay_ms is not None:
                    self._sleep(next_delay_ms / 1000.0)
                    self._ensure_generation_active(gen)
                    continue
                break
            record_failure_once()
            raise last_err or RuntimeError("Falha ao consultar DJEN.")
        finally:
            if is_probe:
                with self._lock:
                    self._half_open_in_flight = False
