# Plano — Spec 004, etapa `base-004` (worktree de ordem 0)

> **Para agentes:** use a skill `superpowers:subagent-driven-development` (recomendada) ou `superpowers:executing-plans` para executar este plano tarefa a tarefa. Os passos usam caixas (`- [ ]`) para acompanhar o progresso.

| Campo       | Valor                                                                                                                                                   |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Spec        | `specs/004-agentes/spec.md` (aprovada em 23/12/2026, Q1 a Q13 como recomendado)                                                                         |
| Etapa       | `base-004` (seção 13, ordem 0): contratos dos agentes, tabelas `agent_*`, checkpoints do LangGraph, papel `lever_agents`, seed de resultados de exemplo |
| Status      | Aprovado em 23/12/2026: D1 a D10 como recomendado; T2 e T3 num commit só                                                                                |
| Escopo      | `packages/schemas`, `packages/db` (schema, migration `0006`, seed, CLI, testes) e `.env.example`                                                        |
| Depende de  | Spec 003 mesclada (migration `0005`, `model_versions`, `experiment_variant_models`)                                                                     |
| Desbloqueia | `agents-core` e `console-004` (ordem 1/2), que não tocam em `packages/schemas`, `packages/db` nem criam migration                                       |

**Objetivo:** deixar prontos, num único PR, os contratos Zod e as tabelas de que `services/agents` e o console precisam:

- `packages/schemas/src/agents.ts`: `citationSchema`, `agentReportSchema`, enums de execução, pedido de ação e recomendação, corpo das rotas da seção 10 e eventos SSE do chat;
- tabelas da seção 7.1 (`agent_runs`, `agent_reports`, `agent_conversations`, `agent_messages`, `agent_action_requests`) e as quatro tabelas do checkpointer Postgres do LangGraph;
- migration `0006_phase4_agents` com `audit_resource_type` + `agent_action_request` e o papel `lever_agents`;
- seed com uma execução de análise `succeeded` de exemplo (números fixos, escritos à mão) e fixtures de cenário reutilizáveis nos testes de integração das outras worktrees.

Esta etapa cobre a parte de dados de 004/AC-1.2, AC-1.6, AC-1.7, AC-2.1, AC-3.3, AC-3.4, AC-3.6, AC-4.5, AC-4.6, AC-5.5 e AC-6.1, e os contratos de AC-1.1, AC-1.5, AC-5.1 e AC-6.3. **Nada aqui é reservado ao autor:** não há `rules.ts`, gabarito do eval set nem estatística. Os números do seed são ilustrativos e não saem de `packages/stats`.

**Arquitetura:**

- **Contratos.** `agents.ts` concentra constantes (`AGENT_RUN_KINDS`, `AGENT_RUN_STATUSES`, `AGENT_RUN_OUTCOMES`, `AGENT_RECOMMENDATIONS`, `CITATION_SOURCES`, `ACTION_REQUEST_KINDS`, `ACTION_REQUEST_REASONS`, `ACTION_REQUEST_STATUSES`, `AGENT_MESSAGE_ROLES`) e schemas; tipos via `z.infer`. Nada de lógica de decisão: o schema aceita qualquer `recommendation` válida; as regras ficam em `rules.ts` (autor).
- **Checkpoints.** DDL copiado do `@langchain/langgraph-checkpoint-postgres` **1.2.0** (versão atual no npm, conferida em 23/12/2026 no `dist/migrations.js` do pacote): seis migrações internas, `v = 0..5`, que criam `checkpoint_migrations`, `checkpoints`, `checkpoint_blobs`, `checkpoint_writes` e depois tornam `checkpoint_blobs.blob` anulável e acrescentam `checkpoint_writes.task_path text NOT NULL DEFAULT ''`. A migration cria o estado final num schema próprio e grava `v = 0..5` em `checkpoint_migrations`, para que um `setup()` acidental não faça nada (D1).
- **Papel de banco.** `lever_agents` (NOLOGIN) recebe grants explícitos por tabela, sem `ALL TABLES` nem default privileges, para que tabela nova não fique visível por acidente (D2). O login do serviço é criado por uma CLI, nunca com senha na migration (D3).

