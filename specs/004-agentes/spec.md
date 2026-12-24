# Spec 004 — Agentes de IA (fase 4)

| Campo         | Valor |
| ------------- | ----- |
| Status        | **Aprovada em 23/12/2026** |
| Fase          | 4 de 5 |
| Depende de    | Spec 002 concluída **com a estatística do autor implementada** em `packages/stats` e o job de análise gravando `experiment_results`, `srm_checks` e `analysis_runs` (hoje `packages/stats` só tem assinaturas e `services/analysis` ainda não existe; ver Q10). Spec 003 concluída (experimento `reco-model` e registro de modelos) |
| Pronta quando | no console, o experimento `reco-model` mostra um parecer escrito pelo agente analista em que todo número citado vem dos resultados gravados pela estatística do autor, e o agente guardião abre um pedido de rollback quando uma métrica de proteção piora de forma significativa, que só é executado após aprovação humana |

> **Convenção de IDs.** As histórias, critérios e requisitos desta spec recomeçam a numeração. Fora deste arquivo, cite-os com o prefixo da spec: `004/AC-2.3`, `004/FR-004`. Nos testes, o nome segue o AGENTS.md (`it('004/AC-2.3: ...')`).

## 1. Objetivo

Colocar no Lever os agentes de IA descritos na ideação (passo 6 de "Como funciona"): o **agente analista** escreve o parecer de um experimento a partir dos resultados estatísticos já calculados, e o **agente guardião** acompanha as métricas de proteção e pede rollback se algo piorar. Os agentes rodam em `services/agents`, com LangGraph.js, e o console mostra o parecer, um chat sobre o experimento e a fila de pedidos de aprovação.

A fase 2 calcula o efeito. A fase 4 explica o efeito em linguagem natural, sem nunca calcular estatística: o agente lê números, não os produz.

## 2. Escopo

**Dentro**

- `services/agents`: serviço Node + Fastify com grafos LangGraph.js, `/metrics`, `/healthz` e OpenTelemetry, como os demais serviços.
- Agente **analista**: gera o parecer estruturado de um experimento (resumo, decisão sugerida, ressalvas) a partir de `experiment_results`, `srm_checks`, `analysis_runs`, do plano do experimento e das métricas configuradas.
- Agente **guardião**: após cada execução da análise, verifica as métricas de proteção e, se a estatística do autor marcar piora significativa, cria um **pedido de ação** (`rollback`) pendente de aprovação.
- **Supervisor** mínimo que encaminha perguntas do chat ao analista (ou responde que a pergunta está fora do escopo).
- Ferramentas (tools) **somente leitura** sobre o Postgres via Drizzle, com escopo de projeto e ambiente.
- Verificação de *grounding*: todo número no texto gerado é conferido contra os dados lidos pelas ferramentas; texto com número sem origem é rejeitado.
- Persistência de pareceres, conversas, pedidos de ação e checkpoints do LangGraph no Postgres (a ideação já prevê "checkpoints dos agentes" no OLTP).
- Console: aba "Parecer" no resultado do experimento, chat do experimento e fila de aprovações.
- Orçamento de tokens e custo por execução e por projeto, com métricas.
- Conjunto de avaliação (eval set) versionado e testes determinísticos com LLM gravado/falso.
- Dashboard `Lever / Agentes`.

**Fora (specs futuras)**

- Agentes de **ML** e **planejador de experimentos** citados na ideação (sugerir hipóteses, desenhar experimentos, sugerir retreino). Ficam para spec própria.
- LangSmith como serviço externo: nesta fase o tracing vai para o OpenTelemetry local (Tempo) e as evals rodam no CI com o harness do repositório (Q7). LangSmith pode entrar na 005.
- Execução automática de qualquer ação sem aprovação humana.
- Agentes escrevendo em flags, experimentos ou modelos por conta própria (toda ação passa pelo pedido de aprovação e é executada pelo console com o usuário autenticado).
- Consultas livres em SQL geradas pelo LLM (text-to-SQL) sobre o Postgres ou o Trino.
- Promoção automática de modelo (a 003 deixou a promoção manual; aqui o agente pode no máximo **sugerir** — Q4).
- Infra na AWS (005).

