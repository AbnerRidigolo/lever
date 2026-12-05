# Plano — Spec 003, etapa `traffic-003` (worktree de ordem 1)

> **Para agentes:** use a skill `superpowers:subagent-driven-development` (recomendada) ou `superpowers:executing-plans` para executar este plano tarefa a tarefa. Os passos usam caixas (`- [ ]`) para acompanhar o progresso.

| Campo       | Valor                                                                                                             |
| ----------- | ----------------------------------------------------------------------------------------------------------------- |
| Spec        | `specs/003-recomendacao/spec.md` (aprovada em 04/12/2026, Q1 a Q9 como recomendado, D = 64)                       |
| Etapa       | `traffic-003` (seção 12, ordem 1): preferências latentes, viés de posição, eventos `reco_*`, cenário `reco-model` |
| Status      | Aprovado (D1 a D8 como recomendado) e executado                                                                   |
| Escopo      | `services/traffic` (src, test, scenarios, README, `package.json`)                                                 |
| Depende de  | `base-003` mesclada (`recommendation.ts` em `packages/schemas`, tabela `products` e seed do catálogo)             |
| Desbloqueia | `quality-003` (AC-6.5 de ponta a ponta, A/A de recomendação) e o treino do `ml` sobre dados com sinal (AC-2.5)    |

**Objetivo:** fazer o gerador de tráfego produzir dados em que um modelo bom ganhe de um ruim (US-7, FR-010):

- usuários sintéticos com preferência latente por categoria e faixa de preço sobre o catálogo de ~2.000 produtos;
- probabilidade de clique e de compra dependente da afinidade usuário × produto e da posição (viés configurável);
- fase de histórico de treino antes do experimento e fase de experimento, com semente fixa;
- eventos `reco_impression` e `reco_click` com o formato de `recoEventPropertiesSchema`;
- cenário `scenarios/reco-model.json`, em que o comportamento depende só da lista devolvida pelo serviço, nunca da variante.

Esta etapa cobre AC-7.1, AC-7.2, AC-7.3 e FR-010, e a parte do gerador de AC-6.5 e AC-2.5. Nada aqui é reservado ao autor: preferência latente e viés de posição são a "verdade" simulada que gera os dados, como o `random.ts` da 002 (amostragem, não estatística nem ranqueamento). Não há modelo, popularidade, estimador nem teste estatístico.

**Arquitetura:**

- **Cenário.** `trafficScenarioSchema` (hoje validado só para `checkout-layout` via `KNOWN_VARIANTS`) ganha um bloco opcional `recommendation` e passa a ser uma união discriminada por `experimentKey`: o ramo `checkout-layout` fica idêntico (os três cenários atuais validam sem mudança); o ramo `reco-model` exige `recommendation` e proíbe `effects` (AC-7.3: não existe efeito por variante).
- **Modelo de preferência.** Arquivo novo `src/preference.ts`, puro: `drawPreference(rng, config)` sorteia, por usuário, pesos Dirichlet sobre as quatro `PRODUCT_CATEGORIES` e um centro/largura de faixa de preço log-normal; `affinity(preference, product)` combina os dois em [0, 1]; `positionBias(position, config)` é `1 / (1 + position)^η` com `η` configurável. `clickProbability = clamp(baseCtr · affinity · bias)` e `purchaseProbability = clamp(basePurchase · affinity)`.
- **Catálogo.** Lido do Postgres (`products`, fonte única pelo FR-001) via `@lever/db`, uma vez por execução, e congelado em memória ordenado por `productId` para determinismo (D1).
- **Recomendações.** Cliente HTTP novo `src/recommendation-client.ts` para `POST /v1/recommendations`, com request e resposta validados por `recommendationRequestSchema` e `recommendationResponseSchema`. O modo SDK pede a variante ao SDK e envia a `modelVersion` associada, como a loja fará (Q4); o simulador do usuário recebe só a lista (`items`) e o `recommendationId`, nunca a variante (AC-7.3).
- **Histórico.** Fase de pré-experimento em que o usuário navega por páginas de categoria/busca sintéticas (sem serviço), gerando `product_view`, `add_to_cart` e `purchase` guiados pela afinidade; é o histórico de treino (AC-7.2) que alimenta a silver da 002 e as features do `features`.
- **Modo loja.** `drivers/store.ts` lê a vitrine renderizada pela loja (`data-reco-*`) quando a `store-003` existir; até lá, só o modo SDK cobre o cenário (D5).

