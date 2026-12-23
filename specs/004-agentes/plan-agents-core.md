# Plano — Spec 004, etapa `agents-core` (worktree de ordem 1)

> **Para agentes:** use a skill `superpowers:subagent-driven-development` (recomendada) ou `superpowers:executing-plans` para executar este plano tarefa a tarefa. Os passos usam caixas (`- [ ]`) para acompanhar o progresso.

| Campo       | Valor                                                                                                                                    |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Spec        | `specs/004-agentes/spec.md` (aprovada em 23/12/2026)                                                                                     |
| Etapa       | `agents-core` (seção 13, ordem 1): Fastify, auth, `LlmClient` (real, falso, gravado), ferramentas, grounding, orçamento, métricas e OTel |
| Status      | **Aguardando aprovação de D1 a D17**                                                                                                     |
| Escopo      | `services/agents/**`, `pnpm-lock.yaml` e os arquivos pequenos de infra da seção 2                                                        |
| Depende de  | `base-004` mesclada e, se aprovado, o PR preparatório da D12                                                                             |
| Desbloqueia | `agents-graphs`, `analysis-hook`; `console-004` contra as rotas                                                                          |

**Objetivo:** entregar um serviço que sobe, autentica, lê dados com escopo fixo, chama o LLM por uma interface, confere números, limita gasto e se observa. **Nenhum grafo ou prompt entra aqui**: as rotas recebem executores injetados (`GraphRunners`, seção 4), que a `agents-graphs` implementa.

**Nada do autor é implementado.** `services/agents/src/rules.ts`, o gabarito do eval set e qualquer estatística ficam de fora, inclusive como stub: a assinatura de `rules.ts` é da `agents-graphs`.

## Restrições globais

- TypeScript estrito, sem `any`, exports nomeados, Zod em toda fronteira: env, headers, corpo, resposta do LLM, gravações.
- `packages/schemas`, `packages/db` e `packages/service-kit` não mudam aqui; nenhuma migration. O que falta em `packages/schemas` vai para o PR preparatório da D12.
- Todo commit passa em `lint`, `typecheck`, `test` e `format:check`. O teste é escrito antes; vermelho e verde ficam no mesmo commit.
- Testes citam `004/AC-x.y`, `004/FR-xxx` ou `004/NFR-xxx`.
- **Postgres real** via Testcontainers, com a imagem de `packages/db/test/postgres-image.ts`, um contêiner por suíte (`globalSetup`) e `fileParallelism: false`. `hookTimeout: 240_000` e `testTimeout: 60_000` na configuração; hooks pesados repetem o limite explicitamente.
- **Nenhum teste depende da velocidade do runner**: relógio e timers injetados, promessas controladas pelo teste, espera por condição. Nada de `sleep` nem de asserção sobre duração medida.
- **CI sem chave e sem rede externa.** O cliente real é testado contra um servidor HTTP local que imita a Messages API. Nenhum teste lê `ANTHROPIC_API_KEY`.
- Cobertura com limite de 80% em linhas, funções, branches e statements (NFR-009), excluindo só `main.ts` e `telemetry.ts`.
- Versões exatas, publicadas há pelo menos 14 dias (`minimumReleaseAge` do repositório), sem exceções.
- Logs sem texto do usuário, prompt, resposta do modelo, token ou connection string.

## Foco da revisão

1. **Grounding (T6, T7)**: o que passa, o que reprova e os limites declarados na D8.
2. **Orçamento (T8)**: reserva sob concorrência; uso contado mesmo quando a chamada falha.
3. **Auth (T3)**: papel lido do banco a cada request; o usuário vem do header e nunca do corpo; risco do token na D2.
4. **Escopo das ferramentas (T5)**: nenhum id vem do LLM.

---

## 1. Decisões

### Acordo com o `plan-console.md`

Os dois planos usam o mesmo contrato. As decisões do console também aguardam aprovação: mudar uma delas muda a linha correspondente aqui.

| Ponto                | Contrato                                                                                                    | Plano do console |
| -------------------- | ----------------------------------------------------------------------------------------------------------- | ---------------- |
| Auth                 | `Authorization: Bearer <AGENTS_SERVICE_TOKEN>` e `X-Lever-User-Id: <uuid>`; papel lido em `project_members` | D2               |
| Criar conversa       | corpo `{ environment }`                                                                                     | D4               |
| Fim do stream        | `event: done` com `data: {}`                                                                                | D5               |
| Análise mais recente | última `succeeded` do ambiente, por `started_at`, com linha em `experiment_results` **deste** experimento   | seção 7, item 6  |
| `force`              | decidido pelo console; `true` sempre cria um parecer novo                                                   | D9               |
| Parecer preso        | limite de 5 minutos dos dois lados                                                                          | D9               |
| Leitura do parecer   | o console lê `agent_reports` no banco e não usa o `GET`                                                     | D3               |

**Pedido ao console:** o parser SSE precisa ignorar linhas de comentário (`: keep-alive`), como manda o padrão.

### Precisam de resposta antes da execução

