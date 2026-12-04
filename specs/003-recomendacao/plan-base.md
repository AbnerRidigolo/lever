# Plano — Spec 003, etapa `base-003` (worktree de ordem 0)

> **Para agentes:** use a skill `superpowers:subagent-driven-development` (recomendada) ou `superpowers:executing-plans` para executar este plano tarefa a tarefa. Os passos usam caixas (`- [ ]`) para acompanhar o progresso.

| Campo       | Valor                                                                                                     |
| ----------- | --------------------------------------------------------------------------------------------------------- |
| Spec        | `specs/003-recomendacao/spec.md` (aprovada em 04/12/2026, Q1 a Q9 como recomendado, D = 64)               |
| Etapa       | `base-003` (seção 12, ordem 0): contratos, tabelas, extensão `vector`, seed do catálogo e do `reco-model` |
| Status      | Rascunho, aguardando aprovação do autor (D1 a D10)                                                        |
| Escopo      | `packages/schemas`, `packages/db` (schema, migration `0005`, seed, testes) e `.env.example`               |
| Depende de  | Spec 002 mesclada (métricas `ratio`, `audit_resource_type` com `metric`, migration `0004`)                |
| Desbloqueia | Todas as worktrees de ordem 1: `ml`, `features`, `recommendation`, `console-003`, `traffic-003`           |

**Objetivo:** deixar prontos, num único PR, os contratos Zod e as tabelas de que as worktrees de ordem 1 precisam para rodar em paralelo sem tocar em `packages/schemas`, `packages/db` nem criar migration:

- schemas de produto, recomendação (request/response), versão de modelo e status, variante → modelo, features online e eventos `reco_*`;
- tabelas da seção 7.1 (`products`, `model_versions`, `model_deployments`, `experiment_variant_models`, `product_embeddings`, `user_features_online`, `product_features_online`);
- migration `0005` com `CREATE EXTENSION IF NOT EXISTS vector`, a coluna `vector(64)` e o índice HNSW;
- seed com ~2.000 produtos sintéticos determinísticos e o experimento `reco-model` com as suas métricas.

Esta etapa cobre AC-1.1, AC-4.4 e a parte de dados de AC-3.1, AC-3.2, AC-3.4, AC-4.1, AC-4.2, AC-6.1 e AC-6.4. Nada aqui é reservado ao autor: não há modelo, ranqueamento, popularidade nem estatística.

**Arquitetura:**

- **Contratos.** Um arquivo novo `packages/schemas/src/recommendation.ts` concentra constantes (`RECO_CANDIDATES_K = 200`, `EMBEDDING_DIMENSIONS = 64`, `RECO_LIMIT_DEFAULT = 8`, `RECO_LIMIT_MAX = 20`, `PURCHASE_EXCLUSION_DAYS = 30`), enums (`MODEL_KINDS`, `MODEL_STATUSES`, `RECO_SLOTS`, `RECO_FALLBACKS`) e schemas. `products.ts` guarda o catálogo. Os tipos saem por `z.infer`.
- **pgvector no Drizzle.** O `drizzle-orm` 0.45.4 do repositório já tem a coluna nativa `vector` em `drizzle-orm/pg-core` (`vector('embedding', { dimensions: 64 })`, mais `halfvec`, `sparsevec` e `bit`) e os helpers `cosineDistance`/`l2Distance`. O índice sai com `index().using('hnsw', t.embedding.op('vector_cosine_ops'))`. O `drizzle-kit` não emite `CREATE EXTENSION`, então a linha entra à mão no topo da migration gerada (D2).
- **Ciclo de vida.** `model_deployments` guarda o status por ambiente; a regra "um `production` por tipo e ambiente" é um índice único parcial. As transições da seção 8.4 viram uma função pura `canTransitionModelStatus(from, to)` em `packages/schemas`, usada depois pelo console e pelo serviço.
- **Seed.** Um gerador determinístico em `packages/db/src/seed/catalog.ts` reproduz os 24 produtos atuais da loja (mesmos ids e campos) e completa até ~2.000. O seed insere o catálogo por projeto e o `reco-model` em `draft`, sem associações a modelos (D6).

## Restrições globais

