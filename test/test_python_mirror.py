"""Suite Python 100% stdlib (unittest + compativel com pytest) com paridade Node/Python."""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "python"))

from open_cnj_djen_sdk_br import (  # noqa: E402
    DJEN_PUBLIC_ENDPOINT,
    ORGAOS_AUXILIARES_CNJ,
    TRIBUNAIS_BRASIL,
    DjenCircuitOpenError,
    DjenPublicClient,
    DjenReadOnlyViolationError,
    DjenRetryBudgetExceededError,
    analisar_processo_datajud,
    buscar_tribunal_por_sigla,
    calcular_digito_verificador_cnj,
    classificar_movimentacao_datajud,
    construir_url_consulta_djen_oab,
    limpar_html_linear,
    listar_tribunais_brasil,
    normalizar_citacoes_legais,
    parsear_e_deduplicar_comunicacoes_djen,
    rotear_cnj,
    validar_cnj_res65,
    validar_requisicao_somente_leitura_djen,
)

CLI = ROOT / "bin" / "cli.mjs"


def run_node_cli(args: list[str]) -> object:
    node = shutil.which("node")
    assert node is not None
    proc = subprocess.run([node, str(CLI), *args], capture_output=True, text=True, encoding="utf-8", check=True)
    return json.loads(proc.stdout)


class TestCnjMirrorAndParity(unittest.TestCase):
    def test_paridade_catalogo_91_tribunais_cnj_e_92_com_stf(self) -> None:
        py_todos = listar_tribunais_brasil()
        py_91 = listar_tribunais_brasil(apenas_supervisao_cnj=True)
        self.assertEqual(len(py_todos), 92)
        self.assertEqual(len(py_91), 91)
        self.assertEqual(py_todos, run_node_cli(["tribunais", "--json"]))
        self.assertEqual(py_91, run_node_cli(["tribunais", "--apenas-cnj", "--json"]))
        tre_df = buscar_tribunal_por_sigla("TRE-DF")
        self.assertIsNotNone(tre_df)
        self.assertEqual(tre_df["datajudAlias"], "api_publica_tre-dft")

    def test_catalogo_publico_e_imutavel_em_memoria(self) -> None:
        with self.assertRaises(TypeError):
            TRIBUNAIS_BRASIL[0]["sigla"] = "ADULTERADO"  # type: ignore[index]
        with self.assertRaises(TypeError):
            ORGAOS_AUXILIARES_CNJ[0]["sigla"] = "ADULTERADO"  # type: ignore[index]

    def test_todos_92_tribunais_e_15_auxiliares_validam_e_cjm_localiza_por_sigla(self) -> None:
        for trib in TRIBUNAIS_BRASIL:
            origem = "0000" if trib["esfera"] == "SUPERIOR" else "0001"
            dv = calcular_digito_verificador_cnj(
                sequencial="0000009", ano="2099", j=trib["j"], tr=trib["tr"], unidade_origem=origem
            )
            res = validar_cnj_res65(f"0000009-{dv}.2099.{trib['j']}.{trib['tr']}.{origem}")
            self.assertTrue(res["valido"], f"Falha em {trib['sigla']}: {res['erros']}")
            self.assertEqual(res["tribunal"], trib["sigla"])

        for aux in ORGAOS_AUXILIARES_CNJ:
            loc = buscar_tribunal_por_sigla(aux["sigla"])
            self.assertIsNotNone(loc, f"Nao localizou {aux['sigla']}")
            self.assertEqual(loc["jtr"], aux["jtr"])

    def test_rejeita_unicode_nao_ascii_e_stf_com_origem_0001(self) -> None:
        self.assertFalse(validar_cnj_res65("٠٠٠٠١٢٣-93.2099.8.26.9001")["valido"])
        self.assertFalse(validar_cnj_res65("0000011-35.٠٠٠٠.8.26.0001")["valido"])
        stf_bad = validar_cnj_res65("0000001-25.2099.1.00.0001")
        self.assertFalse(stf_bad["valido"])
        self.assertEqual(stf_bad["erros"], ["unidade_origem_incompativel"])
        for bad_seq in ("12z3", "-123", "", "١٢٣"):
            with self.assertRaises(ValueError):
                calcular_digito_verificador_cnj(sequencial=bad_seq, ano="2099", j="8", tr="26", unidade_origem="0001")

    def test_paridade_node_python_cnj_e_roteamento(self) -> None:
        casos = [
            ("1", "00", "0000", "STF"),
            ("3", "00", "0000", "STJ"),
            ("4", "06", "0001", "TRF6"),
            ("5", "02", "0001", "TRT2"),
            ("6", "07", "0001", "TRE-DF"),
            ("6", "26", "0001", "TRE-SP"),
            ("8", "07", "0001", "TJDFT"),
            ("8", "26", "0001", "TJSP"),
            ("9", "26", "0001", "TJMSP"),
        ]
        for j, tr, origem, sigla in casos:
            with self.subTest(sigla=sigla):
                dv = calcular_digito_verificador_cnj(sequencial="0000123", ano="2099", j=j, tr=tr, unidade_origem=origem)
                num = f"0000123-{dv}.2099.{j}.{tr}.{origem}"
                self.assertEqual(validar_cnj_res65(num), run_node_cli(["cnj", "--numero", num, "--json"]))
                self.assertEqual(rotear_cnj(num), run_node_cli(["cnj", "--numero", num, "--rotear", "--json"]))