## Restrições globais

- TypeScript estrito, sem `any`, exports nomeados.
- **Única worktree que altera `packages/schemas` e `packages/db` e cria migration** até a ordem 1 terminar (seção 13 da spec, AGENTS.md).
- Uma migration só, `0006_phase4_agents`, gerada pelo `drizzle-kit generate` e editada à mão apenas no que o kit não gera (papel, grants, linhas de `checkpoint_migrations`), sempre listado no resumo do PR.
- Contratos existentes **não mudam de forma incompatível**: só acréscimos em `ERROR_CODES` e `AUDIT_RESOURCE_TYPES`.
- **Nada do autor:** sem `rules.ts`, sem casos de eval com gabarito, sem cálculo estatístico. As fixtures gravam números prontos em `experiment_results`/`srm_checks`.
- Sem PII: nenhuma tabela de agente guarda e-mail ou nome; `user_id` é o id interno. O papel `lever_agents` **não** lê `users`, `accounts`, `sessions`, `verification_tokens`, `api_keys`, `audit_log` nem `store_orders` (NFR-007).
- Testes citam o ID com prefixo: `it('004/AC-4.5: ...')`. Integração com Postgres real via Testcontainers (mesma imagem de `packages/db/test/postgres-image.ts`), nunca mock do banco.
- Código e commits em inglês; plano em português.

## Foco da revisão

1. **DDL do checkpoint idêntico ao da 1.2.0** e `setup()` inofensivo: um teste roda as seis instruções do pacote (copiadas como fixture) sobre o banco migrado e confere que o `information_schema` não muda.
2. **Papel `lever_agents`:** `UPDATE experiments` falha, `SELECT users` falha, `INSERT agent_runs` passa (AC-4.5).
3. **Um `pending` por experimento e ambiente** (índice único parcial, AC-3.3) e idempotência do parecer com `force` (AC-1.7, D6).
4. **Nenhum contrato existente quebra:** `pnpm test` do monorepo passa sem mexer em outros pacotes.

---

## 1. Decisões

> **Aprovadas pelo autor em 23/12/2026:** D1 a D10 com a recomendação de cada uma (inclusive o `DELETE` nas tabelas de checkpoint da D2 e a `0006` única com o papel, T4). T2 e T3 viram **um commit só**, para que todo commit passe nos testes.

- **D1 — Origem, versão e lugar do DDL do checkpoint (Q8).**
  - (a) Copiar o estado final das seis migrações do `@langchain/langgraph-checkpoint-postgres@1.2.0` para a `0006`, num schema Postgres `langgraph` (o `PostgresSaver` aceita `{ schema: 'langgraph' }`), declarar as tabelas no Drizzle com `pgSchema('langgraph')` (para o snapshot do kit conhecê-las e nunca propor `DROP`) e inserir `v = 0..5` em `langgraph.checkpoint_migrations`. A versão fica fixada em `services/agents` (exata, sem `^`) pela `agents-core`; subir de versão exige migration nova que reproduza as migrações internas novas.
  - (b) Deixar o `setup()` do pacote criar as tabelas no boot do serviço. Viola "migrations só em `packages/db`" e exige `CREATE` para o papel do serviço.
  - (c) Tabelas no schema `public`. Funciona, mas mistura tabelas de biblioteca com as da plataforma e complica os grants.
  - **Recomendação:** (a). Um teste em `packages/db` guarda as seis instruções da 1.2.0 como fixture e compara colunas, tipos, defaults e PKs.
