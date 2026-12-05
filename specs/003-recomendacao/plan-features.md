# Plano — Spec 003, etapa `features` (worktree de ordem 1)

> **Para agentes:** use a skill `superpowers:subagent-driven-development` (recomendada) ou `superpowers:executing-plans` para executar este plano tarefa a tarefa. Os passos usam caixas (`- [ ]`) para acompanhar o progresso.

| Campo       | Valor                                                                                                                         |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Spec        | `specs/003-recomendacao/spec.md` (aprovada em 04/12/2026, Q1 a Q9 como recomendado, D = 64)                                   |
| Etapa       | `features` (seção 12, ordem 1): gold de interações, features e conjunto de treino; carga online; teste de paridade            |
| Status      | Aprovado (D1 a D9 como recomendado) e implementado                                                                            |
| Escopo      | `data/dbt` (modelos, seeds e testes da gold de recomendação), `services/pipeline` (passo de carga online), `data/README.md`   |
| Depende de  | `base-003` mesclada (tabelas `user_features_online` e `product_features_online`, `onlineFeaturesSchema`, seed do catálogo)    |
| Desbloqueia | `ml` (lê `user_features`, `product_features` e `ranker_training_set`), `recommendation` (lê as tabelas online), `quality-003` |

**Objetivo:** estender o pipeline da spec 002 para que um único `pnpm pipeline:run` gere, além da gold de experimentos, a gold de recomendação (seção 7.2) e a carga das features online no Postgres (FR-002, FR-011), com paridade online × offline testada:

- modelos dbt `reco_interactions` e `ranker_training_set` (código do agente) e o **esqueleto** de `user_features` e `product_features`, cujo SQL de definição é do autor (seção 8.1);
- testes de qualidade e de vazamento temporal (AC-1.5) sobre seeds douradas, como o `test-gold.sh` da 002;
- passo `features-sync` em `services/pipeline`, que lê a gold pelo Trino e faz upsert idempotente nas tabelas online, com o `data_through` e o `feature_schema_version` de origem (AC-1.4);
- teste de paridade numa amostra de usuários e produtos (AC-1.3).

Esta etapa cobre AC-1.2 (máquina), AC-1.3, AC-1.4 (carga), AC-1.5, FR-002 e FR-011. A métrica de idade das features (AC-1.4, segunda frase) é do serviço de recomendação.

**Arquitetura:**

- **dbt.** Novos modelos em `data/dbt/models/gold/reco/`, materializados como tabela Iceberg, como os da 002 (`+on_table_exists: replace`). As entradas passam pelo macro `lever_input`, estendido com `orders` (silver) e `products` (`lever_pg`), para que as seeds douradas substituam as fontes reais (`var('golden')`).
- **Features do autor.** `user_features.sql` e `product_features.sql` têm um contrato fixo de colunas de chave (`environment_id`, `user_id` | `product_id`, `data_through`, `feature_schema_version`) e um bloco `-- AUTHOR: feature definitions` que, até o autor escrever, falha a compilação com `{{ exceptions.raise_compiler_error('not implemented: reserved for author') }}` atrás de uma var (D3). As features saem numa coluna `features` `MAP(VARCHAR, DOUBLE)`, que vira o `jsonb` online sem conhecer nomes (D2).
- **Mesma consulta, dois destinos (AC-1.2).** A tabela offline é a própria saída do dbt; a carga online lê dessa tabela, só a partição do `data_through` mais recente, sem recalcular nada. A paridade então compara bytes que vieram da mesma linha.
- **Carga online.** `services/pipeline/src/features-sync.ts` consulta o Trino pela API HTTP (`/v1/statement`) com um cliente mínimo validado por Zod e grava via Drizzle (`@lever/db`) em lotes, com `onConflictDoUpdate` na chave `(environment_id, user_id)` / `(environment_id, product_id)` (D4, D5).
- **Ordem do pipeline.** `PIPELINE_STEPS` ganha `features-sync` depois de `dbt-build` e antes de `analysis`; uma falha do dbt impede a carga, para nunca publicar features de uma gold quebrada.

## Restrições globais