## Restrições globais

- TypeScript estrito, sem `any`, exports nomeados; Zod em toda fronteira (cenário, env, resposta do serviço).
- **Escopo só `services/traffic`.** Sem mudanças em `packages/schemas`, `packages/db` nem migration. Os tipos vêm de `@lever/schemas` (`recoEventPropertiesSchema`, `RECO_SLOTS`, `RECO_LIMIT_DEFAULT`, `PRODUCT_CATEGORIES`, `productSchema`); nada é redeclarado.
- **Nada reservado ao autor.** Sem ranqueamento, popularidade, estatística ou definição de features. O gerador não estima nada: só sorteia a verdade e a reporta.
- **AC-7.3 por construção.** `simulateRecoSession` não recebe a variante na assinatura; um teste de tipo e um teste de comportamento garantem isso.
- Os cenários atuais (`aa.json`, `checkout-layout-ab.json`, `volume-1m.json`) e os testes da 002 continuam passando sem alteração de comportamento (mesmos sorteios para o mesmo `seed`).
- Só dados sintéticos: usuários `syn_<seed>_<n>`, sem dados pessoais.
- Testes citam o ID com prefixo: `it('003/AC-7.1: ...')`. Integração com Postgres real via Testcontainers (imagem de `test/postgres-image.ts`), nunca mock do banco; o serviço de recomendação é simulado por um servidor HTTP local de teste com respostas validadas pelo schema (ele é de outra worktree).
- Código e commits em inglês; plano em português.

## Foco da revisão

1. **A variante nunca chega ao comportamento (AC-7.3).** Com a mesma lista devolvida, duas variantes diferentes produzem exatamente os mesmos cliques e compras.
2. **Sinal aprendível.** Num teste puro, uma lista ordenada por afinidade verdadeira tem CTR maior que uma lista aleatória, e o viés de posição reduz o CTR das posições finais; sem isso o AC-2.5 do `ml` não tem como passar.
3. **Determinismo.** Mesmo `seed`, mesmo catálogo e mesmas respostas do serviço produzem os mesmos eventos, independente da concorrência (`deriveSeed` por usuário).
4. **Compatibilidade.** Os cenários da 002 continuam gerando os mesmos sorteios.

---

## 1. Decisões que preciso que você aprove

- **D1 — De onde o gerador lê o catálogo.** `generateCatalog` existe em `packages/db/src/seed/catalog.ts`, mas não é exportado por `@lever/db` (que só exporta `.`), e o `user-model.ts` atual usa `STORE_PRODUCT_COUNT = 24`.
  - (a) Ler a tabela `products` do projeto via Drizzle (`@lever/db` passa de devDependency a dependency; nova variável `DATABASE_URL` opcional no env, exigida só no cenário `reco-model`).
  - (b) Exportar `generateCatalog` de `@lever/db`: mexe em `packages/db`, fora do escopo.
  - (c) Duplicar o gerador em `services/traffic`.
  - **Recomendação:** (a). Respeita o FR-001 (Postgres como fonte única), não toca pacote compartilhado e um teste de integração confere ~2.000 produtos lidos do seed. (b) fica como pedido para uma worktree futura se o autor preferir.
