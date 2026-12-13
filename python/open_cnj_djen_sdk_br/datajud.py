"""Parser/classificador de movimentacoes DataJud CNJ e normalizador anti-alucinacao de citacoes."""

from __future__ import annotations

import math
import re
import unicodedata
from functools import cmp_to_key
from typing import Any

from .cnj import buscar_tribunal_por_sigla, validar_cnj_res65

TPU_VERSAO_REFERENCIA = "CNJ-SGT-TPU-verificado-2026-01"
MAX_SAFE_JS_INTEGER = 9_007_199_254_740_991

_TRIM_SPACES_RE = re.compile(
    r"^[\t\n\v\f\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+|[\t\n\v\f\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+$"
)
_COLLAPSE_SPACES_RE = re.compile(r"[\t\n\v\f\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+")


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


def _is_leap_year(y: int) -> bool:
    return (y % 4 == 0 and y % 100 != 0) or (y % 400 == 0)


def _days_in_month(y: int, mo: int) -> int:
    if mo == 2:
        return 29 if _is_leap_year(y) else 28
    return 30 if mo in (4, 6, 9, 11) else 31


def _days_from_civil(y: int, mo: int, d: int) -> int:
    yr = y - 1 if mo <= 2 else y
    era = yr // 400
    yoe = yr - (era * 400)
    doy = ((153 * (mo + (-3 if mo > 2 else 9)) + 2) // 5) + d - 1
    doe = (yoe * 365) + (yoe // 4) - (yoe // 100) + doy
    return (era * 146097) + doe - 719468

CATEGORIAS_DATAJUD = (
    "sentenca",
    "decisao_interlocutoria",
    "intimacao_com_prazo",
    "transito_em_julgado",
    "bloqueio_sisbajud",
    "alvara",
    "audiencia",
    "outros",
)

PRIORIDADE_CATEGORIAS = (
    "transito_em_julgado",
    "bloqueio_sisbajud",
    "alvara",
    "sentenca",
    "audiencia",
    "intimacao_com_prazo",
    "decisao_interlocutoria",
)

TPU_POR_CATEGORIA: dict[str, set[int]] = {
    "transito_em_julgado": {848},
    "bloqueio_sisbajud": set(),
    "sentenca": {219, 220, 221, 442, 443, 444, 455, 461, 466, 471},
    "audiencia": {970},
    "intimacao_com_prazo": set(),
    "decisao_interlocutoria": {3, 785},
}

TPU_GENERICOS_DEPENDENTES: dict[int, str] = {
    60: "expedicao_de_documento",
    193: "hierarquia_julgamento",
    237: "provimento_recurso",
    238: "provimento_parcial_recurso",
    239: "nao_provimento_recurso",
    11009: "despacho",
    11382: "determinacao_bloqueio_penhora_ou_arresto",
    12164: "outras_decisoes",
    12165: "requisicao_de_pagamento",
    12264: "comunicacao_eletronica",
    12296: "registro_conforme_motivo",
}

TPU_IMPEDITIVOS: dict[int, tuple[str, str]] = {
    15547: ("intimacao_com_prazo", "erro_ou_falha_na_intimacao"),
}

URGENCIA_POR_CATEGORIA: dict[str, str] = {
    "bloqueio_sisbajud": "alta",
    "intimacao_com_prazo": "alta",
    "sentenca": "alta",
    "audiencia": "alta",
    "decisao_interlocutoria": "media",
    "alvara": "media",
    "transito_em_julgado": "media",
    "outros": "baixa",
}

URGENCIA_RANK: dict[str, int] = {
    "baixa": 0,
    "media": 1,
    "alta": 2,
}

REGRAS_TEXTO_DATAJUD: list[tuple[str, re.Pattern[str], re.Pattern[str], re.Pattern[str]]] = [
    (
        "transito_em_julgado",
        re.compile(r"\b(?:transit(?:o|ou|ad[oa])\s+em\s+julgado|certidao\s+de\s+transito(?:\s+em\s+julgado)?)\b"),
        re.compile(r"\b(?:nao\s+transit(?:ou|a|ado|ada)\s+em\s+julgado|nao\s+(?:houve|ocorreu|se\s+operou|ha|consta|certificad[oa]|foi\s+certificad[oa])\s+(?:o\s+)?transito|sem\s+transito(?:\s+em\s+julgado)?|ausencia\s+de\s+transito|transito(?:\s+em\s+julgado)?\s+(?:nao\s+(?:ocorrido|certificado|operado|verificado|confirmado)|cancelad[oa]|anulad[oa]|tornado\s+sem\s+efeito|sem\s+efeito|inexistente)|pendente\s+de\s+transito|aguardando\s+(?:o\s+)?transito)\b"),
        re.compile(r"\b(?:pedido\s+de\s+certidao\s+de\s+transito|requer(?:imento|ida|ido)?\s+de\s+certidao\s+de\s+transito|(?:apos|depois\s+d[eo]|mediante|quando\s+(?:houver|ocorrer)|ate|antes\s+d[eo]|independentemente\s+d[eo])\s+(?:o\s+)?transito(?:\s+em\s+julgado)?|transitado\s+em\s+julgado\s*,?\s*(?:arquive-se|arquivem-se|expeca-se|remetam-se|baixem-se|certifique-se))\b"),
    ),
    (
        "bloqueio_sisbajud",
        re.compile(r"\b(?:sisbajud|bacenjud|penhora\s+online|penhora\s+on-line|bloqueio\s+de\s+valores|indisponibilidade\s+de\s+ativos|bloqueio\s+judicial|bloqueio\s+de\s+ativos)\b"),
        re.compile(r"\b(?:sem\s+(?:bloqueio|valores|saldo|exito)|negativ[oa]|infrutifer[oa]|nao\s+(?:houve|ocorreu|foi\s+(?:realizado|efetivado|cumprido|deferido)|realizado|efetivado|localizad[oa]s?|encontrad[oa]s?)\s+(?:o\s+)?(?:bloqueio|valores|ativos|saldo|penhora)|(?:bloqueio|sisbajud|bacenjud|penhora(?:\s+on-?line)?|indisponibilidade)(?:\s+de\s+(?:valores|ativos))?\s+(?:nao\s+(?:realizado|efetivado|cumprido|deferido|concluido|encontrado|localizado)|indeferid[oa]|cancelad[oa]|negativ[oa]|infrutifer[oa]|sem\s+exito|frustrad[oa]|revogad[oa]|suspens[oa]|levantad[oa])|desbloqueio|levantamento\s+do\s+bloqueio|cancelad[oa]\s+o\s+bloqueio|indeferid[oa]\s+(?:o\s+)?(?:pedido\s+de\s+)?(?:bloqueio|sisbajud|penhora)|ordem\s+de\s+desbloqueio)\b"),
        re.compile(r"\b(?:pedido\s+de\s+(?:bloqueio|sisbajud|penhora\s+on-?line)|requer(?:imento|ida|ido)?\s+de\s+(?:bloqueio|sisbajud|penhora\s+on-?line))\b"),
    ),
    (
        "alvara",
        re.compile(r"\b(?:alvaras?(?:\s+de\s+levantamento|\s+judicial|\s+eletronico)?|mandados?\s+de\s+levantamento(?:\s+eletronico)?|\bmle\b)\b"),
        re.compile(r"\b(?:(?:indeferid[oa]|negad[oa]|cancelad[oa]|suspens[oa]|revogad[oa]|anulad[oa])\s+(?:o\s+|a\s+)?(?:pedido\s+de\s+|a\s+expedicao\s+de\s+|expedicao\s+de\s+)?(?:alvaras?|mle|mandados?\s+de\s+levantamento)|(?:alvaras?(?:\s+de\s+levantamento|\s+judicial|\s+eletronico)?|mandados?\s+de\s+levantamento(?:\s+eletronico)?|\bmle\b)\s+(?:indeferid[oa]s?|cancelad[oa]s?|suspens[oa]s?|revogad[oa]s?|anulad[oa]s?|nao\s+(?:expedido|deferido|autorizado|cumprido)s?|sem\s+efeito|negad[oa]s?)|nao\s+(?:expedido|deferido)\s+(?:o\s+)?alvara)\b"),
        re.compile(r"\b(?:pedido\s+de\s+(?:expedicao\s+de\s+)?(?:alvaras?|mle|mandados?\s+de\s+levantamento)|requer(?:imento|ida|ido)?\s+de\s+(?:expedicao\s+de\s+)?(?:alvaras?|mle)|peticao\s+(?:requerendo|pedindo)\s+alvara)\b"),
    ),
    (
        "sentenca",
        re.compile(r"\b(?:sentenca|julgad[oa]s?\s+(?:procedentes?|improcedentes?|parcialmente\s+procedentes?)|extincao\s+do\s+processo\s+(?:com|sem)\s+resolucao\s+de\s+merito|extint[oa]\s+o\s+processo|homologad[oa]\s+(?:o\s+acordo|a\s+transacao|a\s+renuncia)|homologacao\s+de\s+acordo)\b"),
        re.compile(r"\b(?:(?:anulad[oa]|cassad[oa]|desconstituid[oa]|tornada\s+sem\s+efeito)\s+(?:a\s+)?sentenca|sentenca\s+(?:anulad[oa]|cassad[oa]|desconstituid[oa]|tornada\s+sem\s+efeito|sem\s+efeito|nao\s+proferida|inexistente)|anulacao\s+(?:da|de)\s+sentenca|nao\s+(?:foi\s+)?proferida\s+(?:a\s+)?sentenca|sem\s+sentenca)\b"),
        re.compile(r"\b(?:conclusos?\s+para\s+sentenca|aguardando\s+sentenca|remessa\s+para\s+sentenca|cumprimento\s+de\s+sentenca|execucao\s+de\s+sentenca|liquidacao\s+de\s+sentenca|peticao\s+(?:de\s+)?cumprimento\s+de\s+sentenca|recurso\s+contra\s+sentenca|apelacao\s+contra\s+sentenca)\b"),
    ),
    (
        "audiencia",
        re.compile(r"\b(?:audiencia(?:\s+de\s+(?:conciliacao|instrucao|mediacao|justificacao|una))?|designad[oa]\s+audiencia|pauta\s+de\s+audiencia|sessao\s+(?:de\s+(?:conciliacao|mediacao)\s+)?designada(?:\s+no\s+cejusc)?)\b"),
        re.compile(r"\b(?:(?:cancelad[oa]|dispensad[oa]|adiad[oa]|suspens[oa]|nao\s+realizada|retirada\s+de\s+pauta|indeferid[oa])\s+(?:a\s+|o\s+pedido\s+de\s+)?audiencia|audiencia(?:\s+(?:de\s+(?:conciliacao|instrucao(?:\s+e\s+julgamento)?|mediacao|justificacao|una)|preliminar|inicial|designada|marcada|virtual|presencial))*\s+(?:cancelad[oa]|suspens[oa]|adiad[oa]|dispensad[oa]|nao\s+realizada|frustrada|prejudicada|sem\s+efeito|retirada\s+de\s+pauta|indeferid[oa])|sem\s+audiencia)\b"),
        re.compile(r"\b(?:pedido\s+de\s+(?:designacao\s+de\s+)?audiencia|requer(?:imento|ida|ido)?\s+de\s+audiencia)\b"),
    ),
    (
        "intimacao_com_prazo",
        re.compile(r"\b(?:intimem-se|intime-se|vista\s+as\s+partes|manifeste-se|manifestem-se|intimacao\s+(?:eletronica\s+)?com\s+prazo|prazo\s+(?:de\s+|legal\s+de\s+|comum\s+de\s+)?[0-9]{1,3}\s*(?:\([^)]{1,25}\)\s*)?dias?)\b"),
        re.compile(r"\b(?:sem\s+prazo|nao\s+ha\s+prazo|mera\s+ciencia|apenas\s+para\s+ciencia|erro\s*\/?\s*falha\s+(?:na|de)\s+intimacao|falha\s+(?:na|de)\s+intimacao|erro\s+(?:na|de)\s+intimacao|cancelad[oa]\s+(?:a\s+)?intimacao|intimacao\s+(?:cancelada|frustrada|negativa|nao\s+realizada|sem\s+efeito|anulada|tornada\s+sem\s+efeito)|sem\s+efeito\s+a\s+intimacao|(?:cancelad[oa]|suspens[oa]|revogad[oa]|interrompid[oa])\s+(?:o\s+)?prazo|prazo\s+(?:(?:de\s+|legal\s+de\s+|comum\s+de\s+)?[0-9]{1,3}\s*(?:\([^)]{1,25}\)\s*)?dias?\s+)?(?:cancelad[oa]|suspens[oa]|interrompid[oa]|sem\s+efeito|revogad[oa]|nao\s+iniciad[oa]|indeferid[oa]))\b"),
        re.compile(r"\b(?:pedido\s+de\s+intimacao|requer(?:imento|ida|ido)?\s+de\s+intimacao)\b"),
    ),
    (
        "decisao_interlocutoria",
        re.compile(r"\b(?:decisao\s+interlocutoria|(?:deferid[oa]|indeferid[oa]|concedid[oa]|revogad[oa]|cassad[oa])\s+(?:a\s+|o\s+|em\s+parte\s+(?:a\s+|o\s+)?)?(?:tutela\s+(?:de\s+urgencia|antecipada|provisoria|cautelar)|medida\s+liminar|liminar|efeito\s+suspensivo)|(?:tutela\s+(?:de\s+urgencia|antecipada|provisoria|cautelar)|liminar)\s+(?:deferid[oa]|indeferid[oa]|concedid[oa]|revogad[oa]|parcialmente\s+deferid[oa])|atribuid[oa]\s+(?:o\s+)?efeito\s+suspensivo|negad[oa]\s+(?:o\s+)?efeito\s+suspensivo)\b"),
        re.compile(r"\b(?:sem\s+decisao\s+interlocutoria|decisao\s+interlocutoria\s+(?:anulad[oa]|cancelad[oa]|sem\s+efeito|nao\s+proferida))\b"),
        re.compile(r"\b(?:pedido\s+de\s+(?:tutela(?:\s+(?:de\s+urgencia|antecipada|provisoria|cautelar))?|liminar|efeito\s+suspensivo)|requer(?:imento|ida|ido)?\s+de\s+(?:tutela|liminar|efeito\s+suspensivo)|conclusos?\s+para\s+decisao|aguardando\s+decisao|peticao\s+(?:com\s+)?pedido\s+de\s+(?:tutela|liminar))\b"),
    ),
]

TETOS_ARTIGOS_CODIGOS = {
    "CF": 250, "CPC": 1072, "CC": 2046, "CLT": 922, "CDC": 119, "CP": 361, "CPP": 811, "CTN": 218,
}
TETOS_SUMULAS = {"SV": 70, "STF": 736, "STJ": 700, "TST": 470}
ALIASES_CODIGOS = {
    "constituicao federal": "CF", "crfb": "CF", "cf/88": "CF", "cf/1988": "CF", "cf": "CF",
    "codigo de processo civil": "CPC", "cpc/15": "CPC", "cpc/2015": "CPC", "cpc": "CPC",
    "codigo civil": "CC", "cc/02": "CC", "cc/2002": "CC", "cc": "CC",
    "clt": "CLT", "codigo de defesa do consumidor": "CDC", "cdc": "CDC",
    "codigo penal": "CP", "cp": "CP", "codigo de processo penal": "CPP", "cpp": "CPP",
    "codigo tributario nacional": "CTN", "ctn": "CTN",
}

ISO_TIMESTAMP_RE = re.compile(
    r"^([0-9]{4})-([0-9]{2})-([0-9]{2})(?:[T ]([0-9]{2}):([0-9]{2})(?::([0-9]{2})(?:\.([0-9]{1,9}))?)?(Z|[+-][0-9]{2}:?[0-9]{2})?)?$",
    re.ASCII,
)


def _fold_ascii(texto: Any) -> str:
    nfd = unicodedata.normalize("NFD", str(texto or ""))
    sem_acentos = "".join(ch for ch in nfd if unicodedata.category(ch) != "Mn")
    return _COLLAPSE_SPACES_RE.sub(" ", sem_acentos).lower()


def _parse_codigo_tpu_estrito(raw: Any) -> int | None:
    if raw is None or isinstance(raw, bool):
        return None
    if isinstance(raw, int):
        return raw if 0 < raw <= MAX_SAFE_JS_INTEGER else None
    if isinstance(raw, float):
        if math.isfinite(raw) and raw.is_integer():
            n = int(raw)
            return n if 0 < n <= MAX_SAFE_JS_INTEGER else None
        return None
    if isinstance(raw, str):
        limpo = _strip_espacos(raw)
        if re.match(r"^[0-9]{1,9}$", limpo, re.ASCII):
            n = int(limpo)
            return n if n > 0 else None
    return None


def _parse_data_hora_utc_ns(data_hora: Any) -> int | None:
    if not isinstance(data_hora, str):
        return None
    m = ISO_TIMESTAMP_RE.match(_strip_espacos(data_hora))
    if not m:
        return None
    year = int(m.group(1))
    month = int(m.group(2))
    day = int(m.group(3))
    hour = int(m.group(4)) if m.group(4) else 0
    minute = int(m.group(5)) if m.group(5) else 0
    second = int(m.group(6)) if m.group(6) else 0
    frac_ns = int(m.group(7).ljust(9, "0")[:9]) if m.group(7) else 0
    if year < 1 or year > 9999 or month < 1 or month > 12 or day < 1 or day > _days_in_month(year, month) or hour > 23 or minute > 59 or second > 59:
        return None
    offset_seconds = 0
    tz = m.group(8)
    if tz and tz != "Z":
        sign = -1 if tz[0] == "-" else 1
        tz_digits = tz[1:].replace(":", "")
        tz_h = int(tz_digits[:2])
        tz_m = int(tz_digits[2:4])
        if tz_h > 23 or tz_m > 59:
            return None
        offset_seconds = sign * (tz_h * 60 + tz_m) * 60
    total_seconds = (_days_from_civil(year, month, day) * 86_400) + (hour * 3600 + minute * 60 + second) - offset_seconds
    return (total_seconds * 1_000_000_000) + frac_ns


def _extrair_prazo_dias(norm_texto: str) -> int | None:
    if re.search(
        r"\b(?:sem\s+prazo|nao\s+ha\s+prazo|erro\s*\/?\s*falha\s+(?:na|de)\s+intimacao|falha\s+(?:na|de)\s+intimacao|(?:cancelad[oa]|suspens[oa]|revogad[oa]|interrompid[oa])\s+(?:o\s+)?prazo|prazo\s+(?:(?:de\s+|legal\s+de\s+|comum\s+de\s+)?[0-9]{1,3}\s*(?:\([^)]{1,25}\)\s*)?dias?\s+)?(?:cancelad[oa]|suspens[oa]|interrompid[oa]|sem\s+efeito|revogad[oa]|nao\s+iniciad[oa]|indeferid[oa]))\b",
        norm_texto,
    ):
        return None
    m_direto = re.search(
        r"\bprazo\s+(?:de\s+|legal\s+de\s+|comum\s+de\s+)?([0-9]{1,3})\s*(?:\([^)]{1,25}\)\s*)?dias?\b",
        norm_texto,
        re.ASCII,
    )
    if m_direto:
        return int(m_direto.group(1))
    if re.search(r"\b(?:intimem-se|intime-se|intimacao|intimad[oa]s?|manifeste-se|manifestem-se|vista\s+as\s+partes)\b", norm_texto):
        m_em = re.search(r"\bem\s+([0-9]{1,3})\s*(?:\([^)]{1,25}\)\s*)?dias?\b", norm_texto, re.ASCII)
        if m_em:
            return int(m_em.group(1))
    return None


def _inferir_natureza_pronunciamento(codigo: int | None, norm: str, grau_raw: Any) -> str | None:
    grau = _strip_espacos(grau_raw).upper() if isinstance(grau_raw, str) else ""
    if codigo == 15547:
        return "erro_ou_falha_na_intimacao"
    if codigo == 12264:
        return "comunicacao_eletronica"
    if codigo == 11382:
        return "determinacao_bloqueio_penhora_ou_arresto"
    if codigo in (237, 238, 239) or re.search(r"\bacordao\b", norm):
        return "julgamento_recursal_ou_acordao"
    if grau in ("G2", "SUP", "TR") and codigo is not None and codigo in TPU_POR_CATEGORIA["sentenca"]:
        return "julgamento_colegiado_ou_recursal"
    if codigo == 11009 or re.search(r"\bdespacho\b", norm):
        return "despacho"
    if codigo == 60:
        return "expedicao_de_documento"
    if codigo == 12165:
        return "requisicao_de_pagamento"
    return None


def classificar_movimentacao_datajud(movimento: Any, *, grau: str | None = None) -> dict[str, Any]:
    if not isinstance(movimento, dict):
        raise ValueError("movimento deve ser um objeto com codigo e/ou nome.")
    codigo = _parse_codigo_tpu_estrito(movimento.get("codigo"))
    raw_nome = movimento.get("nome")
    nome = _strip_espacos("" if raw_nome is None else str(raw_nome))
    comps = movimento.get("complementosTabelados")
    comp_txt = (
        " ".join(
            f"{'' if c.get('nome') is None else c.get('nome')} {'' if c.get('descricao') is None else c.get('descricao')} {'' if c.get('valor') is None else c.get('valor')}"
            for c in comps
            if isinstance(c, dict)
        )
        if isinstance(comps, list)
        else ""
    )
    raw_desc = movimento.get("descricao")
    combinado = _strip_espacos(f"{nome} {comp_txt} {'' if raw_desc is None else str(raw_desc)}")
    if len(combinado) > 32_000:
        raise ValueError("Texto da movimentacao excede 32.000 caracteres.")
    norm = _fold_ascii(combinado)

    regras: list[str] = []
    confirmadas: set[str] = set()
    negadas: set[str] = set()
    preparatorias: set[str] = set()

    if codigo is not None and codigo in TPU_GENERICOS_DEPENDENTES:
        regras.append(f"tpu_generico_{codigo}_{TPU_GENERICOS_DEPENDENTES[codigo]}")
    if codigo is not None and codigo in TPU_IMPEDITIVOS:
        imp_cat, imp_motivo = TPU_IMPEDITIVOS[codigo]
        negadas.add(imp_cat)
        regras.append(f"tpu_impeditivo_{codigo}_{imp_motivo}")

    for cat, pos_rx, neg_rx, prep_rx in REGRAS_TEXTO_DATAJUD:
        if neg_rx.search(norm):
            negadas.add(cat)
            regras.append(f"negado_{cat}")
            continue
        if cat in negadas:
            continue
        if prep_rx.search(norm):
            preparatorias.add(cat)
            regras.append(f"preparatorio_{cat}")
            continue
        if pos_rx.search(norm):
            confirmadas.add(cat)
            regras.append(f"texto_{cat}")

    if codigo is not None:
        for cat, codigos in TPU_POR_CATEGORIA.items():
            if codigo in codigos:
                if cat in negadas:
                    regras.append(f"tpu_{codigo}_negado_por_texto")
                elif cat in preparatorias:
                    regras.append(f"tpu_{codigo}_preparatorio")
                else:
                    confirmadas.add(cat)
                    regras.append(f"tpu_{codigo}")
                break

    prazo = None if "intimacao_com_prazo" in negadas else _extrair_prazo_dias(norm)
    if prazo is not None and "intimacao_com_prazo" not in negadas and "intimacao_com_prazo" not in preparatorias:
        if "intimacao_com_prazo" not in confirmadas:
            confirmadas.add("intimacao_com_prazo")
            regras.append("texto_prazo_explicito")

    categorias_detectadas = [c for c in PRIORIDADE_CATEGORIAS if c in confirmadas]
    if categorias_detectadas:
        categoria = categorias_detectadas[0]
        estado_confirmacao = "confirmado"
    else:
        categoria = "outros"
        categorias_detectadas = ["outros"]
        if negadas:
            estado_confirmacao = "negado_ou_cancelado"
        elif preparatorias:
            estado_confirmacao = "solicitado_ou_preparatorio"
        else:
            estado_confirmacao = "neutro"
            if not regras:
                regras.append("sem_regra_especifica")

    urgencia = "baixa"
    if estado_confirmacao == "confirmado":
        for cat in categorias_detectadas:
            u = URGENCIA_POR_CATEGORIA.get(cat, "baixa")
            if URGENCIA_RANK[u] > URGENCIA_RANK[urgencia]:
                urgencia = u

    dh = movimento.get("dataHora")
    data_hora = _strip_espacos(dh) if isinstance(dh, str) and _strip_espacos(dh) else None

    return {
        "codigoTpu": codigo,
        "nome": nome or None,
        "dataHora": data_hora,
        "categoria": categoria,
        "categoriasDetectadas": categorias_detectadas,
        "estadoConfirmacao": estado_confirmacao,
        "naturezaPronunciamento": _inferir_natureza_pronunciamento(codigo, norm, grau if grau is not None else movimento.get("grau")),
        "urgencia": urgencia,
        "prazoDiasDetectado": prazo,
        "regrasAcionadas": regras,
    }


def _analisar_fonte_processo_datajud(src: Any) -> dict[str, Any]:
    if not isinstance(src, dict):
        raise ValueError("payload DataJud deve ser um objeto.")
    has_numero = ("numeroProcesso" in src) or ("numero_processo" in src)
    has_movimentos = "movimentos" in src
    if has_movimentos and not isinstance(src.get("movimentos"), list):
        raise ValueError("Campo movimentos DataJud deve ser uma lista.")
    if not has_numero and not has_movimentos:
        raise ValueError("payload DataJud invalido: informe numeroProcesso, movimentos, _source ou hits.hits.")

    num_raw = _primeiro_texto_valido(src.get("numeroProcesso"), src.get("numero_processo"))
    cnj = validar_cnj_res65(num_raw) if num_raw else None
    movs_raw = src.get("movimentos") if isinstance(src.get("movimentos"), list) else []
    grau_val = src.get("grau")
    grau = _strip_espacos(grau_val).upper() if isinstance(grau_val, str) and _strip_espacos(grau_val) else None

    enriquecidos = []
    for idx, m in enumerate(movs_raw):
        item = classificar_movimentacao_datajud(m, grau=grau)
        enriquecidos.append((idx, _parse_data_hora_utc_ns(item["dataHora"]), item))

    def _cmp_entries(a: tuple[int, int | None, dict[str, Any]], b: tuple[int, int | None, dict[str, Any]]) -> int:
        a_valid = a[1] is not None
        b_valid = b[1] is not None
        if a_valid and b_valid and a[1] != b[1]:
            return 1 if b[1] > a[1] else -1
        if a_valid != b_valid:
            return -1 if a_valid else 1
        da = a[2]["dataHora"] or ""
        db = b[2]["dataHora"] or ""
        if da != db:
            return -1 if db < da else 1
        return a[0] - b[0]

    enriquecidos.sort(key=cmp_to_key(_cmp_entries))
    classificados = [e[2] for e in enriquecidos]

    contagem = {cat: 0 for cat in CATEGORIAS_DATAJUD}
    for item in classificados:
        contagem[item["categoria"]] += 1

    trib_cnj = cnj["tribunal"] if (cnj and cnj["valido"]) else None
    trib_raw = src.get("tribunal")
    trib_datajud = _strip_espacos(trib_raw).upper() if isinstance(trib_raw, str) and _strip_espacos(trib_raw) else None
    trib_resolvido = None
    if trib_datajud:
        trib_cat = buscar_tribunal_por_sigla(trib_datajud)
        trib_resolvido = trib_cat["sigla"] if trib_cat else trib_datajud
    tribunal = trib_cnj or trib_resolvido
    divergencia_tribunal = bool(trib_cnj and trib_resolvido and trib_cnj != trib_resolvido)

    classe_raw = src.get("classe")
    classe = classe_raw.get("nome") if isinstance(classe_raw, dict) else (classe_raw if isinstance(classe_raw, str) else None)
    alertas = [m for m in classificados if m["urgencia"] == "alta"]
    transito = any(
        m["estadoConfirmacao"] == "confirmado" and "transito_em_julgado" in m["categoriasDetectadas"]
        for m in classificados
    )
    sisbajud = any(
        m["estadoConfirmacao"] == "confirmado" and "bloqueio_sisbajud" in m["categoriasDetectadas"]
        for m in classificados
    )

    return {
        "versaoTpuReferencia": TPU_VERSAO_REFERENCIA,
        "numeroProcessoCanonico": cnj["numeroCanonico"] if (cnj and cnj["valido"]) else None,
        "cnjValido": bool(cnj and cnj["valido"]),
        "tribunal": tribunal,
        "tribunalInformadoDatajud": trib_datajud,
        "divergenciaTribunal": divergencia_tribunal,
        "classe": classe,
        "totalMovimentos": len(classificados),
        "contagemPorCategoria": contagem,
        "transitoEmJulgadoDetectado": transito,
        "bloqueioSisbajudDetectado": sisbajud,
        "totalAlertasAltaPrioridade": len(alertas),
        "ultimoMovimento": classificados[0] if classificados else None,
        "movimentos": classificados,
    }


def analisar_processo_datajud(payload: Any) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise ValueError("payload DataJud deve ser um objeto.")
    if "hits" in payload:
        hits_obj = payload.get("hits")
        if not isinstance(hits_obj, dict) or not isinstance(hits_obj.get("hits"), list):
            raise ValueError("Envelope hits.hits DataJud invalido.")
        hits_list = hits_obj["hits"]
        if len(hits_list) == 0:
            raise ValueError("Resposta DataJud sem resultados em hits.hits.")
        analises: list[dict[str, Any]] = []
        for hit in hits_list:
            if not isinstance(hit, dict) or not isinstance(hit.get("_source"), dict):
                raise ValueError("Item de hits.hits DataJud sem _source valido.")
            analises.append(_analisar_fonte_processo_datajud(hit["_source"]))
        principal = {
            **analises[0],
            "totalHitsEncontrados": len(analises),
            "multiplosHitsDetectados": len(analises) > 1,
        }
        if len(analises) > 1:
            principal["resultadosHits"] = analises
        return principal

    if "_source" in payload:
        if not isinstance(payload.get("_source"), dict):
            raise ValueError("Campo _source DataJud invalido.")
        return {
            **_analisar_fonte_processo_datajud(payload["_source"]),
            "totalHitsEncontrados": 1,
            "multiplosHitsDetectados": False,
        }

    return {
        **_analisar_fonte_processo_datajud(payload),
        "totalHitsEncontrados": 1,
        "multiplosHitsDetectados": False,
    }


def _expandir_ano(ano_str: str) -> tuple[int, bool]:
    if len(ano_str) == 4:
        return int(ano_str), False
    n = int(ano_str)
    return (1900 + n if n >= 30 else 2000 + n), True


def _normalizar_qualificadores_artigo(raw: str | None) -> str | None:
    if not raw:
        return None
    partes = [re.sub(r"\s+", " ", p).strip() for p in raw.split(",")]
    partes = [p for p in partes if p]
    return ", ".join(partes) if partes else None


def normalizar_citacoes_legais(texto: Any, *, ano_referencia: int = 2026) -> dict[str, Any]:
    if not isinstance(texto, str):
        raise ValueError("texto deve ser uma string.")
    if len(texto) > 64_000:
        raise ValueError("texto excede o limite de 64.000 caracteres.")
    if isinstance(ano_referencia, bool) or not isinstance(ano_referencia, (int, float)):
        raise ValueError("anoReferencia deve ser inteiro entre 2000 e 2100.")
    if isinstance(ano_referencia, float):
        if not math.isfinite(ano_referencia) or not ano_referencia.is_integer():
            raise ValueError("anoReferencia deve ser inteiro entre 2000 e 2100.")
        ano_ref_int = int(ano_referencia)
    else:
        ano_ref_int = ano_referencia
    if ano_ref_int < 2000 or ano_ref_int > 2100:
        raise ValueError("anoReferencia deve ser inteiro entre 2000 e 2100.")

    citacoes: list[dict[str, Any]] = []

    ato_norm_re = re.compile(
        r"\b(Decreto-Lei|Decreto\s+Lei|Medida\s+Provis[oó]ria|MP|Lei\s+Complementar|LC|Lei)\s*(?:n(?:\.\s*[º°o]|[º°o]\.?|\.)\s*)?([0-9]{1,3}(?:\.[0-9]{3})*|[0-9]+)\s*/\s*([0-9]{2}|[0-9]{4})\b",
        re.IGNORECASE,
    )
    for m in ato_norm_re.finditer(texto):
        tipo_raw = re.sub(r"\s+", " ", _fold_ascii(m.group(1)))
        if tipo_raw in ("decreto-lei", "decreto lei"):
            tipo = "decreto_lei"
            prefixo = "Decreto-Lei"
        elif "medida provisoria" in tipo_raw or tipo_raw == "mp":
            tipo = "medida_provisoria"
            prefixo = "MP"
        elif "complementar" in tipo_raw or tipo_raw == "lc":
            tipo = "lei_complementar"
            prefixo = "LC"
        else:
            tipo = "lei_federal"
            prefixo = "Lei"
        num_limpo = m.group(2).replace(".", "")
        ano, expandido = _expandir_ano(m.group(3))
        anomalias: list[str] = []
        if ano < 1824 or ano > ano_ref_int:
            anomalias.append("ano_futuro_ou_impossivel")
        if expandido:
            anomalias.append("ano_abreviado_expandido")
        citacoes.append(
            {
                "tipo": tipo,
                "trechoOriginal": m.group(0),
                "normalizada": f"{prefixo} {num_limpo}/{ano}",
                "numero": num_limpo,
                "ano": ano,
                "inicio": m.start(),
                "fim": m.end(),
                "anomalias": anomalias,
            }
        )

    art_re = re.compile(
        r"\bart(?:igo)?\.?\s*([0-9]{1,3}(?:\.[0-9]{3})|[0-9]{1,5})(?:[º°o])?(-[A-Za-z]{1,2})?"
        r"((?:\s*,\s*(?:§\s*[0-9]{1,3}[º°o]?|par[aá]grafo\s+[uú]nico|caput|(?:inciso\s+)?[IVXLCDM]{1,7}|al[ií]nea\s+[\"']?[a-z][\"']?)){0,4})"
        r"\s*,?\s+(?:do|da)\s+"
        r"(Constitui[cç][aã]o\s+Federal|CRFB|CF/(?:19)?88|CF|C[oó]digo\s+de\s+Processo\s+Civil|CPC/(?:20)?15|CPC|"
        r"C[oó]digo\s+Civil|CC/(?:20)?02|CC|CLT|C[oó]digo\s+de\s+Defesa\s+do\s+Consumidor|CDC|"
        r"C[oó]digo\s+Penal|CP|C[oó]digo\s+de\s+Processo\s+Penal|CPP|C[oó]digo\s+Tribut[aá]rio\s+Nacional|CTN)\b",
        re.IGNORECASE,
    )
    spans_artigos: list[tuple[int, int]] = []
    for m in art_re.finditer(texto):
        art_num = int(m.group(1).replace(".", ""))
        sufixo = m.group(2)[1:].upper() if m.group(2) else None
        complemento = _normalizar_qualificadores_artigo(m.group(3))
        cod_key = re.sub(r"\s+", " ", _fold_ascii(m.group(4)))
        cod_canon = ALIASES_CODIGOS.get(cod_key, m.group(4).upper())
        teto = TETOS_ARTIGOS_CODIGOS.get(cod_canon)
        anomalias = ["artigo_acima_do_teto_do_codigo"] if (teto is not None and (art_num < 1 or art_num > teto)) else []
        base_art = f"art. {art_num}-{sufixo}" if sufixo else f"art. {art_num}"
        norm_art = f"{base_art}, {complemento} {cod_canon}" if complemento else f"{base_art} {cod_canon}"
        spans_artigos.append((m.start(), m.end()))
        citacoes.append(
            {
                "tipo": "artigo_codigo",
                "trechoOriginal": m.group(0),
                "normalizada": norm_art,
                "codigo": cod_canon,
                "artigo": art_num,
                "sufixo": sufixo,
                "complementoDispositivo": complemento,
                "inicio": m.start(),
                "fim": m.end(),
                "anomalias": anomalias,
            }
        )

    art_parcial_re = re.compile(
        r"\bart(?:igo)?\.?\s*([0-9][0-9.]*)(?:[º°o])?(-[A-Za-z]{1,2})?((?:(?!\bart(?:igo)?\.?\b)[^.;\n]){0,45})\b(?:do|da)\s+"
        r"(Constitui[cç][aã]o\s+Federal|CRFB|CF/(?:19)?88|CF|C[oó]digo\s+de\s+Processo\s+Civil|CPC/(?:20)?15|CPC|"
        r"C[oó]digo\s+Civil|CC/(?:20)?02|CC|CLT|C[oó]digo\s+de\s+Defesa\s+do\s+Consumidor|CDC|"
        r"C[oó]digo\s+Penal|CP|C[oó]digo\s+de\s+Processo\s+Penal|CPP|C[oó]digo\s+Tribut[aá]rio\s+Nacional|CTN)\b",
        re.IGNORECASE,
    )
    for m in art_parcial_re.finditer(texto):
        inicio, fim = m.start(), m.end()
        if any(inicio < e and fim > s for s, e in spans_artigos):
            continue
        citacoes.append(
            {
                "tipo": "artigo_parcial",
                "trechoOriginal": m.group(0),
                "normalizada": None,
                "inicio": inicio,
                "fim": fim,
                "anomalias": ["citacao_artigo_parcial_ou_malformada"],
            }
        )

    sum_re = re.compile(r"\bS[uú]mula\s+(Vinculante\s+)?(?:n(?:\.\s*[º°o]|[º°o]\.?|\.)\s*)?([0-9]{1,4})(?:\s*(?:/\s*|\bdo\s+|\bda\s+)(STF|STJ|TST))?\b", re.IGNORECASE)
    for m in sum_re.finditer(texto):
        eh_vinc = bool(m.group(1))
        num = int(m.group(2))
        trib_decl = m.group(3).upper() if m.group(3) else None
        anomalias = []
        if eh_vinc:
            if trib_decl and trib_decl != "STF":
                trib = trib_decl
                anomalias.append("sumula_vinculante_tribunal_incompativel")
            else:
                trib = "STF"
            if num < 1 or num > TETOS_SUMULAS["SV"]:
                anomalias.append("sumula_acima_do_intervalo_conhecido")
        else:
            trib = trib_decl
            if trib and trib in TETOS_SUMULAS:
                if num < 1 or num > TETOS_SUMULAS[trib]:
                    anomalias.append("sumula_acima_do_intervalo_conhecido")
            else:
                anomalias.append("sumula_sem_tribunal_identificado")
        norm_s = f"Sumula Vinculante {num}/{trib}" if eh_vinc else (f"Sumula {num}/{trib}" if trib else f"Sumula {num}")
        citacoes.append(
            {
                "tipo": "sumula_vinculante" if eh_vinc else "sumula",
                "trechoOriginal": m.group(0),
                "normalizada": norm_s,
                "tribunal": trib,
                "numero": num,
                "inicio": m.start(),
                "fim": m.end(),
                "anomalias": anomalias,
            }
        )

    tema_re = re.compile(r"\bTema\s+(?:Repetitivo\s+|de\s+Repercuss[aã]o\s+Geral\s+)?(?:n(?:\.\s*[º°o]|[º°o]\.?|\.)\s*)?([0-9]{1,4}(?:\.[0-9]{3})?)(?:\s*(?:/\s*|\bdo\s+|\bda\s+)(STF|STJ|TST))?\b", re.IGNORECASE)
    for m in tema_re.finditer(texto):
        num = int(m.group(1).replace(".", ""))
        trib = m.group(2).upper() if m.group(2) else None
        anomalias = []
        if not trib:
            anomalias.append("tema_sem_tribunal_identificado")
        if num < 1 or num > 3000:
            anomalias.append("tema_fora_do_intervalo_conhecido")
        citacoes.append(
            {
                "tipo": "tema_jurisprudencial",
                "trechoOriginal": m.group(0),
                "normalizada": f"Tema {num}/{trib}" if trib else f"Tema {num}",
                "tribunal": trib,
                "numero": num,
                "inicio": m.start(),
                "fim": m.end(),
                "anomalias": anomalias,
            }
        )

    ato_re = re.compile(r"\b(Resolu[cç][aã]o\s+CNJ|Provimento\s+(?:CFOAB|OAB))\s*(?:n(?:\.\s*[º°o]|[º°o]\.?|\.)\s*)?([0-9]{1,4})\s*/\s*([0-9]{4})\b", re.IGNORECASE)
    for m in ato_re.finditer(texto):
        eh_cnj = "cnj" in _fold_ascii(m.group(1))
        num = int(m.group(2))
        ano = int(m.group(3))
        anomalias = ["ano_futuro_ou_impossivel"] if (ano < 1990 or ano > ano_ref_int) else []
        citacoes.append(
            {
                "tipo": "resolucao_cnj" if eh_cnj else "provimento_oab",
                "trechoOriginal": m.group(0),
                "normalizada": f"{'Resolucao CNJ' if eh_cnj else 'Provimento CFOAB'} {num}/{ano}",
                "numero": num,
                "ano": ano,
                "inicio": m.start(),
                "fim": m.end(),
                "anomalias": anomalias,
            }
        )

    cnj_re = re.compile(r"(?<![0-9])(?:[0-9]{1,7}-[0-9]{2}\.[0-9]{4}\.[0-9]\.[0-9]{2}\.[0-9]{4}|[0-9]{20})(?![0-9])", re.ASCII)
    for m in cnj_re.finditer(texto):
        res = validar_cnj_res65(m.group(0))
        anomalias = []
        if not res["valido"]:
            if "digito_verificador_invalido" in res["erros"]:
                anomalias.append("cnj_digito_verificador_invalido")
            if "tribunal_invalido" in res["erros"] or "segmento_invalido" in res["erros"]:
                anomalias.append("cnj_tribunal_invalido")
            if "ano_invalido" in res["erros"]:
                anomalias.append("cnj_ano_invalido")
            if "unidade_origem_incompativel" in res["erros"]:
                anomalias.append("cnj_unidade_origem_incompativel")
        citacoes.append(
            {
                "tipo": "processo_cnj",
                "trechoOriginal": m.group(0),
                "normalizada": res["numeroCanonico"],
                "tribunal": res["tribunal"] if res["valido"] else None,
                "valido": res["valido"],
                "inicio": m.start(),
                "fim": m.end(),
                "anomalias": anomalias,
            }
        )

    citacoes.sort(key=lambda item: (item["inicio"], item["fim"]))
    bloqueantes = [c for c in citacoes if any(a != "ano_abreviado_expandido" for a in c["anomalias"])]

    return {
        "totalCitacoes": len(citacoes),
        "totalComAnomalia": len(bloqueantes),
        "requerVerificacaoHumana": len(bloqueantes) > 0,
        "citacoes": citacoes,
    }