- TypeScript estrito, sem `any`, exports nomeados; respostas do Trino e variáveis de ambiente validadas com Zod.
- **Sem mudanças em `packages/schemas` e `packages/db`, sem migration.** As tabelas online e `onlineFeaturesSchema` vêm da `base-003` como estão (D7 do `plan-base`). O que faltar vira decisão (D6, D9), não alteração.
- **Definição das features é do autor.** O agente não escreve quais features, janelas nem normalização em `user_features.sql` e `product_features.sql`; escreve chaves, contrato, testes e a máquina ao redor. As fixtures douradas usam features de exemplo marcadas como `fixture_*`, só para exercitar a carga e a paridade.
- Não tocar em `services/recommendation`, `apps/console`, `services/traffic` nem nos planos dessas worktrees.
- Rodar de novo não muda o resultado: gold igual linha a linha (002/AC-3.5) e tabela online igual (AC-1.4).
- Testes citam o ID com prefixo: `it('003/AC-1.4: ...')`; testes dbt com nome `golden_003_ac_1_5_...`. Integração com Postgres real via Testcontainers (`pgvector/pgvector:0.8.7-pg17-trixie`, `test/postgres-image.ts`), nunca mock do banco.
- Código e commits em inglês; plano e README em português.

## Foco da revisão

1. **Sem vazamento temporal.** `ranker_training_set` e as features só usam eventos com `event_ts < data_through`; o teste dourado põe um evento depois do corte e confere que nada muda.
2. **Paridade por construção.** A carga online copia a linha offline do mesmo `data_through`; o teste compara amostra das duas, com tolerância zero.
3. **Idempotência.** Duas cargas seguidas deixam a tabela online igual, e uma carga de `data_through` mais antigo nunca sobrescreve uma mais nova.
4. **Fronteira do autor.** Nenhum nome de feature real no código do agente.

---

## 1. Decisões que preciso que você aprove

- **D1 — `data_through` das features.** A gold da 002 já tem `pipeline_watermarks`. **Recomendação:** `data_through` = o mínimo, entre os ambientes, do maior `event_ts` da silver truncado ao dia (meia-noite UTC), calculado num modelo `reco_data_through` por ambiente; features e conjunto de treino usam `event_ts < data_through`. Um valor por execução e ambiente; a gold guarda o histórico de `data_through` (partição), a tabela online só o último.
- **D2 — Formato das features na gold.** **Recomendação:** coluna `features MAP(VARCHAR, DOUBLE)` mais `feature_schema_version VARCHAR`, em vez de uma coluna por feature. Assim o `ml` e a carga online leem nomes dinâmicos, o `jsonb` online (`z.record(z.string(), z.number().finite())`) é preenchido sem mapeamento e o autor muda as features sem mexer na carga. Alternativa: colunas largas com `map_from_entries` na carga; descartada por acoplar a carga aos nomes.
- **D3 — Esqueleto dos modelos do autor.** **Recomendação:** os dois arquivos existem com CTEs de entrada prontas (eventos por usuário/produto antes do corte, catálogo) e o bloco do autor. Com `var('features_author_ready', false)`, o bloco devolve um `features` vazio (`map()`) e `feature_schema_version = 'unset'`, para o pipeline rodar de ponta a ponta antes do autor; um teste dbt falha se `features_author_ready` for `true` e o mapa estiver vazio. A carga online **não** publica linhas com versão `unset` (log de aviso, passo `skipped`). Alternativa: `raise_compiler_error`, que quebraria `pnpm pipeline:run` até o autor terminar.
- **D4 — Como a carga lê a gold.** O catálogo `postgres` do Trino é somente leitura (`infra/trino/access-control.json`), então o Trino não grava no Postgres. **Recomendação:** cliente HTTP mínimo do Trino em `services/pipeline/src/trino.ts` (`POST /v1/statement`, segue `nextUri`, Zod nas respostas), sem dependência nova. Variáveis `TRINO_URL` (padrão `http://127.0.0.1:8080`) e `TRINO_USER` (`lever-pipeline`) em `env.ts`. Exige publicar a porta 8080 do Trino no compose (`infra/docker-compose.yml`, fora do escopo estrito; ver D9). Alternativa: rodar a carga dentro do container Spark com JDBC; descartada por pôr TypeScript/Drizzle de lado.
- **D5 — Semântica do upsert.** **Recomendação:** `INSERT ... ON CONFLICT (environment_id, user_id) DO UPDATE ... WHERE excluded.data_through >= current.data_through` (via `onConflictDoUpdate` com `setWhere`), em lotes de `FEATURES_SYNC_BATCH_SIZE` (padrão 1.000), numa transação por tabela e ambiente. Usuários que somem da gold **não** são apagados nesta fase: ficam com o `data_through` antigo, e a idade aparece na métrica do serviço. Alternativa: apagar os ausentes; pergunta 3.
- **D6 — Ambiente dos pedidos.** `silver.orders` não tem `environment_id` (SILVER_SCHEMA.md), mas as features e as tabelas online são por ambiente. **Recomendação:** nesta fase, compras para features vêm do evento `purchase` da `silver.events` (que tem ambiente e as propriedades do pedido); `silver.orders` fica de fora. Mudar o ETL de pedidos mexeria na 002 e no schema de `orders` (`packages/db`), fora do escopo.
- **D7 — Rótulos e listas de `ranker_training_set`.** A escolha dos rótulos de relevância é do autor (8.1, ranqueador). **Recomendação:** o agente monta as listas exibidas (`reco_impression` agrupadas por `recommendationId`, com `position`, `slot` e `modelVersion` lidos de `properties`) e as colunas de sinais brutos (`clicked`, `purchased_within_24h`); a coluna `relevance` sai de um macro `reco_relevance(...)` do autor, com padrão `null` e teste que só exige não nulo quando `features_author_ready`. Sem impressões (antes da vitrine existir), o modelo fica vazio e o `ml` usa só interações.
- **D8 — Paridade: onde e como.** **Recomendação:** dois níveis. (a) Integração em `services/pipeline` com Testcontainers: um Trino falso (servidor HTTP local que devolve páginas fixas) alimenta a carga, e o teste compara as linhas do Postgres com as da fixture, valor a valor. (b) Em `data/dbt/scripts/test-reco-gold.sh`, contra a stack local: `dbt build` dourado, carga num Postgres de teste e comparação de uma amostra de 50 usuários e 50 produtos (`ORDER BY user_id LIMIT 50`, determinística). O nível (b) também roda na `quality-003`.
- **D9 — Arquivos fora de `data/dbt` e `services/pipeline`.** **Recomendação:** permitir nesta worktree só (i) publicar a porta do Trino em `infra/docker-compose.yml` (D4), (ii) `TRINO_URL` e `TRINO_USER` em `.env.example` e (iii) seções novas em `data/README.md`. `.env.example` foi tocado pela `base-003`, já mesclada, então não há conflito com worktree paralela.