- TypeScript estrito, sem `any`, exports nomeados.
- **Esta é a única worktree que altera `packages/schemas` e `packages/db` e cria migration** até a ordem 1 terminar (seção 12 da spec, AGENTS.md).
- Uma migration só, `0005_phase3_recommendation`, gerada pelo `drizzle-kit generate` e editada apenas para o `CREATE EXTENSION` (e o que o kit não souber gerar, sempre registrado no plano).
- Contratos existentes **não mudam de forma incompatível**: `experimentVariantSchema`, `trackEventSchema`, `eventPropertiesSchema` e o SDK ficam como estão (Q2, Q4). Só acréscimos.
- **Nada reservado ao autor.** Sem two-tower, sem ranqueador, sem fórmula de popularidade, sem definição de features (o schema de features online é genérico, D7), sem estatística.
- Só dados sintéticos: nomes de produto gerados de listas fixas, sem marcas reais.
- Testes citam o ID com prefixo: `it('003/AC-4.4: ...')`. Integração com Postgres real via Testcontainers (imagem `pgvector/pgvector:0.8.7-pg17-trixie`, a mesma do compose e de `test/postgres-image.ts`), nunca mock do banco.
- Código e commits em inglês; plano em português.

## Foco da revisão

1. **Migration com pgvector.** `CREATE EXTENSION IF NOT EXISTS vector` antes de qualquer `vector(64)`; o teste de migrations sobe do zero e de `0004` para `0005`.
2. **Unicidade de `production`.** O índice parcial precisa do `kind` na própria tabela `model_deployments` (D3); um teste tenta duas versões `production` do mesmo tipo e ambiente.
3. **Catálogo determinístico e compatível.** Os 24 produtos atuais saem idênticos aos de `apps/store/src/catalog/products.json` (teste de leitura, sem alterar a loja).
4. **Nenhum contrato existente quebra.** `pnpm test` do monorepo inteiro passa sem mexer em outros pacotes.

---

## 1. Decisões que preciso que você aprove

- **D1 — Onde fica o gerador do catálogo de ~2.000 produtos (Q1).** O gerador atual está em `apps/store/src/catalog/generate.ts`, fora do escopo desta worktree.
  - (a) Novo gerador em `packages/db/src/seed/catalog.ts`, com a mesma semente (`20_261_103`) e as mesmas listas, que reproduz os 24 produtos atuais e estende até 2.000 (500 por categoria). A loja continua lendo o JSON até a `store-003` passar a ler do Postgres.
  - (b) Mover o gerador para `packages/schemas` e fazer a loja importá-lo. Mexe em `apps/store` agora.
  - **Recomendação:** (a). Um teste lê o `products.json` da loja (somente leitura) e confere os 24 primeiros. A `store-003` apaga o gerador e o JSON da loja.
