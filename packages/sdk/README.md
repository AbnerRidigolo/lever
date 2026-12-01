# packages/sdk

SDK TypeScript do Lever (`@lever/sdk`), só para servidor nesta fase: avalia flags e variantes localmente, com cache, stream e fallback, e envia eventos ao coletor. Fase 1, worktree `sdk` da spec [001](../../specs/001-plataforma-base/spec.md) (decisões no [plano da etapa](../../specs/001-plataforma-base/plan-sdk.md)); envio de eventos na spec [002](../../specs/002-eventos-e-lakehouse/spec.md) (decisões no [plano](../../specs/002-eventos-e-lakehouse/plan-sdk-events.md)).

A avaliação vem de [`@lever/evaluation`](../evaluation/README.md), o mesmo código do serviço de decisão (AC-5.8). Enquanto o autor não a implementa, ela lança `not implemented`; o SDK registra o erro e devolve os valores padrão.

## Uso

```ts
import { createLeverClient } from '@lever/sdk';

const lever = createLeverClient({
  apiKey: process.env.LEVER_API_KEY!, // lvr_dev_... ou lvr_prd_...
  baseUrl: 'http://localhost:4000', // serviço de decisão
  logger, // opcional: um logger do pino serve direto
  events: { url: 'http://localhost:4100' }, // opcional: liga o envio de eventos ao coletor
});

await lever.ready(); // 'ready', 'timeout' (5 s), 'closed' ou 'unauthorized' (key rejeitada); nunca rejeita

const user = { id: 'anon-123', attributes: { country: 'BR', device: 'mobile' } };
const showBanner = lever.getFlag('new-banner', user, false); // valor ou padrão
const layout = lever.getVariant('checkout-layout', user); // chave da variante ou null

lever.track('add_to_cart', user, { sku: 'sku-1', quantity: 2 }); // evento próprio, nunca lança
await lever.flush(); // opcional: espera o que está na fila ser enviado

const stop = lever.onExposure((event) => logger.info(event, 'exposure'));
const metrics = lever.getMetrics(); // contadores, versão e idade da configuração

await lever.close();
```

Crie **um cliente por processo**. Cada cliente mantém uma conexão com `GET /v1/stream`.

## Comportamento

- **Antes da primeira configuração** (ou com o serviço fora do ar): `getFlag` devolve o padrão, `getVariant` devolve `null` e nenhuma exposição é emitida.
- **Reconexão:** backoff exponencial de 500 ms até 30 s, com jitter. 401, 403 e 404 param as tentativas (key inválida ou revogada).
- **Stream caído ou mudo** (45 s sem dados): reconecta e mantém a última configuração válida. A versão só avança.
- **Mensagem inválida:** é descartada com erro no log; a configuração atual continua.
- **Nunca lança** em `getFlag` e `getVariant`. Chave desconhecida, tipo do padrão diferente do tipo da flag, usuário inválido ou erro da avaliação devolvem o padrão (ou `null`).
- **Exposições:** a cada `getVariant` de um experimento `running` com o usuário dentro do segmento. Sem ouvintes, só um log em `debug`, sem o id do usuário. Com a opção `events`, a primeira exposição de cada usuário, experimento e variante também vai ao coletor (veja a deduplicação).
- **Logs:** nunca contêm a API key, o id nem os atributos do usuário.

## Envio de eventos (spec 002, US-1)

Com a opção `events`, o cliente envia ao coletor (`POST {events.url}/v1/events`, com a mesma API key do cliente) os eventos do `track()` e as exposições do `getVariant()`. Sem a opção, `track()` e `flush()` não fazem nada e `getMetrics().events` é `null`.

