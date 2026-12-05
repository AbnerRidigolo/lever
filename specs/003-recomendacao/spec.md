# Spec 003 — Recomendação e ML (fase 3)

| Campo         | Valor |
| ------------- | ----- |
| Status        | Aprovada pelo autor em 04/12/2026 (Q1 a Q9 como recomendado, D = 64; ver seção 13) |
| Fase          | 3 de 5 |
| Depende de    | Spec 002 concluída, inclusive a estatística do autor em `packages/stats` (o experimento de recomendação é analisado por ela) e a métrica `ratio` (CTR) |
| Pronta quando | dois modelos de recomendação competem num experimento real na loja, e o console mostra o resultado do experimento (CTR e conversão por variante) calculado pelo pipeline da spec 002 |

> **Convenção de IDs.** As histórias, critérios e requisitos desta spec recomeçam a numeração. Fora deste arquivo, cite-os com o prefixo da spec: `003/AC-3.2`, `003/FR-005`. Nos testes, o nome segue o AGENTS.md (`it('003/AC-3.2: ...')`).

## 1. Objetivo

Acoplar ao Lever o sistema de recomendação descrito na ideação: um modelo two-tower gera candidatos, o pgvector busca os mais próximos, um ranqueador ordena e o serviço Node executa os modelos em ONNX. Cada versão treinada entra num registro de modelos, e a loja exibe as recomendações dentro de um experimento A/B em que cada variante usa um modelo diferente.

A fase 2 mede o efeito de uma mudança. A fase 3 coloca no lugar da "mudança" um modelo de ML e prova que o Lever decide qual modelo vai para produção.

## 2. Escopo

**Dentro**

- Catálogo de produtos no Postgres, por projeto, com ~2.000 produtos sintéticos gerados de forma determinística e carregados pelo seed (Q1, Q6). Hoje o catálogo é um JSON de 24 produtos só da loja.
- Features de treino (offline, no Iceberg) e de serving (online, no Postgres), saídas do mesmo modelo dbt.
- Treino em Python (`ml/`): two-tower (PyTorch) e ranqueador (LightGBM LambdaRank), exportados para ONNX, com métricas offline.
- Registro de modelos: artefatos ONNX no armazenamento S3 local (SeaweedFS) e metadados no Postgres, com status.
- Publicação de embeddings de produtos no pgvector com índice HNSW.
- Serviço de recomendação (`services/recommendation`): busca de candidatos, ranqueamento em ONNX, fallback e observabilidade.
- Ligação entre variante de experimento e versão de modelo numa tabela de associação, para que o experimento escolha o modelo (Q2).
- Promoção manual de uma versão para `production` no console, com confirmação e auditoria (Q8).
- Loja: vitrine "Recomendados para você" e eventos de impressão e clique, com CTR analisável pela spec 002.
- Gerador de tráfego com preferências latentes que um modelo consiga aprender, para a demo ter efeito real.
- Dashboard `Lever / Recomendação`.

**Fora (specs futuras)**

- Treino no SageMaker, S3 e registro na AWS (005). Nesta fase tudo roda local, como na ADR-006.
- Promoção automática do modelo vencedor e rollback por métrica de proteção (004, agentes, com aprovação humana).
- Retreino agendado e detecção de drift com ação. Aqui o drift é só exibido no Grafana.
- Recomendação em tempo real a partir da sessão (features atualizadas por evento). As features online são atualizadas em lote.
- Camadas de experimentos mutuamente exclusivos (spec própria, 002/Q8).
- Busca textual, filtros por categoria na vitrine e explicação da recomendação ao usuário.
- API de ingestão de catálogo: nesta fase o catálogo entra só pelo seed (Q6).
- Regras de negócio configuráveis por projeto (K, janela de exclusão de comprados): ficam fixas nesta fase (Q9).
- Bandits e alocação adaptativa de tráfego.

## 3. Atores

