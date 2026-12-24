# services/agents

Serviço de agentes de IA da fase 4 ([spec 004](../../specs/004-agentes/spec.md), [plano](../../specs/004-agentes/plan-agents-core.md)). Fastify na porta 4400.

**Estado:** esta é a base do serviço (`agents-core`). Os grafos e os prompts são da worktree `agents-graphs`; até lá, `main.ts` passa `graphs: null` e as rotas que precisam de um grafo respondem 503 sem gravar nada.

## Rotas

| Rota                                                                        | Quem chama | Resposta                                                                                                    |
| --------------------------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------- |
| `POST /v1/experiments/:experimentId/reports`                                | editor     | 202 com o parecer `pending`; 200 com o existente; 409 `no_analysis_run`; 429 `budget_exhausted`             |
| `GET /v1/reports/:reportId`                                                 | viewer     | 200 com `AgentReport`; 409 `conflict` com o status em `details` se não está `ready`                         |
| `POST /v1/guardian/runs`                                                    | job        | 202 com o `runId`; 404; 409 `conflict` se a análise não está `succeeded`                                    |
| `POST /v1/experiments/:experimentId/conversations`                          | viewer     | 201 com o `conversationId`; corpo `{ environment }`                                                         |
| `POST /v1/experiments/:experimentId/conversations/:conversationId/messages` | dono       | SSE: `token`, `citations`, `done`; ou um único `error`; 409 `conflict` com a pergunta anterior em andamento |
| `GET /healthz`, `GET /metrics`                                              | —          | saúde e métricas (prefixo `agents_`)                                                                        |

**Autenticação.** Todas as rotas `/v1` exigem `Authorization: Bearer <AGENTS_SERVICE_TOKEN>`. Nas rotas de usuário, o console envia também `X-Lever-User-Id`, tirado da sessão, e o papel é lido de `project_members` a cada request. Quem tem o token pode agir como qualquer usuário neste serviço: mantenha a porta na rede interna.

**Stream do chat.** Erros anteriores ao stream saem em JSON. Depois, o serviço envia os cabeçalhos na hora e linhas de comentário (`: keep-alive`) enquanto espera. O texto só sai depois de verificado. A execução tem prazo de 25 s, e o cliente que desconecta a cancela. O experimento precisa ter uma análise `succeeded` no ambiente da conversa; sem ela, 409 `no_analysis_run`.

**Uma pergunta por vez.** A memória do grafo tem uma thread por conversa. Enquanto uma execução dela está `running`, uma nova pergunta recebe 409 `conflict` e não é gravada. O erro de prazo sai na hora, mas a conversa só é liberada quando o grafo para; se ele nunca parar, a regra dos 5 minutos a libera.

## Execuções

