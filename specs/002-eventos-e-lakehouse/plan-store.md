# Plano — Spec 002, etapa `store-002` (worktree de ordem 2)

> **Para agentes:** use a skill `superpowers:subagent-driven-development` (recomendada) ou `superpowers:executing-plans` para executar este plano tarefa a tarefa. Os passos usam caixas (`- [ ]`) para acompanhar o progresso.

| Campo      | Valor                                                                                   |
| ---------- | --------------------------------------------------------------------------------------- |
| Spec       | `specs/002-eventos-e-lakehouse/spec.md` (aprovada em 27/11/2026)                        |
| Etapa      | `store-002` (seção 12, ordem 2): loja, eventos, pedidos para o ETL, exposições          |
| Status     | Rascunho, aguardando aprovação do autor (D1 a D8)                                       |
| Escopo     | `apps/store` (código, testes, E2E, README) e as variáveis da loja em `.env.example`     |
| Depende de | `base-002` (schema `store_orders`, `etlOrderSchema`), `sdk-events` e `collector` mesclados |

**Objetivo:** a loja passa a gerar os dados de que a análise precisa:

- os seis eventos de negócio da US-10 via `lever.track`, saindo do servidor;
- cada pedido concluído grava a linha completa em `store_orders` na mesma ação do checkout, para o ETL do `services/pipeline`;
- as exposições do `checkout-layout` e da flag `new-banner` chegam ao coletor, pela opção `events` do SDK;
- as métricas de eventos do SDK aparecem em `/metrics` da loja.

Esta etapa cobre a US-10 (AC-10.1 a AC-10.4) e a parte da loja de FR-001, FR-005 e da seção 11.

**Arquitetura:**

- **Eventos.** Um módulo `src/lever/events.ts` com uma função `trackEvent(name, properties)` que resolve a identidade da requisição (`getIdentity()`, o mesmo id da avaliação, AC-8.4 da spec 001) e chama `client.track`. Nunca lança e nunca é aguardada.
- **Adaptador.** `LeverAdapter` ganha `track(name, user, properties)`. No modo `sdk` chama o SDK; no modo `stub` registra em log (sem `userId`) e não envia nada.
- **Pedidos.** `placeOrderAction` grava em `store_orders` via Drizzle (`@lever/db`, que passa de `devDependency` a `dependency`) antes de limpar o carrinho. Se a gravação falhar, nada de cookie é alterado e o usuário vê o erro.
- **Exposições.** `startSdk` passa `events: { url: LEVER_COLLECTOR_URL }`. O SDK enfileira as exposições sozinho (002/AC-1.2); o `logExposure` continua como ouvinte.

## Restrições globais

- TypeScript estrito, sem `any`, exports nomeados (exceto onde o Next.js exige).
- Contratos de `@lever/schemas` (`etlOrderSchema`, `trackEventSchema`, `eventPropertiesSchema`, `STORE_ORDER_STATUSES`) e o schema `storeOrders` de `@lever/db` **não mudam** nesta etapa. Se faltar algo, pare e descreva a mudança.
- **Sem migration.** A tabela `store_orders` já existe (`base-002`). Nenhuma alteração em `packages/db` ou `packages/schemas`.
- **Sem dados pessoais nos eventos e nos logs.** Nome e endereço só vão para `store_orders`. Nenhum evento, propriedade, log ou métrica leva nome, endereço ou cidade. Só dados fictícios.
- `track` nunca é aguardado nem bloqueia a resposta (NFR-004).
- Testes citam o ID com prefixo: `it('002/AC-10.2: ...')`.
- Integração com Postgres real via Testcontainers, nunca mock do banco.
- Código e commits em inglês; plano e README em português.

## Foco da revisão

1. **Checkout atômico (AC-10.2).** O `purchase` só é enfileirado depois do `INSERT` em `store_orders` dar certo. Se o `INSERT` falhar, o checkout falha, o carrinho fica intacto e não há `purchase`. Um teste força a falha.
2. **Nenhum dado pessoal sai do Postgres.** Um teste captura todos os eventos enfileirados e linhas de log de um checkout completo e procura o nome e a rua do pedido de teste.
3. **Mesmo id de usuário (AC-10.1).** O `userId` dos eventos é o mesmo `user.id` da avaliação, anônimo ou logado.
4. **Sem custo perceptível (AC-10.4).** Nenhum `await` em `track`; o E2E compara o p95 com e sem envio.
5. **Endereço para o ETL.** O `etlOrderSchema` exige `state`, que o formulário hoje não pede (D3).

