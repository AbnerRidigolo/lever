# Plano — Spec 003, etapa `recommendation` (worktree de ordem 1)

> **Para agentes:** use a skill `superpowers:subagent-driven-development` (recomendada) ou `superpowers:executing-plans` para executar este plano tarefa a tarefa. Os passos usam caixas (`- [ ]`) para acompanhar o progresso.

| Campo       | Valor                                                                                                                         |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Spec        | `specs/003-recomendacao/spec.md` (aprovada em 04/12/2026, Q1 a Q9 como recomendado, D = 64)                                   |
| Etapa       | `recommendation` (seção 12, ordem 1): serviço de recomendação                                                                 |
| Status      | Rascunho, aguardando aprovação do autor (D1 a D10)                                                                            |
| Escopo      | `services/recommendation/**` e `infra/k6/recommendation.js` (+ `infra/k6/README.md`, ver D9)                                  |
| Depende de  | `base-003` mesclada (contratos em `packages/schemas/src/recommendation.ts`, tabelas da 7.1, migration `0005`, `.env.example`) |
| Desbloqueia | `store-003` (chama o serviço) e `quality-003` (medição do NFR-001/NFR-006, dashboard)                                         |

**Objetivo:** entregar `services/recommendation` (Fastify, porta 4300) com:

- `POST /v1/recommendations` autenticado pela API key da spec 001, ambiente vindo da chave;
- fluxo features online → torre de usuário (ONNX) → pgvector (K = 200) → features dos candidatos → ranqueador (ONNX) → corte, com a lógica de ranqueamento e a popularidade **do autor**;
- carga das versões `production` e `in_experiment` do registro (artefato no SeaweedFS, verificado por SHA-256) e troca a quente;
- fallback por popularidade (`cold_start`, `error`), métricas Prometheus e traces OpenTelemetry;
- k6 do NFR-001 e do NFR-006 em `infra/k6/recommendation.js`.

Esta etapa cobre AC-1.4 (métrica de idade), AC-2.3/NFR-004 (lado Node, com fixtures de teste), AC-3.3, AC-4.2 e AC-4.3 (consulta), AC-5.1 a AC-5.7 e a parte de serviço de AC-6.2. Reservado ao autor: `src/ranking.ts` (`rankCandidates`) e `src/popularity.ts` (fórmula e janela da lista de popularidade).

**Arquitetura:**

- **Padrão de serviço.** Igual a `services/collector` e `services/decision`: `env.ts` (Zod + `parseEnv`, reaproveitando `dbEnvSchema` e as variáveis `LAKE_S3_*`), `app.ts` com `buildApp(deps)` (injeção para testes), `main.ts`, `telemetry.ts` (`@fastify/otel` + OTLP opcional), `metrics.ts` (`prom-client`), rota em `routes/recommendations.ts`. De `@lever/service-kit` vêm `requireApiKey`/`authOf`, `ApiKeyStore` + `createDbApiKeySource`, `registerErrorHandlers`/`HttpError`, `healthRoutes`, `metricsPlugin` e `withTimeout`.
- **Registro de modelos.** `registry/model-registry.ts` lê `model_versions` + `model_deployments` (status `production`/`in_experiment`) e `experiment_variant_models` via Drizzle; `registry/artifact-store.ts` baixa o ONNX do bucket `LEVER_MODELS_BUCKET` com `@aws-sdk/client-s3` (como `collector/src/s3-sink.ts`), calcula SHA-256 e recusa se não conferir (AC-3.3). Um `ModelCatalog` imutável (versão → par de sessões ONNX) é trocado atomicamente por referência; requisições em curso mantêm a referência antiga (AC-5.6, D3).
- **ONNX.** `onnx/session.ts` encapsula `onnxruntime-node` (`InferenceSession.create(buffer)`), com `runUserTower(features)` → `Float32Array(64)` e `runRanker(matrix)` → scores. Nomes de entrada/saída vêm de um manifesto ao lado do artefato (D5).
- **pgvector.** `candidates.ts` faz `ORDER BY embedding <=> $1 LIMIT 200` filtrado por `model_version_id` com `cosineDistance` do Drizzle, e `SET LOCAL hnsw.ef_search` numa transação (D6).
- **Corte e fallback.** `recommend.ts` orquestra o fluxo com `withTimeout` por pedido; qualquer erro ou tempo estourado vira `fallback: 'error'` com a lista de `popularity.ts` (cacheada em memória e recarregada periodicamente). Usuário sem linha em `user_features_online` → `cold_start`.

