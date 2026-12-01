# Plano — Spec 002, etapa `sdk-events` (worktree de ordem 1)

> **Para agentes:** use a skill `superpowers:subagent-driven-development` (recomendada) ou `superpowers:executing-plans` para executar este plano tarefa a tarefa. Os passos usam caixas (`- [ ]`) para acompanhar o progresso.

| Campo      | Valor                                                                                               |
| ---------- | --------------------------------------------------------------------------------------------------- |
| Spec       | `specs/002-eventos-e-lakehouse/spec.md` (aprovada em 27/11/2026)                                    |
| Etapa      | `sdk-events` (seção 12, ordem 1)                                                                    |
| Status     | Aprovado pelo autor em 30/11/2026 (D1 a D8 aceitas; execução por subagentes)                        |
| Escopo     | `packages/sdk`                                                                                      |
| Depende de | `base-002` e `collector` mesclados (contratos de eventos e o coletor real para o teste de contrato) |

**Objetivo:** entregar a US-1 da spec 002. O SDK ganha `track()`, envia as exposições ao coletor e manda tudo em lotes, sem bloquear o app, sem lançar exceções e com memória limitada.

**Arquitetura:**

- **Fila:** uma fila limitada em memória (`EventQueue`), que descarta o evento mais antigo quando enche, e um `EventSender` que monta lotes e faz `POST {events.url}/v1/events`.
- **Envio e reenvio:** há sempre no máximo um lote em envio. Em caso de falha, ele é reenviado com os mesmos `eventId`, com backoff exponencial (a classe `Backoff` que o SDK já tem).
- **Integração no cliente:** o `Client` só enfileira. `track()` valida e enfileira, e `getVariant()` enfileira a exposição depois de avisar os ouvintes de `onExposure`.
- **Sem a opção `events`:** nada disso é criado, e o SDK se comporta exatamente como na spec 001.

**Stack:** TypeScript, `fetch` e `crypto.randomUUID()` nativos do Node 24, sem dependência nova de produção. Zod 4.6.7 e Vitest 5.0.5. O teste de contrato usa Testcontainers (Postgres) e o coletor real como processo filho.

## Restrições globais

- TypeScript estrito, sem `any`. Exports nomeados. Código, nomes e commits em inglês; README e plano em português (AGENTS.md).
- **O SDK é uma biblioteca** (AGENTS.md, regra de logs):
  - não impõe pino: usa o logger do app (`LeverLogger`) ou o logger de console que já existe;
  - nunca registra o `userId` nem os valores das propriedades;
  - nunca lança exceção a partir de `track()`, `getVariant()` ou `getFlag()`.
- Os contratos vêm de `@lever/schemas` e não mudam nesta etapa: `trackEventSchema`, `collectorExposureEventSchema`, `collectorEventSchema`, `eventBatchResponseSchema`, `EVENT_NAME_PATTERN`, `MAX_EVENT_PROPERTIES`, `MAX_EVENT_PROPERTY_STRING`, `MAX_BATCH_EVENTS = 500`, `MAX_BATCH_BYTES = 524_288` e `sdkInfoSchema`. Se faltar algo, pare e descreva a mudança.
- Sem dependências novas de produção. O SDK continua dependendo só de `@lever/schemas`, `@lever/evaluation` e `zod`.
- Testes citam o ID com prefixo (`it('002/AC-1.3: ...')`). Cobertura acima de 80% no `packages/sdk` (NFR-006 fala no "código de eventos do SDK"; o limite do pacote inteiro continua em 80%).
- Timers do SDK nunca seguram o processo aberto (`unref()`), como o resto do SDK.

## Foco da revisão

1. **Reenvio que muda o `eventId`.** Um lote que falhou volta com os mesmos `eventId`, na mesma ordem, senão a deduplicação da silver não funciona (002/AC-1.4). A T3 testa isso comparando os corpos das duas tentativas.
2. **Fila cheia durante uma queda longa.** Com o coletor fora do ar por muito tempo, a memória não pode crescer. A fila descarta os mais antigos e conta os descartes, e a memória fica limitada a `maxQueueSize + maxBatchSize` eventos, contando o lote em envio (T2, T3).
3. **Exceção vinda do app.** Propriedades com tipos inválidos, `user` sem `id` ou um ouvinte de `onExposure` que lança exceção não podem derrubar o `getVariant()` nem o `track()` (T4).
4. **`close()` com o coletor fora do ar.** O `close()` não pode travar o desligamento do app: ele tenta um último envio por um tempo limitado e registra quantos eventos não conseguiu enviar (T3).
5. **Lote acima de 512 KB.** 100 eventos com propriedades longas passam do limite do coletor. O lote é montado respeitando `MAX_BATCH_BYTES`, para nunca receber 413 por tamanho (T2).