- **D1 — Modelo do parecer e do chat.** Existe um Sonnet mais novo: `claude-sonnet-5-6`, lançado em **21/12/2026**, com o mesmo preço do `claude-sonnet-5-5`, que segue ativo (aposentadoria não antes de 28/09/2027). Diferenças que importam aqui: no 5.6 o raciocínio não pode ser desligado (`between_tools` dá 400), o `effort` padrão é `medium` e há o stop reason `schema_enforcement_failed`.
  - **Recomendação:** manter `claude-sonnet-5-5` como padrão, como a spec aprovou. Motivos: `between_tools` protege o teto de 4 mil tokens de saída, e a versão do `@langchain/anthropic` que conhece o 5.6 ainda não cumpre os 14 dias. A tabela de preços já inclui o 5.6; a troca é por variável de ambiente, depois de um `eval:live` comparando os dois. Se quiser o 5.6 desde já, a Q1 da spec e o `.env.example` mudam.
- **D2 — Autenticação do console.** A spec pede "sessão repassada pelo console", mas `lever_agents` não lê `sessions` nem `users`. **Recomendação:** a do console: token de serviço compartilhado mais `X-Lever-User-Id`, com asserção assinada de curta duração por usuário na 005.
  - **Regras:** token com no mínimo 32 caracteres, comparado em tempo constante; papel conferido a cada request; o header só é lido depois de validar o token. A rota do guardião ignora o header.
  - **O que um token vazado permite**, para quem alcança a porta e conhece o uuid de um membro do projeto: ler pareceres e fazer perguntas sobre os experimentos dele, inclusive nas conversas dele; criar pareceres e gastar o teto diário de cada projeto alcançado; disparar o guardião, que pode criar pedidos de rollback.
  - **O que não permite:** aprovar pedidos ou mudar experimentos (o papel do banco não escreve neles e a aprovação exige sessão no console), nem ler usuários, sessões ou API keys.
  - **Contenção:** serviço só na rede interna, uuid do usuário no log de cada request, rotação trocando a variável nos três processos.
  - **Alternativa barata:** um token só para o console. Impede que o job de análise se passe por usuários, mas não reduz o dano se o token do console vazar.
- **D3 — `GET /v1/reports/:id` sem parecer pronto.** A rota devolve `AgentReport`, que não existe enquanto o parecer está `pending` ou `failed`. **Recomendação:** 200 com `AgentReport` quando `ready`; nos demais casos, 409 `conflict` com o status em `details`. Nenhum contrato muda, e o console não depende da rota.
- **D4 — Primeiro token em 3 s (NFR-002).** O AC-5.2 proíbe exibir trecho reprovado e a seção 8.1 põe `verifyGrounding` antes de `stream`. O primeiro token só sai com a resposta inteira pronta, então a meta de 3 s não é realista.
  - (a) Verificar tudo e só então enviar.
  - (b) Verificar e enviar frase a frase. Exige que o modelo emita as citações antes de cada frase e pode mostrar uma resposta que depois é retirada.
  - (c) Transmitir na hora e apagar se reprovar. Exibe número não conferido, contra o AC-5.2.
  - **Recomendação:** (a), com uma alteração sua na NFR-002: "cabeçalhos do stream em menos de 1 s; resposta verificada completa em menos de 20 s (p95)". O serviço abre o stream logo após a admissão e envia keep-alive; a tela mostra "Analisando…". A execução do chat tem prazo total de **25 s**, porque o console desiste após 30 s sem evento.
- **D5 — Teto de tokens.** **Recomendação:** contar o total da execução, somando todas as chamadas: entrada inclui cache lido e gravado, saída inclui raciocínio. `max_tokens` de cada chamada é a saída restante. A entrada só é conhecida depois da resposta, então a execução pode passar do teto em **uma** chamada antes de virar `budget_exceeded`. O guardião não tem teto na spec: usa o do chat (15 mil/2 mil). Atenção para a `agents-graphs`: um laço de 6 chamadas reenvia o contexto a cada volta e estoura 15 mil se o prompt passar de ~2 mil tokens.
- **D6 — Teto diário com reserva.** Somar só o custo gravado deixa execuções simultâneas passarem do teto, e a US-6 diz "nunca". **Recomendação:** admissão numa transação com `pg_advisory_xact_lock` por projeto: custo gravado no dia, mais a reserva de cada execução `running`, mais a reserva da nova, tem de caber no teto. A reserva é o custo máximo do tipo de execução (parecer no 5.5: US$ 0,115). O dia vira à meia-noite UTC. Consequência: com US$ 2, pedidos começam a ser negados pouco antes de US$ 2 gastos.
- **D7 — `analysis_run.excludedUsers`.** O contrato permite citar esse campo e a seção 8.2 o lista em `getAnalysisRun`, mas `analysis_runs` **não tem** essa coluna: ela existe só em `srm_checks`. **Recomendação:** `getAnalysisRun` devolve o valor do `srm_checks` da mesma execução e experimento, e o verificador aceita a citação pelas duas fontes.
- **D8 — Regras do verificador.** **Recomendação:**
  - **Escopo:** cada `finding` confere com as próprias citações. O AC-2.1 exige citação para todo número, mas o schema não tem citações em `summary` nem em `caveats`: eles conferem com a união das citações dos findings. Na prática, um número só entra no resumo se algum achado o cita, e a pessoa encontra o link no achado. Evita mudar o contrato e a tela; a alternativa é acrescentar `citations` aos dois campos.
  - **Citação:** precisa apontar para um registro lido nesta execução, com `value` igual ao gravado. Citação inválida reprova mesmo sem uso no texto.
  - **Arredondamento:** meia unidade da última casa exibida. Inteiros são exatos, e valor diferente de zero não pode aparecer como `0`.
  - **Unidade:** `%` vale para proporções e efeito relativo; `p.p.` para efeito absoluto e intervalo de métricas de proporção. `1,2%` para um efeito absoluto de 1,2 p.p. reprova.
  - **Sinal:** valor negativo exige sinal ou palavra de queda na mesma oração ("queda de 1%"); valor positivo com palavra de queda reprova.
  - **Isentos:** identificadores lidos pelas ferramentas (`v2`, chaves, nomes de métrica) e datas iguais a uma data lida.
  - **Por extenso:** frações, multiplicativos ("metade", "o dobro") e número com unidade ("doze por cento") reprovam; contagens simples ("duas variantes") passam.
  - **Limites aceitos:** o verificador não sabe se a frase atribui o número à métrica certa. Isso fica para o eval set.