- **D2 — Grants do papel `lever_agents` (FR-007, AC-4.5).** **Recomendação:** `CREATE ROLE lever_agents NOLOGIN` dentro de `DO $$ ... IF NOT EXISTS ... $$` (o papel é do cluster e o teste de migrations sobe o banco do zero); `USAGE` em `public` e `langgraph`;
  - `SELECT` só em: `projects`, `project_members` (para conferir o papel do usuário repassado pelo console), `environments`, `experiments`, `experiment_variants`, `experiment_environments`, `metrics`, `experiment_metrics`, `analysis_runs`, `experiment_results`, `srm_checks`, `model_versions`, `model_deployments`, `experiment_variant_models`;
  - `SELECT, INSERT, UPDATE` nas cinco `agent_*`;
  - `SELECT, INSERT, UPDATE, DELETE` nas quatro tabelas de `langgraph` — **desvio da 7.1**, que fala só em `SELECT/INSERT/UPDATE`: o `PostgresSaver` usa `DELETE` no `deleteThread` e na poda. Se preferir seguir a spec à letra, tiro o `DELETE` e a `agents-core` não usa essas funções;
  - nenhum grant em `users`, `accounts`, `sessions`, `verification_tokens`, `api_keys`, `audit_log`, `store_orders`, `flags`, `flag_environments`, `segments`, `config_versions`, `products`, embeddings e features.
- **D3 — Login do serviço.** A migration não pode ter senha. **Recomendação:** CLI `pnpm --filter @lever/db db:agents-login` que lê `AGENTS_DATABASE_URL`, cria (ou atualiza a senha de) um papel `LOGIN` com o usuário e a senha dessa URL e faz `GRANT lever_agents` a ele. Roda com o `DATABASE_URL` de administrador. `.env.example` traz `AGENTS_DATABASE_URL=postgres://lever_agents_app:lever-agents-local-password@localhost:5432/lever` (fictício). Nos testes, `SET ROLE lever_agents` basta.
- **D4 — Fixtures de resultados (Q10).** **Recomendação:** `packages/db/src/seed/analysis-fixtures.ts` exporta funções que inserem uma `analysis_runs` `succeeded` com `experiment_results` e `srm_checks` fixos para três cenários sobre o `checkout-layout` em `development`: `clearWinner` (primária significativa a favor de `multi-step`, proteção estável, SRM ok), `guardrailWorse` (proteção com piora e `pValueAdjusted` abaixo de α) e `srmAlert` (`srm_checks.p_value` abaixo do limiar da 002). O `db:seed` insere **só** `clearWinner`; os outros servem aos testes de integração de `agents-core`, `agents-graphs` e `console-004` (exportados por `@lever/db`). Os valores são ilustrativos, com comentário dizendo que não vêm de `packages/stats`, e respeitam o formato da 002 (efeitos nulos no controle). O `reco-model` continua sem resultados (está em `draft`).
- **D5 — Resultado do guardião (AC-3.4).** A 7.1 lista só `status`. **Recomendação:** coluna `outcome` (`pgEnum agent_run_outcome`: `action_requested`, `no_action`), anulável, preenchida só em `kind = 'guardian'`, com `CHECK (outcome IS NULL OR kind = 'guardian')`. `status` continua com os quatro valores da spec.
- **D6 — Idempotência do parecer com `force` (AC-1.7).** Um único absoluto em (experiment, environment, analysis_run, prompt_version) impede o `force`. **Recomendação:** coluna `forced boolean NOT NULL DEFAULT false` e índice único parcial nessas quatro colunas `WHERE forced = false`. O parecer "atual" é o mais recente por `created_at`. A rota usa `INSERT ... ON CONFLICT DO NOTHING` e relê.
- **D7 — Pedidos de ação (AC-3.3, AC-4.6).** **Recomendação:** índice único parcial `(experiment_id, environment_id) WHERE status = 'pending'`; `expires_at timestamptz NOT NULL` sem default no banco (quem cria calcula com `AGENTS_ACTION_EXPIRY_HOURS`, padrão 72, Q13); `CHECK ((status IN ('approved','rejected')) = (decided_at IS NOT NULL))`; `decided_by → users.id`; `rejection_reason text` anulável (AC-4.3). A virada para `expired` fica com quem lê (console e guardião tratam `expires_at < now()` como expirado e gravam `expired` na próxima escrita); um job de expiração não entra nesta etapa. `audit_resource_type` ganha `agent_action_request` (`ALTER TYPE ... ADD VALUE`, como a `0004`); a ação auditada é `update`, sem novo `audit_action`.
- **D8 — Contratos e códigos de erro.** **Recomendação:** `ERROR_CODES` ganha `no_analysis_run` (409, AC-1.5) e `budget_exhausted` (429, AC-6.3); `grounding_failed` e `budget_exceeded` **não** são erros HTTP, são `failure_reason`/status da execução. `chatStreamEventSchema` é uma união discriminada por `event` (`token`, `citations`, `error`, `done`). `Citation.value` é `z.number().finite()`; `field` é validado por fonte (ex.: `experiment_result` aceita só as colunas numéricas de `experiment_results`) por uma tabela `CITATION_FIELDS`.
- **D9 — Custo e consultas de orçamento (AC-6.1, NFR-004).** **Recomendação:** `cost_usd_micros bigint NOT NULL DEFAULT 0` (inteiro, sem arredondamento de float), tokens `integer NOT NULL DEFAULT 0`, `CHECK` de não negativos e índice `(project_id, started_at)` para somar o dia. `trace_id text` anulável. `prompt_version text NOT NULL`, `model text` anulável (o guardião sem LLM não tem modelo).
- **D10 — Variáveis em `.env.example`.** **Recomendação:** só as que a ordem 1 lê: `AGENTS_PORT=4400`, `LEVER_AGENTS_URL=http://localhost:4400`, `AGENTS_DATABASE_URL` (D3), `AGENTS_SERVICE_TOKEN` (fictício, do job de análise), `AGENTS_LLM_MODE=fake` (`fake` | `recorded` | `live`, FR-012), `ANTHROPIC_API_KEY=` vazio e comentado com valor fictício de exemplo (Q2), `AGENTS_MODEL_REPORT=claude-sonnet-5-5`, `AGENTS_MODEL_FAST=claude-haiku-5-5`, `AGENTS_DAILY_BUDGET_USD=2`, `AGENTS_ACTION_EXPIRY_HOURS=72` (Q13) e `AGENTS_TRACE_PROMPT_CONTENT=false` (seção 11). Os schemas Zod de env ficam no serviço, não aqui. Os tetos por execução (30k/4k e 15k/2k) são constantes em `agents.ts`, não variáveis.

