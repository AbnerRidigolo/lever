# ADR-010 — Captura de mudanças pelo `audit_log`

| Campo  | Valor                                                   |
| ------ | ------------------------------------------------------- |
| Status | Aceito                                                  |
| Data   | 02/12/2026                                              |
| Spec   | 002 (FR-004, AC-3.3; plano `pipeline`, D3 e a extração) |

## Contexto

A análise precisa saber quando a configuração de uma flag ou de um experimento mudou (FR-004). O Postgres já tem o `audit_log`, que só recebe inserções e guarda o diff completo de cada mudança. A alternativa clássica é o CDC por replicação lógica (DMS, Debezium).

## Decisão

Extração incremental do `audit_log` pelo `services/pipeline` (`extractAuditLog`), sem tabela nova e sem migration:

- **Marca d'água no nome do arquivo.** Cada execução grava um arquivo `bronze/config_changes_raw/<createdAt>_<id>.ndjson.gz`, onde `<createdAt>` (UTC, 6 casas decimais, a precisão do Postgres) e `<id>` são os da última linha. A largura fixa faz a ordem do nome ser a ordem de `(created_at, id)`. A próxima execução lista a pasta, pega o maior nome e lê as linhas com `(created_at, id)` acima dele, em ordem. Sem linhas novas, nenhum arquivo é escrito (AC-3.3).
- **Atraso de segurança (`lagMs`).** `extractAuditLog` só lê linhas com `created_at <= now() - lagMs`. O padrão é **60 s** e a variável `PIPELINE_AUDIT_LAG_MS` (inteiro, zero ou mais) muda o valor. As linhas mais novas esperam a execução seguinte.
- **Premissa.** Nenhuma transação fica aberta por mais tempo do que o atraso. O motivo: o `created_at` é gravado no início da transação, e a linha só fica visível no commit. Se uma transação que começou antes commitar depois que uma linha mais nova já foi extraída, a linha dela ficaria abaixo da marca d'água e nunca seria lida. O atraso fecha essa janela, desde que a transação termine dentro dele.
- **Lote.** Cada arquivo tem no máximo `PIPELINE_AUDIT_BATCH_SIZE` linhas (5000 por padrão), e o orquestrador repete a extração até um lote vir incompleto ou até `PIPELINE_MAX_BATCHES`.

## Alternativas consideradas

- **DMS ou replicação lógica:** captura tudo, inclusive transações longas, mas exige infraestrutura que o CI local não tem. Entra na spec 005 se houver motivo.
- **Marca d'água em tabela do Postgres:** guardaria o estado fora do bucket, mas exige migration, e o `packages/db` é compartilhado.
- **Sem atraso (lógica só por marca):** mais simples, mas perde linhas em silêncio quando há commit atrasado. Descartada.

## Consequências

- **Limite conhecido.** Uma transação aberta por mais de `lagMs` pode ter a mudança perdida na bronze, sem erro. Quem tiver transações mais longas deve aumentar o atraso. Uma mudança de configuração leva até `lagMs` a mais para chegar à bronze (até 1 min no padrão).
- Os testes do pipeline (`PIPELINE_AUDIT_LAG_MS=0`, no e2e) usam atraso zero para não esperar.
- O `audit_log` é só inserção. Se um dia deixar de ser, a marca por `(created_at, id)` deixa de bastar.
- A extração não guarda estado além do nome dos arquivos, e os arquivos da bronze nunca são apagados nem movidos.
