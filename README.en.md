# open-cnj-djen-sdk-br

[Leia em português](README.md)

An open-source, zero-dependency Node.js ESM SDK with a deterministic Python standard-library mirror, maintained by Enzo Bakker de Presbiteris (OAB/SP 511.579). It provides three building blocks for Brazilian LegalOps: CNJ Resolution 65/2008 case-number validation and routing across all 91 CNJ-supervised courts plus the Supreme Federal Court (92 courts total), a strict read-only DJEN public API client with exponential backoff and circuit breaker, and a DataJud movement classifier paired with an anti-hallucination legal citation normalizer.

```text
[CLI / Node ESM API / Python Mirror]
       |
       +--> CNJ Res. 65/2008 (91 CNJ courts + STF, BigInt MOD 97-10, routing)
       +--> Public DJEN Client (read-only GET, backoff, circuit breaker, OAB dedup)
       +--> DataJud Parser (TPU/text classifier + anti-hallucination citation linter)
```

## Quick start

Requires Node.js 22 or later. Python 3.12 or later is optional to execute the `python/open_cnj_djen_sdk_br/` mirror and stdlib `unittest` (also `pytest`-compatible) parity tests. On Windows PowerShell, use `npm.cmd`, `npx.cmd`, and `py -3`.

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

## Module 1: CNJ Resolution 65/2008 validator and router

`src/cnj.mjs` validates `NNNNNNN-DD.AAAA.J.TR.OOOO` and 20-digit compact identifiers using exact `BigInt` ISO 7064 MOD 97-10 arithmetic, covering all 91 CNJ-supervised Brazilian courts plus STF (`92` total courts: 5 superior courts, 6 TRFs including TRF6 under CNJ Resolution 477/2022, 27 state courts, 24 labor courts, 27 electoral courts, and 3 state military courts) alongside 15 auxiliary organs. `rotearCnj` maps valid case numbers to canonical court codes, DJEN filters, and DataJud public aliases.

## Module 2: Strict read-only DJEN public client

`src/djen.mjs` enforces a fail-closed read-only policy against `https://comunicaapi.pje.jus.br/api/v1/comunicacao`, preventing accidental procedural acknowledgment (`ciencia indevida`). Non-GET methods, non-allowlisted hosts, non-allowlisted query parameters or headers, duplicate parameters, URL fragments, HTTP redirects, `Authorization` or `Cookie` headers, and acknowledgment paths raise `DjenReadOnlyViolationError`. `DjenPublicClient` defaults to zero-proxy direct HTTPS transport, adds progressive backoff with RFC 9110 `Retry-After` budget enforcement, a thread-safe single-probe generational circuit breaker, streaming 5 MiB body enforcement with active body timeout, linear HTML stripping, and full-content SHA-256 deduplication preserving divergent ID revisions.

## Module 3: DataJud classifier and anti-hallucination citation normalizer

`src/datajud.mjs` classifies CNJ DataJud case movements using verified TPU codes, tabulated complements, contextual negation, confirmation state, and UTC chronology (`sentenca`, `decisao_interlocutoria`, `intimacao_com_prazo`, `transito_em_julgado`, `bloqueio_sisbajud`, `alvara`, `audiencia`, and `outros`). `normalizarCitacoesLegais` extracts and normalizes Brazilian statutes (`Decreto-Lei`, `MP`, `LC`, `Lei`), code articles (including thousands grouping, letter suffixes like `art. 121-A`, paragraphs, and items), precedent summaries, topics, CNJ resolutions, CFOAB provisions, and masked or compact CNJ identifiers while flagging anomalies and partially parsed citations.

## Benchmarks, authorship, and license

Measured local timings live in [docs/BENCHMARKS.md](docs/BENCHMARKS.md). Authored by Enzo Bakker de Presbiteris, Brazilian lawyer, OAB/SP 511.579 (`enzopresbiteris@adv.oabsp.org.br`). Licensed under [MIT](LICENSE). See [CITATION.cff](CITATION.cff), [CHANGELOG.md](CHANGELOG.md), [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md), and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
