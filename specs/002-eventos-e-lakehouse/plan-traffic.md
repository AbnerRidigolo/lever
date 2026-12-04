# Plano — Spec 002, etapa `traffic` (worktree de ordem 2)

> **Para agentes:** use a skill `superpowers:subagent-driven-development` (recomendada) ou `superpowers:executing-plans` para executar este plano tarefa a tarefa. Os passos usam caixas (`- [ ]`) para acompanhar o progresso.

| Campo       | Valor                                                                                                         |
| ----------- | ------------------------------------------------------------------------------------------------------------- |
| Spec        | `specs/002-eventos-e-lakehouse/spec.md` (aprovada em 27/11/2026)                                              |
| Etapa       | `traffic` (seção 12, ordem 2): gerador de tráfego sintético                                                   |
| Status      | Rascunho, aguardando aprovação do autor (D1 a D8)                                                             |
| Escopo      | `services/traffic` (novo), uma linha `traffic:run` no `package.json` da raiz e as variáveis em `.env.example` |
| Depende de  | `base-002`, `sdk-events` e `collector` mesclados; `store-002` para o modo `store` (D1)                        |
| Desbloqueia | `quality-002`: E2E de ponta a ponta (AC-9.5) e a medição cronometrada do NFR-003                              |

**Objetivo:** um comando `pnpm traffic:run` que cria usuários sintéticos com atributos e comportamento configuráveis e com um efeito conhecido injetado por variante, e envia exposições e eventos de negócio pelo `@lever/sdk` de verdade até o `services/collector` (AC-9.1, FR-011).

Esta etapa cobre o AC-9.1 e o FR-011, e entrega a ferramenta que a `quality-002` usa no AC-9.5 e no NFR-003. As simulações dos AC-9.2 a AC-9.4 **não** passam pelo gerador: rodam em memória no `packages/stats` (nota da US-9).

**Arquitetura:**

- **Cenário.** Um arquivo JSON (`scenarios/*.json`) validado por Zod descreve usuários, taxas de base, distribuição de receita, correlação com o histórico e efeitos por variante. O gerador é determinístico com semente fixa.
- **Modelo de usuário.** `simulateUser(scenario, rng, variantKey)` devolve uma sequência de passos do funil (`page_view`, `product_view`, `add_to_cart`, `checkout_start`, `checkout_error`, `purchase`) com as mesmas propriedades da loja (`store-002`, D1). É função pura, sem rede, e testável estatisticamente.
- **Atribuição.** O gerador **não** sorteia variantes: chama `client.getVariant('checkout-layout', user)` no SDK, que usa a atribuição do autor e enfileira a exposição sozinho. O efeito injetado só depende da variante devolvida.
- **Envio.** Um `LeverClient` por execução, com `events: { url: LEVER_COLLECTOR_URL }`; `track` para cada passo; `flush()` e `close()` no fim. Concorrência e taxa limitadas por configuração.
- **Relatório.** Ao terminar, escreve em stdout (e opcionalmente em arquivo) um JSON com a "verdade" injetada: usuários por variante, conversão e receita esperadas, e as métricas do SDK (`getMetrics().events`). A `quality-002` compara esse relatório com o console.

**Stack:** TypeScript 6.0.3, Zod (via `@lever/schemas`), `@lever/sdk`, pino, Vitest, Testcontainers. Nenhuma dependência nova além de um PRNG com semente, escrito à mão (D4).

**Spec:** seções 4 (US-9, US-10), 5 (FR-011), 6 (NFR-003), 8.1, 8.6, 10 (contratos de evento e opções do SDK), 12 (linha `traffic`).

## Restrições globais

- **Só dados sintéticos.** Ids de usuário gerados (`syn_<semente>_<n>`), nenhum nome, endereço ou dado real em eventos, logs ou relatório.
- **Pelo SDK de verdade (AC-9.1).** Nada de `POST /v1/events` direto, nada de escrever na bronze. O gerador é um cliente do SDK como a loja.
- **Nada reservado ao autor.** O gerador não implementa atribuição (usa `getVariant`) nem estatística: o relatório traz só os parâmetros injetados e contagens, nunca IC, p-valor ou teste.
- `packages/schemas` e `packages/db` **não mudam**. Sem migration. Se faltar algo, pare e descreva (D7).
- Zod em toda fronteira: variáveis de ambiente, arquivo de cenário, argumentos da CLI.
- Logs com pino, sem `userId`. Exports nomeados, TypeScript estrito, sem `any`.
- O serviço é um comando em lote, mas expõe `/metrics` enquanto roda (AGENTS.md, como o `analysis` na Q4) e é instrumentado com OpenTelemetry via `@lever/service-kit`.
- Testes citam o ID com prefixo: `it('002/AC-9.1: ...')`. Integração com Postgres real via Testcontainers, nunca mock do banco.
- Código e commits em inglês; plano e README em português.