---

## 1. Decisões que preciso que você aprove

- **D1 — Opção `events`.** **Proposta:** `events?: { url, flushIntervalMs = 5000, maxBatchSize = 100 (1 a 500), maxQueueSize = 10000, exposureDedupSize = 10000, closeTimeoutMs = 5000 }`.
  - O `url` é separado do `baseUrl`, porque o coletor roda na porta 4100 e o serviço de decisão na 4000, como na seção 10 da spec.
  - A API key é a mesma do cliente.
- **D2 — Deduplicação das exposições (Q11, já decidida).** **Proposta:**
  - um LRU de `exposureDedupSize` entradas com a chave `userId + experimentKey + variantKey` evita reenviar a mesma exposição ao coletor;
  - os ouvintes de `onExposure` continuam recebendo todas as exposições, como na spec 001, para o hook não mudar de comportamento.
- **D3 — Respostas do coletor.**
  - **202:** o lote foi aceito. Os eventos recusados (`rejected`) são inválidos e não voltam para a fila; o SDK registra a contagem e os códigos e soma no contador.
  - **5xx, 429 ou erro de rede:** reenvia o mesmo lote com backoff (500 ms a 30 s, com variação aleatória). Se vier `Retry-After`, ele é o atraso mínimo.
  - **Outro 4xx** (400, 401, 403, 413): descarta o lote com um log de erro (002/AC-1.5).
  - **401 e 403:** a key é inválida para o coletor. O SDK também para de enviar até o app recriar o cliente, para não descartar lote atrás de lote sem parar.
- **D4 — Tamanho do lote.** **Proposta:** cada lote tem no máximo `maxBatchSize` eventos e no máximo `MAX_BATCH_BYTES` serializado. Um único evento maior que o limite é descartado na hora de enfileirar, com log. Assim o 413 só aparece se o coletor mudar de limite.
- **D5 — Versão do SDK no evento.** O campo `sdk.version` exige uma versão. **Proposta:** uma constante `SDK_VERSION` em `src/version.ts`, mais um teste que compara com o `version` do `package.json`, para as duas nunca divergirem. Fica sem leitura do `package.json` em tempo de execução, o que evita problemas com bundlers.
- **D6 — `close()`.** **Proposta:** `close()` para o stream (como hoje) e faz um último `flush()` limitado a `closeTimeoutMs`. Depois registra em log, com a contagem, os eventos que não foram enviados. `close()` nunca rejeita.
- **D7 — Métricas.** **Proposta:** `getMetrics()` ganha `events: { enqueued, sent, retried, dropped, rejected, queueSize }`. Isso cobre "enfileirados, enviados, reenviados e descartados; tamanho da fila" (seção 11). O campo fica `null` quando a opção `events` não foi passada. Expor essas métricas no Prometheus é trabalho da `store-002`.
- **D8 — Teste de contrato com o coletor real.** **Proposta:**
  - subir o `services/collector` compilado como processo filho, com Postgres via Testcontainers, no molde do teste de contrato com o serviço de decisão;
  - conferir os eventos aceitos pela métrica `lever_collector_events_total{outcome="accepted"}` em `/metrics`.

  O teste não sobe o SeaweedFS. Ele prova o formato na linha (o coletor aceita tudo o que o SDK manda), e o caminho até a bronze já está provado no próprio coletor (NFR-002). O `@lever/collector` entra como devDependency do SDK, como o `@lever/decision` já entra.

## 2. Arquivos

