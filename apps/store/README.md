# apps/store

Loja de demonstração do Lever (Next.js, App Router): vitrine, produto, carrinho e checkout fictício, com a flag `new-banner` e o experimento `checkout-layout`. Spec: [001](../../specs/001-plataforma-base/spec.md). Plano: [`plan-store.md`](../../specs/001-plataforma-base/plan-store.md).

## Como rodar

```bash
pnpm build
pnpm --filter @lever/store dev          # http://localhost:3002
```

Variáveis (no `.env` da raiz, com valores fictícios no `.env.example`):

- `STORE_SESSION_SECRET`: assina o cookie da conta fictícia (obrigatória, 16 caracteres ou mais).
- `LEVER_ADAPTER`: `sdk` (padrão) usa o `@lever/sdk` contra o serviço de decisão; `stub` roda a loja sozinha, servindo os valores padrão. O `.env.example` vem com `stub`, para a loja subir sem key.
- `LEVER_DECISION_URL` e `LEVER_API_KEY`: para o SDK (a key é obrigatória com `sdk`). A key é de `development`, porque o `checkout-layout` só roda lá no seed. Ela é criada no console ou com `pnpm --filter @lever/decision api-key:create -- --env development --name store`.
- `LEVER_COLLECTOR_URL` (opcional): coletor que recebe os eventos de negócio e as exposições (spec 002). Sem ela, o SDK roda sem a opção `events` e a loja se comporta como na fase 1.
- `NEXT_MANUAL_SIG_HANDLE=1`: obrigatória para o `SIGTERM` esvaziar a fila de eventos (veja "Encerramento"). O script `start` já a define; quem sobe a loja por outro caminho (`pnpm dev`, contêiner, infra) deve defini-la. Só `1` e `true` valem.
- `DATABASE_URL`: Postgres com o catálogo (`products`, spec 003) e os pedidos concluídos (`store_orders`). Obrigatória também com o stub (store-003 D8): rode `pnpm db:migrate` e `pnpm db:seed` antes.
- `STORE_PROJECT_SLUG`: projeto cujo catálogo a loja exibe (padrão `demo-store`, o do seed).
- `LEVER_STUB_OVERRIDES`: valores que o stub serve para todos, como `{"flags":{"new-banner":true}}`.

## Como funciona

- **Identidade:** o `src/proxy.ts` cria o cookie `lever_uid` na primeira visita e o repassa à própria requisição. `country` vem do `Accept-Language` e `device` do `User-Agent`. Com uma conta fictícia (`/account`), o id da conta substitui o id anônimo; ao sair, o id anônimo volta.
- **Lever:** as páginas usam `getLever()` (`src/lever/`), que devolve o adaptador envolvido por `withSafety`. Erros viram o valor padrão ou o controle, são contados e registrados sem dados do usuário.
- **SDK:** um cliente por processo (`src/lever/sdk-adapter.ts`). As primeiras requisições esperam a configuração por até 2 s; qualquer resultado de `ready()` diferente de `ready` é registrado e a loja serve os padrões enquanto o SDK reconecta. Enquanto a avaliação do autor (`@lever/evaluation`) lançar `not implemented`, o SDK serve o padrão da flag e o controle do experimento.
- **Stub:** sem rede e sem hash. Serve o padrão da flag e o controle do experimento, salvo sobrescritas da variável `LEVER_STUB_OVERRIDES` ou do Painel do Lever (cookie deste navegador).
- **Sem piscar:** toda página é dinâmica e avaliada no servidor. Só a versão certa do banner e do checkout chega ao HTML.
- **Painel do Lever** (rodapé): id em uso, `country`, `device`, valor de `new-banner`, persona de demonstração e sobrescritas do stub. A variante do checkout aparece só na página de checkout, para não gerar exposição de quem não chegou lá.
- **Catálogo:** lido da tabela `products` do projeto demo (~2.000 produtos fictícios do seed, spec 003, FR-001), com cache por processo; a home mostra os 24 primeiros. O `slug` da URL é derivado do nome e do número do `productId` (ex.: `cesto-cerrado-0001`). `src/catalog/products.json` ficou só como fixture de leitura do teste do seed em `packages/db`.
- **Observabilidade:** `/metrics` com `lever_sdk_evaluations_total`, `lever_sdk_evaluation_errors_total`, `lever_sdk_config_age_seconds` e `lever_sdk_config_version`, além das métricas do Node e das de eventos e pedidos (veja abaixo). Traces por OTLP quando `OTEL_EXPORTER_OTLP_ENDPOINT` estiver definido.

## Eventos, pedidos e métricas (spec 002)

Todos os eventos saem do servidor, por `trackEvent` (`src/lever/events.ts`): usa o mesmo id de usuário da avaliação (anônimo ou da conta), nunca é aguardado e nunca lança. Nenhum evento, log ou métrica leva nome, endereço ou cidade; esses dados só vão para `store_orders`.

