# Plano — Spec 003, etapa `store-003` (worktree de ordem 2)

> **Para agentes:** use a skill `superpowers:subagent-driven-development` (recomendada) ou `superpowers:executing-plans` para executar este plano tarefa a tarefa. Os passos usam caixas (`- [ ]`) para acompanhar o progresso.

| Campo       | Valor                                                                                                                                           |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Spec        | `specs/003-recomendacao/spec.md` (aprovada em 04/12/2026; Q10 decidida pelo autor em 05/12/2026)                                                |
| Etapa       | `store-003` (seção 12, ordem 2): vitrine, chamada ao serviço por variante, eventos `reco_*`, fallback, catálogo do Postgres                     |
| Status      | Rascunho, aguardando aprovação do autor (D1 a D9)                                                                                               |
| Escopo      | `apps/store` (código, testes, E2E) e **uma** mudança em `packages/schemas` (Q10, `purchase.productIds[]`); nada em `packages/db`, sem migration |
| Depende de  | `base-003` mesclada (tabelas, seed, contratos) e `recommendation` mesclada (`POST /v1/recommendations`)                                         |
| Desbloqueia | `quality-003` (E2E de ponta a ponta, AC-6.5) e a lacuna de compras da `features` (plan-features D6)                                             |

**Objetivo:** fazer a loja demo usar o Lever para recomendar, num único PR:

- ler o catálogo de `products` no Postgres (FR-001) e apagar `products.json` e `generate.ts`;
- pedir a variante do `reco-model` ao SDK, resolver a `modelVersion` associada e chamar `POST /v1/recommendations` (AC-6.2, Q4);
- exibir "Recomendados para você" na home e na página de produto, com `reco_impression` e `reco_click` pelo SDK (AC-6.3, FR-008);
- nunca atrasar a página: tempo limite, lista de popularidade em cache ou vitrine omitida, com motivo registrado (AC-6.6);
- acrescentar `productIds[]` ao evento `purchase` (Q10) e o desaninhamento em `stg_reco_events`.

Esta etapa cobre AC-6.2, AC-6.3, AC-6.6, FR-008, o lado loja de FR-001 e FR-007, e Q10. Nada aqui é reservado ao autor: a loja não ranqueia, não calcula popularidade e não decide o modelo além de ler a variante.

**Arquitetura:**

- **Catálogo.** `apps/store/src/catalog/catalog.ts` passa a ler `products` (projeto demo, `active = true`) via Drizzle de `@lever/db`, com cache em memória por processo (o catálogo só muda pelo seed). O schema local (`catalog/schema.ts`) vira um mapeamento de `productSchema` de `@lever/schemas` para o `Product` da loja; o `slug` é derivado (D1).
- **Variante → modelo.** `src/reco/model-version.ts` chama `getVariant('reco-model', user, 'v1')` pelo adaptador (a exposição sai como em 002/AC-1.2, pelo SDK) e resolve a variante na `version` do two-tower por `experiment_variant_models` ⨝ `model_versions` (Drizzle, somente leitura), com cache curto (D2, D3).
- **Cliente.** `src/reco/client.ts` faz `fetch` para `LEVER_RECOMMENDATION_URL` com a mesma API key do SDK, `AbortSignal.timeout(RECOMMENDATION_TIMEOUT_MS)`, valida a resposta com `recommendationResponseSchema` e nunca lança: devolve `{ kind: 'ok' | 'timeout' | 'error', ... }` (D4).
- **Vitrine.** `components/recommendations.tsx` é um Server Component dentro de `<Suspense>` com fallback vazio, para a página não esperar o serviço. As impressões saem no servidor ao renderizar (`trackEvent`, um por produto); o clique é um link com Server Action/rota que registra `reco_click` e redireciona (D5).
- **Adaptador.** `LeverAdapter` não muda; a resolução da variante usa `getVariant` existente. O `stub-adapter` responde `v1`/`v2` por override, como hoje.

## Restrições globais

- TypeScript estrito, sem `any`, exports nomeados (exceto páginas do Next.js).
- **Mudança compartilhada sinalizada:** esta worktree está autorizada a alterar `packages/schemas` **só** para Q10 (`purchase` com `productIds[]`, D6). Qualquer outra mudança em `packages/schemas` ou `packages/db` para e vira pergunta no resumo. Sem migration.
- `trackEventSchema`, os eventos `reco_*` e o SDK ficam como estão; a mudança da Q10 é um acréscimo compatível (eventos sem lista continuam válidos).
- **Nada reservado ao autor.** A loja não reordena nem filtra os itens recebidos (exceto produto inexistente/inativo no catálogo, que é omitido e logado) e não escolhe modelo por conta própria.
- Server Components por padrão; `"use client"` só se o clique precisar (D5). Logs com `pino`, sem dados pessoais (sem `userId` nos logs da vitrine).
- Testes citam o ID com prefixo: `it('003/AC-6.3: ...')`. Integração com Postgres real via Testcontainers; E2E com Playwright no banco dedicado de `e2e/global-setup.ts`.
- Código e commits em inglês; plano em português.