- **D2 — Como expressar o pgvector no Drizzle e na migration.** **Recomendação:** coluna nativa `vector('embedding', { dimensions: EMBEDDING_DIMENSIONS }).notNull()` e índice `index('product_embeddings_hnsw_idx').using('hnsw', t.embedding.op('vector_cosine_ops'))`, com os parâmetros padrão do HNSW (`m = 16`, `ef_construction = 64`); o ajuste fino fica para a `recommendation` se o NFR-003 pedir. No SQL gerado, acrescentar à mão `CREATE EXTENSION IF NOT EXISTS vector;--> statement-breakpoint` como primeira linha. Alternativa descartada: `customType`, que só se justifica em versões antigas do Drizzle.
- **D3 — Um `production` por tipo e ambiente.** O índice parcial não enxerga `model_versions.kind` a partir de `model_deployments`. **Recomendação:** `model_deployments` ganha `kind` desnormalizado, garantido por FK composta `(model_version_id, kind) → model_versions(id, kind)` (com `unique(id, kind)` em `model_versions`), e `uniqueIndex(...).on(environmentId, kind).where(sql\`status = 'production'\`)`. Mais `unique(model_version_id, environment_id)`: uma linha de status por versão e ambiente. Alternativa: trigger, descartada por esconder a regra.
- **D4 — Enums, transições e auditoria.** `MODEL_KINDS = ['two_tower', 'ranker']`, `MODEL_STATUSES = ['candidate', 'in_experiment', 'production', 'archived']`, viram `pgEnum` como os demais. `AUDIT_RESOURCE_TYPES` ganha `model_version` (`ALTER TYPE ... ADD VALUE`, como a `0004` fez com `metric`). `canTransitionModelStatus(from, to)` codifica a seção 8.4 sem acesso ao banco; a condição "production só se houver outro production" fica com quem chama, porque depende do estado. **Recomendação:** aceitar, com a tabela de transições exportada para o console reutilizar.
- **D5 — Colunas de `products` além da seção 7.1 (Q6).** Para que o Postgres seja a fonte única (FR-001), a loja precisa também da descrição e dos dados da ilustração que hoje estão no JSON. **Recomendação:** colunas da spec (`project_id`, `product_id`, `name`, `category`, `price_cents`, `active`) mais `description text` e `display jsonb` (validado por `productDisplaySchema`, com os campos de ilustração atuais). `category` é `text` validado pelo Zod (`PRODUCT_CATEGORIES`, as quatro atuais), não `pgEnum`, porque o catálogo é por projeto.
- **D6 — Seed do `reco-model` (AC-6.4).** Os modelos v1 e v2 não existem até a `ml` treinar. **Recomendação:** o seed cria o experimento `reco-model` com variantes `v1` (controle) e `v2`, 50/50, em `draft` nos dois ambientes, com as métricas `reco-ctr` (nova, `ratio`, `reco_click` ÷ `reco_impression`, primária), `checkout-conversion` (secundária, já existe) e `checkout-error-rate` (proteção, já existe). Nenhuma linha em `experiment_variant_models` nem em `model_versions`: a associação é feita pelo console (`console-003`) depois do treino. O cenário de ponta a ponta da `quality-003` registra os modelos e põe o experimento em `running`.
- **D7 — Features online genéricas.** A definição das features é do autor (8.1). **Recomendação:** `features jsonb` validado por `onlineFeaturesSchema = z.record(z.string(), z.number().finite())`, mais `feature_schema_version text` e `data_through timestamptz`; chave única `(environment_id, user_id)` e `(environment_id, product_id)`. A `features` define os nomes; nenhum nome de feature entra nesta worktree.
- **D8 — Chave dos embeddings.** **Recomendação:** `product_embeddings(model_version_id → model_versions.id, product_id → products.id (uuid), embedding vector(64))`, `unique(model_version_id, product_id)`, `ON DELETE CASCADE` nas duas FKs. A consulta filtra por `model_version_id` (AC-4.2). A garantia de que a versão é `two_tower` fica com quem publica (serviço/`ml`), não com o banco.
- **D9 — Erro de `modelVersion` desconhecida (AC-5.7).** **Recomendação:** acrescentar `model_version_not_found` a `ERROR_CODES` (resposta 404), em vez de reaproveitar `not_found`, para a loja distinguir do resto. É acréscimo; os consumidores atuais não mudam.
- **D10 — Variáveis em `.env.example`.** **Recomendação:** só as que a ordem 1 vai ler: `LEVER_RECOMMENDATION_URL=http://localhost:4300`, `RECOMMENDATION_PORT=4300`, `LEVER_MODELS_BUCKET=lever-models` (SeaweedFS) e `RECOMMENDATION_TIMEOUT_MS=150` (NFR-002). K e D **não** viram variável: são constantes de `packages/schemas` (Q5, Q9: fixos nesta fase). Os schemas de env de cada serviço ficam nos próprios serviços.

## 2. Arquivos