| Evento           | Quando                                                                              | Propriedades                                     |
| ---------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------ |
| `page_view`      | Vitrine, produto, carrinho, checkout e confirmação (`<TrackPageView>`)              | `path` (rota, sem query string)                  |
| `product_view`   | Página do produto                                                                   | `productId`                                      |
| `add_to_cart`    | Ação do carrinho, quando o item entra                                               | `productId`, `quantity`                          |
| `checkout_start` | Primeira renderização do checkout (sem rascunho salvo, sem `step` e `error`)        | `layout`                                         |
| `checkout_error` | Formulário recusado (`invalid_form`) ou falha ao gravar o pedido (`persist_failed`) | `layout`, `reason`                               |
| `purchase`       | Depois do `INSERT` em `store_orders`                                                | `orderId`, `revenueCents`, `itemCount`, `layout` |

- **Pedidos:** a ação do checkout grava a linha completa em `store_orders` (status `pending_etl`, lida pelo ETL do `services/pipeline`) antes de enfileirar o `purchase` e de mexer nos cookies. Se o `INSERT` falhar, o carrinho fica intacto, o usuário vê o erro e não existe `purchase`. O formulário pede a UF porque o ETL a exige.
- **Exposições:** com `LEVER_COLLECTOR_URL`, o SDK enfileira sozinho a primeira exposição de cada usuário e variante do `checkout-layout`; o SDK não emite exposição para flags.
- **Lacuna conhecida (AC-10.3, `new-banner`):** a spec pede exposições do `checkout-layout` e da flag `new-banner`, mas o SDK só emite exposição em `getVariant`, nunca em `getFlag`. Logo, as exposições de `new-banner` não chegam ao coletor. A loja não altera o SDK; a decisão é do autor (emendar o AC-10.3 para exposições de experimentos, ou abrir uma tarefa de exposição de flags no SDK). O E2E marca o caso com `test.fixme` em `e2e/sdk/events.spec.ts`; só o `checkout-layout` é verificado.
- **`checkout_start` conta em dobro:** uma recarga antes do primeiro salvamento, ou a volta do carrinho, conta de novo. Aceito: nenhuma métrica do seed usa `checkout_start` e as de conversão são por usuário. Para contagem de funil exata, seria preciso deduplicar (por exemplo com um cookie de vida curta).
- **Métricas:** `lever_store_sdk_events_total{outcome="enqueued|sent|retried|dropped|rejected"}`, `lever_store_sdk_event_queue_size` (zero sem coletor) e `lever_store_orders_total{outcome="persisted|failed"}`.
- **Encerramento:** no `SIGTERM`, a loja chama `client.close()` e esvazia a fila de eventos (prazo `closeTimeoutMs` do SDK). O `next start` tem um handler próprio que sai antes do envio terminar; por isso o script `start` define `NEXT_MANUAL_SIG_HANDLE=1`, e o handler da loja sai depois do envio. Quem sobe a loja por outro caminho precisa definir a mesma variável: sem ela, e com `LEVER_COLLECTOR_URL` definida no modo `sdk`, a loja registra no início um aviso (`events still queued at shutdown may be lost`). A sintaxe `NEXT_MANUAL_SIG_HANDLE=1 node ...` do script `start` é de shell POSIX; no Windows, defina a variável antes ou use WSL.

## Testes

```bash
pnpm --filter @lever/store test         # Vitest
pnpm --filter @lever/store build
pnpm --filter @lever/store test:e2e     # stub e, em seguida, SDK real (precisa do Postgres)
pnpm --filter @lever/store test:e2e:sdk # só os fluxos com o SDK real
```

- **Com o stub** (`e2e/*.spec.ts`): loja na porta 3102, sem serviço de decisão nem banco.
- **Com o SDK** (`e2e/sdk/*.spec.ts`, `playwright.sdk.config.ts`): o `e2e/prepare.ts` recria o banco `lever_store_e2e` (migrations, seed e uma key fictícia de `development`); o serviço de decisão sobe na 4102 e a loja na 3102, em modo `sdk`.
- O `e2e/sdk/events.spec.ts` também sobe o coletor real (porta 4103) atrás de um proxy que grava os eventos (`e2e/sdk/collector-tap.ts`, porta 4104), e uma segunda loja sem `LEVER_COLLECTOR_URL` (porta 3103) como referência de latência. O endpoint do lake do coletor aponta para uma porta sem serviço: os eventos do E2E não chegam à bronze do lakehouse local, onde se misturariam com os de desenvolvimento (os ids do seed são fixos). Por isso o teste lê os eventos no proxy e as contagens em `lever_collector_events_total`, não os arquivos da bronze.
- Os fluxos que dependem da avaliação do autor (banner por flag, variantes estáveis, experimento pausado, segmento e a exposição do `checkout-layout` no coletor) ficam pulados até `LEVER_E2E_AUTHOR_READY=1`.