- **D2 — Forma da preferência latente (AC-7.1).** **Recomendação:** pesos de categoria ~ Dirichlet(α) com `α` configurável (baixo = usuário concentrado), faixa de preço preferida log-normal (`centerCents`, `sigma`) e afinidade = `wCategory · peso[categoria] + wPrice · exp(-(ln(preço/centro))² / (2·largura²))`, normalizada em [0, 1]. Pesos `wCategory`/`wPrice` no cenário. É a verdade simulada, não um modelo.
- **D3 — Viés de posição (AC-7.1).** **Recomendação:** `bias(p) = 1 / (1 + p)^η`, `p` começando em 0, `η` no cenário (padrão 1, `0` desliga). Seguindo o AC-6.3, toda posição exibida gera `reco_impression`; o viés atua só no clique. Alternativa descartada: modelar também a probabilidade de o usuário ver a posição, que mudaria a semântica de impressão.
- **D4 — Fases e tempo (AC-7.2).** O SDK carimba `timestamp` com `now()` e não aceita data retroativa; o histórico da 002 já roda "antes" no mesmo processo. **Recomendação:** o cenário `reco-model` roda em duas execuções do mesmo comando: `--phase history` (sem chamada ao serviço, gera o histórico de treino) e `--phase experiment` (com o serviço); o relatório registra o instante de corte entre elas. A ordem é garantida pelo relógio real, sem backdating. Alternativa descartada: uma execução única, que deixaria o histórico com timestamps sobrepostos aos do experimento e quebraria o corte temporal do AC-1.5.
- **D5 — Modo loja.** A vitrine da loja é da `store-003` (ordem 2), que ainda não existe. **Recomendação:** nesta worktree, só o modo `sdk` aceita o cenário `reco-model`; o modo `store` recusa com erro claro. A leitura da vitrine pelo modo loja (para o AC-6.5 da `quality-003`) entra numa tarefa curta da `store-003` ou da `quality-003`, que conhecem o markup.
- **D6 — Como o modo SDK escolhe a `modelVersion`.** A tabela `experiment_variant_models` é lida pela loja/serviço, não pelo gerador. **Recomendação:** o cenário traz um mapa `variantModels: { v1: "<versão>", v2: "<versão>" }` preenchido pela `quality-003` depois de registrar os modelos; o driver faz `getVariant` → `modelVersion` → `POST /v1/recommendations` e entrega ao simulador só a resposta. Sem mapa, o pedido vai sem `modelVersion` (o serviço usa `production`). Assim o gerador não lê `experiment_variant_models` nem depende do `console-003`.
- **D7 — Respostas de fallback.** **Recomendação:** o usuário reage à lista de `fallback: 'cold_start' | 'error'` como a qualquer outra (o efeito vem da lista); o relatório conta respostas por `fallback` e uma falha HTTP do serviço interrompe a execução com `TrafficRunError`, como a perda de eventos hoje (nunca é engolida).
- **D8 — Variáveis novas.** **Recomendação:** `LEVER_RECOMMENDATION_URL` (padrão `http://localhost:4300`, já no `.env.example` pela D10 da `base-003`) e `DATABASE_URL` (opcional), ambas no `trafficEnvSchema`; nenhuma mudança no `.env.example` (fora do escopo).

## 2. Arquivos

