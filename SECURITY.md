# Política de segurança | open-cnj-djen-sdk-br

Esta política documenta as versões suportadas, as travas contra ciência processual indevida e o canal reservado de relato de falhas do `open-cnj-djen-sdk-br`, mantido por Enzo Bakker de Presbiteris (OAB/SP 511.579).

## Versões suportadas

Atualizações de segurança, endurecimento de allowlist e correções de parsing são mantidas na versão estável mais recente.

| Versão | Suporte ativo | Observação |
| --- | --- | --- |
| `1.0.x` | Sim | Linha atual recomendada para Node.js 22+ e Python 3.12+ |
| `< 1.0.0` | Não | Versões preliminares sem suporte |

## Relato privado de vulnerabilidades

Não reporte bypass de allowlist SSRF, falhas no bloqueio de ciência indevida, ReDoS ou exposição de dados em issues públicas. Use o canal [Security Advisories do GitHub](https://github.com/enzopresbiteris-rgb/open-cnj-djen-sdk-br/security/advisories/new) quando disponível ou escreva reservadamente para [enzopresbiteris@adv.oabsp.org.br](mailto:enzopresbiteris@adv.oabsp.org.br).

Inclua no relato a versão do pacote, a versão do Node.js ou Python, o impacto estimado e uma reprodução sintética mínima, sem processos reais, tokens, cookies ou dados pessoais.

## Trava contra ciência processual indevida e SSRF

A abertura autenticada de intimações em sistemas judiciais pode registrar ciência processual com início imediato de prazo fatal. Por esse motivo, o cliente DJEN deste SDK opera estritamente em modo público somente leitura:

- **Allowlist rígida:** aceita somente `https://comunicaapi.pje.jus.br/api/v1/comunicacao`, método `GET`, porta 443 implícita, lista positiva de parâmetros de consulta e cabeçalhos, sem fragmentos, sem parâmetros duplicados e sem credenciais em URL.
- **Bloqueio de sessão, proxy e redirecionamentos:** isola proxy de ambiente por padrão (`node:https` e `ProxyHandler({})`), rejeita `Authorization`, `Cookie`, `X-PJe-Session`, redirecionamentos HTTP 3xx e caminhos ou parâmetros de confirmação de ciência (`DjenReadOnlyViolationError`).
- **Limites defensivos:** leitura incremental em streaming com teto de 5 MiB e timeout ativo no corpo da resposta DJEN, intervalo máximo de consulta de 90 dias, `limparHtmlLinear` e scanner de higiene em tempo linear sem backtracking catastrófico, além de limite de 32.000 caracteres por movimentação DataJud e 64.000 caracteres no normalizador de citações.

## Privacidade e conformidade com a LGPD

As funções de CNJ, DataJud e citações rodam 100% offline. Ao consultar publicações públicas no DJEN ou persistir resultados em sistemas internos, aplique controles de acesso e retenção compatíveis com a Lei 13.709/2018 (LGPD) e o Provimento CFOAB 205/2021.