## Foco da revisão

1. **Efeito verdadeiro conhecido.** O efeito na conversão e na receita é exatamente o do cenário; o teste estatístico do modelo de usuário confirma com semente fixa e tolerância folgada.
2. **Atribuição não é do gerador.** Nenhum hash ou bucketing em `services/traffic`; a variante sempre vem de `getVariant`.
3. **Histórico e CUPED (D3).** O SDK carimba `timestamp` com o relógio atual e o coletor rejeita eventos com mais de 7 dias, mas a janela do CUPED é de 14 dias. Como gerar o período anterior é a principal decisão desta etapa.
4. **Volume (NFR-003).** 1 milhão de eventos sem estourar a fila do SDK (`maxQueueSize`) nem receber 429 em cascata do coletor.

---

## 1. Decisões que preciso que você aprove

- **D1 — Gerador fala com o SDK direto ou dirige a loja por HTTP?** O AC-9.1 diz "pelo SDK de verdade, passando pelo coletor"; o AC-9.5 diz "roda o experimento `checkout-layout` na loja".
  - (a) **Modo `sdk`:** o gerador é ele próprio um cliente do SDK e emite os eventos com as mesmas propriedades da loja. Rápido (atende o NFR-003), sem navegador, mas não grava `store_orders`.
  - (b) **Modo `store`:** o gerador faz requisições HTTP à loja (`/`, produto, carrinho, checkout com formulário fictício), e a loja emite os eventos e grava os pedidos. Prova a loja de ponta a ponta, mas é lento (Server Actions, cookies) e o efeito só pode ser injetado decidindo no gerador se o usuário conclui ou não a compra.
  - **Recomendação:** os dois, com (a) como padrão. O modo `sdk` cobre AC-9.1 e NFR-003; o modo `store` serve ao AC-9.5 com poucos milhares de usuários. Se o autor preferir um só, fica o (a) e o AC-9.5 passa a dizer "com os eventos da loja" em vez de "na loja".
- **D2 — Onde fica o código.** O AGENTS.md não tem pasta para o gerador. **Recomendação:** `services/traffic` (pacote `@lever/traffic`), um comando como o `analysis`, com `pnpm traffic:run` na raiz. Alternativa: `infra/traffic`, que hoje só tem configuração, não código TypeScript testado.
- **D3 — Período anterior para o CUPED.** "Correlação com o histórico" (AC-9.1) exige eventos 14 dias antes da primeira exposição, mas o SDK não aceita timestamp e o coletor rejeita eventos com mais de 7 dias (`MAX_EVENT_AGE_MS`).
  - (a) Fase de histórico em tempo real: rodar o gerador em duas execuções separadas por dias. Inviável no CI.
  - (b) Injetar um relógio no SDK (`ClientDeps.now`), que hoje não é exportado. Muda `packages/sdk` e, mesmo assim, o coletor rejeita o que tiver mais de 7 dias.
  - (c) Para o E2E, encurtar a janela e o deslocamento: gerar o histórico agora, abrir o experimento logo depois e rodar o pipeline com `data_through` posterior, com a janela do CUPED configurada para caber (a Q10 já diz "configurável numa spec futura").
  - **Recomendação:** nesta etapa, o gerador produz a covariável correlacionada como eventos de histórico emitidos **antes** das exposições na mesma execução (modelo de (c)), e a correlação é validada no modelo puro (T2). A validação estatística do CUPED fica nas simulações em memória do `packages/stats` (AC-8.3, seção 8.6). Peço ao autor confirmar que o AC-9.5 não precisa de CUPED de ponta a ponta.