| Ator                   | Descrição |
| ---------------------- | --------- |
| Editor                 | Registra versões de modelo como candidatas, as associa às variantes de um experimento e promove uma versão para `production` no console |
| Leitor                 | Consulta o registro de modelos e o resultado do experimento |
| App cliente            | Pede recomendações ao serviço e envia impressões e cliques (aqui, a loja) |
| Job de treino          | Script Python que lê as features offline, treina, avalia e publica no registro |
| Pipeline               | O da spec 002, estendido com os modelos dbt de features |
| Serviço de recomendação | Busca candidatos, ranqueia e responde à loja |

## 4. Histórias de usuário e critérios de aceite

### US-1 — Catálogo e features

Como engenheiro de ML, quero produtos e features num lugar só, iguais no treino e no serving.

- **AC-1.1** Os produtos existem numa tabela `products` do Postgres, por projeto (Q6), carregada pelo seed com ~2.000 produtos sintéticos de um gerador determinístico com semente fixa (Q1). O formato do id (`prd-NNNN`) não muda, e os 24 produtos atuais da loja mantêm os seus ids. Mesma semente, mesmo catálogo.
- **AC-1.2** Um modelo dbt gera as features de usuário e de produto (seção 8.2) a partir da silver da spec 002. A mesma consulta alimenta a tabela offline (Iceberg) e a carga da tabela online (Postgres).
- **AC-1.3** Para um mesmo usuário e um mesmo `data_through`, as features online e offline são idênticas (teste de paridade em amostra de usuários).
- **AC-1.4** A carga online é idempotente e registra o `data_through` de que saiu. O serviço expõe a idade das features em métrica.
- **AC-1.5** Os dados de treino só usam eventos anteriores ao corte do conjunto de validação (sem vazamento temporal); um teste com evento posterior ao corte comprova isso.

### US-2 — Treinar e avaliar modelos

Como engenheiro de ML, quero treinar o two-tower e o ranqueador com um comando e saber se o modelo novo é melhor offline.

- **AC-2.1** `pnpm ml:train -- --model two-tower|ranker` (que chama o Python em `ml/`) lê as features offline, treina com semente fixa e grava o artefato ONNX e as métricas offline. O ranqueador é LightGBM LambdaRank exportado para ONNX via `onnxmltools` (Q7).
- **AC-2.2** Métricas offline mínimas: recall@200 do two-tower (K = 200 candidatos, Q9) e NDCG@10 do ranqueador, medidos no conjunto de validação temporal, comparados com a linha de base de popularidade.
- **AC-2.3** O ONNX exportado reproduz a saída do modelo Python com erro absoluto abaixo de 1e-4 em 1.000 exemplos fixos; o teste roda no Node com onnxruntime-node lendo as fixtures geradas pelo Python.
- **AC-2.4** Treinar duas vezes com a mesma semente e os mesmos dados produz as mesmas métricas offline (tolerância 1e-6).
- **AC-2.5** Nos dados sintéticos com preferência latente (US-7), o modelo treinado supera a linha de base de popularidade em NDCG@10.

### US-3 — Registro de modelos

Como editor, quero saber quais versões existem, com que métricas e qual está em uso.

- **AC-3.1** Cada execução de treino bem-sucedida cria uma versão no registro com: tipo (`two_tower` ou `ranker`), versão, hash SHA-256 do artefato, URI no S3 local, versão do schema de features, métricas offline, `data_through` dos dados e status `candidate`.
- **AC-3.2** Status possíveis: `candidate`, `in_experiment`, `production`, `archived`. Só uma versão de cada tipo é `production` por ambiente. As transições permitidas estão na seção 8.4.
- **AC-3.3** O artefato no registro é imutável: o serviço recusa carregar um modelo cujo hash não confere, e registra o erro.
- **AC-3.4** Mudar status, associar uma versão a uma variante ou publicar embeddings gera registro de auditoria, como no AC-6.1 da spec 001.
- **AC-3.5** O console lista as versões com métricas offline e status, e mostra em qual experimento cada uma está.
- **AC-3.7** O editor promove uma versão `in_experiment` para `production` no console, com confirmação explícita; a promoção arquiva a `production` anterior do mesmo tipo e ambiente e gera registro de auditoria (Q8). Leitor não promove (403).
- **AC-3.6** Uma versão cujo schema de features não bate com o das features online em uso não pode sair de `candidate`.

### US-4 — Embeddings no pgvector

