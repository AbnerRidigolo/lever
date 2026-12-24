# Plano — Spec 004, etapa `console-004` (worktree de ordem 2)

> **Para agentes:** use a skill `superpowers:subagent-driven-development` (recomendada) ou `superpowers:executing-plans` para executar este plano tarefa a tarefa. Os passos usam caixas (`- [ ]`) para acompanhar o progresso.

| Campo       | Valor                                                                                                        |
| ----------- | ------------------------------------------------------------------------------------------------------------ |
| Spec        | `specs/004-agentes/spec.md` (aprovada em 23/12/2026, Q1 a Q13 como recomendado)                              |
| Etapa       | `console-004` (seção 13, ordem 2): aba "Parecer", chat (SSE), fila de aprovações e Server Action de rollback |
| Status      | **Aprovado em 24/12/2026** (D1 a D11, como recomendado; ver ajustes abaixo)                                  |
| Escopo      | `apps/console` e, só pela dependência da D10, `pnpm-lock.yaml`                                               |
| Depende de  | `base-004` mesclada (contratos, tabelas `agent_*`, `agent_action_request` auditado, fixtures)                |
| Desbloqueia | `quality-004` (E2E com o serviço real)                                                                       |

**Ajustes na aprovação:**

- `createConversationRequestSchema`, `data: {}` no `done` e `grounding_failed` já vêm de `packages/schemas` (D12 do `plan-agents-core.md`); não criar o schema local da D4.
- O parser de SSE ignora linhas de comentário (`: keep-alive`), com teste na T8.
- Esta worktree escreve a ADR-017 (agentes só propõem), junto da T7.

**Objetivo:** dar ao console, sem tocar em `packages/schemas`, `packages/db` nem criar migration:

- a aba "Parecer" em `experiments/[id]/results`, com citações que levam à célula e a destacam;
- o chat do experimento num painel lateral da mesma página, por SSE;
- a página `projects/[slug]/approvals`, onde o editor aprova ou recusa pedidos;
- a Server Action que executa o rollback aprovado, com ação, decisão, auditoria e nova configuração na mesma transação.

**Nada aqui é reservado ao autor.** O console não decide se uma proteção piorou, não corrige `recommendation` e não calcula nem compara estatística: mostra o que está gravado.

**Arquitetura:**

- **Leitura pelo banco, geração pelo serviço.** Pareceres, conversas e pedidos são lidos via Drizzle em `src/server/`, com `requireRole(ctx, where, 'viewer')`. Só três chamadas vão ao serviço: pedir parecer, criar conversa e enviar mensagem (D3). Com o serviço fora do ar, pareceres prontos, histórico e aprovações continuam funcionando.
- **Cliente do serviço.** `src/server/agents-client.ts` é o único arquivo que lê o token e chama `LEVER_AGENTS_URL`. Valida toda resposta com Zod e traduz falhas em `DomainError`.
- **Chat.** Um Route Handler `POST` autentica, confere a posse da conversa, chama o serviço e reemite os eventos validados. É exceção à regra "mutações via Server Actions": o cliente do Next despacha Server Actions uma por vez, e aqui a resposta é um stream.
- **Rollback.** `transitionExperiment` é dividido: o corpo vira `applyTransition(m, ...)`, que roda dentro de uma `Mutation` já aberta. O botão "Concluir" e a aprovação passam a usar exatamente o mesmo código.

### Fatos do Next.js 16.4.2 conferidos

Fonte: documentação embarcada em `node_modules/next/dist/docs` (mesma versão instalada), Context7 (`/vercel/next.js`) e código do pacote.

| Fato                                                                                                   | Consequência                                                                |
| ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| Route Handlers transmitem com `new Response(ReadableStream)`, uso citado para SSE                      | Dispensa Pages Router e biblioteca                                          |
| Proxies como o nginx seguram o stream; `X-Accel-Buffering: no` desliga                                 | Cabeçalho enviado pela rota                                                 |
| gzip pode segurar trechos; o `compression` embarcado não comprime com `Cache-Control: no-transform`    | `Cache-Control: no-cache, no-transform`                                     |
| Server Actions comparam `Origin` com `Host`; a documentação não atribui essa checagem a Route Handlers | A rota do chat confere `Origin` e `Content-Type` por conta própria          |
| Depois do primeiro byte, o status HTTP não muda                                                        | Falha antes do stream vira status e `ApiError`; depois, vira `event: error` |
| `request.signal` do Route Handler vem do fechamento da resposta Node                                   | É repassado ao `fetch` do serviço para cancelar a execução                  |
| `params` é uma `Promise`                                                                               | `await params` na rota                                                      |