| Opção                      | Padrão        | Limites           | O que faz                                                                             |
| -------------------------- | ------------- | ----------------- | ------------------------------------------------------------------------------------- |
| `events.url`               | (obrigatória) | `http` ou `https` | Base do coletor (porta 4100), separada do `baseUrl` da decisão (porta 4000).          |
| `events.flushIntervalMs`   | 5000          | 1 a 600000        | Intervalo do envio periódico.                                                         |
| `events.maxBatchSize`      | 100           | 1 a 500           | Máximo de eventos por lote. Com a fila neste tamanho, o envio sai antes do intervalo. |
| `events.maxQueueSize`      | 10000         | 1 a 1000000       | Máximo de eventos esperando na fila.                                                  |
| `events.exposureDedupSize` | 10000         | 1 a 1000000       | Tamanho do LRU de exposições já enviadas (veja abaixo).                               |
| `events.closeTimeoutMs`    | 5000          | 0 a 600000        | Tempo máximo do último envio no `close()`.                                            |

Opções fora desses limites fazem `createLeverClient` lançar `TypeError` (programação errada, como no resto das opções).

### `track` e `flush`

- `lever.track(name, user, properties?)` enfileira o evento e volta sem esperar a rede: o envio acontece em segundo plano. Quando a fila chega a `maxBatchSize`, o envio antecipado é agendado para o próximo ciclo do event loop (`setImmediate`): o `track()` só valida e empurra o evento na fila, e o lote é serializado fora da chamada. O `name` é snake_case de 1 a 64 caracteres (`EVENT_NAME_PATTERN`); `properties` é um mapa plano de textos (até 1024 caracteres), números e booleanos, com até 32 chaves. Cada evento ganha um `eventId` (UUID) e um `timestamp` no momento da chamada.
- **`track` nunca lança.** Nome ou propriedades inválidos, `user` sem `id` ou qualquer erro interno descartam o evento, somam em `dropped` e geram um aviso no log, uma vez por nome de evento inválido (e uma vez para erros internos inesperados), com o motivo, sem o id do usuário nem os valores das propriedades.
- `lever.flush()` resolve quando tudo o que estava na fila (e o lote em envio) na hora da chamada foi enviado, descartado ou recusado como inválido. Com o coletor fora do ar, espera as novas tentativas. Também resolve se o envio parou (API key recusada) ou o cliente fechou. Nunca rejeita. **`flush()` não tem timeout**: com o coletor fora do ar pode esperar indefinidamente; só o `close()` é limitado (`closeTimeoutMs`).

### Coletor fora do ar

- **Erro de rede, timeout (10 s por requisição), 5xx ou 429:** o lote volta para a frente da fila com os mesmos `eventId` e na mesma ordem (a deduplicação da silver depende disso, AC-1.4) e é reenviado com backoff de 500 ms a 30 s, com jitter. O cabeçalho `Retry-After` (segundos ou data) vale como atraso mínimo, limitado a 10 minutos.
- **2xx (em geral 202):** o lote foi aceito; qualquer 2xx vale, não só o 202. Eventos que o coletor recusou como inválidos (`rejected`) não voltam para a fila: são contados em `rejected` e o log traz só a contagem por código.
- **Outro 4xx** (400, 413...): o lote é descartado, com um erro no log (AC-1.5).
- **401 e 403:** a API key não vale para o coletor. O envio **para** até o app recriar o cliente, em vez de descartar lote atrás de lote. Só o lote recusado conta em `dropped`; os eventos que ainda esperavam na fila continuam em `queueSize` (não são contados como descartados).

### Limites de memória

- A fila guarda no máximo `maxQueueSize` eventos. Quando enche, descarta os **mais antigos** e soma em `dropped`. Contando o lote em envio, a memória fica limitada a `maxQueueSize + maxBatchSize` eventos, por mais longa que seja a queda.
- Os lotes respeitam também o tamanho em bytes: o corpo `{"events":[...]}` nunca passa de 512 KB (`MAX_BATCH_BYTES`, 524 288), mesmo com `maxBatchSize` de 500 ou propriedades longas. Assim o coletor não responde 413 por tamanho. Um evento sozinho maior que o limite é descartado ao enfileirar, com um aviso.

### `close()`

`close()` para o stream e os timers e faz um último envio limitado a `closeTimeoutMs`. Se o coletor estiver fora do ar, o `close()` **não trava o desligamento**: durante esse tempo (no máximo) o processo é mantido vivo para o último envio; depois dele, o que sobrou é abandonado e o SDK registra em `warn` quantos eventos não foram enviados (`lever sdk closed with events that were not sent`, campo `unsent`). Fora do `close()`, nenhum timer do SDK segura o processo aberto. `close()` nunca rejeita e é idempotente.

