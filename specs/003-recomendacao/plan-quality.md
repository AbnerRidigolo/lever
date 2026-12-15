# Plano — Spec 003, etapa `quality-003` (worktree de ordem 3)

> **Para agentes:** use a skill `superpowers:subagent-driven-development` (recomendada) ou `superpowers:executing-plans` para executar este plano tarefa a tarefa. Os passos usam caixas (`- [ ]`) para acompanhar o progresso.

| Campo       | Valor                                                                                                                                                                                                                                                          |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Spec        | `specs/003-recomendacao/spec.md` (aprovada em 04/12/2026; Q10 em 05/12/2026)                                                                                                                                                                                   |
| Etapa       | `quality-003` (seção 12, ordem 3): k6 da recomendação, E2E de ponta a ponta (AC-6.5), A/A de recomendação, dashboard, medições no README                                                                                                                       |
| Status      | Aprovado pelo autor em 09/12/2026 (D1 a D10 como recomendado, inclusive D1)                                                                                                                                                                                    |
| Escopo      | `infra/grafana/dashboards`, `infra/k6`, `infra/lakehouse` (script novo), `apps/store/e2e`, `apps/console/e2e`, `services/traffic` (cenários e modo loja, D3), `.github/workflows/ci.yml`, `README.md`; nada em `packages/schemas`/`packages/db`, sem migration |
| Depende de  | Todas as worktrees de ordem 0 a 2 mescladas (estão em `main`) **e** do código do autor (seção 6)                                                                                                                                                               |
| Desbloqueia | Fechamento da spec 003                                                                                                                                                                                                                                         |

**Objetivo:** provar a spec 003 de ponta a ponta com o que já existe, deixar pronto (e comprovadamente bloqueado só pelo autor) o que depende do código reservado, e registrar as medições.

## Estado do repositório (inspecionado em 08/12/2026, `main` = `650fbf3`)

| Peça do autor                                   | Arquivo                                                 | Estado                                                                                                                            |
| ----------------------------------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Two-tower e ranqueador (treino, ONNX, métricas) | `ml/`                                                   | **Ausente**: só `ml/README.md` ("Ainda não implementado"). Nem o harness da worktree `ml` existe; não há `pnpm ml:train`          |
| Features de usuário/produto                     | `data/dbt/models/gold/reco/{user,product}_features.sql` | Stub: `raise_compiler_error('not implemented: reserved for author')` com `features_author_ready=true`; com `false` devolvem vazio |
| Rótulo de relevância                            | `data/dbt/macros/reco_relevance.sql`                    | Stub: devolve `null`                                                                                                              |
| Ranqueamento no serving                         | `services/recommendation/src/ranking.ts`                | Stub (`throw`)                                                                                                                    |
| Popularidade                                    | `services/recommendation/src/popularity.ts`             | Stub (`throw`)                                                                                                                    |
| Estatística da 002 (analisa o `reco-model`)     | `packages/stats/src/*.ts`                               | Stub (9 arquivos)                                                                                                                 |
| Atribuição/avaliação de variantes               | `packages/evaluation/src/{assignment,evaluation}.ts`    | Stub                                                                                                                              |

Já existem e **não** são refeitos aqui: `infra/k6/recommendation.js` (cenários `load` NFR-001 e `reload` NFR-006, da worktree `recommendation`), `infra/k6/README.md`, o dashboard `lever-decision.json` com o teste de nomes de métrica da 001, o cenário `services/traffic/scenarios/reco-model.json` (modo `sdk`), o E2E da vitrine com serviço falso (`apps/store/e2e/recommendations.spec.ts`, `fake-reco.ts`), o E2E do registro no console (`apps/console/e2e/models.spec.ts`), os modelos ONNX de teste escritos à mão (`services/recommendation/test/fixtures/build-models.ts`), a config `vitest.author.config.ts` (testes do autor fora do `pnpm test`) e `data/dbt/scripts/test-reco-gold.sh` (paridade com `RECO_AUTHOR_READY=1`).

Consequência prática: **com os stubs atuais, toda resposta do serviço cai em fallback** (sem features online → `cold_start` → `popularity.ts` lança → o serviço precisa de lista de popularidade). Por isso o plano mede e testa o caminho do modelo com os modelos ONNX de teste e um `ranking`/`popularity` injetados **só nos testes e no k6 de bancada** (D2), nunca no código de produção.

## Restrições globais