## Restrições globais

- TypeScript estrito, sem `any`, exports nomeados (`export default` só em `page.tsx`). Zod em toda fronteira: ambiente, corpo da rota, respostas e eventos do serviço, e os `jsonb` `body` e `citations`, cujo tipo no Drizzle (`$type`) não é validado.
- **`AGENTS_SERVICE_TOKEN` nunca sai do servidor:** sem prefixo `NEXT_PUBLIC_`, sem prop, sem log, sem repasse de cabeçalhos ou corpo de erro do serviço. O `fetch` usa `redirect: 'error'`, para não levar o token a outro host.
- **Texto do LLM é dado.** Só como nó de texto do React: sem `dangerouslySetInnerHTML`, sem Markdown, sem transformar URL em link. Todo `href` é montado pelo servidor a partir de registros encontrados no projeto, nunca de texto gerado.
- Pergunta, resposta e justificativa não vão para logs nem traces (8.3); logs levam ids e códigos.
- Testes citam `004/AC-x.y`. Integração com Postgres real via Testcontainers, nunca mock do banco. A suíte já define `hookTimeout: 180_000`; todo `beforeAll`/`afterAll` novo que sobe servidor ou semeia banco passa também o tempo explícito.
- **Nenhum teste depende da velocidade do runner:** sem `sleep` nem limite de duração em asserção. Os tempos limite do cliente são injetáveis, e o falso é controlado por promessas ("libere o próximo evento"). No E2E, só asserções com espera do Playwright.
- **Nenhum teste depende de build opcional:** Vitest não usa `.next`, `services/agents` nem `dist` além dos pacotes que `^build` já produz. O E2E usa o `next start` que a task `test:e2e` já constrói.
- Cada tarefa é um commit, teste primeiro, com `lint`, `typecheck` e `test` verdes.
- Código e commits em inglês; plano e textos da UI em português.

## Foco da revisão

1. **Transação do rollback (T7).** Decisão, transição, status de modelos, duas entradas de auditoria e versão de configuração entram juntas ou não entram.
2. **Ordem dos locks.** Sempre experimento, depois pedido. `deleteExperiment` já trava o experimento e só então o `CASCADE` alcança o pedido; a ordem inversa permitiria deadlock.
3. **Expiração gravada.** `runMutation` desfaz tudo se houver exceção. Ao encontrar um pedido vencido, a mutação precisa gravar `expired`, **retornar** o resultado e só fora da transação lançar o `conflict`.
4. **Token e identidade (T1, T8).** O `userId` enviado ao serviço vem sempre da sessão, nunca do corpo.
5. **Trecho reprovado não fica na tela (T9).** Um `event: error` apaga os tokens já mostrados daquela resposta.

---

## 1. Decisões que preciso que você aprove

- **D1 — O que é `stopped`.** O AC-4.2 manda o experimento para `stopped`, "a mesma transição que o editor faria à mão", mas a 001 (AC-3.5) só tem `draft`, `running`, `paused` e `completed`. Tanto `paused` quanto `completed` servem 100% controle.
  - (a) `completed`: encerra, preenche `ended_at` quando nenhum outro ambiente está ativo e devolve modelos `in_experiment` a `candidate` (003). É final naquele ambiente.
  - (b) `paused`: permite retomar, mas o experimento não está encerrado.
  - **Recomendação:** (a), só no ambiente do pedido. A tela diz que não dá para retomar e pede confirmação.
