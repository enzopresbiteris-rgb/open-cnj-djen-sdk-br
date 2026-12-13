"""Parser, validador e roteador CNJ Resolucao 65/2008 cobrindo todos os 91 tribunais CNJ e STF."""

from __future__ import annotations

import math
import re
from types import MappingProxyType
from typing import Any, Mapping

MAX_SAFE_JS_INTEGER = 9_007_199_254_740_991
_TRIM_SPACES_RE = re.compile(
    r"^[\t\n\v\f\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+|[\t\n\v\f\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+$"
)
_SPACE_OR_HYPHEN_RE = re.compile(r"[\t\n\v\f\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000-]+")


def _strip_espacos(texto: str) -> str:
    return _TRIM_SPACES_RE.sub("", texto)

UFS_ORDENADAS_CNJ = (
    ("01", "AC", "Acre"),
    ("02", "AL", "Alagoas"),
    ("03", "AP", "Amapa"),
    ("04", "AM", "Amazonas"),
    ("05", "BA", "Bahia"),
    ("06", "CE", "Ceara"),
    ("07", "DF", "Distrito Federal e Territorios"),
    ("08", "ES", "Espirito Santo"),
    ("09", "GO", "Goias"),
    ("10", "MA", "Maranhao"),
    ("11", "MT", "Mato Grosso"),
    ("12", "MS", "Mato Grosso do Sul"),
    ("13", "MG", "Minas Gerais"),
    ("14", "PA", "Para"),
    ("15", "PB", "Paraiba"),
    ("16", "PR", "Parana"),
    ("17", "PE", "Pernambuco"),
    ("18", "PI", "Piaui"),
    ("19", "RJ", "Rio de Janeiro"),
    ("20", "RN", "Rio Grande do Norte"),
    ("21", "RS", "Rio Grande do Sul"),
    ("22", "RO", "Rondonia"),
    ("23", "RR", "Roraima"),
    ("24", "SC", "Santa Catarina"),
    ("25", "SE", "Sergipe"),
    ("26", "SP", "Sao Paulo"),
    ("27", "TO", "Tocantins"),
)


def _normalizar_chave_sigla(texto: str) -> str:
    return _SPACE_OR_HYPHEN_RE.sub("", _strip_espacos(texto).upper().replace("ª", "A").replace("º", "O"))


SEGMENTOS_CNJ: Mapping[int, str] = MappingProxyType(
    {
        1: "Supremo Tribunal Federal",
        2: "Conselho Nacional de Justica",
        3: "Superior Tribunal de Justica",
        4: "Justica Federal",
        5: "Justica do Trabalho",
        6: "Justica Eleitoral",
        7: "Justica Militar da Uniao",
        8: "Justica dos Estados e do Distrito Federal e Territorios",
        9: "Justica Militar Estadual",
    }
)