- **D9 — Números lidos que não podem ser citados.** `CITATION_FIELDS` não cobre métricas offline de modelos, pesos das variantes nem contagens de `observed`/`expected`. "Intervalo de 95%" também reprova, porque 95% é derivado de α. **Recomendação:** as ferramentas devolvem esses campos, como a 8.2 pede, marcados como `notCitable`, e o texto que os repetir reprova. Citar métricas offline exige uma fonte `model_version` em `packages/schemas`, em mudança futura.
- **D10 — `force`, parecer falho e parecer preso.**
  - `force: false` devolve, com 200, o parecer **mais recente** para o mesmo experimento, ambiente, análise e prompt, em qualquer status e forçado ou não. Sem isso, um clique repetido durante uma nova tentativa receberia o parecer `failed` antigo, que é o único não forçado.
  - `force: true` sempre cria parecer e execução novos, também com outro em andamento. O anterior fica como histórico.
  - **Preso após queda:** a execução tem prazo de 4 minutos, com `AbortSignal`. Passados 5 minutos do início, uma execução `running` é órfã: no boot, a cada minuto e no início de cada pedido do mesmo experimento, o serviço marca execução e parecer como `failed`/`interrupted` e libera a reserva de orçamento. O `force: true` que o console envia após 5 minutos encontra o preso já encerrado.
  - A finalização só vale se a execução ainda estiver `running`: um processo lento não ressuscita um parecer dado como falho.
  - No encerramento normal, o serviço espera `AGENTS_SHUTDOWN_GRACE_MS` e marca o resto como `interrupted`, sem esperar os 5 minutos.
- **D11 — Código de erro do chat reprovado.** O evento `error` exige um código de `ERROR_CODES`, e não há um para grounding. **Recomendação:** acrescentar `grounding_failed` (D12). Os demais: `service_unavailable` para falha ou prazo do LLM, e `internal` para teto de tokens da execução, já que `budget_exhausted` faria a tela falar do orçamento diário. Sem a D12, a reprovação sai como `internal`; a tela mostra a mesma mensagem genérica nos dois casos.
- **D12 — PR preparatório em `packages/schemas`.** Reúne o que os dois planos precisam:

  | Mudança                                                                             | Quem usa                           | Sem ela                                                    |
  | ----------------------------------------------------------------------------------- | ---------------------------------- | ---------------------------------------------------------- |
  | `createConversationRequestSchema = z.object({ environment: environmentKeySchema })` | os dois                            | schema local duplicado nos dois lados                      |
  | `done` em `chatStreamEventSchema` com `data: z.object({}).optional()`               | os dois                            | funciona, mas o contrato não descreve o `data: {}` enviado |
  | `grounding_failed` em `ERROR_CODES` e `ERROR_HTTP_STATUS` (500; só aparece no SSE)  | `agents-core` emite, console exibe | `internal`                                                 |

  **Recomendação:** um PR pequeno, `feat(schemas): complete the agents contracts`, só com `packages/schemas` e seus testes, feito **antes** de criar as duas worktrees. Ordem: aprovar os planos, mesclar o PR, criar `agents-core` e `console-004` a partir da `main`. São mudanças aditivas, sem migration. `packages/db` não precisa de nada. Se você preferir não fazer o PR, vale a coluna "Sem ela" e nada bloqueia.

- **D13 — `.env.example`.** **Recomendação:** corrigir o comentário de `AGENTS_SERVICE_TOKEN`, que hoje cita só o job de análise, e acrescentar, comentadas, `AGENTS_HOST` (`0.0.0.0`, como os outros serviços), `AGENTS_LLM_TIMEOUT_MS` (30000) e `AGENTS_SHUTDOWN_GRACE_MS` (10000). O arquivo era escopo da `base-004`, já mesclada.

### Técnicas (sigo a recomendação se não houver objeção)

- **D14 — `LlmClient` sobre `@langchain/anthropic`** (Q1), com saída estruturada por `output_config.format`. O padrão do `withStructuredOutput` (`functionCalling`) não serve: no 5.5 o LangChain deixa de forçar a ferramenta, e no 5.6 envia um `tool_choice` que a API recusa com 400. `effort` sempre explícito, sem `temperature`.
- **D15 — Dois pools de conexão.** Drizzle usa `postgres`; o checkpointer oficial exige `pg`. **Recomendação:** um pool `pg` pequeno (máximo 3) só para o checkpointer, com o mesmo login. É a única exceção ao "só por Drizzle" da FR-007. `setup()` nunca é chamado.
- **D16 — LangSmith desligado.** `langsmith` vem como dependência do `@langchain/core`. **Recomendação:** o boot falha se `LANGSMITH_TRACING` ou `LANGCHAIN_TRACING_V2` for `true` (Q7).
- **D17 — ADRs.** A spec prevê ADR-016 (grounding) e ADR-018 (`LlmClient`), sem dizer quem escreve. **Recomendação:** esta worktree escreve as duas; a ADR-017 fica com a `console-004`.