## Restrições globais

- TypeScript estrito, sem `any`, exports nomeados, Zod em toda fronteira (request, response, env, manifesto, features jsonb).
- **Não altera `packages/schemas`, `packages/db` nem cria migration.** Se algo faltar, para e descreve (D2, D3, D4).
- **Reservado ao autor:** `src/ranking.ts` e `src/popularity.ts` só com assinatura, tipos e `throw new Error('not implemented: reserved for author')`. Testes desses arquivos ficam em `it.skip`/`it.todo` até o autor implementar, mas o resto do serviço é testado com dublês injetados (`RankFn`, `PopularityFn`).
- Modelos ONNX de teste gerados por um script determinístico do próprio serviço (`test/fixtures/build-models.ts`, D5); nada do `ml/` é necessário para os testes passarem.
- Testes citam o ID: `it('003/AC-5.4: ...')`. Integração com Postgres real (imagem `pgvector/pgvector:0.8.7-pg17-trixie`) e SeaweedFS reais via Testcontainers, como `services/collector/test/{postgres-image,seaweedfs}.ts`; nunca mock do banco.
- Logs `pino` sem `userId` em claro (hash ou omitido); código e commits em inglês; plano em português.

## Foco da revisão

1. **Fronteira do autor.** Nenhuma regra de corte, exclusão ou fórmula de popularidade fora de `ranking.ts`/`popularity.ts`; o serviço só reúne os dados de entrada (incluindo os comprados em 30 dias) e repassa.
2. **Troca a quente sem 5xx.** Carga nova completa e verificada antes de trocar a referência; falha de carga mantém o catálogo anterior (AC-5.6, NFR-006).
3. **Fallback nunca vira 5xx** (AC-5.4): só 400/401/404/429 saem com erro.
4. **Latência.** Uma ida ao Postgres para features + uma para pgvector + uma para features dos candidatos e comprados; meta NFR-001.

---

## 1. Decisões que preciso que você aprove