def _montar_tribunais() -> tuple[Mapping[str, Any], ...]:
    lista: list[dict[str, Any]] = [
        {
            "jtr": "1.00", "j": "1", "tr": "00", "sigla": "STF", "nome": "Supremo Tribunal Federal",
            "esfera": "SUPERIOR", "segmento": SEGMENTOS_CNJ[1], "uf": "DF",
            "tipo": "tribunal", "supervisaoCnj": False, "datajudAlias": None, "djenSigla": "STF",
        },
        {
            "jtr": "3.00", "j": "3", "tr": "00", "sigla": "STJ", "nome": "Superior Tribunal de Justica",
            "esfera": "SUPERIOR", "segmento": SEGMENTOS_CNJ[3], "uf": "DF",
            "tipo": "tribunal", "supervisaoCnj": True, "datajudAlias": "api_publica_stj", "djenSigla": "STJ",
        },
        {
            "jtr": "5.00", "j": "5", "tr": "00", "sigla": "TST", "nome": "Tribunal Superior do Trabalho",
            "esfera": "SUPERIOR", "segmento": SEGMENTOS_CNJ[5], "uf": "DF",
            "tipo": "tribunal", "supervisaoCnj": True, "datajudAlias": "api_publica_tst", "djenSigla": "TST",
        },
        {
            "jtr": "6.00", "j": "6", "tr": "00", "sigla": "TSE", "nome": "Tribunal Superior Eleitoral",
            "esfera": "SUPERIOR", "segmento": SEGMENTOS_CNJ[6], "uf": "DF",
            "tipo": "tribunal", "supervisaoCnj": True, "datajudAlias": "api_publica_tse", "djenSigla": "TSE",
        },
        {
            "jtr": "7.00", "j": "7", "tr": "00", "sigla": "STM", "nome": "Superior Tribunal Militar",
            "esfera": "SUPERIOR", "segmento": SEGMENTOS_CNJ[7], "uf": "DF",
            "tipo": "tribunal", "supervisaoCnj": True, "datajudAlias": "api_publica_stm", "djenSigla": "STM",
        },
    ]
    for i in range(1, 7):
        tr = f"{i:02d}"
        lista.append(
            {
                "jtr": f"4.{tr}", "j": "4", "tr": tr, "sigla": f"TRF{i}",
                "nome": f"Tribunal Regional Federal da {i}a Regiao",
                "esfera": "FEDERAL", "segmento": SEGMENTOS_CNJ[4], "uf": None,
                "tipo": "tribunal", "supervisaoCnj": True,
                "datajudAlias": f"api_publica_trf{i}", "djenSigla": f"TRF{i}",
            }
        )
    for tr, uf, nome_est in UFS_ORDENADAS_CNJ:
        sigla = "TJDFT" if uf == "DF" else f"TJ{uf}"
        alias = "api_publica_tjdft" if uf == "DF" else f"api_publica_tj{uf.lower()}"
        lista.append(
            {
                "jtr": f"8.{tr}", "j": "8", "tr": tr, "sigla": sigla,
                "nome": f"Tribunal de Justica de {nome_est}",
                "esfera": "ESTADUAL", "segmento": SEGMENTOS_CNJ[8], "uf": uf,
                "tipo": "tribunal", "supervisaoCnj": True, "datajudAlias": alias, "djenSigla": sigla,
            }
        )
    for i in range(1, 25):
        tr = f"{i:02d}"
        lista.append(
            {
                "jtr": f"5.{tr}", "j": "5", "tr": tr, "sigla": f"TRT{i}",
                "nome": f"Tribunal Regional do Trabalho da {i}a Regiao",
                "esfera": "TRABALHISTA", "segmento": SEGMENTOS_CNJ[5], "uf": None,
                "tipo": "tribunal", "supervisaoCnj": True,
                "datajudAlias": f"api_publica_trt{i}", "djenSigla": f"TRT{i}",
            }
        )
    for tr, uf, nome_est in UFS_ORDENADAS_CNJ:
        sigla = f"TRE-{uf}"
        alias = "api_publica_tre-dft" if uf == "DF" else f"api_publica_tre-{uf.lower()}"
        lista.append(
            {
                "jtr": f"6.{tr}", "j": "6", "tr": tr, "sigla": sigla,
                "nome": f"Tribunal Regional Eleitoral de {nome_est}",
                "esfera": "ELEITORAL", "segmento": SEGMENTOS_CNJ[6], "uf": uf,
                "tipo": "tribunal", "supervisaoCnj": True,
                "datajudAlias": alias, "djenSigla": sigla,
            }
        )
    for tr, uf, nome_est in (("13", "MG", "Minas Gerais"), ("21", "RS", "Rio Grande do Sul"), ("26", "SP", "Sao Paulo")):
        sigla = f"TJM{uf}"
        lista.append(
            {
                "jtr": f"9.{tr}", "j": "9", "tr": tr, "sigla": sigla,
                "nome": f"Tribunal de Justica Militar de {nome_est}",
                "esfera": "MILITAR_ESTADUAL", "segmento": SEGMENTOS_CNJ[9], "uf": uf,
                "tipo": "tribunal", "supervisaoCnj": True,
                "datajudAlias": f"api_publica_tjm{uf.lower()}", "djenSigla": sigla,
            }
        )
    return tuple(MappingProxyType(item) for item in lista)


