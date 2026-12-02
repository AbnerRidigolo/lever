# Plano — Spec 002, etapa `pipeline` (worktree de ordem 1)

> **Para agentes:** use a skill `superpowers:subagent-driven-development` (recomendada) ou `superpowers:executing-plans` para executar este plano tarefa a tarefa. Os passos usam caixas (`- [ ]`) para acompanhar o progresso.

| Campo      | Valor                                                                                                                                             |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Spec       | `specs/002-eventos-e-lakehouse/spec.md` (aprovada em 27/11/2026)                                                                                  |
| Etapa      | `pipeline` (seção 12, ordem 1)                                                                                                                    |
| Status     | Aprovado pelo autor em 01/12/2026 (D1 a D9 aceitas; execução por subagentes)                                                                      |
| Escopo     | `services/pipeline`, `data/spark`, `data/dbt`, os serviços `spark` e `dbt` do compose, o catálogo `postgres` do Trino, um job de CI e ADR-009/010 |
| Depende de | `base-002`, `collector` e `sdk-events` mesclados                                                                                                  |

**Objetivo:** levar os dados da bronze até a gold. Isso inclui:

- a extração incremental do `audit_log`;
- o ETL dos pedidos;
- a silver com Spark;
- a gold com dbt, com testes de qualidade;
- um comando único, `pnpm pipeline:run`, que roda tudo de ponta a ponta.

Esta etapa cobre a US-3, FR-004, FR-005, FR-006, FR-008 e FR-012 (até a gold).

**Arquitetura:**

- **Código TypeScript (`services/pipeline`).** Fica com o que fala com o Postgres: extrai o `audit_log` e faz o ETL dos pedidos. Os dois gravam NDJSON com gzip no S3, no mesmo molde do coletor.
- **Spark (`data/spark`, PySpark num contêiner).** Registra os arquivos da bronze em tabelas Iceberg e monta a silver.
- **dbt (`data/dbt`, `dbt-trino` num contêiner).** Monta a gold lendo a silver pelo catálogo `lake` e as definições de métricas e experimentos pelo catálogo `postgres` do Trino.
- **Orquestração.** Um orquestrador TypeScript roda as etapas em ordem e para na primeira falha.
- **Pré-requisito.** Só o Docker é necessário na máquina: todo o Python roda em contêiner.

**Stack:**

- TypeScript, Drizzle e `@aws-sdk/client-s3` 3.1168.0, como o coletor.
- PySpark num contêiner `apache/spark` com o runtime do Iceberg (D1).
- `dbt-core` e `dbt-trino` 1.11.x.
- pytest 9.2.0.
- Vitest com Testcontainers (Postgres e SeaweedFS).

## Restrições globais

- TypeScript estrito, sem `any`, exports nomeados.
- Python só no Spark e no treino (ideação, Q3). O dbt é SQL e roda em contêiner.
- Código, nomes e commits em inglês. README, ADRs e plano em português.
- Os contratos vêm de `@lever/schemas` e não mudam nesta etapa: `bronzeEventRecordSchema`, `collectorEventSchema`, `etlOrderSchema`, `cleanOrderSchema`, `variantStatsSchema`, `METRIC_TYPES`, `CUPED_PRE_PERIOD_DAYS = 14` e os demais. Se faltar algo, pare e descreva a mudança.
- **Sem migration nesta etapa.** O `packages/db` é compartilhado, e esta worktree não é dona dele.
- **Os dados pessoais nunca entram no lakehouse** (AC-3.4). O pedido cru só existe no Postgres. Nenhum arquivo e nenhuma tabela do bucket pode conter `customer.name` ou o endereço completo.
- **Nenhuma estatística aqui.** A gold só agrega (seção 8.2), e os testes e intervalos ficam com o autor.
- Testes citam o ID com prefixo: `it('002/AC-3.4: ...')` no Vitest e `def test_002_ac_3_2_...` no pytest.
- Versões exatas, com pelo menos 2 semanas de publicação (corte: 17/11/2026).
- Nenhum comando destrutivo de Docker (`down -v`) nos scripts e testes.
- Healthchecks e sondas usam `127.0.0.1`, nunca `localhost` (lição do IPv6 na CI da `base-002`).