- **Nada reservado ao autor é implementado.** Nenhuma linha em `ranking.ts`, `popularity.ts`, `ml/lever_ml/*`, SQL das features, `reco_relevance.sql`, `packages/stats`, `packages/evaluation`. Dublês de teste para eles vivem só em `test/`/`e2e/` e são nomeados `fake*`.
- Testes que dependem do autor seguem a convenção existente: em `test/author/**/*.author.test.ts` (fora do `pnpm test`, rodados por `test:author`) ou, em scripts shell, atrás de `RECO_AUTHOR_READY=1`, como `test-reco-gold.sh`. Sem `it.skip` solto.
- **CI não depende da velocidade do runner nem de pré-requisitos de build opcionais**: nenhuma meta de latência é assertada no CI; latência só é anotada (Playwright `testInfo.annotations`) ou medida manualmente (k6). Testes de CI não exigem `ml/`, k6 nem imagens Spark além das que o job `pipeline` já constrói.
- `packages/schemas` e `packages/db`: nenhuma mudança. Se surgir necessidade, para e vira pergunta.
- Testes citam IDs com prefixo: `it('003/AC-6.5: ...')`, `test('003/NFR-002: ...')`.
- Código e commits em inglês; plano, README e comentários de dashboard em português onde já é o costume.
- Ambiente local deste repositório: `pnpm install --offline` na raiz e `npx` dentro do pacote (pnpm da raiz quebrado); Docker com `dockerd` iniciado e `TESTCONTAINERS_HOST_OVERRIDE=127.0.0.1`; Playwright com `/opt/pw-browsers/chromium` e `--trace off`.

## Foco da revisão

1. Nada do autor foi escrito, nem disfarçado de fixture.
2. O que roda no CI é determinístico e não mede tempo.
3. O que está bloqueado pelo autor está bloqueado num único lugar e liga com uma variável (`RECO_AUTHOR_READY=1`), com mensagem clara.
4. O dashboard só usa métricas que o serviço e a loja registram de fato.

---

## 1. Decisões (aprovadas em 09/12/2026)

Todas as decisões abaixo foram aprovadas pelo autor como recomendado, inclusive a D1 (métrica de drift em `services/pipeline` `features-sync`, fora do escopo nominal).

- **D1 (aprovada) — Drift das features no dashboard (seção 11).** O serviço não expõe estatísticas por feature, e quais features existem é do autor. **Recomendação:** painel de drift alimentado por uma métrica nova `lever_reco_online_feature_stat{feature, stat="mean"|"stddev", kind}` publicada pela carga online (`services/pipeline` `features-sync`), que já tem as linhas em mão; é genérica (itera as chaves do `jsonb`), não define feature. Muda `services/pipeline` (fora do escopo nominal): pedir autorização. Alternativa: painel de drift lendo a gold via Trino no Grafana (datasource novo), mais pesado.
- **D2 (aprovada) — Como medir NFR-001/NFR-006 e rodar o E2E sem o autor.** **Recomendação:** um modo de bancada no serviço só para medição seria código de produção ligado ao autor; em vez disso, (a) agora: medir NFR-001/006 contra o serviço real com os modelos ONNX de teste, registrando no README como "referência (fallback, sem ranqueamento do autor)", e (b) a medição oficial fica para quando `ranking.ts`/`popularity.ts` existirem (re-rodar os mesmos comandos). Nada de injetar dublê no processo do serviço.
- **D3 (aprovada) — Modo loja do `reco-model` no gerador (plan-traffic D5).** Ficou para `store-003`/`quality-003` e a `store-003` não fez. **Recomendação:** fazer aqui, em `services/traffic/src/drivers/store.ts`: ler a vitrine renderizada (`data-testid="reco-card"`, `data-slot`), decidir clique pelo modelo de preferência existente e seguir o link de clique da loja. Mantém o AC-7.3 (comportamento não olha a variante). O E2E de ponta a ponta usa o modo `sdk` (padrão, rápido) e um teste curto do modo `store`.
- **D4 (aprovada) — Registrar modelos v1/v2 para o E2E sem o `ml`.** Não há `ml/` nem publicação no registro. **Recomendação:** script de teste `infra/lakehouse/reco-register-test-models.ts` (executado com `tsx`) que reaproveita `build-models.ts` para gravar dois pares ONNX de teste no SeaweedFS, as linhas de `model_versions`/`model_deployments`, embeddings `vector(64)` determinísticos e `experiment_variant_models`, marcados como versões `test-v1`/`test-v2`. Só para E2E e bancada; quando o `ml` existir, o script passa a chamar a publicação real.
- **D5 (aprovada) — Até onde vai o E2E de ponta a ponta (AC-6.5) hoje.** A tela de resultados precisa da estatística do autor. **Recomendação:** `infra/lakehouse/reco-e2e.sh` roda sempre até a gold (`experiment_variant_stats` tem `reco_impression` e `reco_click` por variante, com valores conferidos contra o relatório do gerador); a etapa "console mostra CTR por variante" (Playwright em `apps/console/e2e/reco-results.spec.ts`) só roda com `RECO_AUTHOR_READY=1`, porque depende de `packages/stats`, das features e do ranqueamento.
- **D6 (aprovada) — Entra no CI?** **Recomendação:** sim, como passo novo no job `pipeline` (que já tem a stack), sem `RECO_AUTHOR_READY`: valida o caminho até a gold em ~minutos. Se ficar acima de 10 min, vira job separado só em `push` para `main`.
- **D7 (aprovada) — A/A de recomendação (seção 8.5).** **Recomendação:** cenário `services/traffic/scenarios/reco-aa.json` (mesmo par nas duas variantes) e dois testes: (i) no CI, um teste do gerador com serviço falso que devolve a mesma lista para as duas variantes e prova que as taxas observadas de clique por variante ficam dentro de um intervalo fixo calculado da semente (sem estatística do autor, só contagem); (ii) em `services/traffic/test/author/reco-aa.author.test.ts`, a mesma execução analisada por `packages/stats` (`compare`/`ratio`) exigindo "sem diferença significativa", rodado por `test:author`.
- **D8 (aprovada) — NFR-002 (p95 da home com e sem vitrine).** Nenhuma worktree mediu. **Recomendação:** `apps/store/e2e/reco-latency.spec.ts` carrega a home N=50 vezes com o serviço falso em `up` e com a vitrine desligada (modo `down` do fake), calcula os p95 e grava como anotação `NFR-002`; **não** asserta a meta no CI. Uma variável `MEASURE_NFR=1` ativa a asserção (delta < 20 ms) para a medição manual registrada no README.
- **D9 (aprovada) — NFR-005 (treino < 15 min) e AC-2.x.** Dependem inteiramente do `ml`. **Recomendação:** fora desta etapa; a linha fica "pendente (autor)" no README. Não crio harness de `ml` aqui (é escopo da worktree `ml`).
- **D10 (aprovada) — Versão do k6 e do Grafana.** **Recomendação:** as mesmas da 001 (k6 `v2.2.0`, Grafana `13.2.4`), sem dependência nova.