def _montar_auxiliares() -> tuple[Mapping[str, Any], ...]:
    aux: list[dict[str, Any]] = [
        {
            "jtr": "2.00", "j": "2", "tr": "00", "sigla": "CNJ", "nome": "Conselho Nacional de Justica",
            "esfera": "CONSELHO", "segmento": SEGMENTOS_CNJ[2], "uf": "DF",
            "tipo": "conselho", "supervisaoCnj": False, "datajudAlias": None, "djenSigla": "CNJ",
        },
        {
            "jtr": "4.90", "j": "4", "tr": "90", "sigla": "CJF", "nome": "Conselho da Justica Federal",
            "esfera": "CONSELHO", "segmento": SEGMENTOS_CNJ[4], "uf": "DF",
            "tipo": "conselho", "supervisaoCnj": False, "datajudAlias": None, "djenSigla": "CJF",
        },
        {
            "jtr": "5.90", "j": "5", "tr": "90", "sigla": "CSJT", "nome": "Conselho Superior da Justica do Trabalho",
            "esfera": "CONSELHO", "segmento": SEGMENTOS_CNJ[5], "uf": "DF",
            "tipo": "conselho", "supervisaoCnj": False, "datajudAlias": None, "djenSigla": "CSJT",
        },
    ]
    for i in range(1, 13):
        tr = f"{i:02d}"
        aux.append(
            {
                "jtr": f"7.{tr}", "j": "7", "tr": tr, "sigla": f"{i}a CJM",
                "nome": f"{i}a Circunscricao Judiciaria Militar",
                "esfera": "MILITAR_UNIAO", "segmento": SEGMENTOS_CNJ[7], "uf": None,
                "tipo": "circunscricao_militar", "supervisaoCnj": True,
                "datajudAlias": "api_publica_stm", "djenSigla": "STM",
            }
        )
    return tuple(MappingProxyType(item) for item in aux)


TRIBUNAIS_BRASIL = _montar_tribunais()
ORGAOS_AUXILIARES_CNJ = _montar_auxiliares()

_POR_JTR: Mapping[str, Mapping[str, Any]] = MappingProxyType(
    {t["jtr"]: t for t in (*TRIBUNAIS_BRASIL, *ORGAOS_AUXILIARES_CNJ)}
)
_por_sigla_tmp: dict[str, Mapping[str, Any]] = {}
for _item in (*TRIBUNAIS_BRASIL, *ORGAOS_AUXILIARES_CNJ):
    _por_sigla_tmp[_normalizar_chave_sigla(_item["sigla"])] = _item
_por_sigla_tmp["TJDF"] = _POR_JTR["8.07"]
_por_sigla_tmp["TREDFT"] = _POR_JTR["6.07"]
_POR_SIGLA: Mapping[str, Mapping[str, Any]] = MappingProxyType(_por_sigla_tmp)

MASCARADO_RE = re.compile(r"^([0-9]{1,7})-([0-9]{2})\.([0-9]{4})\.([0-9])\.([0-9]{2})\.([0-9]{4})$", re.ASCII)
COMPACTO_RE = re.compile(r"^([0-9]{7})([0-9]{2})([0-9]{4})([0-9])([0-9]{2})([0-9]{4})$", re.ASCII)
ASCII_DIGITS_RE = re.compile(r"^[0-9]+$", re.ASCII)