class TestDjenMirrorAndConcurrency(unittest.TestCase):
    def test_guarda_somente_leitura_bloqueia_bypasses(self) -> None:
        casos = [
            {"url": DJEN_PUBLIC_ENDPOINT, "method": "POST"},
            {"url": "http://comunicaapi.pje.jus.br/api/v1/comunicacao", "method": "GET"},
            {"url": "https://example.invalid/api/v1/comunicacao", "method": "GET"},
            {"url": "https://comunicaapi.pje.jus.br/api/v1/comunicacao/ciencia", "method": "GET"},
            {"url": "https://comunicaapi.pje.jus.br/api/v1/comunicacao?registrar%5Fciencia=1", "method": "GET"},
            {"url": "https://comunicaapi.pje.jus.br/api/v1/comunicacao?numeroOab=1&debug=1", "method": "GET"},
            {"url": "https://comunicaapi.pje.jus.br/api/v1/comunicacao?numeroOab=1&numeroOab=2", "method": "GET"},
            {"url": "https://comunicaapi.pje.jus.br/api/v1/comunicacao?numeroOab=1#frag", "method": "GET"},
            {"url": DJEN_PUBLIC_ENDPOINT, "method": "GET", "headers": {"Authorization": "Bearer secret"}},
            {"url": DJEN_PUBLIC_ENDPOINT, "method": "GET", "headers": [("Cookie", "JSESSIONID=1")]},
            {"url": DJEN_PUBLIC_ENDPOINT, "method": "GET", "headers": {"X-Custom": "1"}},
        ]
        for bad_kwargs in casos:
            with self.subTest(bad=bad_kwargs):
                with self.assertRaises(DjenReadOnlyViolationError):
                    validar_requisicao_somente_leitura_djen(**bad_kwargs)

    def test_paridade_node_python_djen_deduplicacao_conflito_e_emoji(self) -> None:
        py_url = construir_url_consulta_djen_oab(
            numero_oab="000000",
            uf_oab="SP",
            data_disponibilizacao_inicio="2099-03-01",
            data_disponibilizacao_fim="2099-03-07",
            sigla_tribunal="TJSP",
        )
        node_url = run_node_cli(
            [
                "djen-url", "--oab", "000000", "--uf", "SP",
                "--inicio", "2099-03-01", "--fim", "2099-03-07", "--tribunal", "TJSP", "--json",
            ]
        )
        assert isinstance(node_url, dict)
        self.assertEqual(py_url, node_url["url"])

        prefixo = "Cabecalho padrao " * 40
        payload = {
            "items": [
                {
                    "id": "500",
                    "siglaTribunal": "TJSP",
                    "numero_processo": "0000123-93.2099.8.26.9001",
                    "data_disponibilizacao": "2099-03-05",
                    "tipoComunicacao": "Intimacao",
                    "texto": f"<p>{'📄' * 405} Prazo de 15 dias.</p>",
                },
                {
                    "id": "500",
                    "siglaTribunal": "TJSP",
                    "numero_processo": "0000123-93.2099.8.26.9001",
                    "data_disponibilizacao": "2099-03-05",
                    "tipoComunicacao": "Intimacao",
                    "texto": f"<p>{'📄' * 405} Prazo de 15 dias.</p>",
                },
                {
                    "id": "500",
                    "siglaTribunal": "TJSP",
                    "numero_processo": "0000123-93.2099.8.26.9001",
                    "data_disponibilizacao": "2099-03-05",
                    "tipoComunicacao": "Intimacao",
                    "texto": "<p>Versao divergente prazo de 5 dias.</p>",
                },
                {
                    "siglaTribunal": "TRF3",
                    "texto": f"{prefixo} prazo de 5 dias",
                },
                {
                    "siglaTribunal": "TRF3",
                    "texto": f"{prefixo} prazo de 15 dias",
                },
            ]
        }
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "djen.json"
            p.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            py_parsed = parsear_e_deduplicar_comunicacoes_djen(payload)
            node_parsed = run_node_cli(["djen-parse", "--input", str(p), "--json"])
            self.assertEqual(py_parsed, node_parsed)
            self.assertEqual(py_parsed["duplicatasRemovidas"], 1)
            self.assertEqual(py_parsed["conflitosIdDetectados"], 1)
            self.assertEqual(py_parsed["totalUnico"], 4)

    def test_circuit_breaker_python_thread_safe_half_open_e_retry_after_rfc9110(self) -> None:
        now = [1000]
        entered = threading.Event()
        release = threading.Event()

        def probe_transport(url, headers, timeout_s, max_bytes):
            entered.set()
            release.wait(timeout=5)
            return 200, {}, '{"items":[]}'

        client = DjenPublicClient(
            transport=probe_transport,
            sleep_fn=lambda _: None,
            clock_ms=lambda: now[0],
            max_retries=0,
            failure_threshold=1,
            cooldown_ms=5000,
        )
        client._record_failure(client._generation)
        now[0] += 5000

        resultados: list[object] = []

        def worker() -> None:
            try:
                resultados.append(client.consultar_por_oab(numero_oab="000000", uf_oab="SP"))
            except Exception as exc:  # noqa: BLE001
                resultados.append(exc)

        t1 = threading.Thread(target=worker)
        t1.start()
        self.assertTrue(entered.wait(timeout=3))
        t2 = threading.Thread(target=worker)
        t2.start()
        t2.join(timeout=3)
        release.set()
        t1.join(timeout=3)

        self.assertEqual(len(resultados), 2)
        self.assertTrue(any(isinstance(r, DjenCircuitOpenError) for r in resultados))
        self.assertTrue(any(isinstance(r, dict) and r["circuitState"] == "closed" for r in resultados))

        # Sonda half_open com payload {} invalido deve reabrir circuito
        bad_probe_client = DjenPublicClient(
            transport=lambda *_: (200, {}, "{}"),
            sleep_fn=lambda _: None,
            clock_ms=lambda: now[0],
            max_retries=0,
            failure_threshold=1,
            cooldown_ms=5000,
        )
        bad_probe_client._record_failure(bad_probe_client._generation)
        now[0] += 5000
        with self.assertRaises(ValueError):
            bad_probe_client.consultar_por_oab(numero_oab="000000", uf_oab="SP")
        self.assertEqual(bad_probe_client.circuit_state, "open")

        # Retry-After excedendo orcamento aborta sem truncar
        budget_client = DjenPublicClient(
            transport=lambda *_: (429, {"retry-after": "120"}, ""),
            sleep_fn=lambda _: self.fail("Nao deveria aguardar acima do orcamento"),
            clock_ms=lambda: now[0],
            max_retries=2,
            max_delay_ms=5000,
        )
        with self.assertRaises(DjenRetryBudgetExceededError):
            budget_client.consultar_por_oab(numero_oab="000000", uf_oab="SP")

    def test_stale_generation_retry_aborts_and_http_date_retry_after_python(self) -> None:
        now = [4_076_049_600_000]  # 2099-03-01T12:00:00Z
        sleeps: list[float] = []
        calls = [0]

        def date_transport(url, headers, timeout_s, max_bytes):
            calls[0] += 1
            if calls[0] == 1:
                return 429, {"retry-after": "Sun, 01 Mar 2099 12:00:03 GMT"}, ""
            return 200, {}, '{"items":[]}'

        date_client = DjenPublicClient(
            transport=date_transport,
            sleep_fn=lambda s: sleeps.append(s),
            clock_ms=lambda: now[0],
            max_retries=2,
            max_delay_ms=5000,
        )
        res = date_client.consultar_por_oab(numero_oab="000000", uf_oab="SP")
        self.assertEqual(res["tentativas"], 2)
        self.assertEqual(sleeps, [3.0])

        # Retry em geracao obsoleta aborta sem nova chamada ao transporte (M06)
        stale_calls = [0]

        def stale_sleep(_s: float) -> None:
            stale_client._record_failure(stale_client._generation)

        stale_client = DjenPublicClient(
            transport=lambda *_: (stale_calls.__setitem__(0, stale_calls[0] + 1) or 503, {}, ""),
            sleep_fn=stale_sleep,
            clock_ms=lambda: now[0],
            max_retries=2,
            failure_threshold=1,
            cooldown_ms=5000,
        )
        with self.assertRaises(DjenCircuitOpenError):
            stale_client.consultar_por_oab(numero_oab="000000", uf_oab="SP")
        self.assertEqual(stale_calls[0], 1)

    def test_constructor_rejects_invalid_numeric_params_python(self) -> None:
        for bad in ({"max_retries": -1}, {"max_response_bytes": 100}, {"failure_threshold": 0}, {"timeout_ms": True}):
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    DjenPublicClient(**bad)


