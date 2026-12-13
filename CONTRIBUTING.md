# Como contribuir | open-cnj-djen-sdk-br

Este guia orienta contribuições de código, casos de teste e documentação para o `open-cnj-djen-sdk-br`, projeto MIT mantido por Enzo Bakker de Presbiteris (OAB/SP 511.579). Para vulnerabilidades de segurança ou exposição de dados, utilize o canal reservado em [SECURITY.md](SECURITY.md).

## Ambiente e verificação local

A biblioteca roda em Node.js 22 ou superior sem dependências de produção. O espelho Python usa exclusivamente a biblioteca padrão do Python 3.12+ e executa sua suíte diretamente com `unittest` (também compatível com `pytest` como alternativa opcional). No PowerShell do Windows, substitua `npm` por `npm.cmd` e `python` por `py -3`.

```sh
npm test
npm run bench -- --iterations 50 --json
node scripts/hygiene.mjs
npm pack --dry-run --ignore-scripts --json | node scripts/check-package.mjs
python -m unittest discover -s test -p "test_*.py" -v
python examples/paridade_python.py
```

Nenhum teste realiza chamadas reais de rede ao DJEN ou DataJud; todos os testes de transporte usam mocks injetáveis determinísticos.

## Padrões de segurança e paridade Node/Python

Qualquer alteração nas regras de validação CNJ, no cliente DJEN ou no classificador DataJud deve ser espelhada entre `src/*.mjs` e `python/open_cnj_djen_sdk_br/*.py`, mantendo paridade JSON validada em `test/test_python_mirror.py`.

- **Trava contra ciência indevida:** nunca enfraqueça `validarRequisicaoSomenteLeituraDjen`, nunca habilite redirecionamentos HTTP nem aceite `Authorization`/`Cookie` no cliente público DJEN.
- **Referências normativas:** ao incluir novos códigos TPU ou ajustar limites de súmulas e códigos no normalizador anti-alucinação, cite a tabela oficial do CNJ ou o ato normativo correspondente.
- **Codificação e estilo:** salve arquivos em UTF-8 com LF, sem travessões tipográficos (U+2013 ou U+2014) nem aspas curvas fora de escapes de teste.

## Privacidade e dados sintéticos

Use apenas números CNJ sintéticos de ano futuro (a partir de 2090) ou ano zero em testes e exemplos, e nunca publique números de processos reais, nomes de partes, CPFs, tokens, cookies de sessão PJe ou caminhos locais de máquina, em conformidade com a Lei 13.709/2018 (LGPD).

## Fluxo de pull request

Abra uma issue antes de alterações no contrato dos subcomandos da CLI ou na política do circuit breaker. Descreva no pull request a motivação, os testes executados e a paridade Node/Python. Todas as interações seguem o [Código de conduta](CODE_OF_CONDUCT.md).