| Arquivo                                               | Responsabilidade                                                                                 |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `packages/sdk/src/options.ts`                         | Esquema da opção `events` (D1)                                                                   |
| `packages/sdk/src/version.ts`                         | `SDK_VERSION` (D5)                                                                               |
| `packages/sdk/src/event-queue.ts`                     | `EventQueue`: fila limitada, descarte dos mais antigos, montagem de lotes por quantidade e bytes |
| `packages/sdk/src/event-sender.ts`                    | `EventSender`: envio, reenvio, `flush()`, `close()`                                              |
| `packages/sdk/src/exposure-dedup.ts`                  | `ExposureDedup`: LRU (D2)                                                                        |
| `packages/sdk/src/client.ts`                          | `track()`, `flush()`, exposições na fila, métricas e `close()`                                   |
| `packages/sdk/src/metrics.ts`, `index.ts`             | Tipo das métricas de eventos e exports públicos                                                  |
| `packages/sdk/test/fake-collector.ts`                 | Coletor falso para os testes (HTTP local)                                                        |
| `packages/sdk/test/*.test.ts`, `bench/track.bench.ts` | Testes e o bench do NFR-004                                                                      |
| `packages/sdk/README.md`                              | Documentação do envio de eventos                                                                 |

## 3. Tarefas

Cada tarefa vira um commit em Conventional Commits.

### T1 — `feat(sdk): add events options and sdk version`

**Produz:**

- `eventsOptionsSchema`, que entra como `events: eventsOptionsSchema.optional()` em `leverClientOptionsSchema`. Os padrões são os da D1, e vale `url: z.url({ protocol: /^https?$/ })`.
- O tipo `ResolvedEventsOptions`.
- `SDK_VERSION`.

- [ ] **Passo 1: testes que falham.**
  - `options.test.ts`:
    - os padrões da D1;
    - `maxBatchSize: 0` e `maxBatchSize: 501` falham;
    - `url` inválido falha, e a mensagem não contém a API key;
    - sem `events`, o resultado tem `events: undefined`.
  - `version.test.ts`: `SDK_VERSION` é igual ao `version` do `package.json`.
- [ ] **Passo 2:** rodar `pnpm --filter @lever/sdk test -- options version`. Esperado: FAIL.
- [ ] **Passo 3:** implementar.
- [ ] **Passo 4:** rodar os testes, o typecheck e o lint. Esperado: PASS.
- [ ] **Passo 5:** commit.

### T2 — `feat(sdk): add a bounded event queue with byte-aware batching`

**Produz:** `EventQueue`, em `event-queue.ts`, com tipo `CollectorEvent` de `@lever/schemas`.

- `new EventQueue({ maxSize })`.
- `push(event: CollectorEvent): void`: quando a fila está cheia, descarta o mais antigo e soma em `dropped`.
- `takeBatch(maxEvents: number): CollectorEvent[]`: o maior prefixo com até `maxEvents` eventos e com JSON de `{ events: [...] }` até `MAX_BATCH_BYTES`.
- `unshift(batch: CollectorEvent[]): void`: devolve um lote não enviado à frente da fila, respeitando o limite e descartando os mais antigos se não couber.
- `size`, `dropped` e `isTooLarge(event): boolean`, que vale `true` se o evento sozinho passa de `MAX_BATCH_BYTES`.

- [ ] **Passo 1: testes que falham** (`event-queue.test.ts`):
  - `002/AC-1.6: a full queue drops the oldest events and counts them`: com `maxSize: 3`, 5 `push` deixam os 3 mais novos na fila e `dropped === 2`.
  - `002/AC-1.3: batches hold at most maxBatchSize events in order`.
  - `batches never exceed MAX_BATCH_BYTES when serialized`: eventos com propriedades de 1.000 caracteres; o `JSON.stringify({ events: batch })` de cada lote fica em até 524.288 bytes, e nenhum evento é perdido ao tomar todos os lotes.
  - `a single event larger than the byte limit is reported as too large`.
  - `002/AC-1.4: unshift puts a failed batch back in front in the same order`.
- [ ] **Passo 2:** rodar e ver falhar.
- [ ] **Passo 3:** implementar. Medir o tamanho de cada evento uma vez, no `push`, com `Buffer.byteLength(JSON.stringify(event))`, e guardar junto, para não serializar de novo a cada lote.
- [ ] **Passo 4:** rodar e ver passar.
- [ ] **Passo 5:** commit.

### T3 — `feat(sdk): send event batches to the collector with retry`

**Produz:**

- `EventSender` (`event-sender.ts`):
  - `new EventSender({ url, apiKey, queue, maxBatchSize, flushIntervalMs, backoff, logger, fetch?, now? })`, com `fetch` injetável nos testes;
  - `start()`, `enqueue(event): void` e `flush(): Promise<void>`;
  - `close(timeoutMs): Promise<{ unsent: number }>`;
  - `counters: { sent, retried, rejected }`.