## 2. Arquivos

| Arquivo                                                                       | Responsabilidade                                                                               |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `data/dbt/macros/lever_input.sql`                                             | Acrescentar `orders`, `products` às entradas (golden ou fonte real)                            |
| `data/dbt/macros/reco_relevance.sql` (novo)                                   | Macro do autor para o rótulo do LambdaRank, padrão `null` (D7)                                 |
| `data/dbt/models/staging/sources.yml`, `stg_products.sql` (novo)              | Fonte `lever_pg.products`; staging do catálogo                                                 |
| `data/dbt/models/gold/reco/reco_data_through.sql` (novo)                      | Corte por ambiente (D1)                                                                        |
| `data/dbt/models/gold/reco/reco_interactions.sql` (novo)                      | Impressões, cliques e compras por usuário e produto, com posição e timestamp, partição por dia |
| `data/dbt/models/gold/reco/user_features.sql`, `product_features.sql` (novos) | **Esqueleto**: chaves, entradas antes do corte, bloco do autor (D2, D3)                        |
| `data/dbt/models/gold/reco/ranker_training_set.sql` (novo)                    | Listas exibidas e sinais brutos; `relevance` pelo macro do autor (D7)                          |
| `data/dbt/models/gold/reco/schema.yml` (novo)                                 | Testes de qualidade (chaves únicas, não nulos, `data_through` coerente)                        |
| `data/dbt/seeds/golden/golden_reco_*.csv`, `golden_products.csv`              | Seeds douradas de eventos `reco_*`, `purchase`, `product_view` e catálogo                      |
| `data/dbt/tests/golden/golden_003_*.sql`                                      | Testes dourados (AC-1.2, AC-1.5)                                                               |
| `data/dbt/scripts/test-reco-gold.sh` (novo)                                   | Build dourado, idempotência e paridade na stack local (D8b)                                    |
| `services/pipeline/src/trino.ts` (novo)                                       | Cliente HTTP mínimo do Trino com Zod (D4)                                                      |
| `services/pipeline/src/features-sync.ts` (novo)                               | Leitura da gold e upsert das tabelas online (D5)                                               |
| `services/pipeline/src/run.ts`, `main.ts`, `env.ts`                           | Passo `features-sync`; variáveis `TRINO_URL`, `TRINO_USER`, `FEATURES_SYNC_BATCH_SIZE`         |
| `services/pipeline/test/{trino,features-sync,features-parity,run}.test.ts`    | Unitários e integração com Testcontainers                                                      |
| `services/pipeline/README.md`, `data/README.md`                               | Passo novo e tabelas da 7.2                                                                    |
| `infra/docker-compose.yml`, `.env.example`                                    | Porta do Trino e variáveis (D9)                                                                |