### Deduplicação das exposições (Q11)

O `getVariant` envia ao coletor **uma** exposição por usuário, experimento e variante: um LRU de `exposureDedupSize` chaves evita reenviar a mesma exposição a cada chamada. Uma exposição esquecida pelo LRU (usuário antigo, depois de `exposureDedupSize` outras chaves) volta a ser enviada; nesse caso o coletor recebe uma segunda exposição do mesmo trio, com outro `eventId`. **Os ouvintes de `onExposure` continuam recebendo todas as exposições**, como na spec 001.

### Desempenho do `track()` (NFR-004)

Meta: p99 abaixo de 0,1 ms. `pnpm --filter @lever/sdk bench` mede `track()` com o envio ligado, contra um coletor falso:

| Caso             | p99       | média     |
| ---------------- | --------- | --------- |
| sem propriedades | 0,0493 ms | 0,0103 ms |
| 3 propriedades   | 0,0556 ms | 0,0127 ms |

(Medido com o envio em regime contínuo: o bench cede o event loop a cada 256 chamadas para o remetente trabalhar, e os números incluem o custo do `await` do próprio bench. Medido numa máquina de desenvolvimento; o bench imprime os números e não reprova a suíte por causa da meta.)

## Métricas (seção 10 da spec)

`getMetrics()` devolve:

- `flagEvaluations`, `experimentEvaluations`, `evaluationErrors`, `invalidMessages` e `reconnects`: contadores que só crescem. Avaliações por segundo saem de `rate()` no Prometheus.
- `configVersion` e `configAgeMs` (tempo desde o último `config` ou `ping`).
- `connection`: `connecting`, `connected`, `disconnected`, `unauthorized` ou `closed`.
- `events`: `null` sem a opção `events`; com ela, contadores em eventos que só crescem, exceto `queueSize`:
  - `enqueued`: eventos que entraram na fila (`track` válidos e primeiras exposições);
  - `sent`: eventos que o coletor aceitou;
  - `retried`: eventos reenviados depois de uma tentativa que falhou (um evento pode ser contado mais de uma vez);
  - `dropped`: eventos descartados: inválidos, grandes demais para um lote, os mais antigos de uma fila cheia, e os de um lote que o coletor recusou (outro 4xx, ou 401/403, em que o lote não volta para a fila);
  - `rejected`: eventos que o coletor recusou como inválidos dentro de um lote aceito;
  - `queueSize`: eventos esperando na fila, sem contar o lote em envio.

O app decide como expor; o SDK não depende de `prom-client`.

## Testes

```bash
pnpm --filter @lever/sdk test         # suíte com cobertura (limite de 80%)
pnpm --filter @lever/sdk bench        # NFR-001 (avaliação local) e NFR-004 (track)
pnpm --filter @lever/sdk test:author  # com a avaliação real do autor
```

- A maior parte dos testes usa um servidor de decisão falso, com rede real, para simular falhas, e um avaliador falso injetado pela fábrica interna `createClient` (não exportada).
- `test/decision.contract.test.ts` sobe o serviço de decisão real (`services/decision/dist/main.js`) num processo filho, com Postgres do Testcontainers. Precisa de Docker.
- `test/collector.contract.test.ts` sobe o coletor real (`services/collector/dist/main.js`) e o serviço de decisão, com Postgres do Testcontainers, e confere pela métrica `lever_collector_events_total` que o coletor aceita tudo o que o SDK envia (002/AC-1.1, 1.2). Não sobe o SeaweedFS: o envio ao S3 falha e é reenviado pelo coletor, sem afetar o teste. Precisa de Docker e dos `dist` (o Turbo faz o build antes, pelas devDependencies).
- `test/author/` fica fora do `pnpm test` até `@lever/evaluation` ser implementado.

O pacote é `private` nesta fase; a publicação no npm fica para depois (D1 do plano).