## 2. Arquivos

| Arquivo                                                                                     | Mudança                                                     |
| ------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `infra/grafana/dashboards/lever-recommendation.json`                                        | Novo: `Lever / Recomendação`                                |
| `infra/grafana/dashboards/*.test.ts` ou teste existente de nomes de métrica                 | Estendido para o dashboard novo                             |
| `services/pipeline/src/features-sync.ts` (+ métricas)                                       | Só com D1 aprovada                                          |
| `services/traffic/src/drivers/store.ts`, `services/traffic/test/*`                          | Modo loja do `reco-model` (D3) e A/A (D7)                   |
| `services/traffic/scenarios/reco-aa.json`                                                   | Novo (D7)                                                   |
| `services/traffic/test/author/reco-aa.author.test.ts`, `vitest.author.config.ts` do traffic | Novo (D7 ii)                                                |
| `infra/lakehouse/reco-register-test-models.ts`, `infra/lakehouse/reco-e2e.sh`               | Novo (D4, D5)                                               |
| `apps/console/e2e/reco-results.spec.ts`                                                     | Novo, só com `RECO_AUTHOR_READY=1` (D5)                     |
| `apps/store/e2e/reco-latency.spec.ts`                                                       | Novo (D8)                                                   |
| `infra/k6/README.md`                                                                        | Seção de execução da recomendação com modelos de teste (D2) |
| `.github/workflows/ci.yml`                                                                  | Passo `Reco e2e` no job `pipeline` (D6)                     |
| `README.md`                                                                                 | Medições da spec 003                                        |

### Notas da execução (09/12/2026)

- `infra/prometheus/prometheus.yml` ganhou o job `recommendation` (porta 4300), para o dashboard ter dados.
- `services/recommendation/scripts/register-test-models.ts` guarda a lógica da D4 (o `infra/lakehouse/reco-register-test-models.ts` é só a entrada `tsx`, pois `infra/` não resolve pacotes do workspace). A opção `--start` coloca o `reco-model` em `running` como o console faz, sem a checagem da AC-3.6; só para testes.
- **Painéis de drift:** o `features-sync` roda em lote e o Prometheus não o raspa. A métrica `lever_reco_online_feature_stat` só é enviada quando `PIPELINE_PUSHGATEWAY_URL` aponta para um Prometheus Pushgateway, que não está no compose (D10: sem dependência nova). Para alimentar os painéis: suba um Pushgateway (por exemplo `prom/pushgateway`), adicione-o como alvo de scrape com `honor_labels: true` em `infra/prometheus/prometheus.yml` e rode `pnpm pipeline:run` com `PIPELINE_PUSHGATEWAY_URL`. Sem isso os painéis ficam vazios.