- **Envio:**
  - Um envio por vez.
  - O envio acontece a cada `flushIntervalMs` ou quando a fila chega a `maxBatchSize`.
  - A requisição tem `Authorization: Bearer <apiKey>` e `Content-Type: application/json`.
- **Respostas:** seguem a D3.
- **Limite de memória:** o lote em envio sai da fila (`takeBatch`). Se o envio falhar, ele volta para a frente com `unshift`, e se não couber, os mais antigos são descartados e contados. A memória fica limitada a `maxQueueSize + maxBatchSize` eventos.

- [ ] **Passo 1: testes que falham**, com um `fake-collector.ts` (servidor HTTP local que grava os corpos recebidos e responde conforme o roteiro do teste) e timers falsos:
  - `002/AC-1.3: sends when maxBatchSize is reached or flushIntervalMs elapses, whichever comes first`.
  - `002/AC-1.3: flush() sends what is queued and resolves after the response`.
  - `002/AC-1.4: a retried batch keeps the same eventIds in the same order`: o coletor responde 503 e depois 202. Os dois corpos recebidos têm os mesmos `eventId`.
  - `002/AC-1.5: retries on network errors, 5xx and 429 with exponential backoff`: os atrasos crescem e respeitam o teto.
  - `002/AC-1.5: Retry-After is the minimum delay`.
  - `002/AC-1.5: other 4xx drop the batch and log the reason`: um 400 descarta o lote, gera um log de erro com o status e envia o próximo lote normalmente.
  - `401 and 403 stop sending and log once`.
  - `202 with rejected events counts them and does not retry them`.
  - `close() flushes within the timeout and reports what it could not send`: com o coletor fora do ar, `close(100)` resolve com `unsent > 0` em até cerca de 100 ms e gera uma linha de log com a contagem.
  - `logs never carry the user id nor event properties`.
- [ ] **Passo 2:** rodar e ver falhar.
- [ ] **Passo 3:** implementar.
- [ ] **Passo 4:** rodar e ver passar.
- [ ] **Passo 5:** commit.

### T4 — `feat(sdk): track events and send exposures to the collector`

**Produz:**

- No `LeverClient`:
  - `track(name: string, user: UserContext, properties?: Record<string, string | number | boolean>): void`;
  - `flush(): Promise<void>`, que resolve na hora quando não há `events`.
- `ExposureDedup` (`exposure-dedup.ts`): `seen(key): boolean`, um LRU com tamanho máximo (D2).
- `getMetrics().events` (D7).
- `close()` chama `sender.close(closeTimeoutMs)` (D6).
- Os tipos novos exportados em `index.ts`.

- [ ] **Passo 1: testes que falham** (`events.test.ts`, com o coletor falso e o cliente de teste com o avaliador falso):
  - `002/AC-1.1: track enqueues and returns immediately without throwing, even with the collector down`: `track` retorna `undefined`, de forma síncrona, com o coletor desligado.
  - `002/AC-1.1: track builds a valid track event`: o corpo recebido passa em `trackEventSchema`, com `sdk.name === '@lever/sdk'` e `sdk.version === SDK_VERSION`.
  - `002/AC-1.2: exposures go to the collector besides the onExposure listeners`: um `getVariant` de experimento em `running` gera uma exposição válida em `collectorExposureEventSchema` no coletor, e o ouvinte também é chamado.
  - `002/AC-1.2: the same user, experiment and variant is sent once (Q11) but every listener call still happens`.
  - `002/AC-1.7: invalid events are dropped with a log and never throw`:
    - nome `Purchase`;
    - propriedade com objeto aninhado;
    - 33 propriedades;
    - `user` sem `id`.

    O log sai uma vez por nome e não contém o valor das propriedades. O contador `dropped` sobe.

  - `a throwing onExposure listener does not stop the exposure from being queued`.
  - `002/AC-1.3: close() sends what is queued`.
  - `without the events option the client behaves as in spec 001`: `track` é um no-op que não faz requisição, `getMetrics().events === null`, e os testes existentes continuam passando.
  - `getMetrics().events reports enqueued, sent, retried, dropped, rejected and queueSize`.
- [ ] **Passo 2:** rodar e ver falhar.
- [ ] **Passo 3:** implementar. O `track()` monta o evento com `crypto.randomUUID()`, o horário de `deps.now()` e `SDK_VERSION`, valida com `trackEventSchema.safeParse`, confere `isTooLarge` (D4) e só então enfileira.
- [ ] **Passo 4:** rodar a suíte inteira do SDK. Esperado: tudo passa, e a cobertura fica acima de 80%.
- [ ] **Passo 5:** commit.