def _normalizar_campo_numerico_ascii(valor: Any, *, min_len: int, max_len: int, pad_to: int) -> str:
    if isinstance(valor, bool) or valor is None:
        raise ValueError("Campos CNJ invalidos para calculo do digito verificador.")
    if isinstance(valor, int):
        if valor < 0 or valor > MAX_SAFE_JS_INTEGER:
            raise ValueError("Campos CNJ invalidos para calculo do digito verificador.")
        bruto = str(valor)
    elif isinstance(valor, float):
        if not math.isfinite(valor) or not valor.is_integer() or valor < 0 or int(valor) > MAX_SAFE_JS_INTEGER:
            raise ValueError("Campos CNJ invalidos para calculo do digito verificador.")
        bruto = str(int(valor))
    elif isinstance(valor, str):
        bruto = _strip_espacos(valor)
    else:
        raise ValueError("Campos CNJ invalidos para calculo do digito verificador.")
    if len(bruto) < min_len or len(bruto) > max_len or not ASCII_DIGITS_RE.match(bruto):
        raise ValueError("Campos CNJ invalidos para calculo do digito verificador.")
    return bruto.zfill(pad_to)


def listar_tribunais_brasil(*, apenas_supervisao_cnj: bool = False, esfera: str | None = None) -> list[dict[str, Any]]:
    out = []
    for t in TRIBUNAIS_BRASIL:
        if apenas_supervisao_cnj and not t["supervisaoCnj"]:
            continue
        if esfera and t["esfera"] != esfera:
            continue
        out.append(dict(t))
    return out


def buscar_tribunal_por_sigla(sigla: Any) -> dict[str, Any] | None:
    if not isinstance(sigla, str):
        return None
    norm = _normalizar_chave_sigla(sigla)
    if not norm:
        return None
    direto = _POR_SIGLA.get(norm)
    if direto:
        return dict(direto)
    trf = re.match(r"^TRF0?([1-6])$", norm, re.ASCII)
    if trf:
        item = _POR_JTR.get(f"4.{int(trf.group(1)):02d}")
        return dict(item) if item else None
    trt = re.match(r"^TRT0?([1-9]|1[0-9]|2[0-4])$", norm, re.ASCII)
    if trt:
        item = _POR_JTR.get(f"5.{int(trt.group(1)):02d}")
        return dict(item) if item else None
    cjm = re.match(r"^0?([1-9]|1[0-2])A?CJM$", norm, re.ASCII)
    if cjm:
        item = _POR_JTR.get(f"7.{int(cjm.group(1)):02d}")
        return dict(item) if item else None
    return None


def calcular_digito_verificador_cnj(
    *,
    sequencial: Any,
    ano: Any,
    j: Any,
    tr: Any,
    unidade_origem: Any,
    permitir_orgao_nao_catalogado: bool = False,
) -> str:
    if not isinstance(permitir_orgao_nao_catalogado, bool):
        raise ValueError("permitirOrgaoNaoCatalogado deve ser booleano.")
    seq = _normalizar_campo_numerico_ascii(sequencial, min_len=1, max_len=7, pad_to=7)
    ano_s = _normalizar_campo_numerico_ascii(ano, min_len=4, max_len=4, pad_to=4)
    j_s = _normalizar_campo_numerico_ascii(j, min_len=1, max_len=1, pad_to=1)
    tr_s = _normalizar_campo_numerico_ascii(tr, min_len=1, max_len=2, pad_to=2)
    orig_s = _normalizar_campo_numerico_ascii(unidade_origem, min_len=1, max_len=4, pad_to=4)

    if ano_s == "0000" or j_s == "0":
        raise ValueError("Campos CNJ invalidos para calculo do digito verificador.")
    orgao = _POR_JTR.get(f"{j_s}.{tr_s}")
    if not orgao and not permitir_orgao_nao_catalogado:
        raise ValueError("Tribunal ou orgao CNJ nao catalogado para a combinacao J.TR informada.")
    if orgao and orgao["esfera"] in ("SUPERIOR", "CONSELHO") and orig_s != "0000":
        raise ValueError("Tribunais superiores e conselhos exigem unidadeOrigem 0000 conforme Res. CNJ 65/2008.")

    base = f"{seq}{ano_s}{j_s}{tr_s}{orig_s}"
    dv = 98 - (int(f"{base}00") % 97)
    return f"{dv:02d}"