## 2. Arquivos

| Arquivo                                                                                     | Responsabilidade                                                                   |
| ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `services/agents/{package.json,tsconfig*.json,eslint.config.js,vitest.config.ts,README.md}` | Pacote `@lever/agents`, no molde de `services/recommendation`                      |
| `src/env.ts`                                                                                | `agentsEnvSchema`; chave obrigatória só em `live`; D2, D13 e D16                   |
| `src/app.ts`, `src/main.ts`, `src/telemetry.ts`                                             | `buildApp(deps)`, composição e encerramento, OTel pré-carregado                    |
| `src/metrics.ts`, `src/tracing.ts`                                                          | Métricas da seção 11; `withSpan` e atributos `gen_ai.*`                            |
| `src/auth.ts`                                                                               | `requireServiceToken`, `requireConsoleUser` (token e header), `requireProjectRole` |
| `src/llm/types.ts`                                                                          | `LlmClient`, `LlmRequest`, `LlmResponse`, `LlmError`                               |
| `src/llm/{anthropic,fake,recorded,create}.ts`                                               | Implementações e a escolha por `AGENTS_LLM_MODE`                                   |
| `src/llm/{request-hash,pricing}.ts`                                                         | Hash canônico do pedido; preços por modelo em micros de dólar                      |
| `src/tools/{context,registry,ledger,serialize}.ts`, `src/tools/<ferramenta>.ts`             | Escopo fixo, as 7 ferramentas, valores lidos, delimitação de dados                 |
| `src/grounding/{extract,verify,report}.ts`                                                  | Extração de números, conferência, aplicação ao parecer                             |
| `src/budget/{run-budget,daily-budget}.ts`                                                   | Teto por execução e admissão diária                                                |
| `src/runs/{run-store,run-context,background,stale-runs}.ts`                                 | Ciclo de vida de `agent_runs`, contexto dos grafos, tarefas e órfãs                |
| `src/checkpointer.ts`                                                                       | `PostgresSaver` no schema `langgraph`                                              |
| `src/graphs.ts`                                                                             | Interface `GraphRunners`, só tipos                                                 |
| `src/routes/{reports,guardian,conversations}.ts`, `src/sse.ts`                              | Rotas da seção 10 e formato SSE                                                    |
| `test/**`                                                                                   | Suítes, `global-setup.ts`, `anthropic-stub.ts` (servidor HTTP local)               |
| `infra/prometheus/prometheus.yml`                                                           | Job `agents` em `host.docker.internal:4400`                                        |
| `.env.example`, `.prettierignore`                                                           | D13; `services/agents/evals/recordings/` fora do Prettier                          |
| `docs/adr/0016-*.md`, `docs/adr/0018-*.md`, `docs/adr/README.md`                            | D17                                                                                |

Os serviços do repositório rodam no host, sem Dockerfile nem entrada no compose, e o CI já executa `pnpm test` em todo pacote. Por isso, nem compose nem `ci.yml` mudam.

**Dependências verificadas:**

| Pacote                                     | Versão          | Publicada em               |
| ------------------------------------------ | --------------- | -------------------------- |
| `@langchain/anthropic`                     | 1.6.8           | 08/12/2026                 |
| `@langchain/core`                          | 1.5.3           | 08/12/2026                 |
| `@langchain/langgraph`                     | 1.7.7           | 03/12/2026                 |
| `@langchain/langgraph-checkpoint`          | 1.2.3           | 17/11/2026                 |
| `@langchain/langgraph-checkpoint-postgres` | 1.2.0           | 01/12/2026                 |
| `@anthropic-ai/sdk`                        | 1.18.0          | 07/12/2026                 |
| `pg` / `@types/pg`                         | 8.23.1 / 8.23.1 | 30/09/2026 e 17/08/2026    |
| `@opentelemetry/sdk-trace-base` (dev)      | 2.12.0          | 06/10/2026, já no lockfile |

As demais seguem as versões de `services/recommendation`.

## 3. Tarefas

### T1 — `feat(agents): scaffold the service with env, health and metrics`

- [ ] Pacote, `env.ts`, `metrics.ts`, `app.ts`, `main.ts` e job do Prometheus. Métricas de negócio com os nomes exatos da seção 11; as HTTP usam `createHttpMetrics(registry, 'agents_')`.
- [ ] `/healthz` é só liveness, como nos outros serviços.
- [ ] Testes:
  - `004/FR-001: healthz answers ok and metrics exposes the series of section 11`
  - `004/FR-012: AGENTS_LLM_MODE accepts fake, recorded and live only`
  - `004/FR-012: live mode requires ANTHROPIC_API_KEY and the other modes do not`
  - `004/FR-001: the service token must have at least 32 characters`
  - `004/NFR-007: startup fails when LangSmith tracing is enabled`

