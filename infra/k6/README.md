# infra/k6

Testes de carga com k6. O `evaluate.js` mede a NFR-002 da spec [001](../../specs/001-plataforma-base/spec.md): avaliação remota com p99 abaixo de 20 ms a 500 requisições por segundo, local. As decisões estão no [plano da etapa `quality`](../../specs/001-plataforma-base/plan-quality.md) (D1 a D4).

## Cenários

| `SCENARIO`          | Rota                | Para que serve                                                                                                      |
| ------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `evaluate` (padrão) | `POST /v1/evaluate` | A medição da NFR-002. Usa um usuário sintético por requisição e as chaves do seed (`new-banner`, `checkout-layout`) |
| `config`            | `GET /v1/config`    | **Referência**: mede autenticação, cache e serialização. Não fecha a NFR-002                                        |

Cada execução tem 15 s de aquecimento a 100 req/s (fora dos limites) e 60 s medidos a 500 req/s. Os limites valem só na fase medida:

- `http_req_duration` p99 abaixo de 20 ms;
- `http_req_failed` abaixo de 0,1%;
- `dropped_iterations` igual a zero (as 500 req/s foram de fato enviadas);
- `checks` (status 200 e corpo com `version`) acima de 99,9%.

Se algum limite falhar, o k6 sai com código 99.

Enquanto a avaliação do autor (`packages/evaluation`) lançar `not implemented`, o cenário `evaluate` para no `setup()` com a mensagem "evaluation is not implemented yet" e código 108, sem gerar números.

## Como rodar