- **D2 — Autenticação do console no serviço.** O FR-001 fala em "sessão repassada pelo console", mas o papel `lever_agents` não lê `sessions` nem `users`, e o `.env.example` descreve `AGENTS_SERVICE_TOKEN` como token do job de análise.
  - (a) `Authorization: Bearer <AGENTS_SERVICE_TOKEN>` mais `X-Lever-User-Id: <uuid>`. O serviço confere o papel em `project_members`. Quem tem o token pode se passar por qualquer usuário, inclusive o job de análise.
  - (b) Token próprio do console, com o mesmo cabeçalho. Separa os dois chamadores, mas exige variável nova.
  - (c) Asserção assinada de curta duração por usuário. Mais segura, com mais código nos dois lados.
  - **Recomendação:** (a) nesta fase, com o serviço só na rede interna, e (c) na 005. **Precisa ser igual ao que a `agents-core` implementar.** O console repete a checagem de papel antes de chamar.
- **D3 — De onde o console lê o parecer.** `GET /v1/reports/:id` devolve só `AgentReport`, sem lugar para `pending`, `failed` ou motivo. **Recomendação:** ler `agent_reports` e `agent_runs` pelo Drizzle, como a seção 10 já faz com os pedidos. Não muda contrato e funciona com o serviço parado.
- **D4 — Contrato para criar conversa.** `agent_conversations.environment_id` é obrigatório, mas a rota da seção 10 não tem corpo, e `packages/schemas` não tem schema para isso. **Recomendação:** enviar `{ environment }`, com schema local no console. A `agents-core` precisa aceitar o mesmo corpo. Mudança desejada em `packages/schemas`, não feita aqui: `createConversationRequestSchema = z.object({ environment: environmentKeySchema })`.
- **D5 — `event: done` sem `data`.** `chatStreamEventSchema` define `done` sem `data`, e um parser SSE padrão descarta evento sem `data` (o do SDK faz isso). **Recomendação:** o parser do console aceita `done` com ou sem `data`, e a rota sempre emite `data: {}`. Pedir à `agents-core` que também emita `data: {}`.
- **D6 — Como a citação destaca a célula.** **Recomendação:** abas por URL (`?tab=results|report`). A citação é um link para `?env&adjust&tab=results&cite=<resultId>.<field>#cite`, e o servidor renderiza a célula com destaque e `id="cite"`. Funciona sem JavaScript e testa-se sem navegador. `adjust` segue o `cuped` da linha citada. Sem célula própria:
  - `pValueAdjusted` em proteção ou `pValue` nas demais métricas: destaca a linha, e a citação mostra nome e valor do campo;
  - `srm_check`, `analysis_run` e `experiment_plan`: a citação mostra campo e valor, sem link;
  - resultado de análise anterior: valor com o selo "análise anterior", sem link;
  - registro não encontrado no experimento: "fonte indisponível", sem link.
- **D7 — Experimento já parado quando o editor aprova.** **Recomendação:** aprovar vale quando `canTransition(status, 'completed')`, isto é, em `running` e `paused`, como à mão. Em `completed` ou `draft`, responder `conflict`, sem mudar nada; o pedido segue `pending` e a tela oferece só "Recusar". Marcar `approved` sem ter executado nada seria auditoria falsa.
- **D8 — Pedido vencido.** **Recomendação:** `expires_at <= agora` aparece como expirado mesmo com `pending` no banco. A leitura nunca grava; a tentativa de decidir grava `expired`, sem `decided_by`, e responde `conflict`. Sem auditoria, porque ninguém decidiu e `audit_log.actor_id` exige uma pessoa. A linha fica `pending` até alguém tentar decidir ou o guardião criar outro pedido (D7 do `base-004`).
- **D9 — Parecer preso ou falho.** O AC-1.7 devolve o parecer existente, então repetir sem `force` devolveria o mesmo `failed`. **Recomendação:** o servidor envia `force: true` quando o último parecer desta análise já terminou, ou está `pending` há mais de 5 minutos (serviço caiu no meio). Nos demais casos, `force: false`. A tela atualiza a cada 3 s enquanto está `pending` e para nesse mesmo limite.
- **D10 — Trace do console ao serviço.** A seção 11 pede o trace ligado. O console instrumenta `http`, não o `fetch`, e o Next não injeta `traceparent` nele. **Recomendação:** `propagation.inject` no cliente, com `@opentelemetry/api` 1.9.1 como dependência direta (versão já usada na loja e na recomendação). A alternativa, `@opentelemetry/instrumentation-undici`, está hoje numa linha de versões mais nova que a do repositório.
- **D11 — Configuração ausente.** **Recomendação:** `LEVER_AGENTS_URL` e `AGENTS_SERVICE_TOKEN` são opcionais no console, mas só valem juntas; uma sem a outra falha na validação. Sem as duas, o console funciona e mostra "Agentes não configurados". Torná-las obrigatórias derrubaria o console inteiro por um recurso acessório.

