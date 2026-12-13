# Histórico de versões | open-cnj-djen-sdk-br

Registro das entregas públicas do SDK `open-cnj-djen-sdk-br`, mantido por Enzo Bakker de Presbiteris (OAB/SP 511.579). O pacote fecha a Suite Open-Source LegalTech Brasil de cinco repositórios MIT com paridade determinística entre Node.js 22+ e Python 3.12+.

## 1.0.0 (2026-12-12)

Lançamento inaugural do SDK determinístico para numeração CNJ, cliente público somente leitura do DJEN e análise DataJud com filtro anti-alucinação.

- **Validador e roteador CNJ Resolução 65/2008 (`src/cnj.mjs` e `python/open_cnj_djen_sdk_br/cnj.py`):** cálculo exato do dígito verificador em `BigInt` (ISO 7064 MOD 97-10), catálogo imutável dos 91 tribunais sob supervisão do CNJ mais o STF (92 tribunais totais, incluindo TRF6 pela Resolução CNJ 477/2022 e alias oficial `api_publica_tre-dft` do TRE-DF) e 15 órgãos auxiliares (CNJ, CJF, CSJT e 12 CJMs), validação estrita de dígitos ASCII e compatibilidade de `unidadeOrigem` para tribunais superiores e conselhos.
- **Cliente público DJEN somente leitura (`src/djen.mjs` e `python/open_cnj_djen_sdk_br/djen.py`):** lista positiva estrita de parâmetros e cabeçalhos para `https://comunicaapi.pje.jus.br/api/v1/comunicacao`, transporte padrão isolado de proxy (`node:https` e `ProxyHandler({})`), bloqueio fail-closed contra redirecionamentos e ciência indevida (`DjenReadOnlyViolationError`), backoff progressivo em potência de 2 com `Retry-After` conforme RFC 9110 (`DjenRetryBudgetExceededError`), circuit breaker geracional sincronizado (`threading.Lock` no Python), leitura incremental com teto de 5 MiB e timeout ativo no corpo, limpeza linear de HTML e deduplicação integral por SHA-256 com preservação de conflitos de identificador.
- **Parser DataJud e normalizador anti-alucinação (`src/datajud.mjs` e `python/open_cnj_djen_sdk_br/datajud.py`):** mapeamento conservador da TPU verificada (CNJ SGT 2026-01, incluindo atualização dos códigos 11382, 12264 e 15547) combinado a complementos tabelados, negação contextual ampliada, `estadoConfirmacao`, maior urgência entre categorias confirmadas, suporte ao envelope integral `hits.hits` e ordenação cronológica em precisão de nanossegundos UTC para `sentenca`, `decisao_interlocutoria`, `intimacao_com_prazo`, `transito_em_julgado`, `bloqueio_sisbajud`, `alvara`, `audiencia` e `outros`; normalizador de citações legais em pontos de código Unicode suportando `Decreto-Lei`, `MP`, `LC`, `Lei`, artigos com ponto de milhar (`art. 1.022`), sufixo alfabético (`art. 121-A`), incisos e parágrafos, súmulas, temas e CNJ mascarado ou compacto.
- **CLI, exemplos, benchmarks e CI:** executável `bin/cli.mjs` com sanitização de erros em stderr, quatro exemplos executáveis (Node e Python), `npm run bench` percorrendo os 92 tribunais com resultados reais em [docs/BENCHMARKS.md](docs/BENCHMARKS.md), `scripts/hygiene.mjs` fail-closed com varredura linear `O(n)`, matriz de CI Node 22/24 e Python 3.12/3.13 sem dependências externas (`unittest`) em `.github/workflows/ci.yml` e 165 testes automatizados (149 Node e 16 Python, além de 36 subtestes Python) com paridade Node/Python.

## Política de versionamento

Mudanças incompatíveis em esquemas JSON, assinaturas públicas ou travas de segurança incrementam a versão principal (`MAJOR`). Novas categorias TPU ou tribunais retrocompatíveis incrementam `MINOR`, e correções pontuais ou documentação incrementam `PATCH`.

## Referências normativas

O SDK baseia-se na Resolução CNJ 65/2008, na Resolução CNJ 455/2022 (DJEN), na Resolução CNJ 477/2022 (TRF6), nas Tabelas Processuais Unificadas do CNJ, na RFC 9110 e no Provimento CFOAB 205/2021.