### T2 — `feat(agents): add OpenTelemetry spans for graphs, tools and LLM calls`

- [ ] `telemetry.ts` como na recommendation, ignorando `/metrics` e `/healthz`; continua o trace do `traceparent` que o console envia. `tracing.ts` com `withSpan` para execução, nó, ferramenta e LLM.
- [ ] Atributos do LLM: `gen_ai.operation.name`, `gen_ai.provider.name`, `gen_ai.request.model`, `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`. Conteúdo só com `AGENTS_TRACE_PROMPT_CONTENT=true`, e nunca o texto do usuário do chat (seção 8.3).
- [ ] Testes, com exportador em memória:
  - `004/NFR-008: a run produces nested spans for node, tool and LLM call`
  - `004/NFR-008: LLM spans carry gen_ai attributes and no prompt content by default`
  - `004/NFR-008: a failing span records the error and rethrows it`

### T3 — `feat(agents): authenticate console users and the analysis job`

- [ ] `auth.ts` conforme a D2. Ordem: token (401), uuid do usuário (401), recurso do projeto, papel. Sem vínculo com o projeto a resposta é 404, para não revelar que o recurso existe; com papel insuficiente, 403.
- [ ] Testes, com o login real criado por `ensureAgentsLogin`:
  - `004/FR-001: requests without a valid service token get 401`
  - `004/FR-001: user routes require a valid X-Lever-User-Id and ignore any user id in the body`
  - `004/AC-1.1: a viewer cannot request a report and an editor can`
  - `004/FR-001: a user outside the project gets 404`
  - `004/FR-001: a role change applies to the next request`
  - `004/NFR-007: the service token never reaches the logs`

### T4 — `feat(agents): add the LlmClient with Anthropic, fake and recorded implementations`

- [ ] `AnthropicLlmClient`:
  - uma instância de `ChatAnthropic` por chamada, porque `maxTokens` passado em `withConfig` é ignorado (verificado);
  - schema por `z.toJSONSchema` e `transformJSONSchema` do SDK; a resposta é validada de novo com Zod, já que a API não garante limites de tamanho;
  - confere o stop reason antes de ler o conteúdo; mensagens do modelo voltam inteiras, com os blocos `thinking`;
  - `AbortSignal` com o prazo total, `maxRetries: 1`, spans do SDK desligados para não duplicar os da T2.
- [ ] Motivos de `LlmError`: `timeout`, `rate_limited`, `provider_error`, `refusal`, `truncated`, `invalid_output`, `recording_missing`. Se houve resposta, o erro **leva o `usage`**, porque a chamada foi cobrada.
- [ ] `FakeLlmClient`: roteiro por nó, em que cada passo é resposta, erro ou função do pedido. Roteiro esgotado é erro.
- [ ] `RecordedLlmClient`: lê `evals/recordings/<hash>.json`. Gravação ausente é erro e **nunca** cai para a rede. `RecordingLlmClient` grava a partir do real; o comando que o usa é da `agents-graphs`.
- [ ] Hash: SHA-256 do JSON canônico de modelo, `effort`, `thinking`, mensagens, ferramentas e schema. `maxOutputTokens`, `signal` e ids de execução ficam de fora.
- [ ] Testes:
  - `004/FR-012: the client is chosen by AGENTS_LLM_MODE`
  - `004/FR-012: structured output is sent as output_config.format without tool_choice or sampling parameters`
  - `004/FR-012: thinking blocks are sent back unchanged with tool results`
  - `004/AC-6.1: usage separates uncached input, cache read, cache write and output tokens`
  - `004/NFR-010: timeout, 429, 5xx, refusal, truncation and invalid output map to LlmError reasons`
  - `004/AC-6.1: a refused or invalid response still reports its usage`
  - `004/FR-011: a recorded response is replayed by request hash`
  - `004/FR-011: a missing recording fails without any network call`
  - `004/FR-011: the hash ignores key order and output limit and changes with prompt, model or schema`

### T5 — `feat(agents): add the read-only tools with server-side scope`

- [ ] `ToolContext = { projectId, environmentId, experimentId, analysisRunId }`, montado pelo servidor. Todas as ferramentas têm schema de entrada **vazio e estrito**.
- [ ] As sete da seção 8.2, com projeção explícita de colunas. Cada leitura registra no `ReadLedger` os valores citáveis, as datas e os identificadores.
- [ ] `findLatestAnalysisRun`: a regra da tabela de acordo, idêntica à consulta de `apps/console/src/server/results.ts`.
- [ ] `serializeToolResult`: JSON entre delimitadores, com `<` escapado, para que dado do banco não feche o bloco (AC-5.4).
- [ ] Testes:
  - `004/AC-2.4: the registry holds exactly the seven tools of section 8.2`
  - `004/AC-5.3: tools take no arguments and reject any id sent by the model`
  - `004/AC-5.3: tools never return rows of another project, environment, experiment or analysis run`
  - `004/AC-2.4: getLatestResults returns the stored values unchanged with their resultId`
  - `004/AC-1.5: the latest run ignores failed runs and runs without results for this experiment`
  - `004/AC-5.4: text that imitates the delimiter stays inside the data block`
  - `004/AC-4.5: the service login reads through every tool and cannot update experiments`
  - `004/NFR-007: tool output has no personal data columns`

