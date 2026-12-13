#!/usr/bin/env python3
"""Exemplo em Python (stdlib) validando paridade exata contra a CLI Node.js."""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "python"))

from open_cnj_djen_sdk_br import (  # noqa: E402
    analisar_processo_datajud,
    construir_url_consulta_djen_oab,
    listar_tribunais_brasil,
    normalizar_citacoes_legais,
    rotear_cnj,
)


def main() -> int:
    cnj_sintetico = "0000123-93.2099.8.26.9001"
    rota_py = rotear_cnj(cnj_sintetico)
    url_py = construir_url_consulta_djen_oab(
        numero_oab="000000",
        uf_oab="SP",
        data_disponibilizacao_inicio="2099-03-01",
        data_disponibilizacao_fim="2099-03-07",
        sigla_tribunal="TJSP",
    )
    citacoes_py = normalizar_citacoes_legais(
        "Art. 219 do CPC, art. 1.022 do CPC, Decreto-Lei 2.848/1940, Sumula 479/STJ e art. 9.999 do CPC.",
        ano_referencia=2026,
    )
    datajud_py = analisar_processo_datajud(
        {
            "numeroProcesso": cnj_sintetico,
            "movimentos": [
                {"codigo": 11382, "nome": "Bloqueio SISBAJUD", "dataHora": "2099-03-02T14:00:00Z"},
                {"codigo": 219, "nome": "Julgado procedente o pedido", "dataHora": "2099-03-10T16:15:00Z"},
            ],
        }
    )

    paridade_node = None
    node_bin = shutil.which("node")
    if node_bin:
        proc = subprocess.run(
            [node_bin, str(ROOT / "bin" / "cli.mjs"), "cnj", "--numero", cnj_sintetico, "--rotear", "--json"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=True,
        )
        rota_node = json.loads(proc.stdout)
        if rota_node != rota_py:
            raise RuntimeError("Divergencia entre Node.js e Python no roteamento CNJ.")
        paridade_node = True

    print(
        json.dumps(
            {
                "paridade_node_cnj": paridade_node,
                "total_tribunais_cnj": len(listar_tribunais_brasil(apenas_supervisao_cnj=True)),
                "total_tribunais_com_stf": len(listar_tribunais_brasil()),
                "tribunal_roteado": rota_py["rota"]["sigla"],
                "djen_url": url_py,
                "citacoes_com_anomalia": citacoes_py["totalComAnomalia"],
                "sisbajud_detectado": datajud_py["bloqueioSisbajudDetectado"],
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
