# data

Camadas de dados da fase 2 (spec 002). O pipeline que as alimenta está em [`services/pipeline`](../services/pipeline/README.md).

```
data/
  spark/       Python: jobs PySpark da bronze e da silver (load_bronze, build_silver, validation)
  dbt/         SQL: modelos e testes da gold
  contracts/   event-cases.json: casos de contrato entre Zod e Spark (gerado, não edite)
```

## Camadas

| Camada | Onde                                        | Feita por      | Conteúdo                                                                |
| ------ | ------------------------------------------- | -------------- | ----------------------------------------------------------------------- |
| Bronze | `bronze.*` (Iceberg), arquivos em `bronze/` | `load_bronze`  | Linhas como chegaram, só anexadas. Nada é alterado nem apagado (AC-3.1) |
| Silver | `silver.*` (Iceberg)                        | `build_silver` | Tipada, deduplicada, com quarentena. Recalculada inteira (D6, AC-3.5)   |
| Gold   | `gold.*` (Iceberg, via Trino)               | `dbt build`    | Só agregados, com estatísticas suficientes. Sem testes nem intervalos   |

### Bronze (`data/spark/lever_spark/load_bronze.py`)

Tabelas `bronze.events_raw`, `bronze.config_changes_raw` e `bronze._ingested_files`. O job lista os arquivos NDJSON com gzip, anexa só os que ainda não estão registrados e nunca os altera. O mesmo arquivo registrado duas vezes não duplica linhas. A coluna `raw` de `events_raw` é a linha inteira do coletor (`{event, receivedAt, environmentId, apiKeyId}`).

### Silver (`data/spark/lever_spark/build_silver.py`)

Tabelas `silver.events`, `silver.events_quarantine`, `silver.exposures`, `silver.config_changes` e `silver.orders`. Colunas e tipos em [`spark/SILVER_SCHEMA.md`](spark/SILVER_SCHEMA.md).

- **Validação.** O Spark não usa Zod. `validation.py` implementa as regras do `collectorEventSchema` com expressões nativas, e um teste de contrato exige que Zod e Spark deem o mesmo veredito em todos os casos de `contracts/event-cases.json` (D5). O arquivo é gerado por `pnpm --filter @lever/pipeline gen:event-cases`.
- **Deduplicação de eventos pelo `event_id` global**, em todos os ambientes, não por ambiente (AC-3.2, FR-003). Entre cópias fica a de menor `received_at`. Os `eventId` são UUIDs, então uma colisão entre ambientes é desprezível.
- **Quarentena só para eventos.** `silver.events_quarantine` guarda toda linha inválida, como veio e com o motivo, sem derrubar o job. **Ela guarda todas as cópias** de uma linha inválida repetida, então não conte a tabela como eventos únicos.
- **Pedidos e mudanças de configuração não têm quarentena.** Linhas inválidas de `orders` ou de `config_changes` **fazem o `build_silver` falhar**. O motivo é que a validação deles já aconteceu antes (no ETL dos pedidos e na extração), então uma linha inválida indica um bug, que o job não deve esconder. A mensagem de erro cita só arquivos, nunca o conteúdo (AC-3.4). Enquanto o job falhar, a silver fica desatualizada e o dbt não roda.
- **Pedidos** entram por `MERGE` a partir de `silver-landing/orders/`, deduplicados por `order_id`.

### Gold (`data/dbt`)

O dbt lê a silver pelo catálogo `lake` do Trino e as tabelas de configuração (`experiments`, `experiment_environments`, `experiment_variants`, `metrics`, `experiment_metrics`) pelo catálogo `postgres` do Trino, somente leitura, sem copiar para o lake (D7). Os modelos são tabelas recriadas a cada execução:

| Tabela                     | Conteúdo                                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `pipeline_watermarks`      | `data_through` por ambiente (AC-3.7)                                                                         |
| `experiment_assignments`   | Um usuário por experimento e ambiente, com a primeira exposição. Quem viu duas variantes é excluído (AC-6.6) |
| `experiment_user_metrics`  | Um valor por usuário e métrica na janela, e a covariável do CUPED dos 14 dias anteriores (AC-6.5, AC-8.4)    |
| `experiment_variant_stats` | Estatísticas suficientes por variante e métrica, com as colunas de `variantStatsSchema` (FR-008)             |

Regras: a unidade é o usuário. A janela vai da primeira exposição até `least(fim do experimento, data_through)`. Na `mean`, quem não fez o evento conta 0. Na `conversion`, conta 0 ou 1. A covariável sem histórico vale 0 (AC-8.4). O `dbt build` roda modelos e testes e para no primeiro teste que falhar (AC-3.6). Nenhuma estatística (teste, p-valor, intervalo) é calculada aqui.

Para rodar só a gold: `docker compose --profile lakehouse run --rm dbt build`. O teste de ouro (valores calculados à mão, reprocessamento idêntico e semente quebrada que precisa falhar) roda com `bash data/dbt/scripts/test-gold.sh` e usa o schema separado `lake.gold_golden`.