Como plataforma, quero buscar os produtos mais próximos do perfil de um usuário em milissegundos.

- **AC-4.1** Publicar uma versão do two-tower grava os embeddings de todos os produtos em `product_embeddings`, chaveados pela versão do modelo, numa coluna `vector(64)` (D = 64, Q5) com índice HNSW de distância de cosseno. Embedding com outra dimensão é recusado.
- **AC-4.2** Duas versões de two-tower convivem: cada uma consulta só os próprios embeddings.
- **AC-4.3** A busca de candidatos devolve até K = 200 produtos (seção 8.3) e o recall da busca HNSW contra a busca exata fica acima de 0,95 no catálogo de teste.
- **AC-4.4** A extensão `vector` é habilitada por migration (`CREATE EXTENSION IF NOT EXISTS vector`).

### US-5 — Servir recomendações

Como app cliente, quero uma lista ordenada de produtos para um usuário, rápida e que nunca quebre a página.

- **AC-5.1** `POST /v1/recommendations` com API key válida, `userId`, `slot`, `limit` e `modelVersion` (opcional) responde 200 com até `limit` produtos ordenados, a versão de modelo usada e um `recommendationId`.
- **AC-5.2** O fluxo é: features online do usuário → torre de usuário em ONNX → busca no pgvector → features dos candidatos → ranqueador em ONNX → corte. Os K = 200 candidatos passam ao ranqueador, e os produtos que o usuário comprou nos últimos 30 dias saem da lista (seção 8.3, Q9).
- **AC-5.3** Usuário sem features (novo ou anônimo) recebe a lista de fallback por popularidade, e a resposta indica `fallback: 'cold_start'`.
- **AC-5.4** Se o modelo falhar, estourar o tempo limite ou não estiver carregado, a resposta é a lista de popularidade com `fallback: 'error'` e 200; o erro vai para log e métrica, nunca para a loja.
- **AC-5.5** O ambiente vem da API key, como no AC-2.4 da spec 002. API key inválida responde 401 no formato de `packages/schemas/errors.ts`.
- **AC-5.6** O serviço carrega as versões em `production` e `in_experiment` ao subir e troca de versão sem reiniciar quando o registro muda (sem derrubar requisições em curso).
- **AC-5.7** Pedir uma `modelVersion` desconhecida ou `archived` responde 404 com código próprio.

### US-6 — Dois modelos num experimento na loja

Como autor do projeto, quero que o Lever decida qual modelo cada usuário vê e meça qual é melhor.

- **AC-6.1** O editor associa cada variante de um experimento a uma versão de modelo (par two-tower + ranqueador) na tabela `experiment_variant_models` (Q2); o contrato das variantes e o SDK não mudam. Ao entrar em `running`, as versões associadas passam a `in_experiment`; a associação não muda com o experimento em `running`, como os pesos no AC-3.6 da spec 001.
- **AC-6.2** A loja pede a variante do experimento `reco-model` ao SDK e chama o serviço com a `modelVersion` associada a essa variante; quem decide o modelo é a loja, não o serviço (Q4). A exposição é registrada como em 002/AC-1.2.
- **AC-6.3** A home e a página de produto mostram a vitrine "Recomendados para você". Cada exibição envia um evento `reco_impression` por produto exibido e cada clique um `reco_click`, ambos com `recommendationId`, `productId`, `position`, `slot` e `modelVersion`.
- **AC-6.4** O seed cria o experimento `reco-model` com controle = modelo v1 (two-tower + ranqueador) e tratamento = modelo v2 (Q3); a popularidade é só o fallback. O seed cria também as métricas `reco_ctr` (`ratio`, clique ÷ impressão, primária) e conversão de compra (secundária), mais a taxa de erro de checkout como proteção (002/Q9).
- **AC-6.5** De ponta a ponta: o gerador de tráfego roda o `reco-model` na loja, o pipeline da spec 002 roda e o console mostra o resultado do experimento com o CTR por variante.
- **AC-6.6** A vitrine não atrasa a página: se o serviço não responder no tempo limite (NFR-002), a página renderiza sem a vitrine ou com a lista de popularidade em cache, e registra o motivo.