- **D1 — Contrato do código do autor.** **Recomendação:** `rankCandidates(input: RankInput): RankedList` em `ranking.ts`, com `RankInput = { userFeatures, candidates: { productId, distance, features }[], purchasedProductIds: ReadonlySet<string>, limit, scoreBatch: (rows: Float32Array[]) => Promise<Float32Array> }` (o autor monta o vetor e chama o ranqueador ONNX por `scoreBatch`) e `RankedList = { productId, score }[]`; como `scoreBatch` é assíncrono, a assinatura vira `Promise<RankedList>`. `popularity.ts`: `computePopularity(input: { environmentId, now, db }): Promise<RankedList>`. O serviço trata posição (`1..n`) e o `recommendationId`.
- **D2 — Comprados nos últimos 30 dias (AC-5.2).** A única fonte no Postgres é `store_orders` (`user_id`, `items jsonb`, `placed_at`), que é da loja demo e não tem `project_id`/`environment_id`. **Recomendação:** ler `store_orders` filtrando `placed_at >= now() - PURCHASE_EXCLUSION_DAYS` e extrair `productId` dos itens validando com Zod, e registrar como débito a falta de escopo por ambiente (resolver numa spec futura). Alternativa: uma feature online de comprados vinda da `features` (depende do autor).
- **D3 — Como detectar mudança no registro (AC-5.6).** Não existe `NOTIFY` em `model_deployments`/`experiment_variant_models` (só em `config_versions`, migration `0002`), e esta worktree não cria migration. **Recomendação:** polling a cada `RECO_REGISTRY_POLL_MS` (padrão 5.000) comparando um fingerprint (`max(updated_at)` + contagem); um trigger `NOTIFY` fica como melhoria para quando migrations voltarem a ser liberadas.
- **D4 — 429 (seção 10).** Nenhum serviço nem o `service-kit` tem limitador hoje. **Recomendação:** não implementar 429 nesta etapa (o contrato só lista o código) e registrar como pendência; alternativa: `@fastify/rate-limit` por API key só neste serviço.
- **D5 — Modelos de teste e manifesto ONNX.** **Recomendação:** cada artefato tem um `manifest.json` ao lado (`{ inputName, outputName, featureNames, dimensions }`, validado por Zod no serviço) cuja convenção a `ml` adota; para testes, um script gera com `onnx` mínimo (MatMul) uma torre e um ranqueador lineares determinísticos, mais fixtures de paridade com saída esperada calculada em TS. A paridade real com Python (AC-2.3) roda contra as fixtures que a `ml` grava em `ml/fixtures/` quando existirem (teste pulado se ausentes).
- **D6 — Busca HNSW.** **Recomendação:** `hnsw.ef_search = 100` via `SET LOCAL` (o padrão 40 é menor que K = 200 e devolveria menos de 200 candidatos); teste de recall > 0,95 e p99 < 10 ms com 10.000 produtos sintéticos (NFR-003). Ajuste de `m`/`ef_construction` exigiria migration: só se o teste falhar, e aí volto com a mudança descrita.
- **D7 — `modelVersion` omitida.** **Recomendação:** sem `modelVersion`, usar o par `production` do ambiente; sem `production`, `fallback: 'error'` com popularidade. `modelVersion` é o rótulo de variante → par (`experiment_variant_models`) resolvido pelo registro; desconhecida ou `archived` → 404 `model_version_not_found` (AC-5.7). Preciso confirmar: o rótulo enviado pela loja é a `version` do two-tower (que nomeia o par) ou um identificador do par? Recomendo a `version` do two-tower, e o ranqueador vem da associação.
- **D8 — Orçamento de tempo.** **Recomendação:** `RECO_MODEL_TIMEOUT_MS = 100` no servidor (abaixo dos 150 ms da loja, NFR-002), estourou → popularidade com `fallback: 'error'`.
- **D9 — Escopo em `infra/`.** O bucket `lever-models` não é criado pelo `seaweedfs-init` do compose (só `LAKE_BUCKET`), e o dashboard é da `quality-003`. **Recomendação:** o serviço cria o bucket se não existir ao subir (idempotente, como teste e dev precisam) e não toco no compose; o k6 entra aqui porque a spec fixa NFR-001, mas a medição oficial fica na `quality-003`.
- **D10 — Cache de features de produto.** **Recomendação:** `product_features_online` (~2.000 linhas) carregada em memória por ambiente junto com o catálogo e recarregada no mesmo polling; features do usuário sempre lidas por pedido. A idade (`now - data_through`) vira a métrica `lever_reco_feature_age_seconds` (AC-1.4).

## 2. Arquivos

| Arquivo                                                                                          | Responsabilidade                                                                          |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| `services/recommendation/package.json`, `tsconfig*.json`, `vitest.config.ts`, `eslint.config.js` | Pacote `@lever/recommendation`, mesmas versões do collector + `onnxruntime-node`          |
| `src/env.ts`                                                                                     | `recommendationEnvSchema` (porta 4300, bucket, `LAKE_S3_*`, timeouts, polling)            |
| `src/app.ts`, `src/main.ts`, `src/telemetry.ts`                                                  | `buildApp(deps)`, ciclo de vida, OpenTelemetry                                            |
| `src/metrics.ts`                                                                                 | Latência por etapa, fallback por motivo, versões carregadas, erros de carga, idade, score |
| `src/routes/recommendations.ts`                                                                  | `POST /v1/recommendations` com Zod de entrada/saída                                       |
| `src/recommend.ts`                                                                               | Orquestração do fluxo, timeout e fallback                                                 |
| `src/candidates.ts`                                                                              | Consulta pgvector por versão (D6)                                                         |
| `src/features.ts`, `src/purchases.ts`                                                            | Features online (usuário, produto em cache) e comprados em 30 dias (D2, D10)              |
| `src/registry/{model-registry,artifact-store,model-catalog,reloader}.ts`                         | Registro, download + SHA-256, troca atômica, polling (D3)                                 |
| `src/onnx/session.ts`                                                                            | Sessões ONNX e manifesto (D5)                                                             |
| `src/ranking.ts`, `src/popularity.ts`                                                            | **Autor**: assinaturas que lançam `not implemented: reserved for author` (D1)             |
| `test/**`                                                                                        | Unitários e integração (Testcontainers Postgres + SeaweedFS), fixtures ONNX               |
| `infra/k6/recommendation.js`, `infra/k6/README.md`                                               | Carga NFR-001 e recarga NFR-006                                                           |
| `services/recommendation/README.md`                                                              | Como rodar e o que é do autor                                                             |

