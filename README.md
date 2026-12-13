# open-cnj-djen-sdk-br

[Read in English](README.en.md)

SDK determinístico de código aberto em Node.js ESM puro (zero dependências de runtime) com espelho em Python (biblioteca padrão), mantido por Enzo Bakker de Presbiteris (OAB/SP 511.579). O pacote reúne três componentes essenciais para LegalOps no Brasil: validação e roteamento CNJ pela Resolução CNJ 65/2008 cobrindo todos os 91 tribunais sob supervisão do CNJ e o STF (92 tribunais), cliente público somente leitura do DJEN com backoff progressivo (2^n) e circuit breaker, e classificador de movimentações DataJud com normalizador anti-alucinação de citações legais.

```text
[CLI / API Node ESM / Espelho Python]
       |
       +--> CNJ Res. 65/2008 (91 tribunais CNJ + STF, BigInt MOD 97-10, roteamento)
       +--> DJEN Publico (GET somente leitura, backoff, circuit breaker, deduplicacao OAB)
       +--> DataJud CNJ (classificador TPU/texto + normalizador anti-alucinacao)
```

## Início rápido

Requer Node.js 22 ou superior. Python 3.12 ou superior é opcional para executar o espelho `python/open_cnj_djen_sdk_br/` e a suíte `unittest` (também compatível com `pytest`) de paridade Node/Python. No PowerShell do Windows, use `npm.cmd`, `npx.cmd` e `py -3`.

```sh
node bin/cli.mjs tribunais --apenas-cnj --json
node bin/cli.mjs djen-url --oab 000000 --uf SP --tribunal TJSP --json
node examples/rotear-cnj.mjs
node examples/djen-deduplicacao.mjs
node examples/datajud-e-citacoes.mjs
python examples/paridade_python.py
npm test
npm run bench
```

Após publicação da versão `1.0.0` no registro npm, o executável poderá ser invocado via `npx --yes open-cnj-djen-sdk-br@1.0.0 --help`.

## Módulo 1: Validador e roteador CNJ Resolução 65/2008

O módulo `src/cnj.mjs` implementa o dígito verificador exato em `BigInt` pelo algoritmo ISO 7064 MOD 97-10 (Resolução CNJ 65/2008 e Resolução CNJ 477/2022 que incluiu o TRF6) e cataloga todos os 91 tribunais sob supervisão do CNJ mais o STF (92 tribunais totais), além de 15 órgãos auxiliares (CNJ, CJF, CSJT e as 12 Circunscrições Judiciárias Militares).

- **Cobertura integral:** 5 tribunais superiores (STF, STJ, TST, TSE, STM), 6 TRFs (`TRF1` a `TRF6`), 27 Tribunais de Justiça estaduais (`TJAC` a `TJTO`, incluindo `TJDFT`), 24 TRTs (`TRT1` a `TRT24`), 27 TREs (`TRE-AC` a `TRE-TO`) e 3 TJMs estaduais (`TJMMG`, `TJMRS`, `TJMSP`).
- **Roteamento determinístico (`rotearCnj`):** devolve sigla canônica, esfera, UF, código `J.TR`, sigla DJEN e o endpoint oficial da API Pública do DataJud (`api_publica_<tribunal>/_search`), sempre com marcação `somenteLeitura: true`.

## Módulo 2: Cliente público DJEN somente leitura

O módulo `src/djen.mjs` consulta exclusivamente a API pública `https://comunicaapi.pje.jus.br/api/v1/comunicacao` com proteção estrutural contra ciência processual indevida.

- **Trava absoluta somente leitura (`DjenReadOnlyViolationError`):** aplica lista positiva de parâmetros de consulta e cabeçalhos HTTP, isola proxy de ambiente por padrão (`node:https` e `ProxyHandler({})`) e bloqueia qualquer método fora de `GET`, host fora da allowlist pública, redirecionamentos HTTP, fragmentos, parâmetros duplicados, cabeçalhos de sessão (`Authorization` ou `Cookie`), rotas de `/ciencia` ou `/confirmar` e credenciais em URL.
- **Resiliência de rede (`DjenPublicClient`):** backoff progressivo em potência de 2 com `Retry-After` conforme RFC 9110 (segundos ou data HTTP, abortando com `DjenRetryBudgetExceededError` quando excede o orçamento), circuit breaker (`closed`, `open` e `half_open` com trava de sonda única, contador geracional e `threading.Lock` no Python) e leitura incremental com teto de 5 MiB e timeout ativo durante o streaming do corpo.
- **Parser e deduplicador por OAB (`parsearEDeduplicarComunicacoesDjen`):** remove HTML em tempo linear (sem ReDoS), valida o número CNJ de cada intimação, extrai menções explícitas de prazo em dias e deduplica por hash SHA-256 integral normalizado, preservando versões divergentes do mesmo ID público com sinalização de conflito.

## Módulo 3: DataJud CNJ e normalizador anti-alucinação

O módulo `src/datajud.mjs` classifica movimentações processuais do DataJud por código da Tabela Processual Unificada (TPU) do CNJ e por regras textuais auditáveis, além de auditar citações legais em peças e pareceres.

- **Classificação DataJud (`classificarMovimentacaoDatajud` e `analisarProcessoDatajud`):** identifica `sentenca`, `decisao_interlocutoria`, `intimacao_com_prazo`, `transito_em_julgado`, `bloqueio_sisbajud`, `alvara`, `audiencia` e `outros` com códigos TPU verificados, complementos tabelados, negação contextual (`estadoConfirmacao`), classificação múltipla (`categoriasDetectadas`) e ordenação cronológica decrescente por instante UTC.
- **Normalizador anti-alucinação (`normalizarCitacoesLegais`):** normaliza decretos-lei, medidas provisórias, leis federais, leis complementares, artigos de códigos (incluindo ponto de milhar como `art. 1.022`, sufixos como `art. 121-A`, parágrafos e incisos), súmulas (STF, STJ, TST e vinculantes), temas, resoluções CNJ, provimentos CFOAB e números CNJ mascarados ou compactos, sinalizando anomalias objetivas e citações parcialmente interpretadas.

## Benchmarks, limites e autoria

As medições reais de desempenho constam em [docs/BENCHMARKS.md](docs/BENCHMARKS.md). O SDK não consulta portais autenticados e não substitui a conferência nos autos oficiais do tribunal.

Enzo Bakker de Presbiteris, advogado, OAB/SP 511.579. Contato profissional: `enzopresbiteris@adv.oabsp.org.br`. [Site profissional](https://enzo-presbiteris.web.app).

Licença [MIT](LICENSE) · [Citação](CITATION.cff) · [Benchmarks](docs/BENCHMARKS.md) · [Histórico](CHANGELOG.md) · [Como contribuir](CONTRIBUTING.md) · [Segurança](SECURITY.md) · [Código de conduta](CODE_OF_CONDUCT.md).
