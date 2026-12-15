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
| `--phase`    | `history` ou `experiment`; obrigatório no cenário `reco-model`            |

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

## Cenário `reco-model` (spec 003)

Usuários sintéticos com preferência latente que um modelo consegue aprender (US-7, FR-010; plano
em `specs/003-recomendacao/plan-traffic.md`). O comportamento depende só da lista que o
`services/recommendation` devolveu, nunca da variante (AC-7.3): o simulador nem recebe a variante.

- **Preferência latente** (`src/preference.ts`): por usuário, pesos de categoria ~
  Dirichlet(`categoryAlpha`) e uma faixa de preço centrada num ponto log-uniforme da faixa do
  catálogo, com largura `priceSigma`. A afinidade, em [0, 1], é
  `(wCategory · peso[categoria] + wPrice · exp(-ln(preço/centro)² / (2·priceSigma²))) / (wCategory + wPrice)`.
- **Viés de posição**: `1 / (1 + p)^eta`, com `p` a partir de 0 (`eta = 0` desliga). Toda posição
  exibida gera `reco_impression`; o clique tem probabilidade `baseCtr · afinidade · viés` e a
  compra após o clique, `basePurchase · afinidade`.
- **Catálogo**: lido da tabela `products` do projeto dono de `LEVER_API_KEY`, via `DATABASE_URL`,
  uma vez por execução e ordenado por `productId`.
- **Duas execuções** (o SDK não aceita timestamp retroativo, D4):

```bash
pnpm traffic:run -- --scenario scenarios/reco-model.json --phase history --report /tmp/h.json
# treino do ml sobre o histórico, registro dos modelos e variantModels no cenário
pnpm traffic:run -- --scenario scenarios/reco-model.json --phase experiment --report /tmp/e.json
```

`history` gera, sem chamar o serviço nem expor o experimento, `historySessions` sessões de
navegação por usuário (`page_view`, `product_view` e, guiada pela afinidade, `add_to_cart`,
`checkout_start` e `purchase`). `experiment` chama `getVariant('reco-model')`, pede
`POST /v1/recommendations` para cada `slot` com probabilidade `sessionRate` (com a `modelVersion`
de `variantModels[variante]`, quando houver; senão o serviço usa a de `production`) e simula a
reação à lista. Respostas de fallback são tratadas como qualquer lista e contadas em
`reco.responsesByFallback`; uma falha HTTP ou resposta inválida do serviço encerra a execução.
O relatório traz `reco.cutoff`: o fim do histórico no relatório de `history` e o início do
experimento no de `experiment`. Também traz o CTR esperado e a afinidade média por posição (a
verdade simulada, não uma estimativa).

No modo `store` (plan-quality D3, só a fase `experiment`; o histórico continua no modo `sdk`), o
gerador visita a home e páginas de produto da loja, lê a vitrine renderizada
(`data-testid="reco-card"`), decide os cliques com o mesmo modelo de preferência e segue o link de
clique da loja (`/r/...`), que registra o `reco_click`; compras passam pelo carrinho e checkout da
loja. Quem avalia o experimento, chama o serviço e emite os eventos é a loja. A `modelVersion`
impressa no link só serve ao relatório (`users.byVariant`, via `variantModels`), nunca a uma
decisão (AC-7.3). Como a página não mostra o fallback, `reco.responsesByFallback` traz `unknown`
(vitrines exibidas) e `omitted` (páginas sem vitrine).

| Campo de `recommendation` | Significado                                                   |
| ------------------------- | ------------------------------------------------------------- |
| `preference`              | `categoryAlpha`, `priceSigma`, `wCategory`, `wPrice`          |
| `positionBias.eta`        | Expoente do viés de posição                                   |
| `rates`                   | `sessionRate`, `baseCtr`, `basePurchase`                      |
| `slots`, `limit`          | Vitrines pedidas (`home`, `product_page`) e itens por lista   |
| `historySessions`         | Sessões de navegação por usuário na fase `history`            |
| `variantModels`           | Opcional: `modelVersion` pedida por variante (`v1`, `v2`), D6 |

O cenário não aceita `effects`. Variáveis: `DATABASE_URL` (obrigatória só aqui) e
`LEVER_RECOMMENDATION_URL` (padrão `http://localhost:4300`). Em `/metrics`,
`lever_traffic_reco_responses_total{fallback}`.

## A/A de recomendação (spec 003, 8.5)

`scenarios/reco-aa.json` associa as duas variantes à mesma versão de modelo (`test-v1`, a versão de
teste registrada por `infra/lakehouse/reco-register-test-models.ts`). No CI,
`test/reco-aa.test.ts` roda a fase `experiment` com um serviço falso que devolve a mesma lista às
duas variantes e confere só contagens: trocar as variantes não muda nada que o usuário vê ou faz, e
as taxas de clique por variante ficam numa faixa fixa para a semente. A análise estatística da
mesma execução (`ratioDeltaTest` de `@lever/stats`, sem diferença significativa) fica em
`test/author/reco-aa.author.test.ts` e roda com `npx vitest run --config vitest.author.config.ts`
quando o autor escrever a estatística.

```bash
pnpm traffic:run -- --scenario scenarios/reco-aa.json --phase experiment --report /tmp/reco-aa.json
```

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