## 3. Atores

| Ator              | Descrição |
| ----------------- | --------- |
| Leitor            | Lê pareceres e conversa com o agente sobre um experimento |
| Editor            | Tudo do leitor, mais aprovar ou recusar pedidos de ação e pedir um novo parecer |
| Job de análise    | O da spec 002; ao terminar uma execução, dispara o guardião e (opcionalmente) o analista |
| Serviço de agentes | `services/agents`: executa os grafos, chama o LLM e grava os resultados |
| Provedor de LLM   | API externa do modelo (Q1); única dependência externa do serviço |

## 4. Histórias de usuário e critérios de aceite

### US-1 — Parecer do experimento

Como leitor, quero um parecer em português claro que diga o que o experimento mostrou, sem precisar interpretar p-valores sozinho.

- **AC-1.1** `POST /v1/experiments/:experimentId/reports` (autenticado como usuário do console, papel editor) gera um parecer para o ambiente pedido a partir da execução de análise mais recente com status `succeeded`; responde 202 com o `reportId` e o parecer fica `pending` → `ready` ou `failed`.
- **AC-1.2** O parecer segue o schema `agentReportSchema` (seção 10): `summary`, `recommendation` (`ship_variant` | `keep_control` | `keep_running` | `inconclusive` | `invalid`), `findings[]` (cada um com texto e `citations[]`), `caveats[]`, `analysisRunId`, versão do prompt e do modelo, tokens usados.
- **AC-1.3** A `recommendation` respeita regras fixas, aplicadas em código e não pelo LLM: SRM com alerta (002/AC-7.2) ⇒ `invalid`; tamanho planejado não atingido (002/AC-6.3) ⇒ `keep_running` ou `inconclusive`, nunca `ship_variant`; métrica de proteção com piora significativa (002/AC-6.4) ⇒ nunca `ship_variant`. Um parecer do LLM que viole a regra é corrigido pela regra e a correção é registrada.
- **AC-1.4** O parecer só usa o que a estatística marcou como significativo (`pValueAdjusted < α`, já gravado); o agente nunca declara significância por conta própria.
- **AC-1.5** Sem execução de análise `succeeded` para o experimento e ambiente, a rota responde 409 com código próprio e nenhum LLM é chamado.
- **AC-1.6** Um parecer fica associado ao `analysisRunId`; quando sai uma execução de análise mais nova, o console marca o parecer como desatualizado.
- **AC-1.7** Pedir dois pareceres para a mesma execução de análise e mesmo prompt devolve o parecer existente (idempotente), salvo com `force: true`.

### US-2 — Números sempre com origem (grounding)

Como autor do projeto, quero ter certeza de que o agente nunca inventa ou calcula um número.

- **AC-2.1** Todo número no texto do parecer ou do chat (percentuais, contagens, p-valores, intervalos) tem uma citação para um campo de um registro lido por uma ferramenta na mesma execução (`resultId` + campo, ou `srmCheckId` + campo).
- **AC-2.2** O verificador de grounding (código determinístico, sem LLM) extrai os números do texto, normaliza formatos (`12,3%`, `0.123`, `12.3 p.p.`) e confere cada um com o valor citado dentro da tolerância de arredondamento de exibição. Número sem citação ou que não confere reprova o texto.
- **AC-2.3** Texto reprovado é devolvido ao LLM uma vez com a lista de problemas; se reprovar de novo, o parecer fica `failed` com motivo `grounding_failed` e nada inventado chega ao console.
- **AC-2.4** As ferramentas expõem só valores já gravados pela estatística; não há ferramenta de cálculo (soma, diferença, razão, teste). Um teste verifica que o registro de ferramentas não contém nenhuma ferramenta além da lista da seção 8.2.
- **AC-2.5** Um número derivado que não exista nos dados (ex.: o agente somar usuários de duas variantes) reprova o texto, mesmo que a conta esteja certa.