| Arquivo                                                   | Responsabilidade                                                                                                  |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `services/traffic/src/scenario.ts`                        | União por `experimentKey`; bloco `recommendation` (preferência, viés, taxas, fases, `variantModels`) (D2, D3, D6) |
| `services/traffic/src/preference.ts` (novo)               | `drawPreference`, `affinity`, `positionBias`, probabilidades de clique e compra (D2, D3)                          |
| `services/traffic/src/catalog.ts` (novo)                  | Leitura do catálogo de `products` via `@lever/db`, ordenado e validado por `productSchema` (D1)                   |
| `services/traffic/src/recommendation-client.ts` (novo)    | `POST /v1/recommendations` com API key; request/resposta via Zod; erros como `TrafficRunError` (D7)               |
| `services/traffic/src/reco-model.ts` (novo)               | `simulateRecoHistory` e `simulateRecoSession(list, preference, rng)` sem variante (AC-7.3)                        |
| `services/traffic/src/drivers/sdk.ts`, `run.ts`, `env.ts` | Driver do cenário `reco-model`, `--phase history\|experiment`, variáveis (D4, D5, D8)                             |
| `services/traffic/src/report.ts`, `metrics.ts`            | Verdade injetada (afinidade média por posição, CTR esperado), contadores por `fallback`                           |
| `services/traffic/scenarios/reco-model.json` (novo)       | Cenário padrão com semente fixa                                                                                   |
| `services/traffic/test/*.test.ts`                         | Testes puros, de driver com servidor de recomendação local e de integração com Testcontainers                     |
| `services/traffic/package.json`, `README.md`              | `@lever/db` em dependencies (D1); uso do cenário e das fases                                                      |

## 3. Tarefas

Cada tarefa vira um commit em Conventional Commits.

### T1 — `feat(traffic): add the reco-model scenario schema`

- [ ] União discriminada; ramo `checkout-layout` inalterado; ramo `reco-model` com `recommendation: { preference: { categoryAlpha, priceSigma, wCategory, wPrice }, positionBias: { eta }, rates: { sessionRate, baseCtr, basePurchase }, slots, limit, historySessions, variantModels? }` e `effects` proibido.
- [ ] `KNOWN_VARIANTS` ganha `'reco-model': ['v1', 'v2']`.
- [ ] Testes:
  - `003/AC-7.1: the reco-model scenario requires latent preference and position bias settings`
  - `003/AC-7.3: the reco-model scenario rejects per-variant effects`
  - `003/AC-7.2: the reco-model scenario requires a fixed seed`
  - `the 002 scenarios still parse unchanged`
- [ ] `npx vitest run` e `npx tsc --noEmit` em `services/traffic`; commitar.

### T2 — `feat(traffic): model latent user preferences and position bias`

- [ ] `preference.ts` como na seção 2, usando `random.ts` (acrescentar `gamma` para o Dirichlet, só amostragem).
- [ ] Testes:
  - `003/AC-7.1: users get a latent preference over category and price range`
  - `003/AC-7.1: click probability grows with user-product affinity`
  - `003/AC-7.1: click probability falls with position and eta = 0 removes the bias`
  - `003/AC-7.1: a list sorted by true affinity gets a higher expected ctr than a random list`
  - `003/AC-7.2: the same seed draws the same preferences`
- [ ] Rodar e commitar.

### T3 — `feat(traffic): load the catalog from Postgres`

- [ ] `catalog.ts`; `@lever/db` em dependencies; `DATABASE_URL` no env (D1, D8).
- [ ] Testes (Testcontainers, migrations e seed reais):
  - `003/AC-7.1: the generator reads the seeded catalog of about 2,000 products`
  - `the catalog is returned in productId order and every row passes productSchema`
- [ ] Rodar e commitar.

### T4 — `feat(traffic): simulate recommendation sessions and history`

- [ ] `recommendation-client.ts` e `reco-model.ts`: `reco_impression` por item exibido, `reco_click` por clique, `product_view` após clique e compra guiada pela afinidade; histórico de navegação sem serviço.
- [ ] Testes:
  - `003/AC-7.3: the same list yields the same clicks and purchases for v1 and v2`
  - `003/AC-7.3: simulateRecoSession has no variant parameter`
  - `003/AC-7.2: the history phase emits only browsing and purchase events, no reco events`
  - `reco events pass recoEventPropertiesSchema with recommendationId, productId, position, slot and modelVersion`
  - `a fallback response is shown like any list and counted in the report`
  - `an invalid service response stops the run with TrafficRunError`
- [ ] Rodar e commitar.