## 2. Comportamento em falhas

| Situação                                                         | Pedir parecer                                                             | Chat                                          | Pareceres prontos e aprovações |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------ |
| Sem configuração (D11)                                           | Botão desabilitado com aviso                                              | Campo desabilitado, histórico visível         | Normais                        |
| Conexão recusada, tempo limite, 5xx ou resposta fora do contrato | "Serviço de agentes indisponível. Tente de novo." (`service_unavailable`) | Mesma mensagem, 503; a pergunta fica no campo | Normais                        |
| 401 do serviço (token errado)                                    | Igual ao anterior, com log de erro                                        | Igual                                         | Normais                        |
| 409 `no_analysis_run`                                            | "Ainda não há análise concluída neste ambiente."                          | Não se aplica                                 | Normais                        |
| 429 `budget_exhausted`                                           | "O orçamento diário dos agentes acabou."                                  | Mesma mensagem                                | Normais                        |
| Stream cai sem `done`                                            | Não se aplica                                                             | A rota emite `error`; o trecho parcial some   | Normais                        |

Tempos limite: 5 s para criar parecer ou conversa, 10 s até os cabeçalhos do chat e 30 s sem nenhum evento.

## 3. Arquivos

| Arquivo (em `apps/console`)                                                                                  | Responsabilidade                                                                         |
| ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `src/server/env.ts`                                                                                          | Par opcional de variáveis (D11)                                                          |
| `src/server/agents-client.ts` (novo)                                                                         | `createReport`, `createConversation`, `sendMessage`; token, tempos, `traceparent`, erros |
| `src/lib/sse.ts` (novo)                                                                                      | Parser incremental e codificador dos eventos do chat, usados na rota e no navegador      |
| `src/server/results.ts`                                                                                      | `analysisRunId` na visão e `resultId` em cada linha                                      |
| `src/server/citations.ts`, `src/lib/citations.ts` (novos)                                                    | Busca dos registros citados no experimento; rótulo, valor formatado e link (puro)        |
| `src/server/reports.ts` (novo)                                                                               | `getExperimentReport` e `requestReport`                                                  |
| `src/server/action-requests.ts` (novo)                                                                       | `listActionRequests` e `decideActionRequest`                                             |
| `src/server/experiments.ts`                                                                                  | Extração de `applyTransition`                                                            |
| `src/server/chat.ts` (novo)                                                                                  | `getConversation` e `handleChatRequest` (lógica da rota, testável sem Next)              |
| `src/server/action.ts`                                                                                       | `apiContext()`: sessão para Route Handler, sem redirecionar                              |
| `src/app/actions/agents.ts` (novo)                                                                           | `requestReportAction`, `approveRequestAction`, `rejectRequestAction`                     |
| `src/app/api/projects/[slug]/experiments/[id]/chat/route.ts` (novo)                                          | Liga sessão e `handleChatRequest`                                                        |
| `src/app/(app)/projects/[slug]/experiments/[id]/results/page.tsx`                                            | Abas, destaque e painel do chat                                                          |
| `src/app/(app)/projects/[slug]/approvals/page.tsx` (novo), `layout.tsx`                                      | Fila e link "Aprovações"                                                                 |
| `src/components/agents/{report-tab,citation-list,report-poller,chat-panel,request-card}.tsx` (novos)         | UI; `"use client"` só em `report-poller` e `chat-panel`                                  |
| `src/components/results/{results-table,metric-block}.tsx`                                                    | Célula ou linha destacada                                                                |
| `test/fake-agents.ts` (novo)                                                                                 | Serviço falso fiel ao contrato (abaixo)                                                  |
| `test/*.test.ts` (novos), `vitest.config.ts`                                                                 | Testes; `oxc.jsx.runtime: 'automatic'`                                                   |
| `e2e/agents.spec.ts`, `e2e/fake-agents-server.ts` (novos), `e2e/{env,prepare-db}.ts`, `playwright.config.ts` | E2E                                                                                      |
| `package.json`, `README.md`                                                                                  | `@opentelemetry/api`; documentação                                                       |

