# Silver — tabelas e colunas

Gravadas pelo job `build_silver` (`data/spark/lever_spark/build_silver.py`) no catálogo Iceberg `lake`, namespace `silver`. O dbt (gold) lê estas tabelas como `sources`.

Regras gerais:

- A cada execução a silver é recalculada inteira a partir da bronze e de `silver-landing/orders` (D6). Rodar duas vezes, ou do zero, dá as mesmas linhas (AC-3.5).
- Timestamps são `TIMESTAMP` em UTC, com precisão de microssegundos (frações menores são truncadas).
- Entre cópias repetidas, a escolha é sempre por chaves estáveis, nunca pela ordem de leitura.

## `silver.events`

Eventos válidos (`collectorEventSchema`), tipados, uma linha por `event_id` (AC-2.5, AC-3.2). Entre cópias do mesmo `event_id` fica a de menor `received_at`; empates são resolvidos por `source_file` e pela linha. A deduplicação é pelo `event_id` global, em todos os ambientes, não por ambiente: é o que dizem a AC-3.2 e o FR-003 ("deduplicados por `eventId`"). Partição: `environment_id`, `days(event_ts)`.

| Coluna               | Tipo                 | Conteúdo                                                                          |
| -------------------- | -------------------- | --------------------------------------------------------------------------------- |
| `event_id`           | `STRING`             | `eventId` em minúsculas                                                           |
| `event_type`         | `STRING`             | `track` ou `exposure`                                                             |
| `name`               | `STRING`             | Nome do evento (`track`); nulo em `exposure`                                      |
| `user_id`            | `STRING`             | `userId`                                                                          |
| `event_ts`           | `TIMESTAMP`          | `timestamp` do cliente convertido para UTC                                        |
| `properties`         | `STRING`             | Propriedades em JSON (`track`; `{}` quando ausentes); nulo em `exposure`          |
| `numeric_properties` | `MAP<STRING,DOUBLE>` | Só as propriedades numéricas (`track`; mapa vazio se nenhuma); nulo em `exposure` |
| `experiment_key`     | `STRING`             | `exposure`; nulo em `track`                                                       |
| `variant_key`        | `STRING`             | `exposure`; nulo em `track`                                                       |
| `config_version`     | `BIGINT`             | `exposure`; nulo em `track`                                                       |
| `sdk_name`           | `STRING`             | `sdk.name`                                                                        |
| `sdk_version`        | `STRING`             | `sdk.version`                                                                     |
| `received_at`        | `TIMESTAMP`          | Recebimento no coletor (bronze)                                                   |
| `environment_id`     | `STRING`             | Ambiente (bronze)                                                                 |
| `api_key_id`         | `STRING`             | API key que enviou (bronze)                                                       |
| `source_file`        | `STRING`             | Arquivo da bronze de onde veio a cópia escolhida                                  |

Para uma métrica `mean`, o valor é `numeric_properties[valueProperty]` (no Trino, `element_at(numeric_properties, '<prop>')`).

## `silver.events_quarantine`

Toda linha da bronze que não passa na validação, sem deduplicar e sem alterar (AC-3.2). Cópias repetidas de uma linha inválida ficam todas aqui; não conte esta tabela como eventos únicos. Partição: `days(received_at)`.

| Coluna           | Tipo            | Conteúdo                                                  |
| ---------------- | --------------- | --------------------------------------------------------- |
| `event_id`       | `STRING`        | `event.eventId` como veio, se existir                     |
| `reason`         | `STRING`        | Motivos unidos por `; ` (ex.: `name: must be snake_case`) |
| `reasons`        | `ARRAY<STRING>` | Os mesmos motivos, um por item                            |
| `raw`            | `STRING`        | A linha da bronze, como está                              |
| `received_at`    | `TIMESTAMP`     | Bronze                                                    |
| `environment_id` | `STRING`        | Bronze                                                    |
| `api_key_id`     | `STRING`        | Bronze                                                    |
| `source_file`    | `STRING`        | Arquivo da bronze                                         |

## `silver.exposures`

As exposições de `silver.events` (já deduplicadas). Partição: `environment_id`, `days(exposed_at)`.

| Coluna           | Tipo        | Conteúdo                         |
| ---------------- | ----------- | -------------------------------- |
| `event_id`       | `STRING`    |                                  |
| `environment_id` | `STRING`    |                                  |
| `experiment_key` | `STRING`    |                                  |
| `variant_key`    | `STRING`    |                                  |
| `user_id`        | `STRING`    |                                  |
| `config_version` | `BIGINT`    |                                  |
| `exposed_at`     | `TIMESTAMP` | `timestamp` da exposição, em UTC |
| `received_at`    | `TIMESTAMP` |                                  |

## `silver.orders`

Pedidos limpos (`cleanOrderSchema`) dos arquivos de `silver-landing/orders/`, com `MERGE` por `order_id` (D4). Entre cópias do mesmo pedido fica a do menor `source_file` (o nome começa pela data da gravação). Uma linha com campo fora do `cleanOrderSchema` (ex.: `customer`) faz o job parar sem carregar nada e sem registrar o conteúdo (AC-3.4). Partição: `days(placed_at)`.

| Coluna        | Tipo                                                                            | Conteúdo                   |
| ------------- | ------------------------------------------------------------------------------- | -------------------------- |
| `order_id`    | `STRING`                                                                        |                            |
| `user_id`     | `STRING`                                                                        |                            |
| `placed_at`   | `TIMESTAMP`                                                                     | UTC                        |
| `total_cents` | `BIGINT`                                                                        |                            |
| `state`       | `STRING`                                                                        | UF; único dado de endereço |
| `items`       | `ARRAY<STRUCT<product_id: STRING, quantity: BIGINT, unit_price_cents: BIGINT>>` |                            |
| `source_file` | `STRING`                                                                        | Arquivo de origem          |

## `silver.config_changes`

Linhas do `audit_log` (bronze `config_changes_raw`) tipadas, uma por `id`. Partição: `days(created_at)`.

| Coluna          | Tipo        | Conteúdo                                             |
| --------------- | ----------- | ---------------------------------------------------- |
| `id`            | `STRING`    |                                                      |
| `project_id`    | `STRING`    |                                                      |
| `actor_id`      | `STRING`    |                                                      |
| `action`        | `STRING`    | `create`, `update` ou `delete`                       |
| `resource_type` | `STRING`    | `flag`, `experiment`, `segment`, `api_key`, `metric` |
| `resource_id`   | `STRING`    |                                                      |
| `before_json`   | `STRING`    | Estado anterior em JSON; nulo se não houver          |
| `after_json`    | `STRING`    | Estado novo em JSON; nulo se não houver              |
| `created_at`    | `TIMESTAMP` | UTC                                                  |
| `updated_at`    | `TIMESTAMP` | UTC                                                  |
| `source_file`   | `STRING`    | Arquivo da bronze                                    |