## Foco da revisão

1. **Reprocessar não pode mudar o resultado (AC-3.5).** Rodar o pipeline duas vezes seguidas, ou reconstruir do zero, tem que deixar a silver e a gold iguais linha a linha. A T7 roda duas vezes e compara.
2. **Bronze só cresce (AC-3.1).** Nenhuma etapa reescreve nem apaga arquivo ou linha da bronze, e um arquivo do coletor registrado duas vezes não duplica linhas (T4).
3. **Duplicata, evento inválido e evento fora de ordem.** O mesmo `eventId` em arquivos diferentes fica uma vez na silver. Um evento malformado vai para a quarentena com o motivo, sem derrubar o job (T5).
4. **Pedido com dado pessoal.** Um teste lê tudo o que o ETL gravou e procura o nome e a rua do pedido de teste (T3).
5. **Métrica de usuário sem evento.** Na `mean`, quem não fez o evento conta zero. Na `conversion`, conta 0. A covariável do CUPED sem histórico vale zero (AC-8.4). Um teste de ouro confere os agregados contra valores calculados à mão (T6).

---

## 1. Decisões que preciso que você aprove

- **D1 — Spark em contêiner.**
  - Um serviço `spark` no perfil `lakehouse`, com uma imagem `apache/spark` da linha que o runtime do Iceberg 1.10.x suporta: Spark 4.0 com `iceberg-spark-runtime-4.0_2.13:1.10.1` e o `iceberg-aws-bundle`.
  - A tag exata é escolhida na T1, com pelo menos 2 semanas de publicação.
  - Os jobs rodam com `docker compose run --rm spark spark-submit ...`.
  - A alternativa, PySpark instalado na máquina, exige Java e versões casadas em cada computador e na CI.
- **D2 — Bronze em duas etapas, sem mudar o coletor.**
  - Arquivos NDJSON com gzip chegam ao S3: os do coletor, os da extração do `audit_log` e, numa pasta à parte, os pedidos já limpos.
  - O job Spark `load_bronze` anexa as linhas novas às tabelas Iceberg `bronze.events_raw` e `bronze.config_changes_raw`.
  - O job registra os arquivos já carregados numa tabela `bronze._ingested_files` e nunca carrega o mesmo arquivo duas vezes.
  - Os arquivos originais nunca são apagados nem movidos.
- **D3 — Extração incremental do `audit_log` (FR-004).**
  - O `services/pipeline` lê as linhas com `(created_at, id)` acima da última marca e grava um arquivo em `bronze/config_changes_raw/...`.
  - O nome do arquivo carrega a marca final.
  - **Proposta:** a marca seguinte é lida do maior nome de arquivo na pasta. Assim não é preciso tabela nova no Postgres, o que exigiria migration. O `audit_log` já é só inserção, e `(created_at, id)` desempata.
- **D4 — ETL dos pedidos (FR-005, AC-3.4).**
  - Um handler no formato de Lambda, `handleOrdersBatch()`, que roda em três passos:
    1. lê até N pedidos `pending_etl` de `store_orders` via Drizzle;
    2. limpa com `cleanOrderSchema` e grava um arquivo em `silver-landing/orders/...`;
    3. só depois marca os pedidos como `loaded`.
  - Se a marcação falhar, a próxima execução grava de novo, e a silver deduplica por `orderId`.
  - O job Spark `build_silver` faz `MERGE` desses arquivos em `silver.orders`.
  - O cru nunca sai do Postgres.
- **D5 — Validação da silver igual à do coletor.**
  - O Spark não usa Zod.
  - **Proposta:** o job implementa as regras com expressões Spark nativas (campos obrigatórios, padrão do nome, UUID, tipos das propriedades), que são rápidas para 1 milhão de eventos (NFR-003).
  - Um teste de contrato usa um arquivo de casos compartilhado, `data/contracts/event-cases.json`, gerado por um script TS a partir de `collectorEventSchema`. O teste exige que Zod e Spark deem o mesmo veredito em cada caso.