### T5 — `test(sdk): add collector contract test, track benchmark and docs`

- [ ] **Teste de contrato (`collector.contract.test.ts`, D8).**
  - Sobe um Postgres via Testcontainers (migrado e semeado) e cria uma API key de `development`.
  - Sobe `services/collector/dist/main.js` como processo filho, numa porta livre e com as variáveis `LAKE_*` fictícias do `.env.example`. O envio ao S3 vai falhar e ser reenviado, o que é esperado e não afeta o teste.
  - Teste `002/AC-1.1, 1.2: the real collector accepts every event the SDK sends`:
    1. um cliente com `events.url` apontando para o coletor chama `track` 3 vezes e `getVariant` uma vez, com o avaliador falso;
    2. `flush()`;
    3. `lever_collector_events_total{outcome="accepted"}` em `/metrics` soma 4;
    4. nenhuma rejeição.
- [ ] **Bench (`bench/track.bench.ts`, NFR-004).** Mede `track()` com o coletor falso. A meta é p99 abaixo de 0,1 ms, registrada no README; o bench não falha a suíte.
- [ ] **README do SDK**, em português:
  - a opção `events`;
  - `track` e `flush`;
  - o que acontece com o coletor fora do ar;
  - os limites (fila, bytes, `close`);
  - a deduplicação das exposições;
  - as métricas novas.
- [ ] Rodar a suíte do SDK, o typecheck, o lint e o `prettier --check`. Commit.

### T6 — Verificação final (sem commit, salvo correções)

- [ ] Rodar `pnpm format:check && pnpm lint && pnpm typecheck && pnpm test`. Esperado: tudo passa.
- [ ] Rodar `pnpm --filter @lever/sdk bench` e registrar o p99 do `track()`.
- [ ] Preencher a seção 5 deste plano.

## 4. Cobertura da spec nesta etapa

| Item da spec                                                     | Onde                                      |
| ---------------------------------------------------------------- | ----------------------------------------- |
| FR-001, 002/AC-1.1, 1.3, 1.4, 1.5, 1.6, 1.7                      | T2, T3, T4                                |
| 002/AC-1.2, Q11                                                  | T4, T5                                    |
| NFR-004 (`track()`)                                              | T5                                        |
| Seção 11 (métricas do SDK)                                       | T4                                        |
| NFR-006 (código de eventos do SDK)                               | T4                                        |
| Exportar as métricas no Prometheus e instrumentar a loja (US-10) | Fora: worktree `store-002`                |
| Lado do coletor (US-2)                                           | Fora: já entregue na worktree `collector` |

## 5. Execução (01/12/2026)

Etapa concluída. Tarefas e commits:

| Tarefa  | Commit                                                                                     |
| ------- | ------------------------------------------------------------------------------------------ |
| T1      | `28d0b93` feat(sdk): add events options and sdk version                                    |
| T2      | `5cbf74f` feat(sdk): add a bounded event queue with byte-aware batching                    |
| T2      | `f5cc287` fix(sdk): release queued events eagerly and report oversized pushes              |
| T3      | `6c6470a` feat(sdk): send event batches to the collector with retry                        |
| T3      | `f6acca9` fix(sdk): keep the process alive for the bounded close of the event sender       |
| T4      | `b33a097` feat(sdk): track events and send exposures to the collector                      |
| T4      | `126c824` fix(sdk): log swallowed track errors and test hostile input                      |
| T5      | `fbb50ee` test(sdk): add collector contract test, track benchmark and docs                 |
| T5      | `882b9fd` fix(sdk): count dropped batches and harden contract test cleanup                 |
| Final A | `704382e` fix(sdk): make close() attempt a last send during backoff and harden error paths |
| Final B | `24f0c70` perf(sdk): never serialize a batch inside track()                                |
| Final C | `a2e3295` docs(sdk): align README with response handling                                   |
| Final   | `ad026b3` test(store): add events to the LeverClientMetrics fixture (typecheck do `store`) |

Desvios e decisões em relação ao plano:

