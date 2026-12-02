# Architecture Decision Records

Um arquivo por decisão: `NNNN-titulo-curto.md`, em português.

| ADR                                               | Pergunta                             | Status                      |
| ------------------------------------------------- | ------------------------------------ | --------------------------- |
| [ADR-001](0001-avaliacao-local-no-sdk.md)         | Avaliar no SDK ou no servidor?       | Aceito                      |
| [ADR-002](0002-funcao-de-hash-para-atribuicao.md) | Qual função de hash para atribuição? | Proposto (decisão do autor) |
| [ADR-003](0003-sse-para-o-stream.md)              | SSE ou WebSocket para o stream?      | Aceito                      |
| [ADR-004](0004-propagacao-com-listen-notify.md)   | Como propagar mudanças do banco?     | Aceito                      |
| [ADR-005](0005-autenticacao-do-console.md)        | Autenticação do console              | Aceito                      |
| [ADR-006](0006-lakehouse-local.md)                | Lakehouse local ou na AWS?           | Aceito                      |
| [ADR-007](0007-garantia-de-entrega.md)            | Garantia de entrega dos eventos      | Aceito                      |
| ADR-008                                           | Onde fica a estatística?             | Reservada (ver abaixo)      |
| [ADR-009](0009-etl-pedidos-elt-eventos.md)        | ETL ou ELT para pedidos e eventos?   | Aceito                      |
| [ADR-010](0010-cdc-pelo-audit-log.md)             | Como capturar mudanças do Postgres?  | Aceito                      |

As perguntas e a direção inicial das ADRs 001 a 005 estão na seção 9 da [spec 001](../../specs/001-plataforma-base/spec.md). As da ADR-006 em diante estão na seção 9 da [spec 002](../../specs/002-eventos-e-lakehouse/spec.md).

O número 008 (onde fica a estatística) está reservado para a worktree de estatística e análise. A estatística dos experimentos é escrita pelo autor, então esta worktree não escreve essa ADR.