- **D4 — Aleatoriedade.** **Recomendação:** PRNG com semente (`mulberry32` ou `xoshiro128**`, dez linhas) e geradores de Bernoulli e log-normal (Box-Muller). São amostragem, não estatística de experimento, então não são reservados ao autor. Peço confirmação explícita, porque o AGENTS.md reserva "toda a estatística de experimentos".
- **D5 — Formato do cenário.** JSON validado por `trafficScenarioSchema` (local em `services/traffic`, não em `packages/schemas`, porque só o gerador o usa):
  `{ seed, users, experimentKey, environment, baseline: { productViewRate, addToCartRate, checkoutStartRate, checkoutErrorRate, conversionRate }, revenue: { distribution: 'lognormal', meanCents, sigma }, history: { correlation, enabled }, effects: { [variantKey]: { conversionLift: { kind: 'absolute' | 'relative', value }, revenueLift? } }, rate: { usersPerSecond, concurrency } }`. Cenários prontos: `aa.json` (sem efeito), `checkout-layout-ab.json` (+1 p.p. na conversão do `multi-step`), `volume-1m.json` (NFR-003).
- **D6 — Volume e contrapressão.** **Recomendação:** `maxBatchSize: 500`, `maxQueueSize` alto e o gerador espera a fila esvaziar (`flush()`) a cada N usuários; se `getMetrics().events.dropped` crescer, a execução falha com código diferente de zero. Nunca perder eventos em silêncio, porque isso viraria SRM falso.
- **D7 — Chave de API e ambiente.** O gerador usa a chave `development` do seed (`checkout-layout` está `running` só em `development`). Nada muda no `packages/db`. Se o autor quiser os resultados em `production`, isso exigiria mudar o seed (pedido ao `base-002`, não aqui).
- **D8 — Onde ficam os testes de ponta a ponta.** **Recomendação:** aqui, só a integração gerador → SDK → coletor → bronze com poucos usuários. O AC-9.5 completo (pipeline e console) e o NFR-003 cronometrado ficam na `quality-002`, como diz a seção 12.

## 2. Arquivos

| Arquivo                                                                           | Responsabilidade                                                                         |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `services/traffic/package.json`, `tsconfig.json`, `vitest.config.ts`, `README.md` | Pacote novo e documentação (D2)                                                          |
| `services/traffic/src/env.ts`                                                     | `LEVER_API_KEY`, `LEVER_DECISION_URL`, `LEVER_COLLECTOR_URL`, `LEVER_STORE_URL?` com Zod |
| `services/traffic/src/scenario.ts`, `scenarios/*.json`                            | `trafficScenarioSchema` e cenários (D5)                                                  |
| `services/traffic/src/random.ts`                                                  | PRNG com semente e amostradores (D4)                                                     |
| `services/traffic/src/user-model.ts`                                              | `simulateUser`: funil, receita, histórico (D3)                                           |
| `services/traffic/src/drivers/{sdk,store}.ts`                                     | Modos `sdk` e `store` (D1)                                                               |
| `services/traffic/src/run.ts`, `src/main.ts`, `src/report.ts`, `src/metrics.ts`   | Orquestração, CLI, relatório, `/metrics`                                                 |
| `services/traffic/test/**`                                                        | Unidade e integração                                                                     |
| `package.json` (raiz), `.env.example`                                             | `traffic:run` e variáveis                                                                |

## 3. Tarefas

Cada tarefa vira um commit em Conventional Commits.

### T1 — `feat(traffic): scaffold the traffic service with env and scenario schemas`

- [ ] Pacote `@lever/traffic` com `@lever/sdk`, `@lever/schemas`, `@lever/service-kit`, pino.
- [ ] `trafficEnvSchema` e `trafficScenarioSchema` (D5); `loadScenario(path)` valida e falha com mensagem clara.
- [ ] Testes:
  - `002/AC-9.1: scenario accepts baseline rate, revenue distribution and history correlation`
  - `002/AC-9.1: scenario rejects an effect for an unknown variant key`
  - `env rejects a non-Lever api key`
- [ ] `npx vitest run` e `npx tsc --noEmit` passam; commitar.

### T2 — `feat(traffic): add seeded random sources and the synthetic user model`

- [ ] `createRng(seed)`, `bernoulli`, `lognormal` (D4); `simulateUser(scenario, rng, variantKey)` devolve passos e propriedades iguais às da loja (`{ path }`, `{ productId }`, `{ productId, quantity }`, `{ layout }`, `{ layout, reason }`, `{ orderId, revenueCents, itemCount, layout }`).
- [ ] Testes (semente fixa, 100 mil usuários, tolerâncias de 4 erros padrão escritas como valores, sem helpers estatísticos de experimento):
  - `002/AC-9.1: the same seed produces the same users and events`
  - `002/AC-9.1: observed conversion matches the configured baseline rate`
  - `002/AC-9.1: the injected lift changes conversion only for the treated variant`
  - `002/AC-9.1: revenue follows the configured distribution mean`
  - `002/AC-9.1: history covariate is correlated with revenue at the configured level`
  - `every generated event name and properties pass trackEventSchema`
  - `user ids are synthetic and carry no personal data`
