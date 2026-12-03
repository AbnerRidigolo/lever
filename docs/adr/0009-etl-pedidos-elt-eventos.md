# ADR-009 — ETL para pedidos, ELT para eventos

| Campo  | Valor                                                       |
| ------ | ----------------------------------------------------------- |
| Status | Aceito                                                      |
| Data   | 02/12/2026                                                  |
| Spec   | 002 (FR-005, AC-3.4, AC-3.5; plano `pipeline`, D2, D4 e D6) |

## Contexto

A fase 2 leva dois tipos de dado para o lakehouse. Os **eventos** do SDK (`track` e `exposure`) não têm dados pessoais: o contrato do coletor só aceita `userId` opaco e propriedades escalares. Os **pedidos** da loja de demonstração (`store_orders`) têm o nome e o endereço do cliente, e a AC-3.4 exige que nenhum arquivo e nenhuma tabela do bucket contenha esses campos.

A pergunta é onde limpar: antes de carregar (ETL) ou depois (ELT).

## Decisão

- **Pedidos: ETL.** O cru nunca sai do Postgres.
  1. `handleOrdersBatch()` lê pedidos `pending_etl` via Drizzle, limpa cada um com `cleanOrderSchema` (que guarda só o `state` do endereço e nenhum dado do cliente) e grava um arquivo NDJSON com gzip em `silver-landing/orders/`.
  2. Só depois de gravar o arquivo, marca os pedidos como `loaded`.
  3. O job `build_silver` faz `MERGE` desses arquivos em `silver.orders`.
- **Eventos: ELT.** O coletor grava a linha como chegou em `bronze/events_raw/`, o `load_bronze` anexa à tabela Iceberg `bronze.events_raw` sem alterar, e a validação, a deduplicação e a quarentena acontecem na silver. A bronze guarda tudo o que foi aceito, o que permite reprocessar com regras novas sem perder dado (AC-3.1).
- **Silver e gold reconstruídas inteiras a cada execução (D6).** O volume da fase 2 é pequeno, então a silver e a gold são recalculadas do zero a partir da bronze e de `silver-landing/orders`. Rodar duas vezes, ou reconstruir do zero, dá as mesmas linhas (AC-3.5). Os pedidos são a exceção de forma, não de resultado: entram por `MERGE`, mas o conjunto final é o mesmo.
- **Entrega "pelo menos uma vez".** Se a marcação `loaded` falhar depois da gravação do arquivo, a próxima execução grava o pedido de novo, e a silver deduplica por `orderId` (fica a cópia do arquivo mais antigo). A deduplicação de eventos é por `event_id` global (AC-3.2, FR-003, [ADR-007](0007-garantia-de-entrega.md)); a quarentena guarda todas as cópias de uma linha inválida.
- **Falha fechada nos pedidos.** O `build_silver` para com erro se uma linha de pedido trouxer campos fora do `cleanOrderSchema` (por exemplo `customer`) ou campos obrigatórios nulos. A mensagem de erro cita só arquivos, nunca o conteúdo. A quarentena existe só para eventos, que são os únicos dados que chegam de fora do nosso código. Pedidos e mudanças de configuração já são validados antes (no ETL e na extração), então uma linha inválida ali indica um bug, e o job falha em vez de esconder o problema.

## Alternativas consideradas

- **ELT também para pedidos (cru no lake e limpeza na silver):** simplifica o código, mas o dado pessoal existiria no bucket, contra a AC-3.4. Descartada.
- **ETL também para eventos:** limparia na entrada, mas eventos não têm o que limpar, e o reprocessamento (AC-3.5) dependeria de reler a origem. Descartada.
- **Quarentena também para pedidos e mudanças de configuração:** esconderia um bug de contrato do nosso próprio código, e a spec só define quarentena para eventos. Fica como pergunta se aparecer um caso real.
- **Carga incremental da silver e da gold:** mais rápida, porém a idempotência deixa de ser óbvia. Só entra quando a medição da NFR-003 (plano `quality-002`) mostrar que é necessária.

## Consequências

- O teste da AC-3.4 procura o nome e a rua de um pedido de teste em toda tabela do lake, lida já decodificada pelo Trino (o Parquet é comprimido), e em todo objeto cru do bucket. Cada busca tem um controle positivo que precisa ser encontrado, para que uma busca cega não passe.
- Um pedido permanentemente inválido continua `pending_etl`, e é relido e registrado (sem dados pessoais) a cada execução, porque marcá-lo exigiria uma coluna nova e uma migration, e o `packages/db` não é desta etapa.
- Cada execução reprocessa tudo. O custo cresce com o volume, e a decisão de passar para carga incremental é registrada quando a NFR-003 for medida.