## 3. Tarefas

Cada tarefa é um commit, com teste primeiro (vermelho → verde).

### T1 — `feat(grafana): add the Lever / Recomendação dashboard`

- [ ] Teste primeiro: estender o teste de nomes de métrica da 001 para ler `lever-recommendation.json` e exigir que toda série consultada exista no registro de `services/recommendation/src/metrics.ts` (e da loja, para o painel de vitrine). Falha sem o arquivo.
- [ ] Painéis (seção 11): latência por etapa (`lever_reco_stage_duration_seconds` por `stage`, p50/p99), taxa de fallback por motivo (`fallbacks_total` por `reason`), versões carregadas (`loaded_models`), erros de carga e de registro, idade das features (`feature_age_seconds`), distribuição de scores por versão (`scores`), chamadas/tempo limite/vitrine omitida da loja.
- [ ] Conferir que o Grafana do compose carrega sem erro (`/api/dashboards/uid/...`).
- Cobre: seção 11 (dashboard), 003/AC-1.4 (painel de idade).

### T2 — `feat(pipeline): expose online feature mean and stddev for drift` _(D1 aprovada)_

- [ ] Teste (Testcontainers, fake Trino existente): após `features-sync`, `/metrics` tem `lever_reco_online_feature_stat` com média e desvio corretos para as chaves da fixture; nenhuma chave é fixada no código.
- [ ] Painel de drift no dashboard de T1 e extensão do teste de nomes.
- Cobre: seção 11 (drift simples).

### T3 — `feat(traffic): read the store showcase in store mode for reco-model`

- [ ] Testes primeiro (`services/traffic/test`): com HTML fixo da vitrine, o driver extrai itens/posição/slot, clica segundo o modelo de preferência e segue o link de clique; a decisão nunca lê a variante (003/AC-7.3); modo `store` deixa de recusar o `reco-model`.
- Cobre: 003/AC-6.5 (gerador na loja), 003/AC-7.3, FR-010 (parte loja).

### T4 — `test(traffic): reco A/A scenario`

- [ ] `reco-aa.json` (mesma versão nas duas variantes).
- [ ] `it('003/8.5: reco A/A sends the same list to both variants and click rates match within the seeded bound')` com serviço falso determinístico; só contagens.
- [ ] `test/author/reco-aa.author.test.ts`: `it('003/8.5: reco A/A shows no significant CTR difference (author stats)')` usando `packages/stats`; config `vitest.author.config.ts` e script `test:author` no traffic, como no serviço.
- Cobre: seção 8.5 (A/A).

### T5 — `test(lakehouse): register test models for end-to-end runs`

- [ ] `reco-register-test-models.ts` (D4), idempotente, com teste de integração (Testcontainers + SeaweedFS do serviço) que confere registro, hash, embeddings `vector(64)`, associação v1/v2 e auditoria.
- Cobre: apoio a 003/AC-6.1, AC-6.4, AC-6.5; NFR-001/006 (bancada).

### T6 — `test(e2e): run reco-model end to end up to the gold`

- [ ] `infra/lakehouse/reco-e2e.sh`: migrate + seed, registrar modelos de teste, colocar `reco-model` em `running`, subir `services/recommendation`, rodar `pnpm traffic:run --scenario reco-model.json --mode sdk` com run id, `pnpm pipeline:run`, e conferir via Trino que `reco_impression`/`reco_click` por variante batem com o relatório do gerador e que a segunda execução é idêntica.
- [ ] Com `RECO_AUTHOR_READY=1`: roda também `test-reco-gold.sh` (paridade, TODO da `features`) e `apps/console/e2e/reco-results.spec.ts` (`test('003/AC-6.5: console shows reco-ctr per variant')`).
- [ ] Passo no CI (D6), sem `RECO_AUTHOR_READY`.
- Cobre: 003/AC-6.5 (até a gold agora; console com o autor), FR-011, 003/AC-1.3 (paridade, com o autor).

### T7 — `test(store): measure home p95 with and without the showcase`

- [ ] `reco-latency.spec.ts` (D8), anotação `NFR-002`; asserção só com `MEASURE_NFR=1`.
- Cobre: NFR-002.