## Foco da revisão

1. **A vitrine nunca atrasa nem quebra a página.** Serviço lento, fora do ar, 404 de `modelVersion` ou resposta inválida: a página renderiza (AC-6.6), e o motivo vai para log e métrica.
2. **Uma impressão por produto exibido, com os cinco campos.** Nada de impressão para itens omitidos ou para renderizações abortadas.
3. **A loja decide o modelo só pela variante.** Sem associação → sem `modelVersion` (o serviço usa o `production`), nunca uma escolha da loja.
4. **Q10 é compatível.** `eventPropertiesSchema` aceita a lista sem abrir arrays arbitrários; collector, pipeline e testes da 002 seguem verdes.

---

## 1. Decisões que preciso que você aprove

- **D1 — `slug` sem coluna em `products`.** A tabela da `base-003` não tem `slug`, e a rota é `/products/[slug]`. **Recomendação:** derivar `slug = slugify(name) + '-' + sufixo numérico do productId` (ex.: `luminaria-aurora-0007`), único por construção, com o `slugify` atual movido para `catalog/slug.ts`. As URLs dos 24 produtos atuais mudam; os E2E passam a usar `findProductById`. Alternativas: rota `/products/[productId]` (perde URL amigável) ou coluna `slug` (mexe em `packages/db`, fora do escopo).
- **D2 — Como a loja resolve variante → `modelVersion` (Q4).** **Recomendação:** ler `experiment_variant_models` do `reco-model` no ambiente da loja via Drizzle e enviar a `version` do two-tower (o rótulo que nomeia o par, plan-recommendation D7). Cache de 30 s por processo; a associação é congelada em `running` (AC-6.1). Alternativa: o serviço resolver a variante (contradiz Q4).
- **D3 — Variante sem associação ou experimento fora de `running`.** **Recomendação:** chamar o serviço sem `modelVersion` (o serviço usa o `production`) e registrar `modelVersion` da resposta nos eventos; o SDK já devolve o fallback `v1` sem exposição quando não há experimento.
- **D4 — Tempo limite e cache de popularidade (AC-6.6).** **Recomendação:** `RECOMMENDATION_TIMEOUT_MS` (padrão 150, `.env.example` da base) com `AbortSignal.timeout`; a última resposta com `fallback: 'cold_start'` fica em cache por slot (TTL 5 min) e é exibida no tempo limite com `modelVersion` original; sem cache, a vitrine é omitida. Motivos: `timeout`, `error`, `invalid_response`, `not_found`. Impressões da lista em cache usam o `recommendationId` dela.
- **D5 — Onde sai cada evento.** **Recomendação:** `reco_impression` no servidor, ao renderizar a vitrine (a página é dinâmica, sem cache de rota), um evento por item exibido; `reco_click` via rota `GET /r/[recommendationId]?p=...&pos=...` que valida com `recoEventPropertiesSchema`, rastreia e redireciona ao produto (sem JS de cliente). Alternativa: impressão no cliente com `IntersectionObserver` (mais fiel, exige endpoint e `"use client"`).
- **D6 — Q10: `productIds[]` no `purchase` (mudança em `packages/schemas`).** `eventPropertiesSchema` só aceita primitivos. **Recomendação:** permitir como valor também `z.array(z.string().max(64)).max(MAX_EVENT_PROPERTY_ARRAY = 100)`, só de strings, e exportar `purchasePropertiesSchema = { orderId, revenueCents, itemCount, layout, productIds }` em `events.ts`. `place-order.ts` envia os `productId` distintos do pedido. O SDK, o collector e a silver (JSON) aceitam sem mudança de código; um teste do collector confirma.
- **D7 — `stg_reco_events` (Q10).** **Recomendação:** para `purchase`, `cross join unnest(cast(json_extract(properties, '$.productIds') as array(varchar)))` gerando uma linha por produto em `product_id`; os demais eventos seguem como estão (`union all`). Teste dbt: `purchase` com dois produtos → duas linhas; `purchase` antigo sem lista → nenhuma linha de produto. Está em `data/dbt`, escopo da `features`; peço autorização para tocar só esse arquivo e o teste (ou repassar à `features`).
- **D8 — Catálogo no modo `stub` (pendência da store-002 D6).** Ler o catálogo do Postgres faz a loja exigir banco também no `stub`. **Recomendação:** exigir `DATABASE_URL` sempre; o `global-setup` do E2E passa a rodar `seed` no banco dedicado além das migrations. Só afeta este trabalho se a 002 tiver decidido que o stub roda sem Postgres.
- **D9 — Métricas da loja (seção 11).** **Recomendação:** em `server/metrics.ts`, `store_recommendation_requests_total{slot,outcome}`, `store_recommendation_duration_seconds{slot}` e `store_showcase_omitted_total{slot,reason}`; span OpenTelemetry na chamada `fetch` (propagação já existe em `instrumentation.ts`).