- **D6 — Silver e gold reconstruídas inteiras a cada execução (AC-3.5).**
  - Na fase 2 o volume é pequeno, então a silver e a gold são recalculadas do zero a partir da bronze, com escrita que substitui a tabela inteira.
  - Isso torna a idempotência óbvia e testável.
  - A carga incremental fica para quando o NFR-003 mostrar que é necessária; o motivo fica registrado no README.
- **D7 — Gold com dbt lendo o Postgres pelo Trino.**
  - Um catálogo `postgres` novo no Trino, só leitura, com o usuário fictício do `.env.example`.
  - O dbt lê `metrics`, `experiment_metrics`, `experiments`, `experiment_variants` e `experiment_environments` direto de lá, sem copiar para o lake.
  - **Regras dos modelos:**
    - Unidade: o usuário.
    - Janela: da primeira exposição até o fim do experimento ou o `data_through`.
    - Covariável: os 14 dias antes da primeira exposição.
    - Usuário exposto a duas variantes: excluído e contado.
  - **Estatísticas suficientes:** com as colunas e os nomes de `variantStatsSchema`.
- **D8 — Onde roda o dbt.** Num serviço `dbt` do perfil `lakehouse`: `python:3.13-slim` com `dbt-core` e `dbt-trino` pinados em `data/dbt/requirements.txt`. O `dbt build` roda modelos e testes e para no primeiro teste que falhar (AC-3.6).
- **D9 — Orquestração e o que fica para depois.**
  - `pnpm pipeline:run` (em `services/pipeline`) roda em ordem:
    1. extração do `audit_log`;
    2. ETL dos pedidos;
    3. `load_bronze`;
    4. `build_silver`;
    5. `dbt build`.
  - A análise (FR-012) é um passo que só roda se o `services/analysis` existir. Hoje ele é pulado com um log.
  - A execução agendada (Step Functions) fica para a fase 5.
  - A medição do NFR-003 fica com a `quality-002`.

## 2. Arquivos

| Arquivo                                                                                                                                         | Responsabilidade                                                             |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `infra/docker-compose.yml`, `infra/trino/catalog/postgres.properties`, `infra/spark/Dockerfile`, `infra/dbt/Dockerfile`                         | Serviços `spark` e `dbt`, e o catálogo `postgres` do Trino                   |
| `services/pipeline/src/{env,s3,audit-extract,orders-etl,run}.ts`                                                                                | Extração, ETL e orquestrador                                                 |
| `services/pipeline/test/**`                                                                                                                     | Testes com Postgres e SeaweedFS reais                                        |
| `data/spark/lever_spark/{load_bronze,build_silver,validation}.py`, `data/spark/tests/**`                                                        | Jobs Spark e pytest                                                          |
| `data/contracts/event-cases.json`, `services/pipeline/scripts/gen-event-cases.ts`                                                               | Casos de contrato Zod ↔ Spark (D5)                                           |
| `data/dbt/**`                                                                                                                                   | Projeto dbt: `sources`, modelos da gold, testes e a semente do teste de ouro |
| `.github/workflows/ci.yml`                                                                                                                      | Job `Pipeline e2e`                                                           |
| `docs/adr/0009-etl-pedidos-elt-eventos.md`, `docs/adr/0010-cdc-pelo-audit-log.md`, `README.md`, `services/pipeline/README.md`, `data/README.md` | Documentação                                                                 |

## 3. Tarefas

Cada tarefa vira um commit em Conventional Commits.

### T1 — `feat(infra): add spark and dbt containers and a postgres catalog for trino`

- [ ] **Passo 1:** escrever um teste de fumaça (`infra/lakehouse/pipeline-smoke.sh`) que falhe. Ele faz três checagens:
  - `spark-submit` lê e grava uma tabela Iceberg no catálogo REST;
  - `dbt debug` conecta no Trino;
  - `SELECT count(*) FROM postgres.public.metrics` responde pelo Trino.
- [ ] **Passo 2:** criar as imagens e os serviços (perfil `lakehouse`).
  - Escolher a tag do Spark (D1) e as versões do Iceberg e do dbt pela regra das 2 semanas.
  - Registrar as versões no relatório.