### T6 — `feat(agents): extract and normalize numbers from generated text`

- [ ] `extractNumbers(text, { identifiers, dates })` devolve valor, casas decimais, unidade, sinal e posição. Função pura.
- [ ] Formatos: `12,3%`, `12.3 %`, `0,123`, `0.123`, `12,3 p.p.`, `1.234`, `1,234`, `1.234,56`, `R$ 820,50`, `15 mil`, `1,2 milhão`, `1e-4`, sinal tipográfico `−`. Separador ambíguo (`1.234`) devolve as duas leituras; basta uma conferir.
- [ ] Testes em tabela:
  - `004/AC-2.2: normalizes pt-BR and en number formats`
  - `004/AC-2.2: an ambiguous separator yields both readings`
  - `004/AC-2.2: identifiers and dates read by the tools are not numbers`
  - `004/AC-2.2: a number glued to an unknown identifier is still extracted`
  - `004/AC-2.5: fractions, multiples and spelled numbers with a unit are extracted as unverifiable`

### T7 — `feat(agents): verify every number against the values read in the run`

- [ ] `verifyText` e `verifyReport` conforme a D8. O resultado lista **todos** os problemas, com código (`uncited`, `mismatch`, `wrong_unit`, `wrong_sign`, `unknown_record`, `citation_value`, `unverifiable`) e trecho, prontos para o nó `revise`.
- [ ] Testes, com os números das fixtures da `base-004`:
  - `004/AC-2.1: a number without a citation fails`
  - `004/AC-2.1: a citation of a record not read in this run fails`
  - `004/AC-2.1: a citation whose value differs from the stored one fails`
  - `004/AC-2.2: display rounding passes and a wrong last digit fails`
  - `004/AC-2.2: a non-zero p-value shown as zero fails`
  - `004/AC-2.2: an absolute effect written as a percentage fails and as p.p. passes`
  - `004/AC-2.2: a negative effect needs a minus sign or a decrease word`
  - `004/AC-2.5: the correct sum of users of two variants fails`
  - `004/AC-2.5: a 95% confidence level derived from alpha fails`
  - `004/AC-2.1: summary and caveats are checked against the citations of the findings`
  - `004/AC-2.3: the result lists every problem of the text`
  - `004/NFR-005: text without numbers passes`

### T8 — `feat(agents): enforce token and cost budgets per run and per day`

- [ ] `pricing.ts` em micros de dólar, inteiros, arredondados para cima. Modelo sem preço **impede o boot**, para nunca gastar sem contar.

  | Modelo (US$ por milhão)                  | Entrada | Cache gravado (5 min) | Cache lido | Saída |
  | ---------------------------------------- | ------- | --------------------- | ---------- | ----- |
  | `claude-sonnet-5-5`, `claude-sonnet-5-6` | 2       | 2,50                  | 0,10       | 10    |
  | `claude-haiku-5-5` (prompt até 100 mil)  | 0,10    | 0,125                 | 0,01       | 0,50  |
  | `claude-opus-5-5`                        | 4       | 5                     | 0,20       | 20    |

- [ ] `RunBudget`: `nextMaxOutputTokens()`, `record(model, usage)`, `BudgetExceededError`. `DailyBudget.admit()` conforme a D6.
- [ ] `RunStore`: insere `running` na transação da admissão, grava o uso **após cada chamada** e finaliza uma vez só. `input_tokens` é a entrada sem cache; `cache_tokens` soma leitura e gravação; `model` é o modelo principal, e o custo usa o preço de cada chamada.
- [ ] Guardião com teto esgotado: admitido com `llmAllowed: false`.
- [ ] Testes:
  - `004/NFR-004: report and chat runs use the ceilings of AGENT_BUDGETS`
  - `004/AC-6.2: a run past its ceiling ends as budget_exceeded and makes no further call`
  - `004/AC-6.1: a run records tokens, model, cost and trace id`
  - `004/AC-6.1: cost is priced per model and rounded up to whole micros`
  - `004/AC-6.3: concurrent admissions never reserve more than the daily budget`
  - `004/AC-6.3: the budget is per project and resets at midnight UTC`
  - `004/AC-6.3: the guardian is admitted without LLM when the budget is exhausted`
  - `004/AC-6.1: a run is finalized only once`

### T9 — `feat(agents): add the LangGraph checkpointer without setup`

- [ ] `createCheckpointer({ url })` devolve `{ saver, close }`, com schema `langgraph` (D15).
- [ ] Um teste compara a versão instalada do pacote com `LANGGRAPH_CHECKPOINT_VERSION`; subir uma sem a outra quebra o CI.
- [ ] Testes, com o login real e um grafo mínimo definido no teste:
  - `004/AC-5.5: a thread resumes from a new saver and pool`
  - `004/AC-5.5: threads do not see each other's state`
  - `004/AC-5.5: the installed checkpointer matches the version of migration 0006`
  - `004/FR-007: the checkpointer works with the lever_agents login and never calls setup`

### T10 — `feat(agents): add report routes and background runs`