## 2. Arquivos

| Arquivo                                                                | Responsabilidade                                                                                |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `packages/schemas/src/events.ts`, `events.test.ts` (**compartilhado**) | Arrays de strings em propriedades e `purchasePropertiesSchema` (D6, Q10)                        |
| `apps/store/src/catalog/{catalog,schema,slug}.ts`                      | Catálogo do Postgres, mapeamento e `slug` derivado (D1); remove `products.json` e `generate.ts` |
| `apps/store/src/reco/{model-version,client,showcase}.ts` (novos)       | Variante → `modelVersion` (D2, D3), cliente com tempo limite e cache (D4), orquestração         |
| `apps/store/src/components/recommendations.tsx` (novo)                 | Vitrine "Recomendados para você" em `<Suspense>`                                                |
| `apps/store/src/app/page.tsx`, `app/products/[slug]/page.tsx`          | Vitrine nos slots `home` e `product_page` (com `contextProductId`)                              |
| `apps/store/src/app/r/[recommendationId]/route.ts` (novo)              | `reco_click` e redirecionamento (D5)                                                            |
| `apps/store/src/server/{env,metrics,place-order}.ts`                   | `LEVER_RECOMMENDATION_URL`, `RECOMMENDATION_TIMEOUT_MS`; métricas (D9); `productIds` (D6)       |
| `data/dbt/models/staging/stg_reco_events.sql` + teste                  | Desaninhar `productIds` (D7, se autorizado)                                                     |
| `apps/store/e2e/{global-setup,recommendations.spec,helpers}.ts`        | Seed no banco dedicado (D8), E2E da vitrine com serviço falso                                   |

## 3. Tarefas

Cada tarefa vira um commit em Conventional Commits.

### T1 — `feat(schemas): add productIds to the purchase event properties`

- [ ] `eventPropertiesSchema` aceita arrays de strings limitados; `purchasePropertiesSchema` (D6).
- [ ] Testes:
  - `003/Q10: purchase properties accept productIds as a list of product ids`
  - `003/Q10: arrays of numbers or nested objects are still rejected`
  - `003/Q10: a purchase without productIds stays valid`
- [ ] `npx vitest run` em `packages/schemas`, `services/collector` e `packages/sdk`; commitar.

### T2 — `feat(store): read the catalog from the products table`

- [ ] `catalog.ts` via Drizzle com cache; `slug` derivado (D1); remover JSON e gerador; páginas e carrinho seguem iguais.
- [ ] Testes (Testcontainers + seed):
  - `003/FR-001: the store lists the seeded products of the demo project`
  - `003/FR-001: inactive products are not listed`
  - `slugs are unique and resolve back to the product`
- [ ] Rodar e commitar.

### T3 — `feat(store): resolve the reco-model variant to a model version`

- [ ] `model-version.ts` com `getVariant` e leitura da associação (D2, D3).
- [ ] Testes:
  - `003/AC-6.2: the store sends the modelVersion associated with the user's variant`
  - `003/AC-6.2: the variant is read through the SDK and an exposure is recorded`
  - `003/AC-6.2: without an association the request has no modelVersion`
- [ ] Rodar e commitar.

### T4 — `feat(store): call the recommendation service with timeout and fallback`

- [ ] `client.ts` e `showcase.ts` (D4), métricas e span (D9).
- [ ] Testes (servidor HTTP falso):
  - `003/AC-6.6: a slow service yields the cached popularity list or no showcase, with the reason logged`
  - `003/AC-6.6: 5xx, 404 and an invalid body never throw`
  - `003/AC-6.2: the request carries the API key, slot, limit and contextProductId`
- [ ] Rodar e commitar.

### T5 — `feat(store): show the recommendations showcase and track reco events`