- [ ] **Passo 3:** rodar o teste de fumaça até passar.
- [ ] **Passo 4:** commit.

### T2 — `feat(pipeline): extract the audit log incrementally into the bronze`

**Produz:**

- o pacote `@lever/pipeline`;
- `extractAuditLog({ db, s3, bucket, now, batchSize }): Promise<{ rows: number; key: string | null }>`;
- a chave do arquivo: `bronze/config_changes_raw/<createdAt>_<id>.ndjson.gz`;
- a marca seguinte é lida do maior nome de arquivo na pasta (D3).

- [ ] **Passo 1: testes que falham.** Usam Postgres via Testcontainers, migrado e semeado, e SeaweedFS.
  - `002/AC-3.3: copies only rows newer than the last extraction`: a primeira execução copia N linhas; depois são inseridas M linhas de auditoria; a segunda execução copia só as M.
  - `a run with nothing new writes no file`.
  - `ties on created_at are ordered by id and never skipped`.
- [ ] **Passos 2 a 4:** rodar e ver falhar, implementar, rodar e ver passar.
- [ ] **Passo 5:** commit.

### T3 — `feat(pipeline): clean and load store orders without personal data`

**Produz:** `handleOrdersBatch({ db, s3, bucket, now, limit }): Promise<{ loaded: number; key: string | null }>`, com a chave `silver-landing/orders/<timestamp>-<uuid>.ndjson.gz`. A ordem é: limpar, gravar e só então marcar como `loaded` (D4).

- [ ] **Passo 1: testes que falham.**
  - `002/AC-3.4: cleaned orders keep only the state and never the name or street`. O teste lê todo o conteúdo do bucket depois do ETL e procura o nome e a rua do pedido de teste. Nenhum dos dois pode aparecer.
  - `002/AC-3.4: an order already loaded is not loaded again`.
  - `if marking as loaded fails, the next run writes the order again (deduplicated in the silver)`.
  - `invalid orders stay pending and are logged without personal data`.
- [ ] **Passos 2 a 5:** ver falhar, implementar, ver passar, commit.

### T4 — `feat(spark): register bronze files in iceberg exactly once`

**Produz:**

- o job `load_bronze`, que lista os arquivos novos em `bronze/events_raw/` e `bronze/config_changes_raw/` e anexa as linhas cruas às tabelas Iceberg;
- `events_raw` guarda o JSON aceito numa coluna `raw` e mais `received_at`, `environment_id`, `api_key_id` e a origem `source_file`;
- a partição é por ambiente e dia de recebimento;
- os arquivos carregados ficam registrados em `bronze._ingested_files`.

- [ ] **Passo 1: testes pytest que falham.** Rodam no contêiner `spark`, com um catálogo Iceberg local em pasta temporária.
  - `test_002_ac_3_1_bronze_rows_match_files_exactly`.
  - `test_002_ac_3_1_a_file_loaded_twice_adds_no_rows`.
  - `test_002_ac_3_1_existing_files_and_rows_are_never_modified`.
- [ ] **Passos 2 a 5.**

### T5 — `feat(spark): build the silver with deduplication and quarantine`

**Produz:**

- o job `build_silver`, que reconstrói as tabelas (D6) `silver.events`, `silver.events_quarantine`, `silver.exposures`, `silver.orders` (com `MERGE` dos arquivos de `silver-landing/orders`, D4) e `silver.config_changes`;
- `validation.py` (D5);
- `data/contracts/event-cases.json`, gerado por `gen-event-cases.ts`.

- [ ] **Passo 1: testes que falham.**
  - `test_002_ac_3_2_duplicate_event_ids_keep_the_earliest_received`.
  - `test_002_ac_3_2_invalid_events_go_to_quarantine_with_a_reason`.
  - `test_002_ac_2_5_the_same_event_id_from_two_files_appears_once`.
  - `test_spark_and_zod_agree_on_every_contract_case`, que percorre `event-cases.json`.
  - `test_orders_are_deduplicated_by_order_id`.
  - `test_002_ac_3_5_building_twice_gives_identical_tables`.
  - No Vitest: `gen-event-cases` gera um arquivo idêntico ao que está commitado. Isso impede o contrato de divergir sem ninguém perceber.