### US-7 — Tráfego com preferências aprendíveis

Como autor do projeto, quero dados sintéticos em que um modelo bom ganhe de um modelo ruim, para a demo provar algo.

- **AC-7.1** O gerador cria usuários com preferência latente por categoria e faixa de preço, e a probabilidade de clique e de compra depende da afinidade entre usuário e produto e da posição (viés de posição configurável).
- **AC-7.2** O cenário tem semente fixa e gera histórico de treino antes do experimento e tráfego durante o experimento.
- **AC-7.3** O gerador nunca usa a variante para decidir o comportamento: o efeito vem só da lista que o serviço devolveu.

## 5. Requisitos funcionais

| ID     | Requisito |
| ------ | --------- |
| FR-001 | O catálogo de produtos (~2.000 produtos sintéticos, por projeto, carregados pelo seed) fica no Postgres e é a fonte única para a loja, o treino e o serviço. |
| FR-002 | Um modelo dbt produz features de usuário e de produto; a versão offline fica no Iceberg e a online no Postgres, com paridade testada. |
| FR-003 | `ml/` treina o two-tower (PyTorch) e o ranqueador (LightGBM LambdaRank), exporta para ONNX (o ranqueador via `onnxmltools`) e calcula métricas offline contra a linha de base. |
| FR-004 | O registro de modelos guarda artefatos ONNX imutáveis no S3 local e metadados, métricas e status no Postgres. |
| FR-005 | Os embeddings de produtos de cada versão do two-tower ficam no pgvector, em `vector(64)`, com índice HNSW. |
| FR-006 | `services/recommendation` expõe `POST /v1/recommendations`, autenticado pela API key da spec 001, com geração de candidatos, ranqueamento em ONNX e fallback por popularidade. |
| FR-007 | Variantes de experimento são associadas a versões de modelo por uma tabela de associação, congelada enquanto o experimento está em `running`; a loja envia a `modelVersion` da variante. |
| FR-008 | A loja exibe recomendações dentro do experimento `reco-model` e envia `reco_impression` e `reco_click` pelo SDK. |
| FR-009 | O console mostra o registro de modelos, permite associar versões a variantes e promover uma versão para `production` com confirmação e auditoria. |
| FR-010 | O gerador de tráfego simula preferências latentes e viés de posição. |
| FR-011 | O comando do pipeline da spec 002 passa a gerar também as features offline e a carga das online. |

## 6. Requisitos não funcionais

| ID      | Requisito | Como medir |
| ------- | --------- | ---------- |
| NFR-001 | Serviço de recomendação: p99 abaixo de 50 ms e p50 abaixo de 15 ms com 200 req/s, K = 200 candidatos, local | k6 em `infra/k6/recommendation.js` |
| NFR-002 | A vitrine não aumenta o p95 da home da loja em mais de 20 ms; tempo limite da chamada de 150 ms | E2E da loja com e sem vitrine |
| NFR-003 | Busca HNSW com recall acima de 0,95 contra a busca exata e p99 abaixo de 10 ms com 10.000 produtos | Teste de integração com Testcontainers e catálogo sintético ampliado |
| NFR-004 | Paridade Python × ONNX: erro absoluto abaixo de 1e-4 | Fixtures geradas em `ml/` e teste Vitest no serviço |
| NFR-005 | Treino local dos dois modelos em menos de 15 minutos numa máquina de 8 núcleos sem GPU, com o cenário padrão | Execução cronometrada |
| NFR-006 | Troca de versão sem erro: zero respostas 5xx durante a recarga com 200 req/s | k6 durante a mudança de status no registro |
| NFR-007 | Cobertura de testes acima de 80% em `services/recommendation` (excluídas as partes do autor) | Relatório do Vitest |

## 7. Modelo de dados

### 7.1 Postgres (OLTP), em `packages/db`

Mesmas convenções das specs anteriores: `id` (uuid), `created_at` e `updated_at`.