- [ ] Rodar e commitar.

### T3 — `feat(traffic): drive users through the real sdk`

- [ ] `runSdkDriver(scenario, client)`: para cada usuário, `getVariant` (gera a exposição), depois `track` de cada passo; contrapressão e falha em `dropped > 0` (D6); `close()` no fim.
- [ ] `buildReport()` com usuários por variante, parâmetros injetados e `getMetrics().events`.
- [ ] Testes de unidade com um `LeverClient` falso:
  - `002/AC-9.1: variant comes from getVariant, never from the generator`
  - `002/AC-9.1: users without a variant send no business events`
  - `run fails when the sdk drops events`
  - `report contains the injected effect and per-variant counts`
- [ ] Rodar e commitar.

### T4 — `test(traffic): integration from generator to collector and bronze`

- [ ] Testcontainers: Postgres (migrations e seed de `@lever/db`), `services/decision`, `services/collector` e SeaweedFS do compose.
- [ ] Testes:
  - `002/AC-9.1: 1,000 synthetic users reach the bronze through the sdk and the collector`
  - `002/AC-9.1: exposures in the bronze match the report per variant`
  - `002/AC-9.1: no event is rejected by the collector`
- [ ] Rodar e commitar.

### T5 — `feat(traffic): add the store driver for the checkout-layout demo` (se D1 aprovar o modo `store`)

- [ ] `runStoreDriver(scenario, storeUrl)`: cookie jar por usuário, navega o funil, lê a variante pelo layout renderizado, conclui ou abandona a compra conforme o efeito. Formulário com nome e endereço fictícios fixos (`Cliente Sintético`, UF sorteada).
- [ ] Testes (loja em modo `stub`, Postgres via Testcontainers):
  - `002/AC-9.1: store driver completes purchases that land in store_orders`
  - `002/AC-9.1: store driver never fills real-looking personal data`
- [ ] Rodar e commitar.

### T6 — `feat(traffic): expose metrics, add the cli and document usage`

- [ ] `/metrics` com `lever_traffic_users_total{variant}`, `lever_traffic_events_total{outcome}`; OpenTelemetry via `service-kit`.
- [ ] `pnpm traffic:run --scenario <arquivo> [--mode sdk|store] [--report <arquivo>]`.
- [ ] README em português: cenários, como rodar o A/A e o A/B, como medir o NFR-003.
- [ ] `pnpm lint`, `pnpm typecheck`, `pnpm test` e `pnpm format:check` passam; commitar.

## 4. Cobertura da spec nesta etapa

| Requisito / critério | Onde                                                                           |
| -------------------- | ------------------------------------------------------------------------------ |
| AC-9.1               | T1, T2 (modelo), T3 (SDK), T4 (até a bronze), T5 (loja)                        |
| FR-011               | T1 a T6                                                                        |
| AC-9.5               | Ferramenta pronta (T3, T5, cenário `checkout-layout-ab`); E2E na `quality-002` |
| NFR-003              | Cenário `volume-1m` e contrapressão (T3, D6); medição na `quality-002`         |
| AC-9.2 a AC-9.4      | Fora: simulações em memória no `packages/stats` (nota da US-9)                 |
| AC-8.3 (CUPED)       | Fora: validação no `packages/stats`; aqui só a covariável (D3)                 |

## 5. Execução

_(vazio; preenchido durante a execução)_

## 6. Perguntas para o autor

1. **D1:** o AC-9.5 exige passar pelas páginas da loja, ou basta o gerador emitir os mesmos eventos pelo SDK?
2. **D3:** o AC-9.5 precisa de CUPED de ponta a ponta? Se sim, como conciliar a janela de 14 dias com o limite de 7 dias do coletor e o `timestamp` fixo do SDK?
3. **D4:** amostradores com semente (Bernoulli, log-normal) contam como "estatística de experimentos" reservada ao autor?
4. **D7:** os resultados do gerador ficam só em `development`, como o seed define hoje?