- [ ] **Passos 2 a 5.**

### T6 — `feat(dbt): build the gold with sufficient statistics and quality tests`

**Produz** os modelos `experiment_assignments`, `experiment_user_metrics`, `experiment_variant_stats` e `pipeline_watermarks`, seguindo as regras da D7. Os testes do dbt cobrem chaves únicas, não nulos, valores aceitos e relações.

- [ ] **Passo 1: testes que falham.** O teste de ouro usa sementes dbt (`seeds/`) com 10 usuários, 2 variantes e eventos conhecidos, e confere os agregados contra valores calculados à mão. Ele roda como um teste do dbt (`tests/`) que compara com uma semente de resultados esperados.
  - `002/FR-008`: `n`, `sum_y`, `sum_y2`, `sum_x`, `sum_x2` e `sum_xy` por variante e métrica para `conversion` e `mean`, e os campos de `ratio`.
  - `002/AC-6.5`: eventos antes da primeira exposição não contam.
  - `002/AC-6.6`: um usuário nas duas variantes é excluído e contado em `excluded`.
  - `002/AC-8.4`: covariável zero sem histórico.
  - `002/AC-3.6`: uma semente quebrada de propósito (chave duplicada) faz o `dbt build` falhar.
  - `002/AC-3.7`: `pipeline_watermarks.data_through` por ambiente.
- [ ] **Passos 2 a 5.**

### T7 — `feat(pipeline): run the whole pipeline with one command`

**Produz:** `pnpm pipeline:run` (D9). Ele roda as etapas e registra a duração de cada uma em log estruturado. Para na primeira falha com o código de saída do passo, e pula a análise com um log enquanto o `services/analysis` não existe.

- [ ] **Passo 1: teste de ponta a ponta, que falha primeiro (`infra/lakehouse/pipeline-e2e.sh` e o job `Pipeline e2e` na CI).**
  1. Sobe o perfil `lakehouse` e o Postgres, com migration e seed.
  2. Envia eventos e pedidos de teste: pelo coletor, ou gravando direto na bronze com o mesmo formato.
  3. Roda `pipeline:run` duas vezes.
  4. Confere, via Trino, que a gold tem as linhas esperadas e que a segunda execução deixou tudo igual (`002/AC-3.5`).
  5. Confere que nenhum objeto do bucket contém o nome do pedido (`002/AC-3.4`).
- [ ] **Passos 2 a 5.**

### T8 — `docs: document the pipeline and record adr-009 and adr-010`

- [ ] README de `services/pipeline` e de `data/`: como rodar, o layout do bucket e as decisões D2, D3, D4 e D6, com os limites conhecidos.
- [ ] README da raiz: o pipeline em "Estado atual" e o comando.
- [ ] ADR-009 (ETL para pedidos, ELT para eventos) e ADR-010 (CDC pelo `audit_log`), no molde dos ADRs existentes, e o índice atualizado.
- [ ] Commit.

### T9 — Verificação final (sem commit, salvo correções)

- [x] Rodar `pnpm format:check && pnpm lint && pnpm typecheck && pnpm test`, os pytest do Spark e `bash infra/lakehouse/pipeline-e2e.sh`. Esperado: tudo passa.
- [x] Preencher a seção 5 deste plano.

## 4. Cobertura da spec nesta etapa

| Item da spec                                                    | Onde                               |
| --------------------------------------------------------------- | ---------------------------------- |
| FR-004, 002/AC-3.3                                              | T2                                 |
| FR-005, 002/AC-3.4                                              | T3, T5, T7                         |
| 002/AC-3.1, FR-006                                              | T1, T4                             |
| 002/AC-3.2, 002/AC-2.5                                          | T5                                 |
| 002/AC-3.5                                                      | T5, T7                             |
| 002/AC-3.6, 3.7, FR-008, AC-6.5, AC-6.6 (dados), AC-8.4 (dados) | T6                                 |
| FR-012 (até a gold)                                             | T7                                 |
| ADR-009, ADR-010                                                | T8                                 |
| NFR-003 (medição)                                               | Fora: `quality-002`                |
| Análise (FR-009) e estatística                                  | Fora: `analysis` e `stats` (autor) |