## 3. Tarefas

Cada tarefa vira um commit em Conventional Commits.

### T1 — `feat(recommendation): scaffold the Fastify service with auth, health and metrics`

- [ ] Pacote, `env.ts`, `app.ts`, `main.ts`, `telemetry.ts`, `metrics.ts` no padrão do collector; rota com Zod e resposta fixa de popularidade injetada.
- [ ] Testes:
  - `003/AC-5.5: an invalid API key answers 401 in the errors.ts format`
  - `003/AC-5.5: the environment comes from the API key`
  - `003/AC-5.1: an invalid body answers 400 (limit outside 1..20, unknown slot)`
  - `/health and /metrics respond`; `env defaults and validation`
- [ ] `npx vitest run`, `npx tsc --noEmit`; commitar.

### T2 — `feat(recommendation): add author stubs for ranking and popularity`

- [ ] `ranking.ts` e `popularity.ts` com tipos da D1 e `throw new Error('not implemented: reserved for author')`.
- [ ] Testes (pulados até o autor, exceto o primeiro):
  - `ranking and popularity throw not implemented: reserved for author`
  - `003/AC-5.2: rankCandidates excludes products purchased in the last 30 days` (skip)
  - `003/AC-5.2: rankCandidates returns at most limit items ordered by score` (skip)
  - `003/AC-5.3: popularity returns active products of the environment` (skip)
- [ ] Commitar.

### T3 — `feat(recommendation): load and verify ONNX models from the SeaweedFS registry`

- [ ] `artifact-store`, `model-registry`, `onnx/session`, `model-catalog`; fixtures ONNX determinísticas (D5); criação idempotente do bucket (D9).
- [ ] Testes:
  - `003/AC-3.3: a model whose sha256 does not match is refused and logged`
  - `003/AC-5.6: production and in_experiment versions are loaded at startup`
  - `003/AC-2.3: the user tower and ranker outputs match the fixtures within 1e-4` (+ teste das fixtures da `ml`, pulado se ausentes)
  - `an invalid manifest is refused`
- [ ] Commitar.

### T4 — `feat(recommendation): search candidates in pgvector by model version`

- [ ] `candidates.ts` com `cosineDistance`, filtro por versão e `SET LOCAL hnsw.ef_search` (D6).
- [ ] Testes (Testcontainers):
  - `003/AC-4.2: each two_tower version queries only its own embeddings`
  - `003/AC-4.3: the search returns up to 200 candidates`
  - `003/AC-4.3: HNSW recall against exact search is above 0.95 with 10,000 products (NFR-003)`
  - `NFR-003: p99 of the HNSW query is under 10 ms with 10,000 products`
- [ ] Commitar.

### T5 — `feat(recommendation): serve the recommendation flow with fallbacks`