## 3. Tarefas

Cada tarefa vira um commit em Conventional Commits.

### T1 — `feat(dbt): add reco inputs, data_through and reco_interactions`

- [ ] `lever_input` com `orders` e `products`; fonte `lever_pg.products` e `stg_products`.
- [ ] `reco_data_through` (D1) e `reco_interactions`: de `silver.events` com `name in ('reco_impression', 'reco_click', 'purchase', 'product_view', 'add_to_cart')`, `productId` e `position` extraídos de `properties`/`numeric_properties`; partição `day(event_ts)`.
- [ ] Seeds douradas com dois ambientes, impressões, cliques, compras e um evento depois do corte.
- [ ] Testes:
  - `golden_003_ac_1_2_reco_interactions_match_hand_computed`
  - `golden_003_ac_1_2_data_through_is_min_day_across_environments`
  - `schema.yml`: unicidade de `(environment_id, user_id, product_id, event_id)` e `position >= 1` nas impressões
- [ ] `bash data/dbt/scripts/test-gold.sh` continua passando; commitar.

### T2 — `feat(dbt): scaffold user and product feature models for the author`

- [ ] `user_features.sql` e `product_features.sql` com CTEs de entrada (eventos de `reco_interactions` e `purchase` com `event_ts < data_through`, catálogo) e o bloco `-- AUTHOR: feature definitions (spec 003, section 8.1)`, padrão vazio atrás de `features_author_ready` (D3). Nenhum nome de feature real.
- [ ] Contrato de colunas: `environment_id`, `user_id`/`product_id`, `data_through`, `feature_schema_version`, `features MAP(VARCHAR, DOUBLE)`; partição `data_through` (D2).
- [ ] Testes:
  - `golden_003_ac_1_2_feature_tables_have_one_row_per_key_and_data_through`
  - `golden_003_ac_1_5_feature_inputs_ignore_events_after_data_through` (o evento posterior ao corte não aparece nas CTEs de entrada)
  - `golden_003_ac_1_2_author_ready_requires_non_empty_features` (só com `features_author_ready`)
  - `schema.yml`: valores do mapa finitos (`not any_match(map_values(features), x -> is_nan(x) or is_infinite(x))`)
- [ ] Commitar.

### T3 — `feat(dbt): add ranker_training_set without temporal leakage`

- [ ] Listas por `recommendationId` (D7); `clicked`, `purchased_within_24h`; `relevance` = `{{ reco_relevance(...) }}` (macro do autor, padrão `null`); coluna `split` (`train`/`validation`) com corte de validação em `data_through - interval '7' day` (pergunta 2).
- [ ] Testes:
  - `golden_003_ac_1_5_training_rows_use_only_events_before_validation_cutoff`
  - `golden_003_ac_1_5_event_after_cutoff_does_not_change_training_set`
  - `golden_003_ac_1_2_each_list_keeps_displayed_positions`
- [ ] Commitar.

### T4 — `feat(pipeline): add a minimal Trino client`

- [ ] `trino.ts`: `queryTrino(sql, params)` com `POST /v1/statement`, header `X-Trino-User`, paginação por `nextUri`, erro do Trino vira `StepFailedError`; colunas e linhas validadas com Zod; parâmetros só por `EXECUTE ... USING` (nunca concatenação).
- [ ] `env.ts` com `TRINO_URL`, `TRINO_USER`, `FEATURES_SYNC_BATCH_SIZE`.
- [ ] Testes (servidor HTTP local, sem Trino real):
  - `follows nextUri until the last page and returns typed rows`
  - `a Trino error becomes a failed step`
  - `env defaults for TRINO_URL and the sync batch size`
- [ ] Commitar.

### T5 — `feat(pipeline): sync online features from the gold`

- [ ] `features-sync.ts`: por ambiente, lê `user_features` e `product_features` do último `data_through`, converte `MAP` em objeto validado por `onlineFeaturesSchema` e faz upsert em lotes com `setWhere` (D5). Versão `unset` → passo `skipped` com aviso (D3).
- [ ] `PIPELINE_STEPS` com `features-sync` entre `dbt-build` e `analysis`; `main.ts` liga o passo.
- [ ] Testes (Testcontainers + Trino falso):
  - `003/AC-1.4: loading twice leaves the online tables unchanged`
  - `003/AC-1.4: each online row keeps the data_through and feature_schema_version it came from`
  - `003/AC-1.4: an older data_through never overwrites a newer one`
  - `003/AC-1.2: the online load reads the same gold rows as the offline table, without recomputing`
  - `003/FR-011: pipeline:run runs features-sync after dbt-build and skips it when dbt fails`
  - `features with unset schema version are not published`
  - `a non-finite feature value fails the step`
