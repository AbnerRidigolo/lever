# services/agents

Serviço de agentes de IA da fase 4 ([spec 004](../../specs/004-agentes/spec.md), [plano](../../specs/004-agentes/plan-agents-core.md)). Fastify na porta 4400.

**Estado:** esta é a base do serviço (`agents-core`). Os grafos e os prompts são da worktree `agents-graphs`; até lá, `main.ts` passa `graphs: null` e as rotas que precisam de um grafo respondem 503 sem gravar nada.

## Rotas

| Rota                                                                        | Quem chama | Resposta                                                                                        |
| --------------------------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------- |
| `POST /v1/experiments/:experimentId/reports`                                | editor     | 202 com o parecer `pending`; 200 com o existente; 409 `no_analysis_run`; 429 `budget_exhausted` |
| `GET /v1/reports/:reportId`                                                 | viewer     | 200 com `AgentReport`; 409 `conflict` com o status em `details` se não está `ready`             |
| `POST /v1/guardian/runs`                                                    | job        | 202 com o `runId`; 404; 409 `conflict` se a análise não está `succeeded`                        |
| `POST /v1/experiments/:experimentId/conversations`                          | viewer     | 201 com o `conversationId`; corpo `{ environment }`                                             |
| `POST /v1/experiments/:experimentId/conversations/:conversationId/messages` | dono       | SSE: `token`, `citations`, `done`; ou um único `error`                                          |
| `GET /healthz`, `GET /metrics`                                              | —          | saúde e métricas (prefixo `agents_`)                                                            |

**Autenticação.** Todas as rotas `/v1` exigem `Authorization: Bearer <AGENTS_SERVICE_TOKEN>`. Nas rotas de usuário, o console envia também `X-Lever-User-Id`, tirado da sessão, e o papel é lido de `project_members` a cada request. Quem tem o token pode agir como qualquer usuário neste serviço: mantenha a porta na rede interna.

**Stream do chat.** Erros anteriores ao stream saem em JSON. Depois, o serviço envia os cabeçalhos na hora e linhas de comentário (`: keep-alive`) enquanto espera. O texto só sai depois de verificado. A execução tem prazo de 25 s, e o cliente que desconecta a cancela. O experimento precisa ter uma análise `succeeded` no ambiente da conversa; sem ela, 409 `no_analysis_run`.

## Execuções

- **Orçamento por execução** (`AGENT_BUDGETS`): soma todas as chamadas ao LLM. A entrada de uma chamada só é conhecida depois da resposta, então a execução pode passar do teto em uma chamada antes de virar `budget_exceeded`.
- **Orçamento diário por projeto** (`AGENTS_DAILY_BUDGET_USD`, dia em UTC): cada execução admitida reserva o custo máximo do seu tipo (US$ 0,115 por parecer com o Sonnet 5.5). Por isso os pedidos são negados um pouco antes de o teto ser gasto. Com o teto esgotado, o guardião segue sem LLM.
- **Preços** em `src/llm/pricing.ts`. O serviço não sobe com um modelo sem preço.
- **Prazos:** 4 minutos para parecer e guardião. Uma execução `running` há mais de 5 minutos é de um processo que morreu: vira `failed`/`interrupted` na subida, a cada minuto e a cada novo pedido do mesmo experimento.
- **Encerramento:** espera `AGENTS_SHUTDOWN_GRACE_MS` e interrompe o resto.

## Verificador de números

`src/grounding` confere, sem LLM, cada número de um texto com os valores que as ferramentas leram na mesma execução ([ADR-016](../../docs/adr/0016-grounding-deterministico.md)). Um texto reprova quando um número não tem citação, não confere, está na unidade errada ou com o sinal errado.

O que ele **não** aceita, e os prompts precisam evitar:

- unidade só no fim de um intervalo: `1–2%` e `[0,3; 2,1] p.p.` reprovam; escreva `1% a 2%`;
- limites: `p < 0,0001` reprova se o valor gravado é outro; escreva `p = 2,7e-6`;
- contagens arredondadas: `15 mil` só vale para 15.000 exatos;
- `intervalo de 95%`, pesos das variantes, `observed`/`expected` do SRM e métricas offline: são lidos, mas não têm fonte de citação;
- queda sem sinal e sem palavra de queda na mesma oração.

O que ele **não** garante: que a frase atribua o número à métrica ou à variante certa, nem que uma negação ("não houve queda de 1%") esteja correta. Isso é papel do eval set.

## Cliente de LLM

`AGENTS_LLM_MODE` escolhe a implementação ([ADR-018](../../docs/adr/0018-llmclient-sobre-langchain-anthropic.md)):

- `fake` (padrão): segue um roteiro por nó, sem rede;
- `recorded`: reproduz `evals/recordings/<hash>.json`; gravação ausente é erro e nunca chama a rede;
- `live`: API da Anthropic, com `ANTHROPIC_API_KEY`.

## Para os grafos

`src/graphs.ts` define `GraphRunners`, que `buildApp` recebe. Um grafo só alcança o LLM, as ferramentas e o verificador pelo contexto de `src/runs/run-context.ts`, que cuida de orçamento, uso, métricas, spans e escopo. O guardião pede um escopo por experimento com `forExperiment(experimentId)`. `createCheckpointer` dá a memória do chat; as tabelas são da migration 0006 e `setup()` nunca é chamado.

## Privacidade

A pergunta do usuário fica só em `agent_messages`: não vai para logs nem spans. Erros são registrados por tipo, código e pilha, sem a mensagem. `AGENTS_TRACE_PROMPT_CONTENT=true` grava prompts nos traces, só em desenvolvimento e nunca os do chat. O serviço não sobe com o tracing do LangSmith ligado.

## Rodar

```bash
docker compose up -d postgres
pnpm db:migrate && pnpm db:seed
pnpm --filter @lever/db db:agents-login   # cria o login de AGENTS_DATABASE_URL
pnpm --filter @lever/agents dev
```

Os testes usam Postgres real (Testcontainers) e um servidor HTTP local no lugar da API da Anthropic; nenhum precisa de chave.

```bash
pnpm --filter @lever/agents test
```