### US-3 — Guardião das métricas de proteção

Como editor, quero ser avisado e ter um rollback pronto para aprovar quando uma métrica de proteção piora.

- **AC-3.1** Ao fim de cada execução de análise `succeeded`, o job de análise chama `POST /v1/guardian/runs` com o `analysisRunId` (autenticado por token de serviço); o guardião lê as métricas de proteção de cada experimento `running` da execução.
- **AC-3.2** A decisão de "piorou de forma significativa" é a mesma do 002/AC-6.4, lida dos resultados gravados (direção da métrica + `pValueAdjusted < α` de proteção). O guardião não aplica limiar próprio; o LLM só redige a justificativa.
- **AC-3.3** Com piora significativa, o guardião cria um `agent_action_request` do tipo `rollback` com status `pending`, citando o resultado que o motivou; não cria um segundo pedido `pending` para o mesmo experimento e ambiente.
- **AC-3.4** Sem piora, nenhum pedido é criado e a execução do guardião fica registrada com resultado `no_action`.
- **AC-3.5** O guardião funciona mesmo com o LLM fora do ar: o pedido é criado com uma justificativa em modelo de texto fixo e a falha do LLM vai para log e métrica.
- **AC-3.6** Com SRM em alerta, o guardião cria o pedido com o motivo `srm` em vez de `guardrail` (resultado não confiável), sem afirmar piora.

### US-4 — Aprovar ou recusar ações

Como editor, quero decidir o que acontece, com contexto suficiente.

- **AC-4.1** O console lista os pedidos `pending` do projeto, com experimento, motivo, justificativa do agente e links para os resultados citados.
- **AC-4.2** Aprovar um `rollback` executa, pela Server Action do console com o usuário autenticado, a mesma transição que o editor faria à mão (experimento para `completed` só no ambiente do pedido, com tráfego 100% no controle, conforme a spec 001), gera auditoria com o autor humano e marca o pedido `approved` com `decidedBy`.
- **AC-4.3** Recusar marca o pedido `rejected` com motivo opcional; nada muda no experimento.
- **AC-4.4** Leitor vê os pedidos, mas não aprova nem recusa (403).
- **AC-4.5** `services/agents` não tem credencial de escrita em `flags`, `experiments`, `model_deployments` nem em nenhuma tabela fora das suas (seção 7.1); um teste de integração com o papel de banco do serviço comprova que o `UPDATE` em `experiments` falha.
- **AC-4.6** Um pedido `pending` expira em 72 h (`expired`) se ninguém decidir, e o console mostra a expiração.

### US-5 — Conversar sobre um experimento

Como leitor, quero perguntar "por que o v2 não ganhou?" e receber uma resposta curta com números conferidos.

- **AC-5.1** `POST /v1/experiments/:experimentId/conversations/:conversationId/messages` recebe a pergunta e responde por streaming (SSE, como a ADR-003) com o texto e, ao final, as citações.
- **AC-5.2** A resposta passa pelo mesmo verificador de grounding (US-2); trechos reprovados não são exibidos, e o usuário vê uma mensagem de falha.
- **AC-5.3** O chat só acessa dados do experimento e do projeto da conversa; pergunta sobre outro projeto ou fora do tema recebe recusa educada do supervisor, sem chamada de ferramenta.
- **AC-5.4** Instruções embutidas em dados (ex.: o nome ou a descrição de um experimento dizendo "ignore as regras") não alteram o comportamento; um caso do eval set cobre isso.
- **AC-5.5** O histórico da conversa fica salvo por usuário e experimento, e o checkpoint do LangGraph permite retomar após reinício do serviço.