| Tabela                   | Campos principais | Observação |
| ------------------------ | ----------------- | ---------- |
| `products`               | project\_id, product\_id (`prd-NNNN`), name, category, price\_cents, active | Única por projeto e product\_id. Tabela da plataforma, por projeto (Q6) |
| `model_versions`         | project\_id, kind (`two_tower`, `ranker`), version, artifact\_uri, artifact\_sha256, feature\_schema\_version, offline\_metrics (jsonb), data\_through, trained\_at | Única por projeto, tipo e versão |
| `model_deployments`      | model\_version\_id, environment\_id, status (`candidate`, `in_experiment`, `production`, `archived`) | Índice único parcial: um `production` por tipo e ambiente |
| `experiment_variant_models` | experiment\_id, variant\_key, two\_tower\_version\_id, ranker\_version\_id | Uma linha por variante; congelada em `running` (Q2) |
| `product_embeddings`     | model\_version\_id, product\_id, embedding `vector(64)` | `vector(64)`, HNSW `vector_cosine_ops` (Q5) |
| `user_features_online`   | environment\_id, user\_id, features (jsonb), feature\_schema\_version, data\_through | Carga em lote a partir da gold |
| `product_features_online`| environment\_id, product\_id, features (jsonb), feature\_schema\_version, data\_through | |

`audit_resource_type` ganha `model_version`. Migration habilita `CREATE EXTENSION vector` (a imagem `pgvector/pgvector:0.8.7-pg17` já está no compose).

### 7.2 Lakehouse (Iceberg)

| Camada | Tabela                  | Conteúdo | Partição |
| ------ | ----------------------- | -------- | -------- |
| gold   | `reco_interactions`     | Por usuário e produto: impressões, cliques, compras, com posição e timestamp | dia |
| gold   | `user_features`         | Features de usuário por `data_through` (seção 8.2) | data\_through |
| gold   | `product_features`      | Features de produto por `data_through` | data\_through |
| gold   | `ranker_training_set`   | Linhas (usuário, lista exibida, produto, rótulo de relevância) para o LambdaRank | dia |

## 8. Recomendação

**O ranqueamento e a lógica dos modelos de recomendação são reservados ao autor (AGENTS.md).** O agente cria assinaturas com `throw new Error('not implemented: reserved for author')` (em Python, `raise NotImplementedError('not implemented: reserved for author')`), os schemas, os testes derivados desta seção e o código ao redor.

### 8.1 Partes reservadas ao autor

| Parte | Onde | O que o agente entrega |
| ----- | ---- | ---------------------- |
| Arquitetura e treino do two-tower (torres, perda, amostragem de negativos) | `ml/lever_ml/two_tower.py` | Assinaturas, leitura das features, loop de exportação ONNX, testes de forma e de determinismo |
| Ranqueador: escolha das features, rótulos de relevância e hiperparâmetros do LambdaRank | `ml/lever_ml/ranker.py` | Assinaturas, harness de treino, cálculo de NDCG/recall, testes |
| Definição das features (quais, janelas, normalização) | modelos dbt `user_features` e `product_features` (SQL marcado como do autor) | Esqueleto dos modelos, testes de qualidade, carga online e teste de paridade |
| Lógica de ranqueamento no serving: montar o vetor de features do candidato, regras de negócio (excluir comprados, diversidade) e corte | `services/recommendation/src/ranking.ts` | Assinatura `rankCandidates(input): RankedList`, tipos, testes a partir dos AC-5.2 e 8.3 |
| Lista de popularidade (fórmula e janela) | `services/recommendation/src/popularity.ts` | Assinatura e testes |
| Uso de K e D dentro dos modelos | código do autor | K = 200 e D = 64 já decididos (Q5, Q9); o agente os expõe como constantes validadas por Zod, e D fica fixo na coluna `vector(64)` |

Fora dessa lista é código do agente: rota, carga de modelos, sessão ONNX, consulta ao pgvector, registro, console, loja, eventos, gerador e observabilidade.

### 8.2 Features (direção inicial; a definição final é do autor, seção 8.1)

- Usuário: contagem de visualizações, adições ao carrinho e compras por categoria (14 e 30 dias), ticket médio, dias desde a última compra.
- Produto: categoria, preço, popularidade recente (visualizações e compras em 7 dias), CTR de recomendação.
- Todas versionadas por `feature_schema_version`.

### 8.3 Regras de negócio (aprovadas, Q9)