| Arquivo                                                                                                | Responsabilidade                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/schemas/src/products.ts` (novo)                                                              | `PRODUCT_CATEGORIES`, `productSchema`, `productDisplaySchema`, padrão `prd-NNNN` (D5)                                                                                                                                                                           |
| `packages/schemas/src/recommendation.ts` (novo)                                                        | Constantes K, D e limites; `recommendationRequestSchema`, `recommendationResponseSchema`; `MODEL_KINDS`, `MODEL_STATUSES`, `modelVersionSchema`, `canTransitionModelStatus`; `variantModelSchema`; `onlineFeaturesSchema`; `recoEventPropertiesSchema` (D4, D7) |
| `packages/schemas/src/audit.ts`, `errors.ts`, `index.ts`                                               | `model_version` em auditoria, `model_version_not_found` (D9), exports                                                                                                                                                                                           |
| `packages/schemas/src/*.test.ts`                                                                       | Testes dos contratos                                                                                                                                                                                                                                            |
| `packages/db/src/schema/{products,models,features}.ts` (novos), `enums.ts`, `relations.ts`, `index.ts` | Tabelas da 7.1 (D2, D3, D5, D7, D8)                                                                                                                                                                                                                             |
| `packages/db/migrations/0005_phase3_recommendation.sql`, `meta/**`                                     | Migration gerada + `CREATE EXTENSION` (D2)                                                                                                                                                                                                                      |
| `packages/db/src/seed/{catalog,data,index}.ts`                                                         | Gerador do catálogo e seed do `reco-model` (D1, D6)                                                                                                                                                                                                             |
| `packages/db/test/{recommendation,catalog-seed,migrations,seed}.test.ts`                               | Integração com Testcontainers                                                                                                                                                                                                                                   |
| `.env.example`                                                                                         | Variáveis da D10                                                                                                                                                                                                                                                |

## 3. Tarefas

Cada tarefa vira um commit em Conventional Commits.

### T1 — `feat(schemas): add product and recommendation contracts`

- [ ] `products.ts` e `recommendation.ts` como na seção 2; `recommendationRequestSchema` = `{ userId, slot: 'home' | 'product_page', limit?: 1..20 (padrão 8), modelVersion?, contextProductId? }`; resposta `{ recommendationId, modelVersion, fallback: null | 'cold_start' | 'error', items: [{ productId, score, position }] }` (seção 10).
- [ ] `recoEventPropertiesSchema` `{ recommendationId, productId, position, slot, modelVersion }`, compatível com `eventPropertiesSchema`.
- [ ] `audit.ts` com `model_version`; `errors.ts` com `model_version_not_found`.
- [ ] Testes:
  - `003/AC-5.1: recommendation request accepts userId, slot, limit and optional modelVersion`
  - `003/AC-5.1: limit outside 1..20 is rejected and defaults to 8`
  - `003/AC-5.3: response fallback accepts null, cold_start and error only`
  - `003/AC-6.3: reco_impression and reco_click properties pass eventPropertiesSchema`
  - `003/AC-3.1: model version requires kind, sha256, artifact uri, feature schema version, metrics and data_through`
  - `003/AC-3.2: status transitions follow section 8.4 and reject the others`
  - `003/AC-3.4: model_version is an audited resource type`
  - `003/AC-5.7: model_version_not_found is a known error code`
  - `003/AC-4.1: embedding dimension constant is 64 and K is 200`
- [ ] `npx vitest run` e `npx tsc --noEmit` em `packages/schemas`; commitar.

### T2 — `feat(db): add products, model registry, embeddings and online feature tables`

- [ ] Tabelas da 7.1 com `id()` e `timestamps` de `columns.ts`; enums `model_kind` e `model_status`; FKs, únicos e índice parcial (D3); `vector(64)` e HNSW (D2).
- [ ] `pnpm --filter @lever/db db:generate`; editar a `0005` só para o `CREATE EXTENSION IF NOT EXISTS vector` no topo.
- [ ] Testes (Testcontainers):
  - `003/AC-4.4: migrations enable the vector extension on a fresh database`
  - `003/AC-4.4: migrating from 0004 to 0005 keeps existing data`
  - `003/AC-4.1: product_embeddings rejects a vector with dimension other than 64`
  - `003/AC-4.1: the hnsw index with vector_cosine_ops exists`
  - `003/AC-4.2: embeddings of two two_tower versions coexist and a query by version returns only its own`
  - `003/AC-3.2: a second production deployment of the same kind and environment is rejected`
  - `003/AC-3.2: production of different kinds or environments coexist`
  - `003/AC-3.1: model version is unique per project, kind and version`
  - `003/AC-6.1: experiment_variant_models has one row per experiment and variant`
  - `003/AC-1.4: online features are unique per environment and user and keep data_through`
- [ ] Rodar e commitar.

### T3 — `feat(db): seed the synthetic catalog of about 2,000 products`

- [ ] `seed/catalog.ts`: `generateCatalog(seed, perCategory)` determinístico, mesmo PRNG e listas da loja; 500 por categoria; ids `prd-0001` a `prd-2000`.
- [ ] `seed()` insere o catálogo do projeto demo em lotes, idempotente (`onConflictDoNothing`).
- [ ] Testes:
  - `003/AC-1.1: the seed loads about 2,000 products into products for the demo project`
  - `003/AC-1.1: the first 24 products match apps/store/src/catalog/products.json`
  - `003/AC-1.1: the same seed produces the same catalog`
  - `003/AC-1.1: every product passes productSchema and ids follow prd-NNNN`
  - `seeding twice keeps the same product count`
- [ ] Rodar e commitar.

### T4 — `feat(db): seed the reco-model experiment and the reco-ctr metric`

- [ ] `data.ts`: `recoModelExperiment` (`v1` controle, `v2`, 5.000 bps cada, `draft` nos dois ambientes), métrica `reco-ctr` e o anexo das métricas (D6), com ids fixos em `SEED_IDS`.
- [ ] Testes:
  - `003/AC-6.4: reco-model has v1 as control and v2 as treatment`
  - `003/AC-6.4: reco-ctr is a ratio of reco_click over reco_impression and is the primary metric`
  - `003/AC-6.4: checkout conversion is secondary and checkout error rate is the guardrail`
  - `003/AC-6.4: the seed creates no model versions nor variant associations`
- [ ] Rodar e commitar.

### T5 — `chore: document phase 3 variables and run the full checks`

- [ ] `.env.example` com as variáveis da D10.
- [ ] `pnpm lint`, `pnpm typecheck`, `pnpm test` e `pnpm format:check` no monorepo; commitar.

## 4. Cobertura da spec nesta etapa

| Requisito / critério                                                                      | Onde                                                |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------- |
| 003/AC-1.1, FR-001 (dados)                                                                | T3                                                  |
| 003/AC-4.4                                                                                | T2                                                  |
| 003/AC-4.1, AC-4.2, FR-005 (tabela e índice)                                              | T1, T2; publicação na `ml`/`recommendation`         |
| 003/AC-3.1, AC-3.2, FR-004 (metadados)                                                    | T1, T2; artefato e S3 na `ml`                       |
| 003/AC-3.4 (tipo auditado)                                                                | T1; registro do evento no `console-003`             |
| 003/AC-6.1, FR-007 (tabela)                                                               | T2; congelamento em `running` no `console-003`      |
| 003/AC-6.4                                                                                | T4                                                  |
| 003/AC-5.1, AC-5.3, AC-5.7, AC-6.3 (contratos)                                            | T1; comportamento na `recommendation` e `store-003` |
| 003/AC-1.4 (tabela online)                                                                | T2; carga na `features`                             |
| AC-1.2, 1.3, 1.5, US-2, AC-3.3, 3.5 a 3.7, 4.3, 5.2, 5.4 a 5.6, 6.2, 6.5, 6.6, US-7, NFRs | Fora: worktrees de ordem 1 a 3                      |

## 5. Execução

| Tarefa | Commit                                                                                 | Resultado                                                                             |
| ------ | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| T1     | `55ce7a5` feat(schemas): add product and recommendation contracts                      | schemas: 140 testes passando                                                          |
| T2     | `ab1a812` feat(db): add products, model registry, embeddings and online feature tables | migration `0005` gerada; único ajuste manual: `CREATE EXTENSION IF NOT EXISTS vector` |
| T3     | `47079c2` feat(db): seed the synthetic catalog of about 2,000 products                 | 24 primeiros idênticos ao `products.json` da loja                                     |
| T4     | `126f48e` feat(db): seed the reco-model experiment and the reco-ctr metric             | testes do seed da 001/002 ajustados ao novo experimento e à nova métrica              |
| T5     | `08f8c86` chore: document phase 3 variables and run the full checks                    | lint, typecheck e testes dos dependentes passando                                     |

Ajustes da revisão final num commit à parte.

## 6. Perguntas para o autor

1. **D1:** aceita duplicar o gerador em `packages/db` até a `store-003` remover o da loja, ou prefere mover já, mexendo em `apps/store` nesta worktree?
2. **D5:** `description` e `display jsonb` em `products` estão de acordo com "tabela da plataforma" (Q6), ou os dados de ilustração devem ficar só na loja?
3. **D6:** o `reco-model` nasce em `draft` em `development` também, ou deve estar `running` lá como o `checkout-layout` (o que exige modelos registrados antes do seed)?
4. **D9:** um código de erro novo (`model_version_not_found`) é preferível a `not_found` com detalhe?