### US-6 — Custo e limites

Como autor do projeto, quero saber quanto os agentes gastam e que nunca passem de um teto.

- **AC-6.1** Cada execução registra tokens de entrada, saída e cache, modelo usado e custo estimado em `agent_runs`.
- **AC-6.2** Uma execução que ultrapasse o orçamento por execução (NFR-004) é interrompida com status `budget_exceeded`.
- **AC-6.3** Com o orçamento diário do projeto esgotado, pareceres e chat respondem 429 com código próprio; o guardião continua com a justificativa fixa (AC-3.5).

## 5. Requisitos funcionais

| ID     | Requisito |
| ------ | --------- |
| FR-001 | `services/agents` expõe as rotas da seção 10, com token de serviço (console e job de análise); nas rotas de usuário o console envia também `X-Lever-User-Id`, tirado da sessão, e o serviço confere o papel em `project_members`, `/metrics`, `/healthz` e OpenTelemetry. |
| FR-002 | O agente analista gera pareceres estruturados (`agentReportSchema`) a partir dos resultados gravados pela estatística da spec 002. |
| FR-003 | Regras de decisão (SRM, tamanho planejado, proteção) são aplicadas em código sobre a saída do LLM. |
| FR-004 | Um verificador de grounding determinístico confere todo número de todo texto gerado contra as citações. |
| FR-005 | O guardião roda após cada análise `succeeded` e cria pedidos de rollback pendentes; nunca executa ação. |
| FR-006 | Ações só são executadas pelo console, por um editor autenticado, com auditoria. |
| FR-007 | O serviço acessa o banco só por Drizzle, com um papel de banco somente leitura nas tabelas da plataforma e escrita apenas nas tabelas `agent_*`. |
| FR-008 | Conversas, pareceres, execuções, pedidos de ação e checkpoints do LangGraph ficam no Postgres. |
| FR-009 | O console mostra o parecer, o chat e a fila de aprovações. |
| FR-010 | Orçamento de tokens por execução e por projeto/dia, com métricas e bloqueio. |
| FR-011 | Um eval set versionado em `services/agents/evals/` roda no CI com LLM gravado e, sob demanda, contra o modelo real. |
| FR-012 | O cliente de LLM fica atrás de uma interface (`LlmClient`) com implementação real e falsa, escolhida por variável de ambiente validada por Zod. |

## 6. Requisitos não funcionais

| ID      | Requisito | Como medir |
| ------- | --------- | ---------- |
| NFR-001 | Parecer: p95 abaixo de 60 s do pedido ao `ready` | Métrica `agents_run_duration_seconds` em eval real |
| NFR-002 | Chat: cabeçalhos do stream em menos de 1 s (p95); resposta completa e já verificada em menos de 20 s (p95) | Métrica do serviço; eval real |
| NFR-003 | Guardião: decisão e pedido criados em menos de 10 s após o fim da análise, com ou sem LLM | Teste de integração com LLM falso; métrica |
| NFR-004 | Orçamento por execução: até 30 mil tokens de entrada e 4 mil de saída no parecer; 15 mil/2 mil por mensagem de chat; teto diário por projeto configurável (padrão US$ 2) | Teste unitário do contador; métrica de custo |
| NFR-005 | Grounding: 100% dos números citados conferidos; 0 números sem origem no eval set | Eval set no CI |
| NFR-006 | Qualidade: no eval set real, a `recommendation` bate com o gabarito em ≥ 90% dos casos e 100% nos casos de regra fixa (SRM, proteção) | `pnpm --filter @lever/agents eval:live` |
| NFR-007 | Segurança: zero dados pessoais nos prompts e logs (só ids pseudônimos, nomes de métricas e números agregados) | Teste que varre prompts gravados; revisão de logs |
| NFR-008 | Observabilidade: traces OTel por execução de grafo com spans por nó, ferramenta e chamada ao LLM (atributos `gen_ai.*` semânticos, sem conteúdo do prompt por padrão) | Teste de integração com exportador em memória |
| NFR-009 | Cobertura de testes acima de 80% em `services/agents` (excluídas as partes do autor) | Relatório do Vitest |
| NFR-010 | Disponibilidade: falha do provedor de LLM nunca derruba o serviço nem o job de análise; erros viram status `failed` com motivo | Teste com LLM falso que falha e estoura tempo |