### T5 — `feat(traffic): run the reco-model scenario through the sdk`

- [ ] `--phase history|experiment`; driver SDK com `getVariant` → `variantModels` → serviço → simulador (D4, D6); modo loja recusa o cenário (D5); `scenarios/reco-model.json`; relatório e métricas.
- [ ] Testes:
  - `003/AC-7.2: the history phase runs before the experiment phase and the report records the cutoff`
  - `003/AC-7.3: the driver sends the variant's modelVersion to the service and passes only the list to the user`
  - `003/AC-7.2: two runs with the same seed and service responses emit the same events`
  - `store mode rejects the reco-model scenario`
- [ ] Rodar e commitar.

### T6 — `docs(traffic): document the reco-model scenario and run the full checks`

- [ ] README com o cenário, as fases e as variáveis.
- [ ] `pnpm lint`, `pnpm typecheck`, `pnpm test` e `pnpm format:check` no monorepo; commitar.

## 4. Cobertura da spec nesta etapa

| Requisito / critério                                                   | Onde                                                |
| ---------------------------------------------------------------------- | --------------------------------------------------- |
| 003/AC-7.1, FR-010                                                     | T1, T2, T3                                          |
| 003/AC-7.2                                                             | T1, T2, T4, T5                                      |
| 003/AC-7.3                                                             | T1, T4, T5                                          |
| 003/AC-6.3 (formato dos eventos gerados)                               | T4; emissão pela vitrine na `store-003`             |
| 003/AC-6.5 (gerador)                                                   | T5; ponta a ponta e modo loja na `quality-003` (D5) |
| 003/AC-2.5 (dados com sinal)                                           | T2; treino e comparação no `ml`                     |
| US-1 a US-6 restantes, AC-7.x fora do gerador, FR-001 a 009, 011, NFRs | Fora: `base-003` e demais worktrees de ordem 1 a 3  |

## 5. Execução

| Tarefa | Commit    | Resultado |
| ------ | --------- | --------- |
| T1     | `1189c30` | Feito     |
| T2     | `2f1460c` | Feito     |
| T3     | `aa0bfc8` | Feito     |
| T4     | `a6baa0b` | Feito     |
| T5     | `2542c77` | Feito     |
| T6     | este      | Feito     |

Ajustes da revisão final num commit à parte.

**Interpretações** (pontos que o plano não fixava, adotados na execução):

- `sessionRate` é a probabilidade, por slot, de o usuário ver aquela vitrine na fase `experiment`.
- O centro da faixa de preço preferida é um ponto log-uniforme dentro da faixa de preços do catálogo.
- No slot `product_page`, o usuário primeiro vê (`product_view`) um produto sorteado pela afinidade, enviado como `contextProductId`.
- Usuários sem variante (`getVariant` devolve `null`) não enviam eventos na fase `experiment`.
- O catálogo lido é o do projeto dono de `LEVER_API_KEY` (hash da chave → ambiente → projeto).
- As compras do histórico não trazem `productIds` até a `store-003` (Q10); o sinal de compra por produto vem do `add_to_cart` (e do `product_view`).

## 6. Perguntas para o autor

1. **D1:** aceita o gerador ler `products` do Postgres (`@lever/db` como dependência de runtime), ou prefere que `@lever/db` exporte `generateCatalog` numa worktree que possa mexer no pacote?
2. **D2/D3:** a forma da afinidade (Dirichlet por categoria + faixa de preço log-normal) e do viés (`1/(1+p)^η`) atende ao que você quer provar na demo?
3. **D4:** duas execuções (`--phase history` e `--phase experiment`) é aceitável para o corte temporal, já que o SDK não permite timestamp retroativo?
4. **D5:** o modo loja para o `reco-model` fica para a `store-003`/`quality-003`?
5. **D6:** o mapa `variantModels` no cenário é aceitável, em vez de o gerador ler `experiment_variant_models`?
