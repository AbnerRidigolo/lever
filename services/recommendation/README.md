# services/recommendation

Serviço de recomendação da fase 3 ([spec 003](../../specs/003-recomendacao/spec.md), [plano](../../specs/003-recomendacao/plan-recommendation.md)). Fastify na porta 4300.

## Rota

`POST /v1/recommendations` com `Authorization: Bearer <api key>`; o ambiente vem da chave (AC-5.5).

```json
{ "userId": "user-1", "slot": "home", "limit": 8, "modelVersion": "v2" }
```

Responde 200 com `{ recommendationId, modelVersion, fallback, items: [{ productId, score, position }] }`. Erros no formato de `packages/schemas/errors.ts`: 400 (corpo inválido), 401 (chave inválida), 404 `model_version_not_found` (versão desconhecida ou `archived`). O 429 da seção 10 ainda não existe (plano, D4).

Também expõe `/healthz` e `/metrics` (prefixo `lever_reco_`).

## Fluxo

1. Features online do usuário (`user_features_online`) e produtos comprados nos últimos 30 dias (`store_orders`, plano D2), em paralelo.
2. Torre de usuário em ONNX → embedding `vector(64)`.
3. pgvector: K = 200 vizinhos da versão do two-tower, com `hnsw.ef_search = 100` e busca iterativa (`hnsw.iterative_scan = strict_order`), para que o filtro por versão não corte a lista antes de 200.
4. Features dos candidatos (`product_features_online`, em memória, plano D10).
5. `rankCandidates` (do autor) recebe tudo isso e o `scoreBatch`, que roda o ranqueador ONNX.

Sem `modelVersion`, usa o par `production` do ambiente. Com `modelVersion` (a `version` do two-tower, D7), usa o par da variante em `experiment_variant_models`.

Fallback por popularidade, sempre com 200:

- `cold_start`: usuário sem features online (AC-5.3);
- `error`: modelo com erro, acima de `RECO_MODEL_TIMEOUT_MS` (100 ms) ou não carregado (AC-5.4). Sem par `production`, `modelVersion` vem como `popularity`.

## Registro de modelos

Na subida, o serviço cria o bucket `LEVER_MODELS_BUCKET` se faltar (D9) e carrega as versões `production` e `in_experiment`. Cada artefato é baixado do SeaweedFS, conferido pelo SHA-256 do registro (AC-3.3) e aberto com o `manifest.json` que fica ao lado dele:

```json
{
  "inputName": "user_features",
  "outputName": "user_embedding",
  "featureNames": ["..."],
  "dimensions": 64
}
```

A cada `RECO_REGISTRY_POLL_MS` (5 s) o registro é relido; se mudou, um catálogo novo é montado e trocado de uma vez. Se alguma versão falhar, o catálogo anterior continua e a próxima leitura tenta de novo. Modelos substituídos ficam abertos por `RECO_MODEL_RELEASE_GRACE_MS` para as requisições em curso (AC-5.6).

## Partes do autor

`src/ranking.ts` (`rankCandidates`: vetor de features do candidato, exclusão dos comprados, corte) e `src/popularity.ts` (`computePopularity`: fórmula e janela) lançam `not implemented: reserved for author`. Enquanto isso, o serviço responde com fallback `error` e lista de popularidade vazia, sem 5xx. Os testes deles ficam em `test/author/` e rodam com:

```bash
pnpm --filter @lever/recommendation test:author
```

## Rodar

```bash
docker compose up -d postgres seaweedfs
pnpm db:migrate && pnpm db:seed
pnpm --filter @lever/recommendation dev
```

Variáveis em `src/env.ts` (reaproveita `DATABASE_URL`, `LOG_LEVEL` e `LAKE_S3_*` do `.env.example`). Carga: [`infra/k6/recommendation.js`](../../infra/k6/README.md).

## Testes

`pnpm --filter @lever/recommendation test` sobe Postgres (`pgvector/pgvector:0.8.7-pg17-trixie`) e SeaweedFS com Testcontainers. Os modelos ONNX de teste são gerados em memória por `test/fixtures/build-models.ts` (D5). A paridade com os modelos reais (AC-2.3) roda contra `ml/fixtures/parity/<kind>/{model.onnx,manifest.json,parity.json}` quando existirem; sem eles, o teste é pulado.