---

## 1. Decisões que preciso que você aprove

- **D1 — Onde nascem os eventos.** Todos no servidor (spec, seção 3: sem SDK no navegador):
  - `page_view`: no layout de cada página de loja (`/`, produto, carrinho, checkout, confirmação), com `{ path }` (rota sem query string).
  - `product_view`: na página do produto, com `{ productId }`.
  - `add_to_cart`: na Server Action do carrinho, com `{ productId, quantity }`.
  - `checkout_start`: na primeira renderização de `/checkout` com carrinho não vazio, com `{ layout }`.
  - `checkout_error`: quando `placeOrderAction` (ou um passo) rejeita o formulário ou a gravação falha, com `{ layout, reason }` (`reason` em `invalid_form`, `persist_failed`).
  - `purchase`: depois do `INSERT`, com `{ orderId, revenueCents, itemCount, layout }`.
  - **Proposta:** `page_view` num componente servidor `<TrackPageView path=... />` renderizado por página, em vez de no `proxy.ts`, para ter a identidade já resolvida e não contar prefetches.
- **D2 — `track` no adaptador.** `LeverAdapter.track(name, user, properties?)` é síncrono e `void`. `withSafety` o embrulha com try/catch e log. No modo `stub`, o evento vira uma linha de log `debug` sem `userId`. Alternativa descartada: chamar o SDK direto nas páginas, o que quebraria a regra "páginas nunca importam o SDK" (plano da loja, D1).
- **D3 — Estado (UF) no checkout.** O `etlOrderSchema` exige `customer.address.state` (UF), e o formulário só tem endereço e cidade. **Proposta:** adicionar um `select` de UF (`BRAZILIAN_STATES` de `@lever/schemas`) ao `contactSchema` da loja. Sem ele, todo pedido seria rejeitado pelo ETL. Muda a UI dos dois layouts do experimento por igual.
- **D4 — Gravação do pedido.** Em `src/server/orders.ts`, `persistOrder(db, input)` monta a linha (`orderId` = número `LV-XXXXXXXX`, `items` com `productId`, `quantity`, `unitPriceCents`, `totalCents` com frete, `customerName`, `address: { street, city, state }`, `placedAt`), valida com `etlOrderSchema` antes do `INSERT` e grava com `status` padrão `pending_etl`. Um `orderId` repetido (colisão do número) gera novo número uma vez e tenta de novo; na segunda falha, erro. A conexão vem de `createDb` com `DATABASE_URL`, uma por processo (mesmo padrão `globalThis` do SDK).
- **D5 — Ordem no checkout.** `INSERT` → `track('purchase')` → cookies (último pedido, limpar carrinho e rascunho) → `redirect`. Em falha do `INSERT`: `track('checkout_error', { reason: 'persist_failed' })`, log sem dados pessoais e redirect para `/checkout?error=persist` com mensagem na tela. Não há transação entre banco e fila: o evento só existe se o pedido existe.
- **D6 — Variáveis novas.** `LEVER_COLLECTOR_URL` (opcional; sem ela, o SDK roda sem `events` e a loja segue como na fase 1) e `DATABASE_URL` (obrigatória para concluir pedidos). **Proposta:** no modo `stub` o `DATABASE_URL` também é exigido no checkout, para que o E2E sem decisão teste o AC-10.2. Os testes de unidade continuam sem banco.
- **D7 — Métricas do SDK no Prometheus (seção 11).** `storeMetrics()` ganha gauges/contadores alimentados por `client.getMetrics().events` na coleta: `lever_store_sdk_events_total{outcome="enqueued|sent|retried|dropped|rejected"}` e `lever_store_sdk_event_queue_size`, mais `lever_store_orders_total{outcome="persisted|failed"}`. Nomes com o prefixo já usado em `server/metrics.ts`.
- **D8 — Encerramento.** Em `instrumentation.ts`, um handler de `SIGTERM` chama `client.close()` (que esvazia a fila com prazo `closeTimeoutMs`), para não perder os últimos eventos ao parar a loja.

