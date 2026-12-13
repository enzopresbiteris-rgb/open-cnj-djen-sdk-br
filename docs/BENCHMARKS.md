# Benchmarks locais | open-cnj-djen-sdk-br v1.0.0

Medições executadas localmente com `npm run bench -- --json` sobre a versão `1.0.0` do pacote `open-cnj-djen-sdk-br`, mantido por Enzo Bakker de Presbiteris (OAB/SP 511.579). O benchmark avalia o custo real de validação e roteamento CNJ em `BigInt` sobre todo o catálogo de 92 tribunais, construção de URLs DJEN com guarda somente leitura, deduplicação integral em lote de intimações HTML, classificação DataJud com negação contextual e auditoria anti-alucinação de citações legais.

## Ambiente e metodologia

O script [scripts/bench.mjs](../scripts/bench.mjs) roda inteiramente em memória, sem rede e sem dependências de produção. Cada rotina executa 25 chamadas de aquecimento antes da coleta de 1.000 medições com `performance.now()`. As entradas são 100% sintéticas: vetor cíclico cobrindo todos os 92 tribunais no ano 2099 válidos pelo módulo 97-10, lote de 20 intimações DJEN com 5 duplicatas exatas e marcação HTML, processo DataJud com 7 movimentações verificadas pela TPU (incluindo SISBAJUD, intimação eletrônica, sentença, expedição de alvará por complemento e trânsito em julgado) e parágrafo jurídico com 14 citações mistas (incluindo `art. 1.022 do CPC`, `art. 121-A do CP`, `art. 5o, II, da CF` e `Decreto-Lei 2.848/1940`) e uma anomalia proposital (`art. 9.999 do CPC`).

- **Runtime:** Node.js `v24` LTS (`x64`), zero dependências de produção.
- **Ambiente de referência:** estação de trabalho local x86_64 dedicada, executando o benchmark integralmente em memória e sem chamadas externas de rede.

## Resultados medidos

A tabela abaixo registra os valores coletados em 12 de dezembro de 2026 com 1.000 iterações por operação.

| Operação | Iterações | Ops/s | Média (ms) | p50 (ms) | p95 (ms) | p99 (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `validar_cnj_res65` | 1.000 | 303.453 | 0,0031 | 0,0020 | 0,0036 | 0,0088 |
| `rotear_cnj_92_tribunais` | 1.000 | 382.760 | 0,0025 | 0,0021 | 0,0036 | 0,0058 |
| `construir_url_djen_somente_leitura` | 1.000 | 59.262 | 0,0167 | 0,0138 | 0,0261 | 0,0496 |
| `parsear_deduplicar_djen_20_itens` | 1.000 | 7.634 | 0,1308 | 0,1219 | 0,2346 | 0,3188 |
| `analisar_processo_datajud_7_movs` | 1.000 | 22.158 | 0,0449 | 0,0377 | 0,0699 | 0,1837 |
| `normalizar_citacoes_anti_alucinacao` | 1.000 | 48.700 | 0,0203 | 0,0162 | 0,0300 | 0,0546 |

O roteamento completo percorrendo todos os 92 tribunais do catálogo opera acima de 382 mil chamadas por segundo (mediana de 0,0021 ms), e a deduplicação integral de um lote de 20 intimações DJEN com limpeza linear de HTML e SHA-256 sem truncamento responde em 0,12 ms na mediana.

## Reprodução local

Para repetir as medições a partir de uma cópia local do repositório, rode os comandos abaixo. No PowerShell do Windows, use `npm.cmd` e `py -3`.

```sh
npm run bench
npm run bench -- --json
npm run bench -- --iterations 50 --json
python -m unittest discover -s test -p "test_*.py" -v
python examples/paridade_python.py
```

O pipeline `.github/workflows/ci.yml` executa `--iterations 50 --json` em Ubuntu e Windows (Node.js 22 e 24) e roda a suíte Python via `unittest` da biblioteca padrão (sem pacotes externos do PyPI) em Python 3.12 e 3.13.

## Limites de interpretação

Estes números medem apenas o custo de CPU e memória do SDK em dados locais. Em consultas ao vivo à API pública do DJEN (`comunicaapi.pje.jus.br`), o tempo total é dominado pela latência de rede, pelas janelas de backoff progressivo e pelos limites de taxa do servidor remoto.