### Gold de recomendação (`data/dbt/models/gold/reco`, spec 003)

Seção 7.2 da [spec 003](../specs/003-recomendacao/spec.md), plano [`plan-features.md`](../specs/003-recomendacao/plan-features.md). Lê os eventos `reco_impression`, `reco_click`, `product_view`, `add_to_cart` e `purchase` da `silver.events` (campos de vitrine vindos de `properties`) e o catálogo `products` pelo catálogo `postgres` do Trino. Também são tabelas recriadas a cada execução.

| Tabela                | Conteúdo                                                                                                                               |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `reco_data_through`   | Corte por ambiente (D1): o menor, entre os ambientes, dos últimos dias com evento (meia-noite UTC)                                     |
| `reco_interactions`   | Todos os eventos acima por usuário e produto, com posição, `recommendationId` e timestamp; partição por dia                            |
| `user_features`       | Features de usuário por `data_through`: `features MAP(VARCHAR, DOUBLE)` e `feature_schema_version` (D2)                                |
| `product_features`    | Features de produto por `data_through`, uma linha por produto do catálogo do projeto do ambiente                                       |
| `ranker_training_set` | Listas exibidas (por `recommendationId`) com posição, `slot`, `modelVersion`, `split`, `clicked`, `purchased_within_24h` e `relevance` |

Regras:

- **Sem vazamento temporal (AC-1.5).** Features e conjunto de treino só usam eventos com `event_ts < data_through`. No `ranker_training_set`, impressões antes de `data_through - 7 dias` são `train` e as demais `validation`; os sinais de cada linha só contam eventos antes do fim do próprio split.
- **Compras (D6).** Vêm do evento `purchase` da silver, que tem ambiente; `silver.orders` fica de fora nesta fase. Hoje o evento `purchase` da loja não leva `productId`, então `purchased_within_24h` só fica verdadeiro quando ele levar.
- **Histórico.** As tabelas são recriadas a cada execução (D6 da 002), então a gold guarda só o `data_through` atual; a tabela online guarda o último publicado.

**Fronteira do autor (seção 8.1).** O SQL de definição das features fica no bloco `-- AUTHOR: feature definitions` de `user_features.sql` e `product_features.sql`, e o rótulo `relevance` no macro `reco_relevance` (`macros/reco_relevance.sql`). Enquanto a var `features_author_ready` for `false`, os modelos devolvem um mapa vazio com versão `unset` (que a carga online não publica) e o rótulo é nulo. Com a var `true`, o bloco do autor precisa existir (sem ele a compilação falha), e os testes exigem mapa não vazio e `relevance` não nulo.

A carga online (passo `features-sync` de `services/pipeline`) copia, sem recalcular, as linhas do último `data_through` de cada ambiente para `user_features_online` e `product_features_online` no Postgres (AC-1.2, AC-1.4).

## Testes

```bash
docker compose --profile lakehouse run --rm spark run-spark-tests   # pytest dos jobs e do contrato Zod/Spark
bash data/dbt/scripts/test-gold.sh                                  # teste de ouro da gold (002 e 003)
bash data/dbt/scripts/test-reco-gold.sh                             # gold de recomendação: reprocessamento e paridade
```

Os testes dourados da 003 (`tests/golden/golden_003_*`) rodam no mesmo `dbt build` dourado do `test-gold.sh`, e portanto no CI. O `test-reco-gold.sh` acrescenta o reprocessamento idêntico das tabelas de recomendação e, com `RECO_AUTHOR_READY=1`, a paridade online × offline numa amostra de 50 usuários e 50 produtos (AC-1.3); ele precisa do `@lever/db` e do `@lever/pipeline` compilados. Sem as features do autor, todas as linhas têm versão `unset` e a paridade é pulada.

## Limites locais e contornos

- **`SQLITE_BUSY`.** O catálogo Iceberg REST local guarda o estado em SQLite e falha sob commits concorrentes. Por isso o `profiles.yml` do dbt usa `threads: 1`, e o Spark e o dbt nunca devem rodar ao mesmo tempo (o `pipeline:run` roda um passo por vez).
- **Catálogo travado.** Se ele continuar travado, recupere com `docker compose --profile lakehouse restart iceberg-rest`. As tabelas sobrevivem ao reinício.
- **Reconstrução inteira.** Silver e gold são recalculadas por completo (D6). A carga incremental espera a medição da NFR-003.
- **Imagens.** O `spark` e o `dbt` são construídos localmente na primeira vez, e o primeiro build é lento.

## Perguntas abertas para o autor

1. **Definição do `data_through`.** Hoje é o maior `received_at` entre os eventos válidos de cada ambiente (AC-3.7). Um evento atrasado cujo `event_ts` fica antes desse instante ainda conta numa execução posterior, e resultados já calculados podem mudar. Vale uma definição com margem de atraso, ou baseada em `event_ts`?
2. **Exposições com o ambiente pausado.** Hoje elas contam, desde que o ambiente esteja `running`, `paused` ou `completed` e a exposição caia entre `started_at` e o fim da janela. Elas devem entrar na análise?