**Por que mexer no `vitest.config.ts`:** o `tsconfig` do Next usa `jsx: preserve`, e o Vitest falha ao importar um `.tsx`. Com `oxc: { jsx: { runtime: 'automatic' } }`, `renderToStaticMarkup` funciona (conferido com o `History` atual). Isso permite testar escape e destaque sem navegador e sem dependência nova.

**Serviço falso (`test/fake-agents.ts`).** Servidor `node:http` em porta livre, sem importar nada de `services/agents`:

- implementa as três rotas que o console chama e `/healthz`; valida token, `X-Lever-User-Id` e corpo com os schemas de `@lever/schemas`, e responde 401, 404, 409, 422 e 429 no formato `ApiError`;
- grava `agent_runs`, `agent_reports`, `agent_conversations` e `agent_messages` como o serviço faria, usando os ids de `ANALYSIS_FIXTURE_IDS` nas citações; respeita a idempotência e o `force`;
- valida cada resposta com o schema do contrato antes de enviar, para não divergir em silêncio;
- cenários por teste: `ready`, `pending`, `failed`, `budget`, `unauthorized`, `malformed`, `hang` e `dropMidStream`; eventos liberados pelo teste;
- não imita regras de decisão nem grounding: os textos são fixos.

## 4. Tarefas

### T1 — `feat(console): add a server-side client for the agents service`

- [ ] `env.ts` (D11), `agents-client.ts`, `sse.ts`, `fake-agents.ts`; `@opentelemetry/api` (D10).
- [ ] O cliente recebe `{ url, token, timeouts, fetch }`. 401 e resposta fora do contrato viram `service_unavailable` com log; 403, 404, 409, 422 e 429 mantêm o código, com mensagem do console.
- [ ] Testes:
  - `004/AC-1.1: createReport sends the service token, the session user and the environment`
  - `004/AC-1.5: a 409 no_analysis_run keeps its code`
  - `004/AC-6.3: a 429 budget_exhausted keeps its code`
  - `004/NFR-010: refused connection, timeout, 5xx and malformed body become service_unavailable`
  - `004/FR-001: a 401 from the service becomes service_unavailable and never logs the token`
  - `004/FR-001: a redirect is not followed`
  - `004/AC-5.1: the parser handles events split across chunks, CRLF and done with or without data`
  - `the agents URL and token are optional together and rejected apart`
  - `client components import only types from src/server` (varre os arquivos `"use client"`)
  - `the trace context is injected into the request`

### T2 — `feat(console): highlight the result cell cited by an agent`

- [ ] `analysisRunId` e `resultId` na visão, `cite` na página, `citations.ts` e destaque na tabela (D6). `cite` inválido é ignorado. Schema de busca local, que estende `resultsQuerySchema`.
- [ ] `vitest.config.ts` com o runtime automático de JSX.
- [ ] Testes:
  - `004/AC-2.1: a citation links to the cell of its result, variant and field`
  - `004/AC-2.1: a citation of an unadjusted row opens the unadjusted table`
  - `004/AC-2.1: only the cited cell is highlighted`
  - `004/AC-2.1: an adjusted p-value of a guardrail highlights the row`
  - `004/AC-2.1: a citation from an older run or another experiment has no link`
  - `an invalid cite parameter is ignored`

### T3 — `feat(console): show the analyst report in the Parecer tab`

- [ ] `getExperimentReport`: último parecer pronto e última tentativa do experimento e ambiente; `body` validado por `agentReportSchema` (inválido = falha exibida e logada).
- [ ] Aba com resumo, recomendação, achados com citações, ressalvas, regras aplicadas (`from`, `to`, `rule`), análise, modelo e versão do prompt. Desatualizado quando `analysisRunId` difere da execução exibida na página.
- [ ] Um pronto continua visível quando a tentativa mais nova está `pending` ou `failed`.
- [ ] Testes:
  - `004/AC-1.2: the tab shows summary, recommendation, findings, caveats, model and prompt version`
  - `004/AC-1.3: a recommendation corrected by a rule shows the override`
  - `004/AC-1.6: a report of an older analysis run is marked as outdated`
  - `004/AC-2.3: a grounding_failed report shows the reason and none of its text`
  - `004/FR-009: HTML, Markdown and links in agent text render as plain text`
  - `004/FR-009: an invalid stored body is shown as a failure`
  - `004/US-1: a viewer reads the report and a non-member gets not_found`