- [ ] `features.ts`, `purchases.ts` (D2), `recommend.ts` com `withTimeout` (D8) e resolução de `modelVersion` (D7); `RankFn`/`PopularityFn` injetáveis.
- [ ] Testes:
  - `003/AC-5.1: a valid request answers 200 with up to limit ordered items, modelVersion and recommendationId`
  - `003/AC-5.2: the flow calls features, user tower, pgvector, candidate features and ranker in order with K = 200`
  - `003/AC-5.2: products purchased in the last 30 days are passed to the ranking`
  - `003/AC-5.3: a user without features gets popularity with fallback cold_start`
  - `003/AC-5.4: a model error, timeout or unloaded model answers 200 with fallback error and logs and counts the reason`
  - `003/AC-5.7: an unknown or archived modelVersion answers 404 model_version_not_found`
  - `003/AC-6.2: the modelVersion sent by the client selects the pair of the variant`
  - `003/AC-1.4: feature age is exposed as a metric`
- [ ] Commitar.

### T6 — `feat(recommendation): hot-swap model versions when the registry changes`

- [ ] `reloader.ts` com polling (D3); troca atômica; falha mantém o catálogo anterior; recarga das features de produto e da popularidade.
- [ ] Testes:
  - `003/AC-5.6: a new production version is served without restart`
  - `003/AC-5.6: in-flight requests finish on the previous catalog`
  - `003/AC-5.6: a failed reload keeps the previous catalog and counts the error`
- [ ] Commitar.

### T7 — `test(k6): add the recommendation load test`

- [ ] `infra/k6/recommendation.js` no estilo de `evaluate.js` (API key só pelo env do shell): cenário `load` 200 req/s com thresholds `p(99)<50` e `p(50)<15` (NFR-001); cenário `reload` 200 req/s com `http_req_failed` e 5xx = 0 enquanto o status muda (NFR-006). README atualizado.
- [ ] Rodar um smoke local (`RATE=20 DURATION=10s`); commitar.

### T8 — `chore(recommendation): document and run the full checks`

- [ ] README do serviço; cobertura > 80% excluindo `ranking.ts`/`popularity.ts` (NFR-007).
- [ ] `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm format:check`; commitar.

## 4. Cobertura da spec nesta etapa

| Requisito / critério                                         | Onde                                                          |
| ------------------------------------------------------------ | ------------------------------------------------------------- |
| 003/AC-5.1, AC-5.5, FR-006                                   | T1, T5                                                        |
| 003/AC-5.2                                                   | T5 (fluxo); regras em `ranking.ts` do autor (T2, testes skip) |
| 003/AC-5.3, AC-5.4                                           | T5; fórmula em `popularity.ts` do autor                       |
| 003/AC-5.6, NFR-006                                          | T3, T6, T7                                                    |
| 003/AC-5.7                                                   | T5                                                            |
| 003/AC-3.3, FR-004 (leitura)                                 | T3                                                            |
| 003/AC-4.2, AC-4.3, NFR-003, FR-005 (consulta)               | T4                                                            |
| 003/AC-2.3, NFR-004 (lado Node)                              | T3; fixtures reais da `ml`                                    |
| 003/AC-1.4 (métrica de idade)                                | T5                                                            |
| 003/AC-6.2 (lado serviço)                                    | T5; lado loja na `store-003`                                  |
| NFR-001                                                      | T7; medição oficial na `quality-003`                          |
| NFR-007                                                      | T8                                                            |
| 429 da seção 10                                              | Fora (D4)                                                     |
| Demais AC (US-1 a US-3 de dados/treino, US-6/7), NFR-002/005 | Outras worktrees                                              |

## 5. Execução

| Tarefa | Commit | Resultado |
| ------ | ------ | --------- |
| T1–T8  | —      | —         |

## 6. Perguntas para o autor

1. **D1:** a assinatura assíncrona `rankCandidates(input): Promise<RankedList>` com `scoreBatch` injetado serve, ou prefere que o serviço rode o ranqueador e você receba só os scores?
2. **D2:** aceita ler os comprados de `store_orders` (sem escopo de ambiente) nesta fase?
3. **D3/D4:** polling em vez de `NOTIFY`, e 429 adiado, estão de acordo?
4. **D7:** o rótulo `modelVersion` que a loja envia é a `version` do two-tower?