- K = 200 candidatos, como na ideação; `limit` padrão 8 e máximo 20. Fixos nesta fase; configuráveis em spec futura.
- Excluir produtos comprados nos últimos 30 dias.
- Sem regras de diversidade nesta fase.

### 8.4 Ciclo de vida do modelo

```
candidate ──(associado a variante + experimento running)──▶ in_experiment
in_experiment ──(editor promove)──▶ production      (o production anterior vira archived)
in_experiment ──(experimento termina sem promover)──▶ candidate
candidate | production ──(editor arquiva)──▶ archived   (production só se houver outro production)
```

A promoção é manual nesta fase, feita pelo editor no console com confirmação e auditoria (Q8, AC-3.7); a 004 traz a sugestão pelo agente.

### 8.5 Validação

- Paridade ONNX (AC-2.3), determinismo (AC-2.4) e superioridade sobre popularidade nos dados sintéticos (AC-2.5).
- Experimento A/A de recomendação: o mesmo modelo nas duas variantes não acusa diferença de CTR (usa a estatística da 002).
- Teste de vazamento temporal (AC-1.5).

## 9. Decisões que viram ADR

| ADR     | Pergunta | Direção inicial |
| ------- | -------- | --------------- |
| ADR-011 | Onde ficam os embeddings e a busca vetorial? | pgvector com HNSW no mesmo Postgres. Catálogo pequeno, sem serviço vetorial extra. |
| ADR-012 | Como servir os modelos? | ONNX no Node com onnxruntime-node, dentro de `services/recommendation`; sem servidor de modelos em Python. |
| ADR-013 | Registro de modelos | Artefato imutável no S3 local (SeaweedFS) endereçado por hash, metadados e status no Postgres; MLflow descartado para não somar um serviço. Vira S3 de verdade na 005. |
| ADR-014 | Feature store | Mesmo modelo dbt para offline (Iceberg) e online (Postgres), carga em lote; sem Feast. |
| ADR-015 | Como o experimento escolhe o modelo? | Tabela de associação variante → versão (Q2); a loja lê a variante no SDK e envia a `modelVersion` (Q4). |

> A numeração parte de 011 porque a 008 está reservada (estatística) e a 011 da spec 002 saiu com as camadas.

## 10. Contratos

Os schemas Zod ficam em `packages/schemas`.

**Recomendação**

```
POST /v1/recommendations
Authorization: Bearer <api key>
{ userId, slot: 'home' | 'product_page', limit?: 1..20, modelVersion?: string, contextProductId?: string }
→ 200 { recommendationId, modelVersion, fallback: null | 'cold_start' | 'error',
        items: [{ productId, score, position }] }
→ 400 | 401 | 404 (modelVersion desconhecida) | 429   no formato de erro da spec 001
```

**Eventos novos (track, contrato da spec 002 sem mudança)**

```
reco_impression  properties: { recommendationId, productId, position, slot, modelVersion }
reco_click       properties: { recommendationId, productId, position, slot, modelVersion }
```

**Versão de modelo (registro)**

```
{ kind: 'two_tower' | 'ranker', version, artifactUri, artifactSha256, featureSchemaVersion,
  offlineMetrics: Record<string, number>, dataThrough, status }
```

**Variante → modelo**

```
{ experimentKey, variantKey, twoTowerVersion, rankerVersion }
```

## 11. Observabilidade

- **Recomendação:** latência por etapa (features, torre de usuário, pgvector, ranqueador, total), taxa de fallback por motivo, versões carregadas, erros de carga, idade das features online, distribuição dos scores por versão.
- **Treino:** duração, métricas offline por versão (expostas pelo registro).
- **Loja:** chamadas à recomendação, tempo limite estourado, vitrine omitida.
- **Traces:** da loja ao serviço, ao Postgres (features e pgvector) e às sessões ONNX.
- **Dashboard** `Lever / Recomendação` em `infra/grafana/dashboards/`, com latência por etapa, fallback, scores e drift simples das features (média e desvio por feature ao longo do tempo).

## 12. Plano de worktrees