- [ ] `recommendations.tsx` na home e no produto; rota de clique (D5).
- [ ] Testes:
  - `003/AC-6.3: each displayed product sends one reco_impression with the five fields`
  - `003/AC-6.3: a click sends reco_click and redirects to the product`
  - `003/AC-6.3: products missing from the catalog are skipped and not tracked`
- [ ] Rodar e commitar.

### T6 — `feat(store): send productIds with the purchase event`

- [ ] `place-order.ts` com `productIds` distintos; D7 em `stg_reco_events` se autorizado.
- [ ] Testes:
  - `003/Q10: purchase carries the distinct product ids of the order`
  - `003/Q10: stg_reco_events has one row per purchased product` (dbt)
- [ ] Rodar e commitar.

### T7 — `test(store): cover the showcase end to end`

- [ ] `global-setup.ts` roda migrations e seed no banco dedicado (D8); serviço de recomendação falso no Playwright.
- [ ] E2E:
  - `003/AC-6.3: home and product page show "Recomendados para você"`
  - `003/AC-6.6: the page renders without the showcase when the service is down`
- [ ] `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:e2e` (loja) e `pnpm format:check`; commitar.

## 4. Cobertura da spec nesta etapa

| Requisito / critério                    | Onde                                                    |
| --------------------------------------- | ------------------------------------------------------- |
| 003/AC-6.2, FR-007 (lado loja)          | T3, T4                                                  |
| 003/AC-6.3, FR-008                      | T5, T7                                                  |
| 003/AC-6.6                              | T4, T7                                                  |
| FR-001 (loja lê do Postgres)            | T2                                                      |
| Q10 (`purchase.productIds[]`)           | T1, T6                                                  |
| Seção 11 (métricas e traces da loja)    | T4                                                      |
| AC-6.5                                  | Fora: `quality-003` (esta etapa entrega a peça da loja) |
| US-1 a US-5, AC-6.1, AC-6.4, US-7, NFRs | Fora: `base-003` e worktrees de ordem 1 e 3             |

## 5. Execução

| Tarefa | Commit  | Resultado                                                         |
| ------ | ------- | ----------------------------------------------------------------- |
| T1     | 4b7ea6a | `purchasePropertiesSchema` e listas de strings em propriedades    |
| T2     | b1a109a | Catálogo do Postgres, `slug` derivado; seed no E2E stub (D8)      |
| T3     | 49d34b4 | Variante → `modelVersion` com cache                               |
| T4     | 0053fb5 | Cliente com tempo limite, cache de popularidade, métricas e span  |
| T5     | 0af227b | Vitrine, `reco_impression` e rota de clique                       |
| T6     | a726d51 | `productIds` no `purchase`; `stg_reco_events` e seeds golden      |
| T7     | 15ccbc5 | E2E da vitrine com serviço falso                                  |
| extra  | 0513a83 | Validação da silver (Spark) e contratos aceitam listas de strings |

### Interpretações

- `STORE_PROJECT_SLUG` (padrão `demo-store`) escolhe o projeto do catálogo e da associação.
- "Fora de `running`" (D3) usa `experiments.status` (geral); a associação não tem status por ambiente.
- A home mostra os 24 primeiros produtos (também por categoria).
- Motivos extras de omissão: `disabled` (sem `LEVER_RECOMMENDATION_URL`) e `empty` (nenhum produto do catálogo).
- A lista de popularidade em cache substitui qualquer falha, não só o tempo limite; o motivo é sempre logado.
- Cards da vitrine são `<a>` simples: o prefetch do `Link` contaria cliques falsos.
- Nova dependência `@opentelemetry/api` na loja.
- Arquivos fora do escopo tocados: `data/spark/lever_spark/validation.py`, `data/contracts/event-cases.json`, `services/pipeline/scripts/gen-event-cases.ts` (sem eles a silver descartaria compras com `productIds`) e `services/traffic/test/store-driver.test.ts` (seed).
- Pendência: `apps/store/src/catalog/products.json` ficou só porque `packages/db/test/catalog-seed.test.ts` o lê; removê-lo é tarefa de `packages/db`.

## 6. Perguntas para o autor

1. **D1:** aceita `slug` derivado de nome + número do `productId`, mudando as URLs atuais?
2. **D5:** impressão no servidor ao renderizar basta, ou quer impressão por visibilidade no cliente?
3. **D6:** arrays só de strings (até 100) em `eventPropertiesSchema` é o formato certo para a Q10?
4. **D7:** esta worktree pode tocar `stg_reco_events.sql`, ou a mudança vai para a `features`?
5. **D8:** confirma que a loja exige Postgres também no modo `stub` (pendência D6 da store-002)?
