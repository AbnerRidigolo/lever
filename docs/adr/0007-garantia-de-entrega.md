# ADR-007 — Garantia de entrega dos eventos

| Campo  | Valor                                                         |
| ------ | ------------------------------------------------------------- |
| Status | Aceito                                                        |
| Data   | 02/12/2026                                                    |
| Spec   | 002 (FR-001, FR-002, FR-003, AC-2.5, AC-2.6, AC-3.2, NFR-002) |

## Contexto

Os eventos (`track` e `exposure`) saem do SDK, passam pelo coletor e chegam à bronze. Em cada salto uma mensagem pode se perder ou se repetir: o SDK reenvia um lote quando a resposta não chega, o coletor reenvia ao armazenamento quando a escrita falha no meio, e o pipeline pode reler um arquivo da landing.

Garantir "exatamente uma vez" de ponta a ponta exigiria coordenação entre o SDK, o coletor e o armazenamento (transações distribuídas ou um log com idempotência por produtor), o que é caro para a fase 2 e frágil num SDK que roda no navegador.

A pergunta é qual garantia cada camada oferece e onde as repetições são removidas.

## Decisão

- **"Pelo menos uma vez" do SDK até a bronze (FR-003).** Nenhuma camada tenta evitar repetições: diante de dúvida, reenvia.
  - O SDK guarda os eventos numa fila limitada e reenvia o lote quando o envio falha (FR-001).
  - O coletor só responde 202 depois que os eventos estão guardados. Se o destino da bronze estiver fora, ele segura os eventos num buffer limitado e, cheio, responde 503 com `Retry-After`, para o SDK tentar de novo. Nenhum evento aceito com 202 se perde (AC-2.6, NFR-002).
  - O coletor nunca deduplica. A bronze guarda tudo o que foi aceito, com repetições, como chegou (AC-3.1).
- **Deduplicação por `eventId` na silver.** Todo evento traz um `eventId` UUID gerado no SDK. O `build_silver` mantém uma linha por `event_id`; entre cópias, fica a recebida primeiro, com o arquivo de origem e a própria linha como desempate, para que o resultado não dependa da ordem de leitura (AC-2.5, AC-3.2, AC-3.5).
- **A chave é global.** A deduplicação usa só o `event_id`, sem o ambiente. Como os IDs são UUIDs, a chance de colisão entre ambientes é desprezível.
- **Linhas inválidas não são deduplicadas.** A quarentena guarda todas as cópias de uma linha inválida, para que nada suma sem rastro.

## Alternativas consideradas

- **"Exatamente uma vez" no coletor** (por exemplo, guardar os `eventId` já vistos e recusar repetidos): exige estado compartilhado entre instâncias do coletor e ainda não cobre o reenvio entre o coletor e o armazenamento. Descartada.
- **"No máximo uma vez"** (sem reenvio): mais simples, mas perde eventos quando a rede ou o armazenamento falham, o que distorce os resultados dos experimentos e contraria a NFR-002. Descartada.
- **Deduplicar na gold:** funcionaria, mas cada modelo da gold teria de repetir a regra. Na silver ela é aplicada uma vez e vale para todos. Descartada.

## Consequências

- A bronze pode ter mais linhas do que eventos distintos. Contagens devem vir da silver ou da gold, nunca da bronze.
- A silver é reconstruída inteira a cada execução (ADR-009, D6), então a deduplicação vale para todo o histórico, inclusive para cópias que chegam dias depois.
- Um `eventId` reaproveitado por engano pelo cliente faz o segundo evento sumir da silver. O contrato exige UUID, e o SDK gera um novo a cada evento.