- [ ] `POST /v1/experiments/:id/reports`, nesta ordem: auth, papel editor, ambiente, órfãs do experimento (D10), última execução (409), parecer existente (200), admissão (429), 202. Execução e parecer são inseridos na **mesma transação**: numa corrida, o `ON CONFLICT` desfaz tudo e a rota relê o existente, pois `lever_agents` não tem `DELETE` em `agent_runs`.
- [ ] `GET /v1/reports/:id` conforme a D3. `BackgroundRuns` e `StaleRuns` conforme a D10, com relógio injetado.
- [ ] Sem `GraphRunners` configurados, as rotas respondem 503 **antes** de criar qualquer linha. É o estado do `main.ts` até a `agents-graphs`.
- [ ] Testes, com executor falso:
  - `004/AC-1.1: an editor gets 202 and the report goes from pending to ready`
  - `004/AC-1.5: without a succeeded run the route answers 409 no_analysis_run and never calls the runner`
  - `004/AC-1.6: the report is stored with the analysis run it used`
  - `004/AC-1.7: the same run and prompt returns the existing report with 200`
  - `004/AC-1.7: two simultaneous requests create one report and one run`
  - `004/AC-1.7: without force the most recent report is returned, even failed or forced`
  - `004/AC-1.7: force creates a new report even while another is pending`
  - `004/AC-1.7: a report left pending by a crash is failed after five minutes and force creates a new one`
  - `004/AC-1.7: a late runner cannot finish a run already marked as interrupted`
  - `004/AC-2.3: a grounding failure stores failed with grounding_failed and no body`
  - `004/AC-6.3: an exhausted daily budget answers 429 budget_exhausted`
  - `004/NFR-010: a runner that throws marks the run and the report as failed and the service keeps serving`
  - `004/NFR-010: interrupted and stale runs become failed`

### T11 — `feat(agents): add guardian and chat routes with SSE`

- [ ] `POST /v1/guardian/runs`: token de serviço; 404 se a execução de análise não existe, 409 `conflict` se não está `succeeded`; responde 202 e segue em segundo plano.
- [ ] Conversas: criar exige papel `viewer` e o corpo `{ environment }`. Só o dono envia mensagens; para os demais, 404. A pergunta é salva antes da execução; a resposta, só depois de verificada.
- [ ] SSE com `reply.hijack()`, como em `services/decision`: erro anterior ao stream sai em JSON; cabeçalhos logo após a admissão; keep-alive até a resposta; prazo de 25 s (D4); códigos de erro da D11; `done` com `data: {}`; cliente que desconecta aborta a execução; `preClose` encerra os streams.
- [ ] Testes:
  - `004/AC-3.1: the guardian route takes the service token and answers 202 with the run id`
  - `004/AC-3.1: an unknown analysis run gets 404 and an unfinished one 409`
  - `004/AC-5.1: the stream sends token, citations and done with an empty data object, in order`
  - `004/AC-5.1: creating a conversation requires an environment`
  - `004/NFR-010: a chat past its deadline ends with service_unavailable`
  - `004/AC-5.2: a rejected answer sends only a grounding_failed error event and is not stored`
  - `004/AC-5.5: messages are stored per user and experiment`
  - `004/AC-5.3: another user's conversation answers 404`
  - `004/AC-6.3: an exhausted budget answers 429 as JSON before the stream starts`
  - `004/NFR-007: the question never appears in logs or spans`
  - `004/NFR-010: a client disconnect aborts the run`

### T12 — `docs(agents): document the service and record ADR-016 and ADR-018`

- [ ] README do serviço (como rodar com `db:agents-login`, modos de LLM, rotas, limites do verificador), ADRs (D17) e `.env.example` (D13).
- [ ] `pnpm install --frozen-lockfile && pnpm format:check && pnpm lint && pnpm typecheck && pnpm test` no monorepo.
- [ ] Subir o serviço com `AGENTS_LLM_MODE=fake` e conferir `/healthz`, `/metrics`, 401 e 503.

## 4. Interfaces para as próximas worktrees

```ts
// src/llm/types.ts
interface LlmClient {
  complete<T>(request: LlmRequest<T>): Promise<LlmResponse<T>>; // throws LlmError
}
interface LlmRequest<T> {
  node: string; // graph node: fake scripts, spans
  model: string;
  effort: 'low' | 'medium' | 'high';
  thinking?: 'adaptive' | 'between_tools'; // between_tools: claude-sonnet-5-5 only
  messages: BaseMessage[]; // append-only
  tools?: readonly AgentTool[];
  output: { name: string; schema: z.ZodType<T> };
  maxOutputTokens: number; // filled by RunContext
  signal: AbortSignal; // filled by RunContext
}
type LlmResponse<T> = { usage: LlmUsage; message: AIMessage } & (
  { kind: 'output'; output: T } | { kind: 'tool_calls'; toolCalls: readonly ToolCall[] }
);

// src/runs/run-context.ts: the only way a graph reaches the LLM, the tools and the budget
interface RunContext {
  runId: string;
  scope: ToolContext;
  llm: {
    complete<T>(r: Omit<LlmRequest<T>, 'maxOutputTokens' | 'signal'>): Promise<LlmResponse<T>>;
  };
  llmAllowed: boolean; // false: guardian with the daily budget exhausted
  tools: ToolRegistry; // run(name, args) records reads in the ledger
  verifyText(text: string, citations: readonly Citation[]): GroundingResult;
  verifyReport(report: Pick<AgentReport, 'summary' | 'findings' | 'caveats'>): GroundingResult;
  node<T>(name: string, work: () => Promise<T>): Promise<T>; // span
  logger: FastifyBaseLogger;
}
type GroundingResult = { ok: true } | { ok: false; problems: readonly GroundingProblem[] };

// src/graphs.ts: implemented by agents-graphs and passed to buildApp by main.ts
interface GraphRunners {
  report: {
    promptVersion: string;
    run(
      ctx: RunContext,
    ): Promise<
      { status: 'ready'; report: AgentReport } | { status: 'failed'; reason: 'grounding_failed' }
    >;
  };
  guardian: {
    promptVersion: string;
    run(ctx: RunContext, input: { analysisRunId: string }): Promise<{ outcome: AgentRunOutcome }>;
  };
  chat: {
    promptVersion: string;
    run(
      ctx: RunContext,
      input: { threadId: string; question: string },
    ): Promise<
      | { status: 'answered'; text: string; citations: Citation[] }
      | { status: 'failed'; reason: 'grounding_failed' }
    >;
  };
}
```

