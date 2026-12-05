# services/pipeline

Pipeline de dados da fase 2 do Lever: extrai o `audit_log`, limpa os pedidos da loja, e orquestra os jobs Spark (bronze e silver) e o dbt (gold). Spec: [002 — Eventos e lakehouse](../../specs/002-eventos-e-lakehouse/spec.md). Plano: [`plan-pipeline.md`](../../specs/002-eventos-e-lakehouse/plan-pipeline.md). Decisões: [ADR-009](../../docs/adr/0009-etl-pedidos-elt-eventos.md) e [ADR-010](../../docs/adr/0010-cdc-pelo-audit-log.md). As tabelas e os modelos estão em [`data/README.md`](../../data/README.md).

## Como rodar

Precisa do Postgres (com migrations e seed) e do lakehouse, que fica no profile `lakehouse` do compose. As imagens `spark` e `dbt` são construídas na primeira execução (`docker compose --profile lakehouse build spark dbt`).

```bash
docker compose --profile lakehouse up -d postgres seaweedfs lakehouse-init iceberg-rest trino
pnpm db:migrate && pnpm db:seed
pnpm pipeline:run
```

`pnpm pipeline:run` compila o pacote e roda, **um passo por vez e nesta ordem**:

| Passo           | O que faz                                                                       |
| --------------- | ------------------------------------------------------------------------------- |
| `audit-extract` | Extrai o `audit_log` para `bronze/config_changes_raw/` (D3, ADR-010)            |
| `orders-etl`    | Limpa os pedidos `pending_etl` para `silver-landing/orders/` (D4, ADR-009)      |
| `load-bronze`   | Job Spark: anexa os arquivos novos às tabelas Iceberg da bronze (D2)            |
| `build-silver`  | Job Spark: recalcula a silver inteira (D6)                                      |
| `dbt-build`     | `dbt build`: recalcula a gold e roda os testes de qualidade (AC-3.6)            |
| `features-sync` | Copia as features da gold para as tabelas online do Postgres (spec 003, FR-011) |
| `analysis`      | **Stub:** só escreve um log e segue, até o `services/analysis` existir (FR-012) |

Cada passo escreve `{ step, status, durationMs }` no log. O pipeline para no primeiro passo que falhar, com o código de saída dele. Se o `build-silver` falhar, o log também diz que a silver está desatualizada, e o dbt não roda. As extrações do `audit_log` e dos pedidos se repetem até um lote vir incompleto, com no máximo `PIPELINE_MAX_BATCHES` lotes por execução.

Rodar de novo, ou do zero, não muda o resultado: a silver e a gold ficam iguais linha a linha (AC-3.5). A bronze só cresce, e nenhuma etapa apaga ou move arquivo do bucket (AC-3.1).

Para rodar um passo isolado:

```bash
docker compose --profile lakehouse run --rm spark lake-submit /opt/lever/spark/lever_spark/load_bronze.py
docker compose --profile lakehouse run --rm spark lake-submit /opt/lever/spark/lever_spark/build_silver.py
docker compose --profile lakehouse run --rm dbt build
```

## Variáveis de ambiente

Lidas do `.env` da raiz, validadas com Zod (`src/env.ts`). Todas têm padrão, exceto `DATABASE_URL`.

| Variável                     | Padrão                   | O que controla                                               |
| ---------------------------- | ------------------------ | ------------------------------------------------------------ |
| `DATABASE_URL`               | — (obrigatória)          | Postgres de onde saem o `audit_log` e os pedidos             |
| `LOG_LEVEL`                  | `info`                   | Nível do log                                                 |
| `LAKE_S3_ENDPOINT`           | `http://127.0.0.1:8333`  | S3 do lakehouse (SeaweedFS local)                            |
| `LAKE_S3_ACCESS_KEY`         | `lever-local-access-key` | Credencial do S3                                             |
| `LAKE_S3_SECRET_KEY`         | `lever-local-secret-key` | Credencial do S3                                             |
| `LAKE_S3_REGION`             | `us-east-1`              | Região do S3                                                 |
| `LAKE_BUCKET`                | `lever-lake`             | Bucket do lakehouse                                          |
| `PIPELINE_AUDIT_BATCH_SIZE`  | `5000`                   | Máximo de linhas do `audit_log` por arquivo                  |
| `PIPELINE_AUDIT_LAG_MS`      | `60000`                  | Atraso de segurança da extração do `audit_log` (veja abaixo) |
| `PIPELINE_ORDERS_BATCH_SIZE` | `500`                    | Máximo de pedidos por arquivo                                |
| `PIPELINE_MAX_BATCHES`       | `100`                    | Máximo de lotes por passo e por execução                     |
| `PIPELINE_S3_TIMEOUT_MS`     | `10000`                  | Tempo máximo de uma requisição ao S3                         |
| `TRINO_URL`                  | `http://127.0.0.1:8080`  | API HTTP do Trino, lida pelo `features-sync`                 |
| `TRINO_USER`                 | `lever-pipeline`         | Usuário enviado ao Trino (`X-Trino-User`)                    |
| `FEATURES_SYNC_BATCH_SIZE`   | `1000`                   | Linhas por upsert nas tabelas online de features             |