def validar_cnj_res65(numero: Any) -> dict[str, Any]:
    if not isinstance(numero, str) or len(numero) > 64:
        return {"valido": False, "numeroCanonico": None, "tribunal": None, "erros": ["formato_invalido"]}
    texto = _strip_espacos(numero)
    m = MASCARADO_RE.match(texto) or COMPACTO_RE.match(texto)
    if not m:
        return {"valido": False, "numeroCanonico": None, "tribunal": None, "erros": ["formato_invalido"]}

    seq_orig, dv, ano, j, tr, origem = m.groups()
    sequencial = seq_orig.zfill(7)
    segmento = SEGMENTOS_CNJ.get(int(j))
    jtr = f"{j}.{tr}"
    orgao = _POR_JTR.get(jtr)

    base = f"{sequencial}{ano}{j}{tr}{origem}"
    dv_esp = f"{98 - (int(f'{base}00') % 97):02d}"
    resto = int(f"{base}{dv}") % 97

    erros: list[str] = []
    if not segmento:
        erros.append("segmento_invalido")
    elif not orgao:
        erros.append("tribunal_invalido")
    if ano == "0000":
        erros.append("ano_invalido")
    if orgao and orgao["esfera"] in ("SUPERIOR", "CONSELHO") and origem != "0000":
        erros.append("unidade_origem_incompativel")
    if dv != dv_esp:
        erros.append("digito_verificador_invalido")

    tipo_origem = "unidade_judiciaria_primeiro_grau"
    if origem == "0000":
        tipo_origem = "competencia_originaria_do_tribunal"
    elif origem == "9999":
        tipo_origem = "recurso_competencia_delegada_ou_residual"
    elif origem.startswith("9"):
        tipo_origem = "turma_recursal"

    return {
        "valido": len(erros) == 0,
        "numeroCanonico": f"{sequencial}-{dv}.{ano}.{j}.{tr}.{origem}",
        "numeroCompacto": f"{sequencial}{dv}{ano}{j}{tr}{origem}",
        "campos": {
            "sequencial": sequencial,
            "digitoVerificador": dv,
            "ano": ano,
            "j": j,
            "tr": tr,
            "jtr": jtr,
            "unidadeOrigem": origem,
        },
        "segmento": segmento,
        "tribunal": orgao["sigla"] if orgao else None,
        "orgao": dict(orgao) if orgao else None,
        "tipoUnidadeOrigem": tipo_origem,
        "verificacao": {"algoritmo": "ISO 7064 MOD 97-10", "digitoEsperado": dv_esp, "resto": resto},
        "erros": erros,
    }


def rotear_cnj(numero: Any) -> dict[str, Any]:
    val = validar_cnj_res65(numero)
    if not val["valido"] or not val["orgao"]:
        return {
            "roteavel": False,
            "valido": val["valido"],
            "numeroCanonico": val["numeroCanonico"],
            "erros": val["erros"],
            "rota": None,
        }
    orgao = val["orgao"]
    alias = orgao["datajudAlias"]
    return {
        "roteavel": True,
        "valido": True,
        "numeroCanonico": val["numeroCanonico"],
        "erros": [],
        "rota": {
            "sigla": orgao["sigla"],
            "nome": orgao["nome"],
            "esfera": orgao["esfera"],
            "uf": orgao["uf"],
            "jtr": orgao["jtr"],
            "djenSigla": orgao["djenSigla"],
            "djenUrlPublica": "https://comunicaapi.pje.jus.br/api/v1/comunicacao",
            "datajudAlias": alias,
            "datajudEndpoint": f"https://api-publica.datajud.cnj.jus.br/{alias}/_search" if alias else None,
            "somenteLeitura": True,
        },
    }