### T4 — `feat(console): request analyst reports`

- [ ] `requestReport` (papel `editor`), Server Action, botão e `ReportPoller` (`router.refresh()`), com a D9. O `force` é decidido no servidor, não vem do formulário.
- [ ] Testes:
  - `004/AC-1.1: an editor requests a report and sees it pending`
  - `004/AC-1.1: a viewer gets forbidden and the service is not called`
  - `004/AC-1.7: a second request while pending does not force`
  - `004/AC-1.7: retrying a failed report sends force`
  - `004/AC-1.7: a pending report older than the limit can be forced`
  - `004/AC-1.5: without an analysis run the editor sees a clear message`
  - `004/NFR-010: with the service down the stored report is still shown`

### T5 — `feat(console): list agent action requests for approval`

- [ ] `listActionRequests` (papel `viewer`): pendentes primeiro, depois os 20 últimos decididos ou expirados. Cada um traz experimento, ambiente e status atual, motivo, justificativa, citações, prazo e quem decidiu.
- [ ] Avisos de estado: "experimento já parado" (D7) e "há análise mais nova que a deste pedido" (informativo; não bloqueia).
- [ ] Página, `request-card` e link na navegação.
- [ ] Testes:
  - `004/AC-4.1: lists pending requests with experiment, reason, justification and cited results`
  - `004/AC-3.6: an srm request says the result is unreliable and does not claim a worsening`
  - `004/AC-4.6: a pending request past expires_at is shown as expired without writing`
  - `004/AC-4.4: a viewer sees the requests without decision buttons`
  - `004/AC-4.1: requests of another project are not listed`
  - `004/AC-4.1: a request based on an older analysis shows a warning`

### T6 — `refactor(console): run experiment transitions inside an open mutation`

- [ ] Extrair `applyTransition(m, experimentId, { environment, to })` de `transitionExperiment`, sem mudar comportamento. Os testes atuais da 001 e da 003 passam sem alteração.
- [ ] Teste: `applyTransition writes nothing when the surrounding mutation fails`.

### T7 — `feat(console): approve or reject rollback requests with audit`

- [ ] `decideActionRequest(ctx, where, requestId, input)` com `decideActionRequestSchema`, dentro de um `runMutation(..., 'editor', ...)`:
  1. lê o pedido por `id` e `projectId`, sem lock; ausente = `not_found`;
  2. trava o experimento (`loadForChange`), depois o pedido (`FOR UPDATE`), e relê o status;
  3. já decidido = `conflict` com o estado atual;
  4. vencido (hora lida **depois** dos locks) = grava `expired` e retorna `{ outcome: 'expired' }` (D8);
  5. aprovar: `applyTransition` para `completed` no ambiente do pedido, depois `approved`, `decided_by` e `decided_at`;
  6. recusar: `rejected` com motivo opcional; o experimento não muda;
  7. audita `agent_action_request` (`update`), com `before`/`after` de status, experimento, ambiente e motivo, sem copiar a justificativa. A aprovação gera também a entrada `experiment` da transição.
- [ ] Fora da transação, `expired` vira `conflict`. Actions revalidam aprovações, experimento e resultados.
- [ ] Testes:
  - `004/AC-4.2: approving completes the experiment in the request environment only`
  - `004/AC-4.2: approving records the human in decided_by and in both audit entries`
  - `004/AC-4.2: approving publishes a new configuration version`
  - `004/AC-4.2: approving matches the manual transition, including model statuses`
  - `004/AC-4.2: a failure while writing the audit rolls back the decision and the transition` (gatilho temporário no Postgres, restrito ao projeto do teste)
  - `004/AC-4.2: two concurrent approvals execute once and the other gets conflict`
  - `004/AC-4.2: a concurrent approval and rejection leave a single decision`
  - `004/AC-4.2: approving while the experiment is completed by hand leaves one transition`
  - `004/AC-4.2: approving a stopped experiment gets conflict and the request stays pending`
  - `004/AC-4.3: rejecting stores the optional reason and does not change the experiment`
  - `004/AC-4.4: a viewer gets forbidden when approving or rejecting`
  - `004/AC-4.6: deciding an expired request stores expired, changes nothing else and gets conflict`
  - `a request of another project gets not_found`
  - `deleting the experiment while a request is decided does not deadlock`