**O core garante:** orçamento, uso, métricas, spans e status final. `BudgetExceededError` e `LlmError` podem subir sem tratamento; o core os converte em status e motivo.

**A `agents-graphs` faz:** grafos, prompts, `promptVersion`, aplicação de `rules.ts`, criação do `agent_action_requests` com `expires_at`, roteiros do modo `fake`, harness e gravações. Um guardião percorre os experimentos `running` do ambiente e pede ao core um escopo por experimento.

**`console-004`:** a tabela de acordo da seção 1. **`analysis-hook`:** `POST /v1/guardian/runs` com `AGENTS_SERVICE_TOKEN`.

## 5. Cobertura

| Critério / requisito                   | Nesta etapa                           | Fica para                                |
| -------------------------------------- | ------------------------------------- | ---------------------------------------- |
| AC-1.1, AC-1.5, AC-1.7                 | rotas (T3, T5, T10)                   | `agents-graphs` (conteúdo)               |
| AC-1.2, AC-1.4                         | —                                     | `agents-graphs`                          |
| AC-1.3                                 | —                                     | `rules.ts` (autor), `agents-graphs`      |
| AC-1.6                                 | gravação (T10)                        | `console-004` (aviso)                    |
| AC-2.1, AC-2.2, AC-2.4, AC-2.5         | T5, T6, T7                            | —                                        |
| AC-2.3                                 | lista de problemas e status (T7, T10) | `agents-graphs` (nó `revise`)            |
| AC-3.1                                 | rota (T11)                            | `analysis-hook`, `agents-graphs`         |
| AC-3.2 a AC-3.6                        | `llmAllowed` e `LlmError` (T4, T8)    | `rules.ts` (autor), `agents-graphs`      |
| AC-4.1 a AC-4.4, AC-4.6                | —                                     | `console-004`, `agents-graphs`           |
| AC-4.5                                 | login real do serviço (T5)            | —                                        |
| AC-5.1, AC-5.2                         | rota e SSE (T11)                      | `agents-graphs`, `console-004`           |
| AC-5.3                                 | escopo e dono da conversa (T5, T11)   | `agents-graphs` (recusa do supervisor)   |
| AC-5.4                                 | delimitação (T5)                      | `agents-graphs` (caso do eval set)       |
| AC-5.5                                 | mensagens e checkpointer (T9, T11)    | `agents-graphs` (grafo do chat)          |
| AC-6.1 a AC-6.3                        | T8, T10, T11                          | —                                        |
| FR-001, FR-004, FR-007, FR-010, FR-012 | T1 a T11                              | —                                        |
| FR-011                                 | reprodução e gravação (T4)            | `agents-graphs` (eval set)               |
| NFR-001 a NFR-003, NFR-006             | histograma (T1)                       | `agents-graphs`, `quality-004` (medição) |
| NFR-004, NFR-005, NFR-007 a NFR-010    | T1 a T11                              | `agents-graphs` (prompts e eval set)     |

## 6. Fora desta etapa

- Grafos, prompts, `rules.ts`, eval set, gravações e comandos `eval`, `eval:live` e de regravação.
- Console, job de análise e dashboard `Lever / Agentes` (`quality-004`).
- Dockerfile e deploy (spec 005).
- Limite de requisições por usuário: a spec não pede; o teto diário limita o gasto.

## 7. Verificações feitas para este plano (23/12/2026)

- **Modelos, preços e aposentadoria:** documentação oficial em `platform.claude.com` (visão geral de modelos, preços, descontinuações, página do Sonnet 5.6) e a skill `claude-api`.
- **Pacotes:** versões e datas no registro do npm; código do `@langchain/anthropic` 1.6.8 e do `checkpoint-postgres` 1.2.0; documentação do LangChain e do LangGraph no Context7.
- **Comportamento do LangChain:** pedidos capturados num servidor HTTP local, com as versões acima. Confirmado: formato de `output_config`, `tool_choice` forçado pelo `withStructuredOutput` padrão no 5.6, `maxTokens` ignorado em `withConfig`, volta dos blocos `thinking`, `input_tokens` do LangChain já com o cache somado e `usage` presente em recusa, em truncamento e em `schema_enforcement_failed`.
- **Não verificado:** nenhuma chamada à API real (sem chave), portanto sem latência, qualidade ou consumo reais dentro dos tetos. O checkpointer com o papel `lever_agents` também não foi executado, porque o Docker não estava ativo; a T9 cobre isso.