### T8 — `docs: record spec 003 measurements`

- [ ] Rodar localmente: k6 `load` e `reload` (D2, alterando status no registro durante o `reload`), cobertura de `services/recommendation` (NFR-007), teste HNSW (NFR-003), `reco-latency` com `MEASURE_NFR=1`.
- [ ] `README.md`: tabela "Medições da spec 003" no formato da 001 (meta, como, resultado, data, commit, status), com NFR-001/006 como "referência (fallback)" até o autor, NFR-004/005 "pendente (autor)". Seção de k6 em `infra/k6/README.md`.
- Cobre: NFR-001 a NFR-007 (registro).

## 4. Cobertura da spec nesta etapa

| Item                                   | Onde                   | Estado após esta etapa                                     |
| -------------------------------------- | ---------------------- | ---------------------------------------------------------- |
| 003/AC-6.5                             | T3, T5, T6             | Até a gold no CI; console com `RECO_AUTHOR_READY=1`        |
| Seção 8.5 (A/A)                        | T4                     | Contagens no CI; estatística em `test:author`              |
| Seção 11 (dashboard, drift)            | T1, T2                 | Dashboard completo; drift depende de D1                    |
| 003/AC-1.3 (paridade de ponta a ponta) | T6                     | Com o autor (features)                                     |
| 003/AC-7.3 (modo loja)                 | T3                     | Coberto                                                    |
| NFR-001, NFR-006                       | T8 (k6 existente)      | Referência agora; oficial com `ranking.ts`/`popularity.ts` |
| NFR-002                                | T7, T8                 | Medido                                                     |
| NFR-003, NFR-007                       | T8 (testes existentes) | Medido e registrado                                        |
| NFR-004, NFR-005, US-2                 | —                      | Pendente (autor, `ml`), D9                                 |
| FR-011                                 | T6                     | Coberto (passos rodam; features vazias até o autor)        |

## 5. Execução

Ordem: T1 → T2 (se D1) → T3 → T4 → T5 → T6 → T7 → T8. Antes do PR: `lint`, `typecheck`, `test`, `test:e2e` e `reco-e2e.sh` locais; rebase em `main`.

## 6. O que depende do autor

| Bloqueio                                                                                           | Código do autor                             | Como fica marcado                                                                                          |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Caminho do modelo com ranqueamento real (NFR-001/006 oficiais, E2E com recomendações não-fallback) | `ranking.ts`, `popularity.ts`               | README "referência"; testes do serviço já em `test/author`                                                 |
| Features online não vazias, paridade (AC-1.3)                                                      | `user_features.sql`, `product_features.sql` | `RECO_AUTHOR_READY=1` em `reco-e2e.sh`/`test-reco-gold.sh`                                                 |
| Rótulo do ranqueador                                                                               | `reco_relevance.sql`                        | Idem                                                                                                       |
| Modelos v1/v2 reais, NFR-004/005, AC-2.x                                                           | `ml/` (nem o harness existe)                | Modelos de teste (D4); README "pendente"                                                                   |
| Resultado no console, A/A estatístico                                                              | `packages/stats`                            | `RECO_AUTHOR_READY=1`; `test:author`                                                                       |
| Atribuição de variante                                                                             | `packages/evaluation`                       | Sem ela o SDK devolve o padrão; o E2E até a gold usa o que o gerador da 002 já usa (mesmo bloqueio da 002) |

## 7. Perguntas para o autor

Respondidas em 09/12/2026:

1. ~~D1 autoriza mudar `services/pipeline` para a métrica de drift?~~ **Sim.** A métrica `lever_reco_online_feature_stat` entra em `features-sync` (T2).
2. ~~Com `packages/evaluation` ainda stub, o E2E até a gold terá exposições só na variante padrão. Aceita que o T6 confira só "os números da gold batem com o gerador" até a atribuição existir?~~ **Sim.** Enquanto `packages/evaluation` for stub, o T6 confere só que a gold bate com o relatório do gerador. Nota da execução: com o stub, o SDK devolve `null` para todo usuário (não cai na variante padrão), então **nenhuma variante recebe dados**; o `reco-e2e.sh` afirma explicitamente zero por variante (rótulo "evaluation stub") e passa a comparar com o relatório quando houver atribuição. A checagem por variante da D5 usa `experiment_user_metrics` da métrica `reco-ctr` dos usuários da execução (o relatório só tem totais) e confere que `experiment_variant_stats` é a soma dessas linhas (a tabela agrega todos os usuários do experimento, não só os da execução).