- **Orçamento por execução** (`AGENT_BUDGETS`): soma todas as chamadas ao LLM. A entrada de uma chamada só é conhecida depois da resposta, então a execução pode passar do teto em uma chamada antes de virar `budget_exceeded`. As chamadas de uma execução são feitas uma por vez, porque cada uma pode usar toda a saída que resta. Parecer e chat acima do teto terminam como `budget_exceeded` mesmo que o grafo trate o erro; o guardião segue com o texto fixo.
- **Orçamento diário por projeto** (`AGENTS_DAILY_BUDGET_USD`, dia em UTC): cada execução admitida reserva o custo máximo do seu tipo (US$ 0,115 por parecer com o Sonnet 5.5). Por isso os pedidos são negados um pouco antes de o teto ser gasto. Com o teto esgotado, o guardião segue sem LLM. Uma execução que atravessa a meia-noite conta no dia em que começou; a diferença é de no máximo uma reserva por execução.
- **Chamadas sem uso informado.** Quando o pedido foi enviado e a resposta não veio (prazo, cliente que desconectou, conexão perdida), o serviço não sabe se a Anthropic cobrou. Ele grava uma **estimativa por cima**: toda a saída permitida e um token a cada 2 bytes do pedido, ao preço de escrita no cache. O log `charged an upper estimate` identifica esses casos, em que `agent_runs` mostra mais do que a fatura. Por isso não sobra saída para repetir a chamada na mesma execução: ela termina como `failed` com o motivo da chamada perdida (`llm_timeout`), e o chat responde `service_unavailable`.
- **Queda do provedor.** Cada chamada perdida gasta o orçamento do dia mesmo sem resposta: cerca de US$ 0,03 por pergunta do chat e US$ 0,05 ou mais por parecer, com o Sonnet 5.5. Com o padrão de US$ 2, umas 70 perguntas sem resposta bloqueiam o projeto até a meia-noite UTC, e isso continua depois que o provedor volta. **Crie um alerta** para a linha de log `LLM call ended without usage: charged an upper estimate` (nível `warn`, com `node`, `model` e `usage`); vários em poucos minutos indicam uma queda. Para liberar o projeto no mesmo dia, aumente `AGENTS_DAILY_BUDGET_USD` e reinicie o serviço.
- **Preços** em `src/llm/pricing.ts`. O serviço não sobe com um modelo sem preço.
- **Prazos:** 4 minutos para parecer e guardião. Uma execução `running` há mais de 5 minutos é de um processo que morreu ou de um grafo que não parou: vira `failed`/`interrupted` na subida, a cada minuto e a cada novo pedido do mesmo experimento ou da mesma conversa. Uma execução abortada continua `running` até o grafo parar, para que ela não escreva nem gaste depois de encerrada.
- **Encerramento:** espera `AGENTS_SHUTDOWN_GRACE_MS` e interrompe o resto, que tem mais 2 s para parar. Depois fecha as conexões abertas e, por último, envia os traces pendentes.

## Verificador de números

`src/grounding` confere, sem LLM, cada número de um texto com os valores que as ferramentas leram na mesma execução ([ADR-016](../../docs/adr/0016-grounding-deterministico.md)). Um texto reprova quando um número não tem citação, não confere, está na unidade errada ou com o sinal errado.

O extrator funciona por **lista de permissão**: só lê um numeral em formato, unidade e vizinhança conhecidos. Qualquer outro dígito, símbolo de unidade ou quantidade por extenso é `unverifiable` e reprova. Antes disso, o texto é normalizado: saem as marcas de ênfase do Markdown e os caracteres invisíveis, e espaços, sinais e formas largas são unificados. Textos com mais de 8.000 caracteres reprovam como `too_long`, sem leitura. O resultado traz no máximo 20 problemas, com trechos de até 120 caracteres.

Isso reprova também textos **corretos**. Os prompts precisam evitar:

- **Taxas no tempo e moedas:** `12% ao mês`, `mensais`, `usuários/dia`, e qualquer moeda que não seja `R$`.
- **Unidade e escala:** `1–2%` e `[0,3; 2,1] p.p.` (escreva `1% a 2%` ou `1 a 2%`); `15 mil` para um valor que não seja 15.000 exatos; abreviações (`15k`, `R$ 2 mi`, `bi`, `bps`), `trilhão`, `e meio` e notação científica com unidade.
- **Palavra depois do número:** sem `%` ou `p.p.`, só passam `usuários`, `clientes`, `visitantes` e `participantes` (e os equivalentes em inglês) `planejados` e palavras de ligação. `15.010 pedidos` e `7 dias` reprovam.
- **Símbolos:** `p < 0,0001`, `~12%`, `±12%`, setas, contas (`2 × 6`), tabelas em Markdown, item de lista que começa pelo número, e menos separado do número (`- 12%`). Escreva `-12%`.
- **Por extenso:** só passam contagens de dois a dez antes de `variantes`, `métricas`, `experimentos`, `grupos`, `ambientes`, `análises`, `versões`, `modelos` ou `hipóteses`. `três usuários`, `metade`, `um em cada dez` e `duplicou` reprovam.
- **Precisão:** a tolerância é meia unidade da última casa, limitada a 5% do valor gravado. `p = 0,001` reprova para 0,0011. Em valores monetários, `R$ 15.010` é sempre quinze mil.
- **Sem fonte de citação:** `95% de confiança` (só o nome do intervalo pode trazer o nível, como em `IC de 95%`), pesos das variantes, `observed`/`expected` do SRM e métricas offline.
- **Nomes que parecem números:** uma variante `10x` ou uma métrica `queda de 50%` não é isenta e reprova quando o texto a cita.