### T8 — `feat(console): stream the experiment chat through the server`

- [ ] `handleChatRequest`: sessão (401), `Origin` do mesmo host e `application/json` (403 e 400), corpo `{ environment, conversationId?, content }`, papel `viewer`, experimento do projeto. A conversa precisa ser do mesmo usuário, experimento e ambiente; senão, `not_found`.
- [ ] Sem `conversationId`, cria a conversa e devolve o id no cabeçalho `X-Lever-Conversation-Id`.
- [ ] Valida cada evento com `chatStreamEventSchema` e reemite. Evento inválido, queda ou silêncio de 30 s = `error` com `service_unavailable` e fim. Propaga o cancelamento.
- [ ] Testes:
  - `004/AC-5.1: streams tokens as they arrive, then citations and done`
  - `004/AC-5.1: a failure before the stream is an ApiError with its HTTP status`
  - `004/AC-5.2: an error event is forwarded and ends the stream`
  - `004/AC-5.2: a dropped or invalid upstream stream ends with an error event`
  - `004/AC-5.3: a conversation of another user, experiment or environment gets not_found`
  - `004/AC-5.3: a non-member gets not_found and the service is not called`
  - `004/FR-001: a cross-origin or non-JSON request is rejected`
  - `004/FR-001: the user id comes from the session and the token never reaches the response`
  - `004/NFR-007: the question is not logged`
  - `cancelling the response aborts the upstream request`

### T9 — `feat(console): add the experiment chat panel`

- [ ] Painel lateral na página de resultados (abaixo do conteúdo em tela estreita), com o histórico da conversa mais recente do usuário, experimento e ambiente.
- [ ] A lógica fica num redutor puro (`chatReducer`): um envio por vez, texto acumulado, citações ao final e, em `error`, descarte do texto parcial com mensagem de falha. A pergunta volta ao campo. Região `aria-live="polite"`.
- [ ] As citações do stream usam o mapa de registros da execução exibida, enviado pelo servidor; as do histórico já vêm resolvidas.
- [ ] Testes:
  - `004/AC-5.1: the panel appends tokens and shows citations at the end`
  - `004/AC-5.2: an error event removes the partial answer and shows a failure message`
  - `004/AC-5.5: the stored history of the same user and experiment is shown`
  - `004/AC-5.5: another user's conversation is never loaded`
  - `004/AC-6.3: budget_exhausted shows its own message`
  - `004/FR-009: messages render as plain text`
  - `without configuration the history is readable and the input disabled`

### T10 — `test(console): e2e for report, chat and rollback approval`

- [ ] `fake-agents-server.ts` como `webServer` do Playwright em porta própria, na base `lever_e2e`; o `env` do console aponta para ele. O modo é escolhido por uma rota de controle que só existe no falso.
- [ ] `prepare-db.ts`: experimento próprio `agents-rollback`, `running` em production, com pedido `pending`. Um `beforeEach` recria o estado, para não depender de ordem nem afetar `checkout-layout`.
- [ ] `e2e/agents.spec.ts`:
  - `004/AC-1.1: the editor generates a report and opens a cited cell` (em development, sobre `clearWinner`)
  - `004/AC-4.2: the editor approves a rollback and sees the experiment stopped and the audit`
  - `004/AC-4.4: a viewer sees no buttons and a forged approval gets 403`
  - `004/AC-5.1: a viewer asks a question and sees the streamed answer with citations`
  - `004/NFR-010: with the service failing, approvals and stored reports still work`
  - `004/FR-001: the service token is in no page or chat response`
- [ ] README do console; `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm --filter @lever/console test:e2e`, `pnpm format:check`.

## 5. Cobertura da spec nesta etapa