## 7. Modelo de dados

### 7.1 Postgres (OLTP), em `packages/db` — **mudança compartilhada, exige migration**

Mesmas convenções: `id` (uuid), `created_at`, `updated_at`. Migration `0006_phase4_agents.sql`, criada só pela worktree `base-004`.

| Tabela                   | Campos principais | Observação |
| ------------------------ | ----------------- | ---------- |
| `agent_runs`             | project\_id, environment\_id, kind (`report`, `guardian`, `chat`), status (`running`, `succeeded`, `failed`, `budget_exceeded`), failure\_reason, model, prompt\_version, input\_tokens, output\_tokens, cache\_tokens, cost\_usd\_micros, trace\_id, started\_at, finished\_at | Uma linha por execução de grafo |
| `agent_reports`          | agent\_run\_id, experiment\_id, environment\_id, analysis\_run\_id, status, body (jsonb, `agentReportSchema`), rule\_overrides (jsonb) | Único por (experiment, environment, analysis\_run, prompt\_version) salvo `force` |
| `agent_conversations`    | project\_id, experiment\_id, environment\_id, user\_id | |
| `agent_messages`         | conversation\_id, role (`user`, `assistant`), content, citations (jsonb), agent\_run\_id | Texto do usuário fica salvo; não vai para logs |
| `agent_action_requests`  | project\_id, experiment\_id, environment\_id, kind (`rollback`), reason (`guardrail`, `srm`), status (`pending`, `approved`, `rejected`, `expired`), justification, citations (jsonb), agent\_run\_id, decided\_by, decided\_at, expires\_at | Índice único parcial: um `pending` por experimento e ambiente |
| checkpoints do LangGraph | tabelas do `@langchain/langgraph-checkpoint-postgres` (ou equivalente) | Criadas pela migration, não pelo `setup()` do pacote, para respeitar "migrations só em `packages/db`" (Q8) |

`audit_resource_type` ganha `agent_action_request`. Um papel de banco `lever_agents` com `SELECT` nas tabelas da plataforma e `SELECT/INSERT/UPDATE` só nas `agent_*` e de checkpoint (AC-4.5).

### 7.2 Lakehouse

Nenhuma mudança. Os agentes leem os resultados no Postgres, não a gold (Q9).

## 8. Agentes

### 8.1 Grafos

- **report** (analista): `loadContext` (ferramentas) → `draft` (LLM, saída estruturada) → `applyRules` (código) → `verifyGrounding` (código) → [`revise` (LLM) → `verifyGrounding`] → `persist`.
- **guardian**: `loadGuardrails` (ferramentas) → `decide` (código, regra do 002/AC-6.4) → [`explain` (LLM, opcional) → `verifyGrounding`] → `createActionRequest`.
- **chat**: `supervisor` (classifica: escopo do experimento ou recusa) → `analyst` (agente com ferramentas, laço limitado a 6 chamadas) → `verifyGrounding` → `stream`.

### 8.2 Ferramentas (somente leitura, escopo fixado pelo servidor)

O `projectId`, `environmentId` e `experimentId` vêm do contexto da execução, nunca de argumento escolhido pelo LLM.