## 2. Arquivos

| Arquivo                                                                                           | Responsabilidade                                               |
| ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `apps/store/src/server/env.ts`, `.env.example`                                                    | `LEVER_COLLECTOR_URL`, `DATABASE_URL` (D6)                     |
| `apps/store/src/lever/{adapter,decorate,sdk-adapter,stub-adapter,index}.ts`                       | `track` no adaptador, opção `events` do SDK (D2)               |
| `apps/store/src/lever/events.ts` (novo), `apps/store/src/components/track-page-view.tsx` (novo)   | `trackEvent` e o `page_view` (D1)                              |
| `apps/store/src/server/db.ts`, `apps/store/src/server/orders.ts` (novos)                          | Conexão e `persistOrder` (D4)                                  |
| `apps/store/src/server/checkout.ts`, `src/components/checkout-fields.tsx`                         | UF no contato (D3)                                             |
| `apps/store/src/app/actions/{cart,checkout}.ts`, páginas em `src/app/**/page.tsx`                 | Chamadas de `track` e o checkout novo (D1, D5)                 |
| `apps/store/src/server/metrics.ts`, `apps/store/src/instrumentation.ts`                           | Métricas do SDK e `close()` no encerramento (D7, D8)           |
| `apps/store/test/**`, `apps/store/e2e/**`, `apps/store/package.json`, `apps/store/README.md`      | Testes, `@lever/db` como dependência, documentação             |

## 3. Tarefas

Cada tarefa vira um commit em Conventional Commits.

### T1 — `feat(store): add track to the lever adapter and send exposures to the collector`

- [ ] `storeEnvSchema`: `LEVER_COLLECTOR_URL` opcional (`z.url()`), `DATABASE_URL` opcional aqui e exigido no uso (D6).
- [ ] `LeverAdapter.track(name: string, user: UserContext, properties?: EventProperties): void`; implementar no SDK, no stub (log sem `userId`) e em `withSafety` (try/catch).
- [ ] `startSdk` recebe `collectorUrl?: string` e passa `events: { url }` quando presente.
- [ ] Testes (Vitest, cliente SDK falso):
  - `002/AC-10.3: startSdk passes the collector url as events options`
  - `002/AC-10.3: exposures still reach the onExposure log listener`
  - `002/AC-10.1: sdk adapter forwards track with the same user`
  - `002/AC-10.4: track never throws through withSafety, even when the client throws`
  - `stub adapter track logs without the user id`
- [ ] `npx vitest run` e `npx tsc --noEmit` no `apps/store` passam; commitar.

### T2 — `feat(store): persist completed orders to store_orders`

**Produz** (em `server/orders.ts`):

- `persistOrder(db: Database, input: { order: LastOrder; cart: CartView; contact: Contact; userId: string; placedAt: Date }): Promise<{ orderId: string }>`
- `toEtlOrder(...)`: monta e valida com `etlOrderSchema`.

- [ ] `server/db.ts`: `storeDb()` com `createDb` e cache em `globalThis`; `@lever/db` e `drizzle-orm` passam a `dependencies`.
- [ ] `contactSchema` ganha `state: brazilianStateSchema`; `checkout-fields.tsx` ganha o `select` de UF (D3).
- [ ] Testes de integração (Testcontainers, migrations de `@lever/db`):
  - `002/AC-10.2: a completed order is stored with items, total, customer and status pending_etl`
  - `002/AC-10.2: the stored row passes etlOrderSchema (the ETL can read it)`
  - `002/AC-10.2: an orderId collision retries once with a new number`
  - `contact without a state is rejected`
- [ ] Rodar e commitar.

### T3 — `feat(store): write the order and the purchase event in the checkout action`