class TestDatajudAndCitationsParity(unittest.TestCase):
    def test_paridade_node_python_datajud_utc_divergencia_e_anti_falso_positivo(self) -> None:
        proc_payload = {
            "_source": {
                "numeroProcesso": "0000123-93.2099.8.26.9001",
                "tribunal": "TJSP",
                "classe": {"nome": "Execucao"},
                "movimentos": [
                    {"codigo": 11382, "nome": "SISBAJUD negativo, sem bloqueio", "dataHora": "2099-03-01T12:00:00Z"},
                    {"codigo": 12264, "nome": "Intimacao eletronica prazo de 15 dias", "dataHora": "2099-03-01T10:30:00-03:00"},
                    {"codigo": 970, "nome": "Audiencia de conciliacao", "dataHora": "2099-03-06T10:00:00Z"},
                    {"codigo": 785, "nome": "Concedida a liminar", "dataHora": "2099-03-08T10:00:00Z"},
                    {"codigo": 219, "nome": "Julgado procedente o pedido", "dataHora": "2099-03-10T10:00:00Z"},
                    {
                        "codigo": 60,
                        "nome": "Expedicao de documento",
                        "complementosTabelados": [{"nome": "tipo_de_documento", "descricao": "Alvara de levantamento"}],
                        "dataHora": "2099-03-15T10:00:00Z",
                    },
                    {"codigo": 848, "nome": "Transito em julgado", "dataHora": "2099-04-01T10:00:00Z"},
                ],
            }
        }
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "datajud.json"
            p.write_text(json.dumps(proc_payload), encoding="utf-8")
            py_dj = analisar_processo_datajud(proc_payload)
            node_dj = run_node_cli(["datajud", "--input", str(p), "--json"])
            self.assertEqual(py_dj, node_dj)
            self.assertFalse(py_dj["bloqueioSisbajudDetectado"])
            self.assertTrue(py_dj["transitoEmJulgadoDetectado"])
            self.assertEqual(py_dj["contagemPorCategoria"]["alvara"], 1)

        texto = (
            "Art. 219 do CPC, art. 1.022 do CPC, art. 121-A do CP, art. 5º, II, da CF, "
            "Decreto-Lei 2.848/1940, Lei 9.514/97, Sumula 479/STJ, Sumula Vinculante 10/STJ, "
            "Tema 1.285/STJ, art. 9.999 do CPC, autos 00001239420998269001 e Lei 12.345/2099."
        )
        py_cit = normalizar_citacoes_legais(texto, ano_referencia=2026)
        node_cit = run_node_cli(["citacoes", "--texto", texto, "--ano-referencia", "2026", "--json"])
        self.assertEqual(py_cit, node_cit)
        self.assertEqual(py_cit["totalComAnomalia"], 4)

    def test_anti_falso_positivo_e_falso_negativo_python(self) -> None:
        negativos = [
            {"nome": "Conclusos para sentenca"},
            {"nome": "Pedido de tutela de urgencia"},
            {"codigo": 12264, "nome": "Intimacao sem prazo"},
            {"nome": "Nao houve transito em julgado"},
            {"codigo": 11382, "nome": "SISBAJUD negativo, sem bloqueio"},
            {"nome": "Indeferido pedido de alvara"},
            {"nome": "Remessa ao CEJUSC"},
            {"codigo": "848x", "nome": "Ato administrativo"},
        ]
        for mov in negativos:
            with self.subTest(mov=mov):
                self.assertEqual(classificar_movimentacao_datajud(mov)["categoria"], "outros")

        positivos = [
            ({"nome": "Transitado em julgado"}, "transito_em_julgado"),
            ({"nome": "Transitou em julgado"}, "transito_em_julgado"),
            ({"nome": "Intimem-se as partes em 10 dias"}, "intimacao_com_prazo"),
            ({"nome": "Expedidos alvaras"}, "alvara"),
        ]
        for mov, esperado in positivos:
            with self.subTest(mov=mov):
                self.assertEqual(classificar_movimentacao_datajud(mov)["categoria"], esperado)

    def test_helpers_e_erros_python(self) -> None:
        self.assertEqual(buscar_tribunal_por_sigla("TRF06")["sigla"], "TRF6")
        self.assertIsNone(buscar_tribunal_por_sigla("desconhecido"))
        self.assertEqual(limpar_html_linear("<b>Teste</b>&nbsp;1"), "Teste 1")
        with self.assertRaises(ValueError):
            construir_url_consulta_djen_oab(numero_oab="000000", uf_oab="ZZ")
        with self.assertRaises(ValueError):
            normalizar_citacoes_legais(123)

    def test_datajud_invalid_cnj_preserves_tribunal_and_flags_divergence_python(self) -> None:
        res_invalid = analisar_processo_datajud(
            {"numeroProcesso": "0000123-94.2099.8.26.9001", "tribunal": "TRF3", "movimentos": []}
        )
        self.assertFalse(res_invalid["cnjValido"])
        self.assertEqual(res_invalid["tribunal"], "TRF3")
        self.assertFalse(res_invalid["divergenciaTribunal"])

        res_div = analisar_processo_datajud(
            {"numeroProcesso": "0000123-93.2099.8.26.9001", "tribunal": "TJRJ", "movimentos": []}
        )
        self.assertEqual(res_div["tribunal"], "TJSP")
        self.assertEqual(res_div["tribunalInformadoDatajud"], "TJRJ")
        self.assertTrue(res_div["divergenciaTribunal"])

    def test_astra_regressions_parity_python(self) -> None:
        # A01 & M09: comparacao matematica e entidades numericas
        self.assertEqual(limpar_html_linear("Valor < 100. Prazo de 5 dias."), "Valor < 100. Prazo de 5 dias.")
        self.assertEqual(limpar_html_linear("Prazo de 5&#160;dias"), "Prazo de 5 dias")
        self.assertEqual(limpar_html_linear("Prazo de 5&#xA0;dias"), "Prazo de 5 dias")
        djen_a01 = parsear_e_deduplicar_comunicacoes_djen(
            [
                {"id": 1, "texto": "Valor < 100. Prazo de 5 dias."},
                {"id": 1, "texto": "Valor < 100. Prazo de 15 dias."},
            ]
        )
        self.assertEqual(djen_a01["totalUnico"], 2)
        self.assertEqual(djen_a01["conflitosIdDetectados"], 1)

        # A02, A03, M07, M08: fallback vazio, itens invalidos, ativo e chaves independentes de ordem
        djen_a02 = parsear_e_deduplicar_comunicacoes_djen(
            [{"numero_processo": "", "numeroprocessocommascara": "0000123-93.2099.8.26.9001", "siglaTribunal": "", "tribunal": "TJSP"}]
        )
        self.assertTrue(djen_a02["comunicacoes"][0]["cnjValido"])
        self.assertEqual(djen_a02["comunicacoes"][0]["siglaTribunal"], "TJSP")
        with self.assertRaises(ValueError):
            parsear_e_deduplicar_comunicacoes_djen({"items": [None]})

        djen_m07 = parsear_e_deduplicar_comunicacoes_djen(
            [
                {"id": "2", "siglaTribunal": "TJSP", "texto": "X", "ativo": True},
                {"id": "2", "siglaTribunal": "TJSP", "texto": "X", "ativo": False},
            ]
        )
        self.assertEqual(djen_m07["totalUnico"], 2)
        a = {"id": "2", "siglaTribunal": "TJSP", "texto": "Prazo de 5 dias."}
        b = {"id": "2", "siglaTribunal": "TJSP", "texto": "Prazo de 15 dias."}
        ab = parsear_e_deduplicar_comunicacoes_djen([a, b])
        ba = parsear_e_deduplicar_comunicacoes_djen([b, a])
        self.assertEqual(
            {c["prazoDiasSinalizado"]: c["chaveDeduplicacao"] for c in ab["comunicacoes"]},
            {c["prazoDiasSinalizado"]: c["chaveDeduplicacao"] for c in ba["comunicacoes"]},
        )

        # A04: HTTP-date com configuracao padrao (wall clock separado do monotônico)
        sleeps_past: list[float] = []
        calls_past = [0]

        def past_date_transport(url, headers, timeout_s, max_bytes):
            calls_past[0] += 1
            if calls_past[0] == 1:
                return 429, {"Retry-After": "Thu, 01 Dec 1994 16:00:00 GMT"}, ""
            return 200, {}, '\ufeff{"items":[]}'

        default_clock_client = DjenPublicClient(
            transport=past_date_transport,
            sleep_fn=lambda s: sleeps_past.append(s),
            max_retries=1,
            max_delay_ms=5000,
        )
        res_past = default_clock_client.consultar_por_oab(numero_oab="000000", uf_oab="SP")
        self.assertEqual(res_past["tentativas"], 2)
        self.assertEqual(sleeps_past, [0.0])

        # M01, M02, M03, M06: rate limit compartilhado, case-insensitive Retry-After, sleep error e rejeicao NaN
        now_rl = [10_000]
        rl_calls = [0]

        def rl_transport(url, headers, timeout_s, max_bytes):
            rl_calls[0] += 1
            return 429, {"Retry-After": "120"}, ""

        rl_client = DjenPublicClient(
            transport=rl_transport,
            sleep_fn=lambda _: self.fail("Nao deveria dormir"),
            clock_ms=lambda: now_rl[0],
            max_retries=1,
            max_delay_ms=5000,
        )
        with self.assertRaises(DjenRetryBudgetExceededError):
            rl_client.consultar_por_oab(numero_oab="000000", uf_oab="SP")
        with self.assertRaises(DjenRetryBudgetExceededError):
            rl_client.consultar_por_oab(numero_oab="000000", uf_oab="SP")
        self.assertEqual(rl_calls[0], 1)

        ci_sleeps: list[float] = []
        ci_calls = [0]

        def ci_transport(url, headers, timeout_s, max_bytes):
            ci_calls[0] += 1
            if ci_calls[0] == 1:
                return 429, {"Retry-After": "2"}, ""
            return 200, {}, '{"items":[]}'

        DjenPublicClient(transport=ci_transport, sleep_fn=lambda s: ci_sleeps.append(s), max_retries=1).consultar_por_oab(
            numero_oab="000000", uf_oab="SP"
        )
        self.assertEqual(ci_sleeps, [2.0])

        sleep_err_calls = [0]

        def failing_sleep(_s: float) -> None:
            sleep_err_calls[0] += 1
            raise KeyboardInterrupt("interrompido")

        with self.assertRaises(KeyboardInterrupt):
            DjenPublicClient(
                transport=lambda *_: (429, {"Retry-After": "1"}, ""),
                sleep_fn=failing_sleep,
                max_retries=3,
            ).consultar_por_oab(numero_oab="000000", uf_oab="SP")
        self.assertEqual(sleep_err_calls[0], 1)

        with self.assertRaises(ValueError):
            DjenPublicClient(transport=lambda *_: (200, {}, '{"items":[NaN]}'), max_retries=0).consultar_por_oab(
                numero_oab="000000", uf_oab="SP"
            )

        # A05..A09, M10..M17, B01..B03, B09
        self.assertFalse(analisar_processo_datajud({"movimentos": [{"codigo": 11382, "nome": "Bloqueio, Penhora ou Arresto"}]})["bloqueioSisbajudDetectado"])
        self.assertEqual(classificar_movimentacao_datajud({"codigo": 12264, "nome": "Eletrônica"})["categoria"], "outros")
        self.assertEqual(classificar_movimentacao_datajud({"codigo": 15547, "nome": "Erro/Falha na Intimação"})["estadoConfirmacao"], "negado_ou_cancelado")
        for texto_neg in (
            "Não transitou em julgado",
            "Após o trânsito em julgado, arquive-se.",
            "SISBAJUD: bloqueio não realizado",
            "Alvará indeferido",
            "Sentença anulada",
            "Audiência de conciliação cancelada",
            "Prazo de 5 dias cancelado",
        ):
            self.assertEqual(classificar_movimentacao_datajud({"nome": texto_neg})["categoria"], "outros")

        a08 = analisar_processo_datajud({"movimentos": [{"nome": "Expedido alvará. Intime-se no prazo de 5 dias."}]})
        self.assertEqual(a08["movimentos"][0]["urgencia"], "alta")
        self.assertEqual(a08["totalAlertasAltaPrioridade"], 1)

        a09 = analisar_processo_datajud(
            {"hits": {"hits": [{"_source": {"numeroProcesso": "0000123-93.2099.8.26.9001", "movimentos": [{"codigo": 848.0}]}}]}}
        )
        self.assertTrue(a09["transitoEmJulgadoDetectado"])
        with self.assertRaises(ValueError):
            analisar_processo_datajud({"name": "pkg", "version": "1.0.0"})

        with self.assertRaises(ValueError):
            calcular_digito_verificador_cnj(sequencial=1, ano=2099, j=4, tr="07", unidade_origem="0001")
        self.assertEqual(
            validar_requisicao_somente_leitura_djen(url="https://COMUNICAAPI.PJE.JUS.BR:443/api/v1/comunicacao?numeroOab=1&ufOab=SP"),
            "https://comunicaapi.pje.jus.br/api/v1/comunicacao?numeroOab=1&ufOab=SP",
        )
        self.assertFalse(validar_cnj_res65("\ufeff0000123-93.2099.8.26.9001")["valido"])
        self.assertFalse(validar_cnj_res65("\u00850000123-93.2099.8.26.9001")["valido"])
        self.assertEqual(classificar_movimentacao_datajud({"nome": "Prazo de 10\u00a0dias"})["prazoDiasDetectado"], 10)
        self.assertEqual(
            classificar_movimentacao_datajud(
                {"nome": "Ato", "complementosTabelados": [{"nome": "prazo", "descricao": None, "valor": "de 5 dias"}]}
            )["prazoDiasDetectado"],
            5,
        )
        m14 = analisar_processo_datajud(
            {
                "movimentos": [
                    {"nome": "Antigo", "dataHora": "2099-03-05T12:00:00.123Z"},
                    {"nome": "Mais recente", "dataHora": "2099-03-05T12:00:00.123999Z"},
                    {"nome": "Ano 1", "dataHora": "0001-01-01T00:00:00+03:00"},
                ]
            }
        )
        self.assertEqual([m["nome"] for m in m14["movimentos"]], ["Mais recente", "Antigo", "Ano 1"])
        self.assertFalse(
            analisar_processo_datajud({"numeroProcesso": "0000123-93.2099.8.26.9001", "tribunal": "TJ-SP", "movimentos": []})[
                "divergenciaTribunal"
            ]
        )

        # Paridade exata Node vs Python nos casos criticos M15, M16, B09
        texto_paridade = "📄 Art. 219 do CPC, art. 1 do CPC e artigo 2 do CPC, Lei n.º 9.514/97, Súmula 10 / STJ e Tema 123 / STF."
        py_par = normalizar_citacoes_legais(texto_paridade, ano_referencia=2026)
        node_par = run_node_cli(["citacoes", "--texto", texto_paridade, "--ano-referencia", "2026", "--json"])
        self.assertEqual(py_par, node_par)
        self.assertEqual(py_par["totalComAnomalia"], 0)

    def test_default_transport_read1_and_eof_deadline_m04(self) -> None:
        from unittest import mock
        from open_cnj_djen_sdk_br import djen as djen_mod

        class SlowEofResp:
            status = 200
            headers = {}
            fp = None

            def __init__(self) -> None:
                self.read1_calls = 0

            def __enter__(self) -> "SlowEofResp":
                return self

            def __exit__(self, *args: object) -> None:
                return None

            def read1(self, _n: int) -> bytes:
                self.read1_calls += 1
                return b""

        class FakeOpener:
            def __init__(self, resp: SlowEofResp) -> None:
                self._resp = resp

            def open(self, _req: object, timeout: float = 0) -> SlowEofResp:
                return self._resp

        resp = SlowEofResp()
        ticks = iter([10.0, 10.01, 10.20])
        with (
            mock.patch.object(djen_mod.urllib.request, "build_opener", return_value=FakeOpener(resp)),
            mock.patch.object(djen_mod.time, "monotonic", side_effect=lambda: next(ticks)),
        ):
            with self.assertRaises(TimeoutError):
                djen_mod._default_transport(DJEN_PUBLIC_ENDPOINT, {"Accept": "application/json"}, 0.05, 1024)
        self.assertEqual(resp.read1_calls, 1)


if __name__ == "__main__":
    unittest.main()