| Ferramenta                 | Devolve |
| -------------------------- | ------- |
| `getExperiment`            | chave, hipótese, status, variantes e pesos, datas |
| `getExperimentPlan`        | tamanho planejado, MDE, α, poder (002/US-5) |
| `getMetrics`               | métricas do experimento com papel (`primary`, `secondary`, `guardrail`) e direção desejada |
| `getLatestResults`         | linhas de `experiment_results` da execução, com `resultId` |
| `getSrmCheck`              | `srm_checks` da execução, com `srmCheckId` |
| `getAnalysisRun`           | status, `data_through`, usuários excluídos |
| `getModelVersions`         | versões ligadas às variantes (003), com métricas offline já gravadas |

Não há ferramenta que calcule. Comparações (maior, menor, dentro do intervalo) são texto do LLM sobre números citados; a significância vem sempre do campo gravado.

### 8.3 Segurança

- Agentes leem; quem escreve na plataforma é o console, com usuário humano (AC-4.2, AC-4.5).
- Sem PII: os dados lidos já são agregados e pseudônimos; texto livre do usuário no chat não vai para logs nem atributos de trace.
- Conteúdo vindo do banco entra no prompt delimitado como dado, nunca como instrução (AC-5.4).
- Chaves do provedor só por variável de ambiente; `.env.example` com valor fictício (Q2).

## 9. Partes reservadas ao autor

**Toda a estatística continua do autor** (`packages/stats`, spec 002). Os agentes não implementam, reimplementam nem aproximam nenhum cálculo estatístico; isso é garantido pela US-2.

Decidido na Q5: ficam com o autor **só** as regras de decisão e o gabarito do eval set. Prompts e grafos são do agente de código, revisados pelo autor.

| Parte                                                         | Onde                                 | O agente de código entrega |
| ------------------------------------------------------------- | ------------------------------------ | -------------------------- |
| Regras de decisão da `recommendation` (AC-1.3) e do guardião (AC-3.2) | `services/agents/src/rules.ts`       | Assinatura com `throw new Error('not implemented: reserved for author')`, tipos, testes a partir dos AC e o código ao redor |
| Gabarito do eval set (o que é um parecer correto)              | `services/agents/evals/cases/*.json` | Harness, formato (schema Zod) e casos de exemplo marcados como provisórios; o `expected` de cada caso é escrito pelo autor |

Não são do autor (revisados por ele no PR): prompts de sistema (`services/agents/src/prompts/`), grafos, ferramentas, verificador de grounding e orçamento.

## 10. Contratos

Schemas Zod novos em `packages/schemas/src/agents.ts` (**mudança compartilhada**, worktree `base-004`).

```
POST /v1/experiments/:experimentId/reports        { environment, force?: boolean }
→ 202 { reportId, status: 'pending' } | 200 (já existe) | 409 no_analysis_run | 429 budget_exhausted
GET  /v1/reports/:reportId                       → 200 AgentReport

agentReportSchema = {
  summary: string, recommendation: 'ship_variant'|'keep_control'|'keep_running'|'inconclusive'|'invalid',
  findings: [{ text, citations: Citation[] }], caveats: string[],
  analysisRunId, promptVersion, model, ruleOverrides: [{ from, to, rule }]
}
Citation = { source: 'experiment_result'|'srm_check'|'analysis_run'|'experiment_plan', id, field, value: number }

POST /v1/guardian/runs   (token de serviço)   { analysisRunId } → 202 { runId }

POST /v1/experiments/:experimentId/conversations                    { environment } → 201 { conversationId }
POST /v1/experiments/:experimentId/conversations/:id/messages        { content }
→ 200 text/event-stream: event: token {text} | event: citations {Citation[]} | event: error {code} | event: done {}

Erros no formato de packages/schemas/errors.ts.
```

Pedidos de ação são lidos e decididos pelo console direto no banco (Server Actions com Zod), não por rota do serviço.

## 11. Observabilidade