| Requisito / critério               | Onde                              | Fica para                               |
| ---------------------------------- | --------------------------------- | --------------------------------------- |
| 004/AC-1.1, AC-1.5, AC-1.7         | T1, T4, T10 (lado do console)     | `agents-core`, `agents-graphs`          |
| 004/AC-1.2, AC-1.3                 | T3 (exibição)                     | regras: autor; geração: `agents-graphs` |
| 004/AC-1.6                         | T3                                | —                                       |
| 004/AC-2.1, AC-2.3                 | T2, T3 (exibição)                 | verificador: `agents-core`              |
| 004/AC-3.6                         | T5 (exibição)                     | `agents-graphs`                         |
| 004/AC-4.1 a AC-4.4                | T5, T6, T7, T10                   | —                                       |
| 004/AC-4.6                         | T5, T7                            | criação do prazo: `agents-graphs`       |
| 004/AC-5.1, AC-5.2                 | T1, T8, T9, T10                   | geração: `agents-graphs`                |
| 004/AC-5.3                         | T8 (posse e projeto)              | supervisor: `agents-graphs`             |
| 004/AC-5.5                         | T9 (histórico)                    | checkpoint: `agents-graphs`             |
| 004/AC-6.3                         | T1, T9 (mensagem)                 | bloqueio: `agents-core`                 |
| FR-001                             | T1, T8 (lado do console)          | `agents-core`                           |
| FR-006, FR-009                     | T3 a T9                           | —                                       |
| NFR-007, NFR-010                   | T1, T4, T8, T10 (lado do console) | `agents-core`                           |
| Seção 11 (trace console → serviço) | T1                                | spans do serviço: `agents-core`         |

## 6. Fora desta etapa

- `services/agents`, grafos, prompts, `rules.ts`, grounding, eval set e job de análise.
- AC-1.4, AC-2.2, AC-2.4, AC-2.5, AC-3.1 a AC-3.5, AC-4.5, AC-5.4, AC-6.1 e AC-6.2.
- E2E com o serviço real e medição de NFR-001 e NFR-002 (`quality-004`).
- Job que varre pedidos vencidos, notificação de pedido novo e contador na navegação.
- Várias conversas por experimento: a tela usa a mais recente.
- Consumo e custo na tela: a spec pede só métricas e dashboard.

## 7. Pontos da spec a resolver com as outras worktrees

1. **`stopped` não existe** nos estados da 001 (D1).
2. **Autenticação** (D2), **corpo da criação de conversa** (D4) e **`done`** (D5) precisam ser iguais no `plan-agents-core.md`, que não existia quando este plano foi escrito.
3. **Proteção: `pValueAdjusted` ou `pValue`?** O AC-3.2 diz que o guardião usa a mesma decisão do 002/AC-6.4, com `pValueAdjusted`. O console da 002 destaca proteção com `pValue` (D3 do `plan-console.md` da 002). Quando os dois divergem, um pedido pode existir sem destaque na tabela, ou o contrário. É decisão estatística do autor; este plano não muda nenhuma das duas.
4. **Resumo e ressalvas sem citação.** O AC-2.1 exige citação para todo número do parecer, mas o schema só tem `citations` em `findings`. A tela mostra o resumo sem links.
5. **Chat reprovado sem código.** `grounding_failed` não está em `ERROR_CODES`, e o evento `error` exige um código de lá. O console mostra a mesma mensagem genérica para qualquer código que não seja `budget_exhausted` ou `service_unavailable`; a `agents-core` escolhe o código.
6. **"Análise mais recente".** A página usa a última `succeeded` que tem resultados **deste** experimento. O serviço precisa usar a mesma regra, senão o parecer já nasce desatualizado.
7. **Primeiro token em 3 s (NFR-002).** O grafo verifica o texto antes de transmitir, então o primeiro token só sai com a resposta pronta. O painel mostra "Analisando…" até lá.

## 8. Perguntas para o autor

1. **D1:** rollback vira `completed` (final) no ambiente do pedido, ou `paused` (dá para retomar)?
2. **D2:** token de serviço compartilhado mais `X-Lever-User-Id` basta nesta fase?
3. **D7:** com o experimento já parado, o pedido só pode ser recusado ou expirar. De acordo?
4. **D8:** expiração sem registro na auditoria é aceitável?
5. **Seção 7, item 3:** qual p-valor vale para proteção?
6. **D3 a D6 e D9 a D11:** aprovadas como recomendado?
