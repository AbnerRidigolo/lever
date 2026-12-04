# @lever/traffic — gerador de tráfego sintético

Gera usuários sintéticos com comportamento configurável e um efeito conhecido por variante, e
envia exposições e eventos pelo `@lever/sdk` de verdade até o `services/collector` (spec 002,
AC-9.1 e FR-011; plano em `specs/002-eventos-e-lakehouse/plan-traffic.md`).

- **Só dados sintéticos.** Usuários `syn_<semente>_<n>`, sem nome, endereço ou dado real.
- **Atribuição não é do gerador.** A variante vem sempre de `getVariant('checkout-layout', user)`
  (modo `sdk`) ou do layout que a loja renderizou (modo `store`).
- **Sem estatística.** O relatório traz só os parâmetros injetados e contagens.

## Como rodar

Pré-requisitos: `docker compose up -d` (Postgres e, com o perfil `lakehouse`, o SeaweedFS),
`pnpm db:migrate && pnpm db:seed`, o `services/decision` e o `services/collector` no ar e uma
chave de `development` em `LEVER_API_KEY` (veja `.env.example`).

```bash
pnpm traffic:run -- --scenario scenarios/checkout-layout-ab.json --report /tmp/ab.json
```

| Argumento    | Valor                                                                     |
| ------------ | ------------------------------------------------------------------------- |
| `--scenario` | Arquivo do cenário, relativo a `services/traffic` (obrigatório)           |
| `--mode`     | `sdk` (padrão) ou `store`                                                 |
| `--report`   | Também grava o relatório nesse arquivo (o relatório sempre sai no stdout) |

Os logs (pino) vão para o stderr; o stdout tem só o JSON do relatório. A execução termina com
código 1 se o SDK descartar, o coletor rejeitar ou sobrar evento sem enviar (D6): perder eventos
em silêncio viraria SRM falso. Enquanto roda, `/metrics` fica em `TRAFFIC_METRICS_PORT`
(`lever_traffic_users_total{variant}` e `lever_traffic_events_total{outcome}`). Com
`OTEL_EXPORTER_OTLP_ENDPOINT`, as chamadas HTTP são rastreadas.

## Cenários

Validados por `trafficScenarioSchema` (`src/scenario.ts`). Prontos em `scenarios/`:

| Arquivo                   | Uso                                                                    |
| ------------------------- | ---------------------------------------------------------------------- |
| `aa.json`                 | Teste A/A: nenhum efeito, as duas variantes iguais                     |
| `checkout-layout-ab.json` | +1 p.p. na conversão do `multi-step` (base de 10%)                     |
| `volume-1m.json`          | ~1 milhão de eventos (320 mil usuários × ~3,2 eventos), para o NFR-003 |

Campos principais:

- `baseline`: `productViewRate`, `addToCartRate`, `checkoutStartRate` e `checkoutErrorRate` são
  taxas condicionais à etapa anterior; `conversionRate` é a fração de **todos** os usuários que
  compram (a conversão por usuário que a análise mede) e precisa caber em quem chega ao checkout.
- `revenue`: log-normal com média aritmética `meanCents` e desvio `sigma` na escala log.
- `history`: com `enabled`, cada usuário tem uma compra no período anterior com a taxa de base,
  enviada **antes** da exposição; `correlation` é a correlação, na escala log, entre a receita
  dessa compra e a da compra no experimento (covariável do CUPED, D3).
- `effects`: por variante, `conversionLift` (`absolute` em pontos de probabilidade ou `relative`)
  e `revenueLift` opcional.
- `attributes`: atributos fixos de todos os usuários (sem dado pessoal).
- `rate`: `usersPerSecond` (opcional) limita o ritmo; `concurrency` é o número de visitantes em
  paralelo no modo `store`.

## Modos

- **`sdk` (padrão):** o gerador é um cliente do SDK (`maxBatchSize` 500, `maxQueueSize` 200 mil) e
  espera a fila esvaziar (`flush()`) a cada 1.000 usuários. Emite os mesmos eventos e
  propriedades da loja. Não grava `store_orders`.
- **`store`:** navega a loja por HTTP (`LEVER_STORE_URL`), um cookie jar por visitante, enviando os
  formulários como um navegador sem JavaScript. A loja avalia o experimento, emite os eventos e
  grava os pedidos com dados fictícios fixos (`Cliente Sintético`, UF sorteada). Só o efeito na
  conversão se aplica: a receita vem dos preços do catálogo e o histórico não pode ser datado
  antes. É lento; use poucos milhares de usuários.

## A/A, A/B e NFR-003

```bash
pnpm traffic:run -- --scenario scenarios/aa.json --report /tmp/aa.json
pnpm traffic:run -- --scenario scenarios/checkout-layout-ab.json --report /tmp/ab.json
time pnpm traffic:run -- --scenario scenarios/volume-1m.json --report /tmp/volume.json
```

Para o NFR-003, compare `sdk.sent` do relatório com a contagem da bronze e meça o tempo até o
pipeline terminar; a medição cronometrada fica na etapa `quality-002`.

## Testes

```bash
npx vitest run          # unidade, integração (Testcontainers) e modo store
npx vitest run --config vitest.author.config.ts   # precisa da atribuição do autor
```

A integração sobe Postgres, SeaweedFS, `services/decision` e `services/collector` (dos `dist`). O
teste do modo store usa o `apps/store` já construído e é pulado quando `apps/store/.next` não
existe (o CI não constrói a loja para o traffic). Para rodá-lo, construa a loja antes:
`pnpm --filter @lever/store build`. Enquanto a atribuição do autor (`@lever/evaluation`) não
existe, `getVariant` devolve `null`: só o histórico chega à bronze, e os testes em `test/author`
ficam fora do `pnpm test` (mesma regra do SDK).