**Sinal.** Um efeito (`deltaAbs`, `deltaRel`, `ciLow`, `ciHigh`) sem `+` nem `-` precisa de uma palavra conhecida que o governe, na mesma oração:

- **positivo:** palavra de alta (`subiu`, `aumento`, `ganho`, `maior`, `acima`, `superou`) ou substantivo neutro (`efeito`, `variação`, `diferença`, `impacto`);
- **negativo:** palavra de queda (`caiu`, `queda`, `redução`, `menor`), sem palavra de alta junto;
- entre a palavra e o número só podem ficar palavras de ligação, outros números e nomes de métricas e variantes. `O aumento do tráfego prejudicou a conversão em 12%` reprova;
- `subiu para 12%` reprova para um efeito, porque descreve um nível;
- a frase não pode ter o controle como sujeito (`o controle subiu 12%`), porque o efeito é sempre da variante sobre o controle;
- `melhorou`, `piorou` e `venceu por` não servem: não dizem para que lado o valor foi.

**Na dúvida, o prompt deve pedir o sinal explícito:** `variação de +12,4%` passa sem depender das palavras.

**Palavra de queda** (D8, ao pé da letra): exige valor negativo, **qualquer que seja o campo**.

- Níveis reprovam: `a taxa caiu para 11,2%`. Escreva `a taxa é de 11,2%`.
- A palavra vale para a frase inteira, mesmo depois de vírgula, dois-pontos ou parêntese. Uma conjunção (`e`, `mas`, `enquanto`), um ponto e vírgula ou uma quebra de linha só separa quando os dois lados têm número **e** palavra de direção. `A taxa de erro caiu 1%, com 15.010 usuários` reprova; use duas frases.
- Não contam como queda: a palavra negada logo antes (`não piorou`, `sem queda`), a comparação de um valor-p, do alfa ou do poder (`abaixo do alfa`, `menor que o alfa`) e `limite inferior`.
- O valor-p e o intervalo com rótulo próprio (`p = 0,43`, `IC −0,34 p.p. a 0,30 p.p.`) não herdam a direção da frase.

Os dois corpora de `test/grounding-corpus.ts` medem as duas falhas: frases corretas que precisam passar e frases erradas que precisam reprovar. Ao mudar uma regra ou encontrar um caso novo, acrescente a frase lá primeiro.

O que ele **não** garante:

- que a frase atribua o número à métrica ou à variante certa. O controle só é reconhecido por `controle`, não pela chave (`one-page subiu 12%`);
- que uma negação ou uma comparação esteja correta (`não houve queda`, `inclui o zero`, `abaixo do alfa`).

Isso é papel do eval set.

## Cliente de LLM

`AGENTS_LLM_MODE` escolhe a implementação ([ADR-018](../../docs/adr/0018-llmclient-sobre-langchain-anthropic.md)):

- `fake` (padrão): segue um roteiro por nó, sem rede;
- `recorded`: reproduz `evals/recordings/<hash>.json`; gravação ausente é erro e nunca chama a rede;
- `live`: API da Anthropic, com `ANTHROPIC_API_KEY`.

## Para os grafos

`src/graphs.ts` define `GraphRunners`, que `buildApp` recebe. Um grafo só alcança o LLM, as ferramentas e o verificador pelo contexto de `src/runs/run-context.ts`, que cuida de orçamento, uso, métricas, spans e escopo. O guardião pede um escopo por experimento com `forExperiment(experimentId)`. Ele deve **criar o pedido com o texto fixo antes de chamar o LLM** e só depois trocar a justificativa: as chamadas são feitas uma por vez e um prazo estourado recusa as seguintes, então esperar o LLM põe em risco os 10 s da NFR-003 quando há vários experimentos. `createCheckpointer` dá a memória do chat; passe `ctx.signal` ao `graph.invoke`, ou a conversa fica ocupada até 5 minutos depois de um cancelamento. O serviço verifica de novo o texto que o grafo devolve, antes de gravar ou enviar. As tabelas são da migration 0006 e `setup()` nunca é chamado.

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