1. **Instale o k6 v2.2.0** fora do repositório: o `k6-v2.2.0-windows-amd64.zip` (ou o `.tar.gz` do Linux, ou o `.zip` do macOS) das [releases do GitHub](https://github.com/grafana/k6/releases/tag/v2.2.0). Confira o SHA-256 com o `k6-v2.2.0-checksums.txt` da mesma página.
2. **Suba o banco e o serviço compilado.** Não use `tsx watch` para medir:

   ```bash
   docker compose up -d postgres
   pnpm db:migrate && pnpm db:seed
   pnpm build
   DECISION_PORT=4200 LOG_LEVEL=warn pnpm --filter @lever/decision start
   ```

   Sem `OTEL_EXPORTER_OTLP_ENDPOINT`, os traces ficam desligados, que é a condição da medição registrada no README.

3. **Crie uma API key de `development`** (no seed, o `checkout-layout` só está `running` nesse ambiente):

   ```bash
   pnpm --filter @lever/decision api-key:create -- --env development --name k6
   ```

   A key aparece uma única vez. Guarde-a só na variável de ambiente da sessão, nunca em arquivo do repositório.

4. **Rode, da raiz do repositório:**

   ```bash
   # bash
   export LEVER_API_KEY='<key>'
   k6 run -e DECISION_URL=http://localhost:4200 -e SCENARIO=config infra/k6/evaluate.js
   k6 run -e DECISION_URL=http://localhost:4200 -e SCENARIO=evaluate infra/k6/evaluate.js
   ```

   ```powershell
   # PowerShell
   $env:LEVER_API_KEY = '<key>'
   k6 run -e DECISION_URL=http://localhost:4200 -e SCENARIO=config infra/k6/evaluate.js
   ```

   A key é lida do ambiente do shell, e não por `-e`, para não aparecer na linha de comando. `DECISION_URL` tem como padrão `http://localhost:4000`.

O k6 mostra um resumo com p50, p95, p99 e o resultado de cada limite, e grava o resumo completo em `infra/k6/results/<cenário>-<data>.json`. Essa pasta está no `.gitignore`. Os números que valem vão para a seção de medições do [README da raiz](../../README.md).

Para só testar o script, sem valor de medição, use `-e RATE=50 -e DURATION=5s -e WARMUP=2s`.

### Pela imagem Docker

Alternativa ao binário (por exemplo, no Linux):

```bash
docker run --rm -i -e LEVER_API_KEY -e RESULTS_DIR=/tmp grafana/k6:2.2.0 \
  run -e DECISION_URL=http://host.docker.internal:4200 -e SCENARIO=config - < infra/k6/evaluate.js
```

No Docker Desktop (Windows e macOS), cada requisição passa pelo encaminhamento de portas da VM, o que acrescenta latência que não é do serviço. Por isso a medição oficial usa o binário local. Em algumas máquinas, o Docker Desktop também encerra o backend poucos minutos depois de iniciar, e cada cenário dura cerca de 1 min e 15 s.

## `recommendation.js` (spec 003)

Mede a NFR-001 e a NFR-006 da spec [003](../../specs/003-recomendacao/spec.md) contra o `services/recommendation` ([plano](../../specs/003-recomendacao/plan-recommendation.md), T7). A medição oficial, registrada no README da raiz, fica com a etapa `quality-003`.

| `SCENARIO`      | Para que serve                                                                                                            |
| --------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `load` (padrão) | NFR-001: 60 s medidos a 200 req/s, limites `p(99)<50` e `p(50)<15` em `http_req_duration`, falhas abaixo de 0,1%          |
| `reload`        | NFR-006: 120 s medidos a 200 req/s com `reco_server_errors` (respostas 5xx) igual a zero e `http_req_failed` igual a zero |

Os dois têm 15 s de aquecimento a 50 req/s fora dos limites. Variáveis: `RECOMMENDATION_URL` (padrão `http://localhost:4300`), `USER_PREFIX` e `USER_COUNT` (usuários sintéticos `user-1` a `user-1000`), `MODEL_VERSION` (opcional, a versão da variante) e as mesmas `RATE`, `DURATION`, `WARMUP` e `RESULTS_DIR` do `evaluate.js`.

O resumo mostra a taxa de respostas de fallback (`reco_fallback_rate`). A NFR-001 só vale com ela baixa: usuários sem features online recebem a popularidade sem passar pelos modelos. Rode depois da carga das features online (`pnpm pipeline:run`) e com um par `production` publicado no registro.

```bash
pnpm build
RECOMMENDATION_PORT=4300 LOG_LEVEL=warn pnpm --filter @lever/recommendation start
export LEVER_API_KEY='<key de development>'
k6 run -e SCENARIO=load infra/k6/recommendation.js
```

Para a NFR-006, rode `-e SCENARIO=reload` e, durante a fase medida, mude o status de uma versão no registro (por exemplo, promova a versão `in_experiment` no console). O serviço percebe a mudança em até `RECO_REGISTRY_POLL_MS` (5 s) e troca o catálogo sem reiniciar.

### Medição com os modelos de teste (spec 003, `quality-003`)

Enquanto o `ml/` e o código do autor (`ranking.ts`, `popularity.ts`, features) não existem, a medição usa os modelos ONNX de teste ([plano da `quality-003`](../../specs/003-recomendacao/plan-quality.md), D2 e D4). Toda resposta é fallback, então os números são **referência (fallback)**, não a medição oficial:

```bash
docker compose up -d postgres seaweedfs
pnpm db:migrate && pnpm db:seed
pnpm build
# test-v1 e test-v2 (two-tower + ranqueador), embeddings e associação com o reco-model
services/recommendation/node_modules/.bin/tsx --env-file-if-exists=.env \
  infra/lakehouse/reco-register-test-models.ts development in_experiment
RECOMMENDATION_PORT=4300 LOG_LEVEL=warn pnpm --filter @lever/recommendation start
export LEVER_API_KEY='<key de development>'
k6 run -e SCENARIO=load -e MODEL_VERSION=test-v1 infra/k6/recommendation.js
k6 run -e SCENARIO=reload -e MODEL_VERSION=test-v1 infra/k6/recommendation.js
```

Na NFR-006, durante a fase medida, mude o status de uma versão de teste em `model_deployments` (por exemplo, `test-v2` para `candidate` e de volta para `in_experiment`); o serviço troca o catálogo em até `RECO_REGISTRY_POLL_MS`. Pela imagem Docker no Linux: `docker run --rm -i --network host -e LEVER_API_KEY grafana/k6:2.2.0 run -e RECOMMENDATION_URL=http://127.0.0.1:4300 -e SCENARIO=load - < infra/k6/recommendation.js`. Os resultados estão no [README da raiz](../../README.md#medições-da-spec-003). Quando o código do autor existir, repita os mesmos comandos depois de `pnpm pipeline:run` (features online) para a medição oficial.

## Na CI

O k6 não roda na CI (plano, D4): a NFR é medida localmente, e os runners compartilhados dariam resultados instáveis.