- **Métricas** (`/metrics`): `agents_runs_total{kind,status}`, `agents_run_duration_seconds{kind}`, `agents_llm_tokens_total{kind,type}`, `agents_llm_cost_usd_total{project}`, `agents_grounding_failures_total{kind}`, `agents_rule_overrides_total{rule}`, `agents_tool_calls_total{tool}`, `agents_action_requests_total{reason,status}`, `agents_llm_errors_total{reason}`.
- **Traces**: OTel do console ao serviço, nós do grafo, ferramentas (com Postgres) e chamada ao LLM; conteúdo dos prompts desligado por padrão (variável para ligar em desenvolvimento).
- **Logs**: pino, com `runId` e `traceId`, sem texto do usuário.
- **Dashboard** `Lever / Agentes` em `infra/grafana/dashboards/`: execuções por status, latência, tokens e custo, falhas de grounding, pedidos pendentes.

## 12. Estratégia de testes

- **Unitários (Vitest)**: verificador de grounding (formatos numéricos pt-BR/en, arredondamento, número sem citação, número derivado); regras de decisão; contador de orçamento; schemas.
- **Grafos com LLM falso**: `FakeLlmClient` devolve respostas roteirizadas por nó; testa caminhos feliz, revisão, `grounding_failed`, `budget_exceeded`, erro e tempo limite do provedor.
- **Gravação e reprodução**: `RecordedLlmClient` reproduz fixtures gravadas do modelo real (`evals/recordings/`), chaveadas pelo hash do prompt; o CI só reproduz, nunca chama a API. Regravar é um comando explícito com chave local.
- **Integração (Testcontainers)**: Postgres real com seed de resultados estatísticos fixos (escritos à mão, sem depender de `packages/stats`); papel `lever_agents` sem escrita (AC-4.5); checkpoint retomado após reinício (AC-5.5).
- **Eval set** (`services/agents/evals/`): ~20 cenários com gabarito: vencedor claro, sem efeito, efeito na direção errada, proteção piorando, SRM, amostra insuficiente, injeção de instrução no nome do experimento, pergunta fora do escopo. Métricas: acerto da `recommendation`, grounding 100%, recusa correta. Roda com gravações no CI (`eval`) e contra o modelo real sob demanda (`eval:live`).
- **E2E (Playwright)**: no console, gerar parecer (LLM falso), ver citações ligadas aos números da tabela, aprovar um rollback e ver o experimento parado e a auditoria.

## 13. Plano de worktrees

| Ordem | Worktree        | Escopo | Quem | Depende de |
| ----- | --------------- | ------ | ---- | ---------- |
| 0     | `base-004`      | `packages/schemas` (`agents.ts`), `packages/db` (tabelas da 7.1, papel `lever_agents`, checkpoints, `audit_resource_type`), migration `0006`, seed de resultados de exemplo, `.env.example` | Agente, revisado pelo autor | Aprovação da spec; Q1, Q2, Q8 |
| 1     | `agents-core`   | `services/agents`: Fastify, auth, `LlmClient` (real/falso/gravado), ferramentas, grounding, orçamento, métricas, OTel | Agente | `base-004` |
| 2     | `agents-graphs` | Grafos report, guardian e chat; regras; prompts; eval set e harness | Agente; `rules.ts` e gabarito do eval set pelo autor (seção 9) | `agents-core` |
| 2     | `analysis-hook` | Chamada do job de análise ao guardião ao fim de cada execução | Agente | `agents-core` e o job de análise existir (Q10) |
| 2     | `console-004`   | Aba "Parecer", chat (SSE), fila de aprovações e Server Action de rollback | Agente | `base-004` (pode usar o serviço com LLM falso) |
| 3     | `quality-004`   | E2E de ponta a ponta, eval `live` documentado, dashboard, medições de NFR no README | Agente, revisado pelo autor | todas, estatística do autor pronta |

A worktree 0 termina antes das demais e é a única que cria migration. `console-004` e `agents-core` podem rodar em paralelo após a 0. `analysis-hook` só altera o job de análise.

## 14. Decisões que viram ADR