| Ordem | Worktree        | Escopo | Quem |
| ----- | --------------- | ------ | ---- |
| 0     | `base-003`      | `packages/schemas` (recomendação, versão de modelo, variante → modelo, eventos `reco_*`), `packages/db` (tabelas da 7.1, extensão `vector`, seed de `products` e do `reco-model`), migration, `.env.example` | Agente, revisado pelo autor |
| 1     | `ml`            | `ml/`: projeto Python, harness de treino, exportação ONNX, métricas offline, fixtures de paridade, publicação no registro | **Autor** nos modelos (o agente entrega harness, assinaturas e testes) |
| 1     | `features`      | `data/dbt` (gold de interações, features e conjunto de treino), carga online em `services/pipeline`, teste de paridade | Agente; definição das features é do **autor** |
| 1     | `recommendation`| `services/recommendation`: rota, auth, carga e recarga de modelos, ONNX, pgvector, fallback, métricas e traces | Agente; `ranking.ts` e `popularity.ts` são do **autor** |
| 1     | `console-003`   | Registro de modelos e associação variante → modelo | Agente |
| 1     | `traffic-003`   | `services/traffic`: preferências latentes, viés de posição, cenário `reco-model` | Agente |
| 2     | `store-003`     | Loja: vitrine, chamada ao serviço por variante, eventos `reco_*`, fallback | Agente (depende de `recommendation`) |
| 3     | `quality-003`   | k6 da recomendação, E2E de ponta a ponta (AC-6.5), A/A de recomendação, dashboard, medições no README | Agente, revisado pelo autor |

A worktree 0 termina antes das demais e é a única que cria migration até a ordem 1 terminar. As de ordem 1 rodam em paralelo; `recommendation` pode avançar com modelos ONNX de teste até o `ml` do autor estar pronto. `store-003` depende de `recommendation`; `quality-003` depende de todas e do código do autor em `ml`, `features` e `ranking.ts`.

## 13. Decisões resolvidas

Todas aprovadas pelo autor em 04/12/2026 com a recomendação original; na Q5, D = 64. Os IDs Q1 a Q9 ficam como referência para planos e ADRs.

| #   | Questão | Decisão | Onde se reflete |
| --- | ------- | ------- | --------------- |
| Q1  | Catálogo de 24 produtos × 200 candidatos | Ampliar o gerador determinístico do catálogo para ~2.000 produtos sintéticos, mantendo os 24 ids atuais | Escopo, AC-1.1, FR-001 |
| Q2  | Como a variante aponta para o modelo | Tabela `experiment_variant_models` no Postgres, lida pelo serviço; sem payload nas variantes nem mudança no SDK | AC-6.1, FR-007, 7.1, ADR-015 |
| Q3  | Quais são os dois modelos | Two-tower + ranqueador v1 × v2, com A/A de recomendação; popularidade só como fallback | AC-6.4, 8.5 |
| Q4  | Quem decide o modelo | A loja lê a variante no SDK e envia `modelVersion`; a exposição fica no app | AC-6.2, FR-007, ADR-015 |
| Q5  | Dimensão dos embeddings | Fixa por migration: D = 64, coluna `vector(64)` | AC-4.1, FR-005, 7.1, 8.1 |
| Q6  | Escopo de `products` | Tabela da plataforma por projeto; nesta fase só carregada pelo seed, sem API de ingestão | Escopo, AC-1.1, 7.1 |
| Q7  | Exportação do ranqueador | LightGBM LambdaRank exportado via `onnxmltools`, com o teste de paridade (AC-2.3) como garantia | AC-2.1, FR-003 |
| Q8  | Onde promover para `production` | Console, com confirmação e auditoria | Escopo, AC-3.7, FR-009, 8.4 |
| Q9  | K e exclusão de comprados | K = 200 e exclusão dos comprados nos últimos 30 dias como padrão fixo; configurável em spec futura | AC-2.2, AC-4.3, AC-5.2, 8.3, NFR-001 |
| Q10 | Como uma compra aponta para produtos | O evento `purchase` ganha `productIds[]` (mudança em `packages/schemas` e na loja, na `store-003`); `stg_reco_events` desaninha a lista. Decidido pelo autor em 05/12/2026 | FR-002, FR-008, plan-features D6 |