- [ ] `placeOrderAction` na ordem de D5; `checkout_error` em formulário inválido e em falha do `INSERT`; mensagem de erro na tela para `error=persist`.
- [ ] Testes (Vitest, com Postgres real e um adaptador que captura `track`):
  - `002/AC-10.2: purchase is tracked with orderId and revenueCents after the order is stored`
  - `002/AC-10.2: when the insert fails the checkout fails, the cart is kept and no purchase is tracked`
  - `002/AC-10.1: checkout_error is tracked with layout and reason`
  - `no tracked event nor log line contains the customer name, street or city`
- [ ] Rodar e commitar.

### T4 — `feat(store): track page, product, cart and checkout events`

- [ ] `lever/events.ts`: `trackEvent(name, properties?)` com `getIdentity()` e `getLever()`, sem `await` no chamador (dispara e esquece, com `.catch` logado).
- [ ] `<TrackPageView path>` nas páginas; `product_view` na página do produto; `add_to_cart` na action do carrinho; `checkout_start` em `/checkout`.
- [ ] Testes:
  - `002/AC-10.1: each store event name is sent with the evaluation user id (anonymous and logged in)`
  - `002/AC-10.1: event properties pass eventPropertiesSchema and carry no personal data`
  - `page_view path drops the query string`
- [ ] Rodar e commitar.

### T5 — `feat(store): expose sdk event metrics and flush events on shutdown`

- [ ] Métricas de D7 em `server/metrics.ts`, lidas de `getMetrics().events` na coleta (zeradas quando `null`).
- [ ] `client.close()` no `SIGTERM` (D8).
- [ ] Testes:
  - `002/AC-10.3: /metrics exposes enqueued, sent, retried and dropped events and the queue size`
  - `order outcome counter increments on persisted and failed`
- [ ] Rodar e commitar.

### T6 — `test(store): add end-to-end checks for events, orders and latency`

- [ ] E2E SDK (`playwright.sdk.config.ts`, com decisão, coletor e Postgres): navegar, adicionar ao carrinho e concluir um pedido.
  - `002/AC-10.1: the collector accepts the six store events for the session user` (via `lever_collector_events_total{outcome="accepted"}` e, se disponível, os arquivos da bronze)
  - `002/AC-10.2: the order appears in store_orders as pending_etl`
  - `002/AC-10.3: checkout-layout and new-banner exposures reach the collector`
  - `002/AC-10.4: p95 of store pages with events on stays within 5 ms of events off` (NFR-004; mesma rota, N requisições, `LEVER_COLLECTOR_URL` vazio vs. preenchido)
- [ ] README da loja: variáveis novas, eventos e propriedades, onde ficam os pedidos.
- [ ] `pnpm lint && pnpm typecheck && pnpm test`; commitar.

## 4. Mapa de cobertura

| Requisito / critério | Onde                                                    |
| -------------------- | ------------------------------------------------------- |
| AC-10.1              | T1, T3, T4 (unidade); T6 (E2E)                          |
| AC-10.2              | T2, T3 (integração); T6 (E2E)                           |
| AC-10.3              | T1, T5; T6 (E2E)                                        |
| AC-10.4 / NFR-004    | T1 (`track` não lança, sem `await`); T6 (p95 com e sem) |
| AC-1.1, AC-1.2       | Já cobertos na `sdk-events`; aqui só o uso              |
| FR-001 (lado da loja)| T1, T4                                                  |
| FR-005 (origem)      | T2, T3 (a carga e o mascaramento são da `pipeline`)     |
| Seção 11 (SDK)       | T5                                                      |
| AC-3.4               | Fora: ETL na `pipeline`; aqui só o cru no Postgres      |

## 5. Execução

_(vazio; preenchido durante a execução)_

## 6. Perguntas para o autor

1. **D3:** aceita adicionar a UF ao formulário de contato? A alternativa seria um valor fixo fictício, que deixaria `state` sem sentido na silver.
2. **D6:** no modo `stub`, o checkout deve exigir Postgres, ou o stub pode pular a gravação (e então o AC-10.2 só seria testado no modo `sdk`)?
3. **D1:** `page_view` também na página de conta (`/account`), ou só nas páginas do funil?
4. O `checkout_error` deve contar também rejeições de passos intermediários do layout `multi-step`, ou só a tentativa final de concluir? Isso muda a métrica de proteção "taxa de erro de checkout" (Q9) entre as variantes.