## 5. Execução

Verificação final em 02/12/2026, no commit `1b742b7` (branch `claude/brave-pasteur-hva3py`), numa máquina local com Docker. O `pnpm` da raiz não funciona nesse ambiente, então os mesmos alvos rodaram pelo `npx turbo`.

### Resultado de cada verificação

| Verificação                                                                  | Resultado                                                                                                             |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `npx turbo run lint typecheck test` (monorepo inteiro)                       | Passou: 38 de 38 tarefas                                                                                              |
| `npx prettier --check .` (fora a pasta `.superpowers`, ignorada no git)      | Passou                                                                                                                |
| pytest do Spark (imagem `lever-spark:local`, pytest montado no `PYTHONPATH`) | Passou: 18 testes                                                                                                     |
| `bash infra/lakehouse/pipeline-smoke.sh`                                     | Passou, incluindo a escrita recusada com `Access Denied` no catálogo `postgres`                                       |
| `bash data/dbt/scripts/test-gold.sh`                                         | Passou: `dbt build` com 58 PASS, rebuild idêntico e seed quebrada que para o build                                    |
| `bash infra/lakehouse/pipeline-e2e.sh`                                       | Passou: 13 tabelas do lake lidas pelo Trino e 425 objetos do bucket, com os dois controles positivos achados          |
| Build das imagens `lever-spark` e `lever-dbt` com o `Dockerfile` atual       | Verificado no CI: localmente o `pip install` falha no proxy do ambiente, e os testes usaram as imagens já construídas |
| Job `pipeline` da CI no HEAD                                                 | Verificado no CI                                                                                                      |

### Cobertura da spec

Cobertos nesta etapa:

- **002/FR-004, 002/AC-3.3:** extração incremental do `audit_log` com marca d'água e atraso de segurança (`services/pipeline/test/audit-extract.test.ts`; ADR-010).
- **002/FR-005, 002/AC-3.4:** ETL de pedidos sem nome nem endereço (só o estado), dedup por `orderId` na silver e falha fechada no `build_silver`; no e2e, nenhuma tabela do lake nem objeto do bucket contém o nome ou a rua do pedido de teste (ADR-009).
- **002/FR-006, 002/AC-3.1:** bronze, silver e gold em Iceberg; a bronze só recebe anexos e nunca é alterada.
- **002/FR-003, 002/AC-3.2, 002/AC-2.5:** silver tipada, dedup global por `event_id` e quarentena com o motivo; um evento com campo de tipo errado vai para a quarentena sem derrubar o job (ADR-007).
- **002/AC-3.5:** a segunda execução deixa a silver e a gold idênticas (pytest, `test-gold.sh` e e2e).
- **002/AC-3.6:** os testes dbt da gold param o pipeline quando falham.
- **002/FR-008, 002/AC-6.5, 002/AC-6.6 e 002/AC-8.4 (dados):** a gold entrega as estatísticas suficientes, os eventos a partir da primeira exposição, a exclusão de quem viu duas variantes e a covariável zero para quem não tem histórico.
- **002/AC-3.7 (parte da gold):** a gold grava `data_through`.
- **002/FR-012 (até a gold):** `pnpm pipeline:run` roda extração, ETL, bronze, silver e gold com os testes dbt.

Fora desta etapa:

- **002/AC-3.7 (exibição no console):** é de outra worktree.
- **002/FR-012 (passo de análise) e 002/FR-009:** o passo `analysis` é um stub até existir `services/analysis`; a estatística é do autor (ADR-008 reservada para essa worktree).
- **002/NFR-003:** a medição de desempenho fica no plano `quality-002`.

### Dúvidas para o autor

- Definição de `data_through`: relógio de `received_at` ou de `event_ts`, e qual margem para eventos atrasados.
- Exposições recebidas enquanto o ambiente está pausado devem contar?
- A quarentena hoje existe só para eventos; pedidos e mudanças de configuração inválidos param o `build_silver`. Prefere uma quarentena também para eles?