- [ ] Commitar.

### T6 — `test(pipeline): check online and offline feature parity`

- [ ] `features-parity.ts` (função pura `compareFeatureSamples(offline, online)`), usada pelo teste de integração e pelo script.
- [ ] `data/dbt/scripts/test-reco-gold.sh` (D8b): build dourado, segundo build igual (002/AC-3.5), carga, amostra de 50 usuários e 50 produtos comparada.
- [ ] Testes:
  - `003/AC-1.3: for the same user and data_through online and offline features are identical`
  - `003/AC-1.3: the same holds for a sample of products`
  - `003/AC-1.3: a single differing value fails the parity check`
- [ ] Commitar.

### T7 — `docs: document reco gold and the features-sync step`

- [ ] `data/README.md` (tabelas da 7.2, `data_through`, fronteira do autor), `services/pipeline/README.md` (passo e variáveis), compose e `.env.example` (D9).
- [ ] `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm format:check`; `bash data/dbt/scripts/test-gold.sh` e `test-reco-gold.sh`; commitar.

## 4. Cobertura da spec nesta etapa

| Requisito / critério                           | Onde                                                                   |
| ---------------------------------------------- | ---------------------------------------------------------------------- |
| 003/AC-1.2, FR-002 (máquina e esqueleto)       | T1, T2, T3, T5; SQL das features pelo **autor**                        |
| 003/AC-1.3                                     | T6                                                                     |
| 003/AC-1.4 (carga idempotente, `data_through`) | T5; métrica de idade das features na `recommendation`                  |
| 003/AC-1.5                                     | T2, T3                                                                 |
| 003/FR-011                                     | T5                                                                     |
| 003/AC-2.1 (insumo: features offline)          | T2, T3 produzem; leitura e treino na `ml`                              |
| Seção 11 (drift das features no Grafana)       | Fora: dashboard na `quality-003` (a gold por `data_through` é a fonte) |
| Demais AC, FR e NFR                            | Fora: outras worktrees                                                 |

## 5. Execução

| Tarefa | Commit  | Resultado                                                                  |
| ------ | ------- | -------------------------------------------------------------------------- |
| T1     | 473221f | Modelos e testes dourados passam                                           |
| T2     | 5d8f071 | Esqueleto; features do autor vazias (`unset`)                              |
| T3     | 4aab845 | Listas, sinais e split; `relevance` nulo até o autor                       |
| T4     | fae694e | Cliente HTTP com Zod; Trino falso nos testes                               |
| T5     | cebb40b | `features-sync` com upsert guardado; passo `skipped` sem features do autor |
| T6     | d4b0957 | Paridade em integração; no script, só com `RECO_AUTHOR_READY=1`            |
| T7     | (este)  | READMEs e `.env.example`; porta do Trino já publicada no compose           |

### Pendências e desvios

- **TODO (quality-003):** o passo de paridade do `test-reco-gold.sh` (D8b) não roda no CI. Ele fica com a `quality-003` e só faz sentido quando as features do autor existirem (`RECO_AUTHOR_READY=1`).
- **Compra → produto (lacuna da D6):** o evento `purchase` da loja não leva `productId`, então `purchased_within_24h` fica falso em dados reais. Como mapear compras para produtos depende de uma decisão do autor.
- **Um `data_through` para todos os ambientes (D1):** um ambiente com dados velhos ou escassos segura todos os outros.
- **Sem histórico na gold:** as tabelas são recriadas a cada execução (`on_table_exists: replace`, como na 002), então a gold guarda só o `data_through` atual, apesar da partição por `data_through`.

## 6. Perguntas para o autor

1. **D3:** prefere o padrão vazio atrás de `features_author_ready` (pipeline roda antes de você escrever as features) ou que a compilação falhe até o SQL existir?
2. **T3/D7:** o corte de validação do `ranker_training_set` é fixo em 7 dias antes do `data_through`, ou fica a seu critério dentro do `ml`?
3. **D5:** usuários ausentes da gold mais recente devem ser apagados da tabela online, ou basta a idade na métrica?
4. **D6:** aceita compras do evento `purchase` em vez de `silver.orders` nesta fase, ou prefere uma spec para pôr `environment_id` nos pedidos?
5. **D4/D9:** aceita publicar a porta do Trino no compose para a carga rodar no host?