- **`push` devolve `queued | too_large`.** A fila informa ao remetente quando um evento sozinho não cabe em um lote; o `track()` o conta como descartado.
- **O remetente tem o próprio `Backoff`**, independente do backoff do stream (500 ms a 30 s).
- **Timers com `ref` durante o `close()`.** Exceção à regra "timers não seguram o processo": durante o `close()` o timer do limite e o da espera do backoff ficam com `ref`, para o processo sobreviver ao último envio limitado. Fora do `close()` continuam com `unref`.
- **O remetente conta os lotes descartados** (outro 4xx e 401/403) em `dropped`, e `getMetrics().events.dropped` os soma.
- **Serviço de decisão real no teste de contrato.** O teste de contrato usa o serviço de decisão e o coletor reais (Testcontainers), não só os falsos.
- **T6 incorporada à rodada de correções finais.** A verificação final rodou depois dos commits A, B e C da revisão final.
- **`close()` durante um backoff faz uma última tentativa.** "Um último `flush()`" significa uma tentativa imediata, mesmo que haja um backoff pendente: o `close()` acorda a espera e zera o backoff antes de esperar o limite `closeTimeoutMs`. Antes, o `close()` esperava o limite inteiro sem enviar e reportava tudo como não enviado, mesmo com o coletor de volta.
- **O envio antecipado é assíncrono.** O lote cheio é enviado em um `setImmediate`, nunca dentro do `track()`; assim o `track()` é sempre O(push) e o NFR-004 vale por construção.
- **Correções da revisão final:**
  - o `track()` e a fila de exposições não lançam nem diante de um erro hostil (o nome do erro é lido dentro de `try`);
  - um logger do app que lança não vira rejeição não tratada no laço de envio;
  - o `close()` usa `Promise.allSettled`, então um fechamento do stream que falha não pula o último envio;
  - os avisos de eventos têm seu próprio `OncePerKey`, e nomes de evento dinâmicos não esgotam o limite dos avisos de avaliação da spec 001;
  - `track()` e exposições depois do `close()` não entram na fila: contam como descartados, com um único aviso;
  - um lote abandonado pelo `close()` não conta como `retried` nem registra "will retry";
  - README: qualquer 2xx é aceito (não só 202) e, após um 401/403, os eventos que ainda esperam ficam em `queueSize` (não contam como descartados);
  - `ServiceProcess.stop()` dos testes também resolve se o processo já saiu por sinal;
  - o fixture de `LeverClientMetrics` em `apps/store/test/sdk-adapter.test.ts` ganhou `events: null` (o tipo passou a exigir o campo e o `typecheck` do `store` falhava).

Bug da spec 001 encontrado e corrigido na T4: um objeto de usuário com getter que lança escapava do `safeParse` do zod em `isValidUser` e quebrava o `getVariant` (`126c824`). O `isValidUser` agora trata isso como usuário inválido.

Resultados da verificação final:

- `prettier --check` (arquivos versionados; os avisos restantes são só de `.superpowers/`, fora do git), `eslint .` na raiz, `turbo run lint typecheck` (26 tarefas) e `turbo run test` (16 tarefas): tudo passa. Testes: schemas 115, db 63, console 67, store 107, sdk 161 (22 arquivos), decision 66, service-kit 29, collector 54. Cobertura do SDK: 96,06% das linhas de instrução, 92,87% dos ramos. Nesta máquina o `pnpm` da raiz falha ao iniciar tarefas da raiz (`Exec format error`); o `lint:root` rodou com `npx eslint .` e o restante com `npx turbo run`.
- Teste de contrato com o coletor real: passa (Docker e Testcontainers em execução).
- Bench do `track()` (NFR-004), com o envio em regime contínuo (o bench cede o event loop a cada 256 chamadas): p99 de 0,047 ms sem propriedades e 0,054 ms com 3 propriedades (média 0,009 e 0,012 ms), abaixo da meta de 0,1 ms. Antes da Final B, com o envio síncrono dentro do `track()` e sem ceder o event loop: 0,021 ms e 0,031 ms. O aumento vem do `await` do próprio bench.

O que fica de fora (menores adiados):

- `flush()` sem limite de tempo próprio (só o `close()` é limitado).
- Qualquer 2xx é aceito como sucesso (decisão registrada no README).
- Bloqueio de cabeça de fila por um lote que sempre estoura o tempo da requisição.
- Eventos de um lote abandonado no limite do `close()` são reportados só como não enviados.
- Caminhos sem teste: tempo limite da requisição e `Retry-After` em formato de data.
- Spans de OpenTelemetry no lado do SDK não estão no escopo.
- A exportação das métricas do SDK para o Prometheus pertence à store-002.