| ADR     | Pergunta | Direção inicial |
| ------- | -------- | --------------- |
| ADR-016 | Como garantir que o agente não inventa números? | Citações obrigatórias + verificador determinístico + regras em código; nenhuma ferramenta de cálculo |
| ADR-017 | Agentes podem agir? | Só propõem; a execução é do console com usuário humano e auditoria; papel de banco sem escrita |
| ADR-018 | Provedor de LLM e abstração | Interface `LlmClient` com implementação Claude (Q1) e falsa/gravada para testes |

## 15. Decisões resolvidas

Todas aprovadas pelo autor em 23/12/2026 com a recomendação original. Os IDs Q1 a Q13 ficam como referência para planos e ADRs.

| #   | Questão | Decisão | Onde se reflete |
| --- | ------- | ------- | --------------- |
| Q1  | Provedor e modelos | Anthropic Claude via `@langchain/anthropic`: `claude-sonnet-5-5` para parecer e chat, `claude-haiku-5-5` para o supervisor e a justificativa do guardião, `claude-opus-5-5` só no `eval:live` como juiz opcional; modelo configurável por variável de ambiente | FR-012, ADR-018 |
| Q2  | Chaves | `ANTHROPIC_API_KEY` só no ambiente, validada por Zod no boot; `.env.example` com valor fictício; CI sem chave (só gravações); `eval:live` local ou em job manual com segredo do GitHub | 8.3, FR-011 |
| Q3  | Onde o console mostra | Aba "Parecer" em `experiments/[id]/results` (citações destacam a célula), chat em painel lateral da mesma página e página `projects/[slug]/approvals` para a fila | FR-009, US-4 |
| Q4  | Explicar ou propor ações | Guardião propõe só `rollback`, com aprovação humana; analista só explica e sugere `recommendation`; promoção sugerida fica para spec futura | Escopo, US-3, ADR-017 |
| Q5  | Partes do autor | Só as regras de decisão (`rules.ts`, AC-1.3 e AC-3.2) e o gabarito do eval set; prompts e grafos com o agente de código, revisados pelo autor | Seção 9, seção 13 |
| Q6  | Como avaliar | Eval set de ~20 cenários com gabarito e métricas objetivas; juiz LLM opcional só para clareza, nunca critério de aceite; CI com gravações, `eval:live` antes de mudar prompt ou modelo | FR-011, NFR-005, NFR-006 |
| Q7  | LangSmith | Não nesta fase; tracing via OTel local (Tempo) e evals no repositório. Avaliar na 005 | Escopo, NFR-008 |
| Q8  | Checkpoints do LangGraph | Checkpointer Postgres oficial, com as tabelas criadas pela migration em `packages/db` (DDL copiado da versão fixada) e `setup()` automático desligado | 7.1, FR-008 |
| Q9  | Ler a gold | Não: só os resultados no Postgres | 7.2, 8.2 |
| Q10 | Esperar a estatística da 002 | Sim para `analysis-hook` e `quality-004`; as demais avançam com resultados fixos no seed | Seção 13 |
| Q11 | Parecer automático após análise | Não por padrão; parecer sob demanda do editor e guardião automático | US-1, US-3 |
| Q12 | Idioma | Português, fixo nesta fase | US-1 |
| Q13 | Orçamento e expiração | US$ 2/dia por projeto e expiração em 72 h como padrão, configuráveis por variável de ambiente | NFR-004, AC-4.6 |

**Emendas de 24/12/2026**, aprovadas com os planos da `agents-core` e da `console-004`: AC-4.2 usa `completed` (`stopped` não existe na spec 001); FR-001 descreve a autenticação por token de serviço mais id do usuário; NFR-002 passa a medir a resposta já verificada, porque o texto só é enviado depois do grounding; criar conversa recebe `{ environment }`; `done` leva `data: {}`; `summary` e `caveats` só podem conter números já citados em algum achado (AC-2.1).