## 2. Arquivos

| Arquivo                                                                                                | Responsabilidade                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/schemas/src/agents.ts` (novo)                                                                | Enums, `citationSchema`, `CITATION_FIELDS`, `agentReportSchema`, `ruleOverrideSchema`, `createReportRequestSchema`, `guardianRunRequestSchema`, `chatMessageRequestSchema`, `chatStreamEventSchema`, `actionRequestSchema`, `decideActionRequestSchema`, constantes de orçamento |
| `packages/schemas/src/agents.test.ts` (novo)                                                           | Testes dos contratos                                                                                                                                                                                                                                                             |
| `packages/schemas/src/{audit,errors,index}.ts`                                                         | `agent_action_request`, `no_analysis_run`, `budget_exhausted` (D7, D8), exports                                                                                                                                                                                                  |
| `packages/db/src/schema/agents.ts` (novo)                                                              | As cinco tabelas `agent_*` (D5, D6, D7, D9)                                                                                                                                                                                                                                      |
| `packages/db/src/schema/langgraph.ts` (novo)                                                           | `pgSchema('langgraph')` e as quatro tabelas do checkpointer (D1)                                                                                                                                                                                                                 |
| `packages/db/src/schema/{enums,relations,index}.ts`                                                    | Enums novos, relações, exports                                                                                                                                                                                                                                                   |
| `packages/db/migrations/0006_phase4_agents.sql`, `meta/**`                                             | Migration gerada + papel, grants e `checkpoint_migrations` (D1, D2)                                                                                                                                                                                                              |
| `packages/db/src/cli/agents-login.ts` (novo), `package.json`                                           | CLI `db:agents-login` (D3)                                                                                                                                                                                                                                                       |
| `packages/db/src/seed/{analysis-fixtures,data,index}.ts`                                               | Fixtures de resultados e seed (D4)                                                                                                                                                                                                                                               |
| `packages/db/test/{agents,langgraph-checkpoint,agents-role,analysis-fixtures,migrations,seed}.test.ts` | Integração com Testcontainers                                                                                                                                                                                                                                                    |
| `packages/db/test/fixtures/langgraph-checkpoint-postgres-1.2.0.sql` (novo)                             | As seis instruções do pacote, para comparação (D1)                                                                                                                                                                                                                               |
| `.env.example`                                                                                         | Variáveis da D10                                                                                                                                                                                                                                                                 |

## 3. Tarefas

Cada tarefa vira um commit em Conventional Commits, escrita teste primeiro (vermelho → verde).

### T1 — `feat(schemas): add agent report, citation, action request and chat contracts`

- [ ] `agents.ts` como na seção 2; `agentReportSchema` exatamente como a seção 10 (mais `tokens: { input, output, cache }`, AC-1.2).
- [ ] `audit.ts` com `agent_action_request`; `errors.ts` com `no_analysis_run` → 409 e `budget_exhausted` → 429.
- [ ] Testes:
  - `004/AC-1.2: agent report requires summary, recommendation, findings with citations, caveats, analysisRunId, prompt version and model`
  - `004/AC-1.2: recommendation accepts only ship_variant, keep_control, keep_running, inconclusive and invalid`
  - `004/AC-1.3: rule overrides record from, to and rule`
  - `004/AC-2.1: a citation needs source, id, field and a finite numeric value`
  - `004/AC-2.1: citation field must be a numeric field of its source`
  - `004/AC-1.1: create report request takes environment and optional force`
  - `004/AC-1.5: no_analysis_run is a known error code answered with 409`
  - `004/AC-6.3: budget_exhausted is a known error code answered with 429`
  - `004/AC-5.1: chat stream events are token, citations, error and done`
  - `004/AC-3.6: action request reason accepts guardrail and srm`
  - `004/AC-4.3: rejecting accepts an optional reason`
  - `004/AC-4.2: agent_action_request is an audited resource type`
  - `004/NFR-004: per run budgets are 30k/4k tokens for reports and 15k/2k for chat`
- [ ] `npx vitest run` e `npx tsc --noEmit` em `packages/schemas`; commitar.

### T2 + T3 (um commit) — `feat(db): add agent tables, langgraph checkpoint tables and migration 0006`

> Aprovado em 23/12/2026: T2 e T3 saem juntas num commit sempre verde.

#### T2 — tabelas `agent_*`

- [ ] `schema/agents.ts` com `id()` e `timestamps` de `columns.ts`; enums `agent_run_kind`, `agent_run_status`, `agent_run_outcome`, `agent_message_role`, `action_request_kind`, `action_request_reason`, `action_request_status`; FKs com `ON DELETE CASCADE` para projeto/ambiente/experimento e `RESTRICT` para `agent_run_id`; índices parciais e `CHECK`s das D5, D6, D7, D9.
- [ ] Ainda **sem** gerar migration (sai na T3, junto com o checkpoint, para ficar uma só).
- [ ] Testes (Testcontainers, sobre a migration da T3 — a T2 escreve os testes vermelhos e a T3 os deixa verdes; se preferir commits sempre verdes, T2 e T3 viram um commit só):
  - `004/AC-6.1: agent_runs stores input, output and cache tokens, model and cost in micros`
  - `004/AC-6.2: agent_runs accepts the budget_exceeded status`
  - `004/AC-3.4: guardian runs record the no_action outcome and other kinds reject an outcome`
  - `004/AC-1.7: a second unforced report for the same run and prompt version conflicts`
  - `004/AC-1.7: a forced report for the same run and prompt version is accepted`
  - `004/AC-1.6: a report keeps its analysis_run_id`
  - `004/AC-3.3: a second pending action request for the same experiment and environment is rejected`
  - `004/AC-3.3: a new pending request is accepted after the previous one is decided`
  - `004/AC-4.6: action requests require expires_at`
  - `004/AC-4.2: approved or rejected requests require decided_at`
  - `004/AC-5.5: messages belong to a conversation of one user and experiment`

#### T3 — checkpoint do LangGraph e migration `0006`

- [ ] `schema/langgraph.ts` (D1); `pnpm --filter @lever/db db:generate` → `0006_phase4_agents.sql`.
- [ ] Editar a `0006` só para: `ALTER TYPE "public"."audit_resource_type" ADD VALUE 'agent_action_request'` (se o kit não emitir), `INSERT INTO "langgraph"."checkpoint_migrations" (v) VALUES (0),(1),(2),(3),(4),(5)`.
- [ ] Fixture `langgraph-checkpoint-postgres-1.2.0.sql` com as seis instruções do pacote (schema `langgraph`).
- [ ] Testes:
  - `004/AC-5.5: migrations create the langgraph checkpoint tables matching checkpoint-postgres 1.2.0`
  - `004/AC-5.5: running the 1.2.0 setup statements on a migrated database changes nothing`
  - `004/AC-5.5: checkpoint_migrations holds versions 0 to 5`
  - `migrating from 0005 to 0006 keeps existing data`
  - `migrations apply on a fresh database`
- [ ] Rodar os testes da T2 e T3; commitar.

### T4 — `feat(db): add the lever_agents role with read-only platform grants`

- [ ] Bloco `DO $$` com `CREATE ROLE lever_agents NOLOGIN` e os grants da D2 num arquivo de migration à mão `0007_agents_role.sql` **ou** no fim da `0006` (ver nota) — **recomendação: no fim da `0006`**, para manter uma migration só, como a seção 7.1 pede.
- [ ] CLI `db:agents-login` (D3), com teste.
- [ ] Testes (com `SET ROLE lever_agents`):
  - `004/AC-4.5: lever_agents cannot update experiments`
  - `004/AC-4.5: lever_agents cannot write flags, model_deployments or experiment_results`
  - `004/AC-4.5: lever_agents can insert and update agent tables`
  - `004/AC-4.5: lever_agents can read experiments, metrics and analysis results`
  - `004/NFR-007: lever_agents cannot read users, accounts, sessions, api_keys or store_orders`
  - `004/AC-5.5: lever_agents can write langgraph checkpoint tables`
  - `004/AC-4.5: agents-login creates a login role that inherits lever_agents and is idempotent`
- [ ] Rodar e commitar.

### T5 — `feat(db): seed example analysis results for the agents`

- [ ] `analysis-fixtures.ts` com `clearWinner`, `guardrailWorse` e `srmAlert` (D4), ids fixos em `SEED_IDS.analysisFixtures`; `seed()` insere só `clearWinner`, idempotente.
- [ ] Testes:
  - `004/AC-1.1: the seed creates a succeeded analysis run for checkout-layout in development`
  - `004/AC-1.4: clearWinner has the primary metric with p_value_adjusted below alpha and control effects null`
  - `004/AC-3.2: guardrailWorse marks a guardrail metric worsening with p_value_adjusted below alpha`
  - `004/AC-3.6: srmAlert has an srm check below the threshold`
  - `fixtures insert only the analysis tables and are idempotent`
  - `seeding twice keeps the same analysis run count`
- [ ] Ajustar `seed.test.ts` da 001/002/003 se contarem `analysis_runs`; rodar e commitar.

### T6 — `chore: document phase 4 variables and run the full checks`

- [ ] `.env.example` com a D10.
- [ ] `pnpm lint && pnpm typecheck && pnpm test` no monorepo; corrigir só dentro do escopo.
- [ ] Commitar.

## 4. Cobertura

| Critério / requisito             | Onde nesta etapa                                    | Fica para                                     |
| -------------------------------- | --------------------------------------------------- | --------------------------------------------- |
| 004/AC-1.1                       | contrato da rota (T1), run `succeeded` no seed (T5) | `agents-core`, `agents-graphs`                |
| 004/AC-1.2                       | `agentReportSchema` (T1)                            | `agents-graphs`                               |
| 004/AC-1.3                       | só `ruleOverrides` no schema (T1)                   | `rules.ts` (autor), `agents-graphs`           |
| 004/AC-1.4                       | fixture com significância gravada (T5)              | `agents-graphs`                               |
| 004/AC-1.5                       | `no_analysis_run` (T1)                              | `agents-core`                                 |
| 004/AC-1.6, AC-1.7               | coluna e índice parcial (T2)                        | `agents-core`, `console-004`                  |
| 004/AC-2.1                       | `citationSchema` (T1)                               | `agents-core` (grounding)                     |
| 004/AC-2.2 a AC-2.5              | —                                                   | `agents-core`                                 |
| 004/AC-3.1, AC-3.5               | —                                                   | `agents-graphs`, `analysis-hook`              |
| 004/AC-3.2, AC-3.6               | fixtures (T5), enum de motivo (T1)                  | `rules.ts` (autor), `agents-graphs`           |
| 004/AC-3.3, AC-3.4               | índice parcial, `outcome` (T2)                      | `agents-graphs`                               |
| 004/AC-4.1 a AC-4.4              | tabela e auditoria (T1, T2)                         | `console-004`                                 |
| 004/AC-4.5                       | papel `lever_agents` (T4)                           | `agents-core` usa `AGENTS_DATABASE_URL`       |
| 004/AC-4.6                       | `expires_at` (T2)                                   | `console-004`, `agents-graphs`                |
| 004/AC-5.1 a AC-5.4              | eventos SSE (T1)                                    | `agents-core`, `agents-graphs`, `console-004` |
| 004/AC-5.5                       | tabelas de conversa e checkpoint (T2, T3)           | `agents-graphs` (retomada)                    |
| 004/AC-6.1 a AC-6.3              | colunas e índice (T2), códigos (T1)                 | `agents-core`                                 |
| FR-007, FR-008                   | T2, T3, T4                                          | —                                             |
| FR-001 a FR-006, FR-009 a FR-012 | —                                                   | demais worktrees                              |
| NFR-004, NFR-007                 | constantes (T1), grants (T4)                        | `agents-core`                                 |

## 5. Fora desta etapa

- Qualquer código em `services/agents`, no console ou no job de análise.
- `rules.ts` e o gabarito do eval set (autor, seção 9).
- Job de expiração de pedidos (D7).
- Dashboard e métricas (`quality-004`).

## 6. Perguntas para o autor

> Respondidas em 23/12/2026: todas como recomendado (D1, D2 com `DELETE`, D4 com três cenários, D5/D6 aprovadas) e T2+T3 num commit só.

1. **D1:** schema `langgraph` separado e DDL fixado na 1.2.0, com `checkpoint_migrations` pré-preenchida, está bom?
2. **D2:** aceita o `DELETE` nas tabelas de checkpoint (desvio da 7.1) e a lista de tabelas legíveis, que exclui `users`, `audit_log` e `store_orders`?
3. **D4:** três cenários fixos sobre o `checkout-layout` (só `clearWinner` no `db:seed`) bastam, ou quer outro experimento dedicado aos agentes?
4. **D5/D6:** as colunas `outcome` e `forced`, que não estão na 7.1, podem entrar?
5. **T2/T3:** prefere commits sempre verdes (T2 e T3 num commit só) ou o par vermelho → verde como está?