## Layout do bucket `lever-lake`

```
bronze/events_raw/environment_id=<uuid>/received_date=<YYYY-MM-DD>/<timestamp>-<uuid>.ndjson.gz   coletor
bronze/config_changes_raw/<createdAt>_<id>.ndjson.gz                                              audit-extract
silver-landing/orders/<timestamp>-<uuid>.ndjson.gz                                                orders-etl (pedidos já limpos)
warehouse/                                                                                        tabelas Iceberg (bronze, silver, gold)
```

Os arquivos NDJSON de `bronze/` e `silver-landing/` nunca são apagados nem movidos. Nenhum arquivo do bucket tem o nome do cliente nem o endereço completo do pedido (AC-3.4).

## Decisões e limites conhecidos

- **D2, bronze em duas etapas.** Os arquivos chegam ao S3 e o `load_bronze` os anexa ao Iceberg, registrando cada um em `bronze._ingested_files`. Um arquivo nunca é carregado duas vezes, mesmo depois de uma queda entre a carga e o registro.
- **D3, extração do `audit_log`.** A marca d'água é o maior nome de arquivo em `bronze/config_changes_raw/`, sem tabela nova. A extração só lê linhas mais antigas do que `PIPELINE_AUDIT_LAG_MS` (60 s por padrão). **Isso supõe que nenhuma transação fique aberta por mais tempo do que o atraso.** Se ficar, a mudança dela pode ser perdida sem erro. Veja a [ADR-010](../../docs/adr/0010-cdc-pelo-audit-log.md).
- **D4, ETL dos pedidos.** O arquivo é gravado antes de os pedidos serem marcados `loaded`. Se a marcação falhar, o pedido é gravado de novo na execução seguinte e a silver deduplica por `orderId`. Um pedido inválido fica `pending_etl` e é registrado (sem dados pessoais) a cada execução.
- **D6, reconstrução inteira.** A silver e a gold são recalculadas do zero a cada execução. A carga incremental só entra quando a medição da NFR-003 (plano `quality-002`) mostrar que é necessária.
- **Spark e dbt nunca rodam ao mesmo tempo.** O catálogo Iceberg REST local guarda o estado em SQLite e responde `SQLITE_BUSY` a commits concorrentes. Por isso o dbt usa `threads: 1` e o orquestrador roda um passo de cada vez. Não rode o dbt à mão enquanto o Spark estiver rodando.
- **Catálogo travado.** Se o catálogo continuar travado depois de um `SQLITE_BUSY`, recupere com `docker compose --profile lakehouse restart iceberg-rest` (as tabelas sobrevivem ao reinício).
- **Carga das features online (spec 003, D4 e D5).** O `features-sync` consulta o Trino pela API HTTP (`src/trino.ts`, sem dependência nova; o catálogo `postgres` do Trino é somente leitura) e lê de `lake.gold.user_features` e `lake.gold.product_features` só as linhas do último `data_through` de cada ambiente. O upsert é feito em lotes, uma transação por tabela e ambiente, e só substitui uma linha online por outra de `data_through` mais novo (ou igual, com conteúdo diferente). Rodar duas vezes não muda nada, e um `data_through` mais antigo nunca sobrescreve um mais novo. Usuários e produtos que somem da gold não são apagados. Linhas com versão `unset` (features do autor ainda não escritas) não são publicadas, e o passo fica `skipped` com um aviso. Se o `dbt-build` falhar, o pipeline para antes da carga.
- **Análise.** O passo `analysis` ainda é um stub que só escreve um log. Quem criar o `services/analysis` precisa ligar o comando dele ao passo (`src/main.ts`).

## Testes

```bash
pnpm --filter @lever/pipeline test    # Vitest, com Postgres e SeaweedFS reais (Testcontainers) e um Trino falso
bash infra/lakehouse/pipeline-e2e.sh  # roda o pipeline duas vezes e compara a silver e a gold
```

O e2e semeia dados com um identificador da execução, roda o `pipeline:run` duas vezes, exige tabelas idênticas (002/AC-3.5), confere deduplicação, quarentena e agregados da gold, e varre o bucket atrás do nome e da rua de um pedido de teste (002/AC-3.4). Ele não apaga nada e nunca usa `down -v`.
