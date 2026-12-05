# Plano — Spec 003, etapa `console-003` (worktree de ordem 1)

> **Para agentes:** use a skill `superpowers:subagent-driven-development` (recomendada) ou `superpowers:executing-plans` para executar este plano tarefa a tarefa. Os passos usam caixas (`- [ ]`) para acompanhar o progresso.

| Campo       | Valor                                                                                                                                                                |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Spec        | `specs/003-recomendacao/spec.md` (aprovada em 04/12/2026, Q1 a Q9 como recomendado, D = 64)                                                                          |
| Etapa       | `console-003` (seção 12, ordem 1): registro de modelos, associação variante → modelo e promoção para `production`                                                    |
| Status      | Rascunho, aguardando aprovação do autor (D1 a D8)                                                                                                                    |
| Escopo      | `apps/console` (`src/server`, `src/app`, `src/components`, `test/`, `e2e/`)                                                                                          |
| Depende de  | `base-003` mesclada (`model_versions`, `model_deployments`, `experiment_variant_models`, `canTransitionModelStatus`, `model_version` auditado, seed do `reco-model`) |
| Desbloqueia | `quality-003` (E2E de ponta a ponta, AC-6.5) e o cenário `reco-model` da `traffic-003`                                                                               |

**Objetivo:** dar ao console, sem tocar em `packages/schemas`, `packages/db` nem criar migration:

- a lista e o detalhe das versões de modelo, com métricas offline, status por ambiente e experimento em que cada uma está (AC-3.5);
- a associação de cada variante de um experimento a um par two-tower + ranqueador, congelada em `running` (AC-6.1);
- a passagem automática `candidate → in_experiment` ao iniciar o experimento e `in_experiment → candidate` ao concluí-lo sem promover (8.4);
- a promoção manual para `production` com confirmação explícita, arquivando a anterior, e o arquivamento manual (AC-3.7, 8.4);
- auditoria de toda mudança de status e associação (AC-3.4) e 403 para o Leitor.

Nada aqui é reservado ao autor: não há modelo, ranqueamento nem estatística. O resultado do `reco-model` (CTR por variante) usa a página de resultados da 002 sem mudança.

**Arquitetura:**

- **Serviço.** Um arquivo novo `src/server/models.ts` segue o padrão de `src/server/metrics.ts` e `experiments.ts`: leituras com `requireRole(ctx, where, 'viewer')` e mutações com `runMutation(ctx, where, 'editor', ...)`, que já faz checagem de papel, transação e `audit_log` (FR-009 da 001). Entradas validadas com Zod (`variantModelSchema` e schemas locais de formulário em `src/lib/form.ts`); erros como `DomainError` (`forbidden`, `conflict`, `not_found`).
- **Transições.** Toda mudança de status passa por `canTransitionModelStatus` de `packages/schemas`; as condições que dependem do estado (outro `production` existe, schema de features bate) ficam em `models.ts`. O índice único parcial `model_deployments_one_production_idx` é a última defesa contra corrida; a promoção trava as linhas com `FOR UPDATE` como `loadForChange` faz.
- **Ligação com o experimento.** `transitionExperiment` (em `experiments.ts`) chama, dentro da mesma `Mutation`, `syncVariantModelStatuses(tx, ...)`: ao entrar em `running` num ambiente, as versões associadas viram `in_experiment` nesse ambiente; ao ir para `completed`, as que continuam `in_experiment` voltam a `candidate`.
- **UI.** Server Components por padrão: `projects/[slug]/models/page.tsx` (lista), `models/[id]/page.tsx` (detalhe, histórico e ações), seção "Modelos por variante" em `experiments/[id]/page.tsx`. Mutações por Server Actions em `src/app/actions/models.ts` via `runAction`, com `ActionForm`. `LockNotice` ganha uma prop de texto para o caso "associação congelada". Link "Modelos" no `layout.tsx`.

## Restrições globais

- TypeScript estrito, sem `any`, exports nomeados (`export default` só em `page.tsx`).
- **Escopo só em `apps/console`.** Nada em `packages/schemas`, `packages/db`, sem migration. Se algo faltar nesses pacotes, vira decisão aqui (D7) e a mudança é descrita no resumo, não feita.
- `audit_action` só tem `create`, `update`, `delete`: promoção, arquivamento e mudança automática de status são `update` em `model_version`, com `before`/`after` trazendo `{ environment, status }` (D3).
- Nenhum registro de versão nem upload de artefato pelo console: quem cria `candidate` é a `ml` (AC-3.1). Publicação de embeddings é auditada pela `ml`/`recommendation`.
- Testes citam o ID com prefixo: `it('003/AC-3.7: ...')`. Integração com Postgres real via Testcontainers (`test/global-setup.ts`, `test/helpers.ts`), nunca mock do banco. E2E com Playwright e `e2e/prepare-db.ts`.
- Código e commits em inglês; plano e textos da UI em português.

## Foco da revisão

1. **Promoção atômica.** Arquivar a `production` anterior e promover a nova acontecem na mesma transação, com a anterior atualizada primeiro para não violar o índice parcial; um teste concorrente tenta duas promoções do mesmo tipo e ambiente.
2. **Congelamento.** Nenhuma associação muda com o experimento em `running` em algum ambiente (mesma regra de `isRunningAnywhere`).
3. **Leitor recebe 403** em todas as Server Actions de modelo, não só tem os botões escondidos.
4. **Experimentos da 001/002 intactos.** Experimentos sem associação continuam iniciando e concluindo como antes.

---

## 1. Decisões que preciso que você aprove

- **D1 — Associação obrigatória para iniciar.** O `reco-model` não faz sentido em `running` sem modelos. Mas o console não sabe quais experimentos são "de recomendação".
  - (a) Se o experimento tiver ao menos uma linha em `experiment_variant_models`, todas as variantes precisam estar associadas para ir a `running`; sem nenhuma linha, o experimento segue as regras da 001.
  - (b) Exigir associação só para a chave `reco-model`.
  - **Recomendação:** (a). Nenhuma lista de chaves no código; experimentos antigos não mudam.
- **D2 — Granularidade do status.** `model_deployments` guarda o status por ambiente; a associação é por experimento (sem ambiente). **Recomendação:** ao iniciar o experimento no ambiente X, cria-se ou atualiza-se a linha de `model_deployments` (versão, X) para `in_experiment`; a promoção é sempre por ambiente, escolhido no formulário. Versão sem linha num ambiente aparece como `candidate` nele (a `ml` cria a linha `candidate` só onde publica).
- **D3 — Forma da auditoria.** **Recomendação:** `resourceType = 'model_version'`, `action = 'update'`, `before/after = { environment, status }` para status; associação audita `experiment` (`update`) com `before/after = { variantModels: [...] }`, para aparecer no histórico do experimento. A promoção gera duas entradas (nova e anterior).
- **D4 — Confirmação explícita (AC-3.7).** **Recomendação:** formulário com campo de texto em que o editor digita a versão (ex.: `v2`) e um resumo "arquiva `v1` em `production`"; a Server Action valida com Zod que o texto confere (`confirm: z.literal(version)`), então a confirmação vale no servidor, não só no `confirm()` do navegador.
- **D5 — Regra do schema de features (AC-3.6).** O console não é dono da 3.6, mas é quem tira versões de `candidate`. **Recomendação:** antes de `candidate → in_experiment`, comparar `model_versions.feature_schema_version` com o `feature_schema_version` distinto em `user_features_online` e `product_features_online` do ambiente; divergência = `conflict` e o início do experimento é recusado. Tabelas online vazias = recusa também (sem features em uso, não há como servir). Leitura via Drizzle, sem mudança no banco.
- **D6 — Arquivamento manual (8.4).** **Recomendação:** incluir botão "Arquivar" para `candidate` e para `production` (só se houver outra `production` do mesmo tipo e ambiente, o que pela unicidade nunca ocorre; na prática arquivar `production` fica sempre recusado com mensagem explicando que se promove outra). Pergunta 2 confirma.
- **D7 — Nada novo em `packages/schemas`/`db`.** O que existe basta: `variantModelSchema` usa labels de versão; o console resolve label → id por projeto e tipo. Se o autor preferir um `promoteModelSchema` compartilhado (para a 004 reutilizar), a mudança é: acrescentar `promoteModelInputSchema = { modelVersionId, environment, confirm }` em `recommendation.ts`. **Recomendação:** manter o schema local em `src/lib/form.ts` agora e mover na 004.
- **D8 — Rota.** **Recomendação:** `/projects/[slug]/models` (lista com filtro por tipo e ambiente) e `/projects/[slug]/models/[id]`; a associação fica na página do experimento, não no modelo, porque o congelamento é do experimento.

## 2. Arquivos

| Arquivo                                                                                                     | Responsabilidade                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/console/src/server/models.ts` (novo)                                                                  | `listModelVersions`, `getModelVersion`, `setVariantModels`, `promoteModelVersion`, `archiveModelVersion`, `syncVariantModelStatuses`, checagem de schema de features (D2, D5, D6) |
| `apps/console/src/server/experiments.ts`                                                                    | `transitionExperiment` chama `syncVariantModelStatuses`; recusa `running` sem associação completa (D1)                                                                            |
| `apps/console/src/lib/form.ts`                                                                              | Parse de formulário: associação e promoção com `confirm` (D4, D7)                                                                                                                 |
| `apps/console/src/app/actions/models.ts` (novo)                                                             | Server Actions via `runAction`                                                                                                                                                    |
| `apps/console/src/app/(app)/projects/[slug]/models/page.tsx`, `models/[id]/page.tsx` (novos)                | Lista e detalhe (D8)                                                                                                                                                              |
| `apps/console/src/app/(app)/projects/[slug]/experiments/[id]/variant-models-section.tsx` (novo), `page.tsx` | Associação por variante, com `LockNotice` em `running`                                                                                                                            |
| `apps/console/src/components/lock-notice.tsx`, `promote-form.tsx` (novo)                                    | Texto configurável; formulário de confirmação                                                                                                                                     |
| `apps/console/src/app/(app)/projects/[slug]/layout.tsx`                                                     | Link "Modelos"                                                                                                                                                                    |
| `apps/console/test/{models,model-promotion,variant-models}.test.ts` (novos), `test/helpers.ts`              | Integração com Testcontainers                                                                                                                                                     |
| `apps/console/e2e/models.spec.ts` (novo), `e2e/prepare-db.ts`                                               | Versões sintéticas v1/v2, features online e fluxo de promoção                                                                                                                     |

## 3. Tarefas

Cada tarefa vira um commit em Conventional Commits.

### T1 — `feat(console): list model versions with offline metrics and status`

- [ ] `listModelVersions` e `getModelVersion` em `models.ts` (papel `viewer`): versão, tipo, métricas offline, `data_through`, status por ambiente, experimentos associados (join em `experiment_variant_models`).
- [ ] Páginas `models/page.tsx` e `models/[id]/page.tsx`; link no `layout.tsx`; histórico via `History` filtrado por `model_version`.
- [ ] Testes:
  - `003/AC-3.5: lists versions with offline metrics and status per environment`
  - `003/AC-3.5: shows the experiment and variant each version is associated with`
  - `003/AC-3.5: a viewer can read the registry`
  - `non-members get not_found for the registry`
- [ ] `pnpm --filter @lever/console test` e `typecheck`; commitar.

### T2 — `feat(console): associate experiment variants with model versions`

- [ ] `setVariantModels` (papel `editor`): valida variantes do experimento, versões do projeto e do tipo certo (two-tower e ranqueador), recusa com experimento em `running` em qualquer ambiente, grava em `experiment_variant_models` e audita (D3).
- [ ] Seção "Modelos por variante" na página do experimento, com `LockNotice` em `running`.
- [ ] Testes:
  - `003/AC-6.1: an editor associates each variant with a two_tower and a ranker version`
  - `003/AC-6.1: a ranker version in the two_tower slot is rejected`
  - `003/AC-6.1: the association cannot change while the experiment is running`
  - `003/AC-3.4: changing an association writes an audit entry`
  - `003/AC-6.1: a viewer cannot change the association (forbidden)`
- [ ] Rodar e commitar.

### T3 — `feat(console): move associated versions with the experiment lifecycle`

- [ ] `syncVariantModelStatuses` chamado por `transitionExperiment`: `running` → `in_experiment` no ambiente; `completed` → volta a `candidate` o que não foi promovido; recusa de `running` com associação incompleta (D1) ou schema de features divergente (D5).
- [ ] Testes:
  - `003/AC-6.1: starting the experiment moves associated versions to in_experiment in that environment`
  - `003/AC-3.2: completing without promotion moves in_experiment versions back to candidate`
  - `003/AC-3.6: a version whose feature schema differs from the online features cannot leave candidate`
  - `003/AC-3.4: automatic status changes write audit entries`
  - `an experiment without associations starts as in spec 001`
- [ ] Rodar e commitar.

### T4 — `feat(console): promote a model version to production with confirmation`

- [ ] `promoteModelVersion` (papel `editor`): só de `in_experiment`, `confirm` igual à versão (D4), trava as linhas, arquiva a `production` anterior do mesmo tipo e ambiente, promove, audita as duas. `archiveModelVersion` (D6).
- [ ] `PromoteForm` no detalhe da versão; Server Actions em `actions/models.ts`.
- [ ] Testes:
  - `003/AC-3.7: an editor promotes an in_experiment version and the previous production is archived`
  - `003/AC-3.7: promotion without a matching confirmation is rejected`
  - `003/AC-3.7: a viewer gets forbidden (403) when promoting`
  - `003/AC-3.7: promotion writes audit entries for the new and the previous version`
  - `003/AC-3.2: a candidate version cannot be promoted`
  - `003/AC-3.2: two concurrent promotions leave a single production per kind and environment`
  - `003/AC-3.2: archiving the only production is rejected`
- [ ] Rodar e commitar.

### T5 — `test(console): e2e for the model registry and promotion`

- [ ] `prepare-db.ts`: versões sintéticas `v1`/`v2` (two-tower e ranqueador, hash e URI fictícios), features online com o mesmo `feature_schema_version`, associação do `reco-model`.
- [ ] `e2e/models.spec.ts`:
  - `003/AC-3.5: the registry shows v1 and v2 with metrics and the reco-model experiment`
  - `003/AC-3.7: the editor promotes v2 after typing the version and sees v1 archived`
  - `003/AC-3.7: the viewer sees no promote button and the action returns 403`
- [ ] `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm --filter @lever/console test:e2e`, `pnpm format:check`; commitar.

## 4. Cobertura da spec nesta etapa

| Requisito / critério                                                  | Onde                                                                                            |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| 003/AC-3.5                                                            | T1, T5                                                                                          |
| 003/AC-3.7, FR-009                                                    | T4, T5                                                                                          |
| 003/AC-6.1, FR-007 (associação e congelamento)                        | T2, T3                                                                                          |
| 003/AC-3.2 (transições e unicidade no console)                        | T3, T4                                                                                          |
| 003/AC-3.4 (status e associação)                                      | T2, T3, T4; embeddings na `ml`/`recommendation`                                                 |
| 003/AC-3.6 (bloqueio ao sair de `candidate`)                          | T3 (D5)                                                                                         |
| 003/AC-6.5 (CTR por variante no console)                              | Página de resultados da 002, sem mudança; validado na `quality-003`                             |
| AC-1.x, US-2, AC-3.1, 3.3, AC-4.x, AC-5.x, 6.2 a 6.4, 6.6, US-7, NFRs | Fora: `base-003`, `ml`, `features`, `recommendation`, `store-003`, `traffic-003`, `quality-003` |

## 5. Execução

| Tarefa | Commit    | Resultado                                                                  |
| ------ | --------- | -------------------------------------------------------------------------- |
| T1     | `ffe962f` | Registro de modelos: lista, detalhe e link no console                      |
| T2     | `2cf0e0d` | Associação variante → par two-tower + ranqueador, congelada em `running`   |
| T3     | `4ee9202` | `in_experiment` ao iniciar e volta a `candidate` ao concluir (D1, D5)      |
| T4     | `56ba779` | Promoção com confirmação e arquivamento de `candidate` (D4, D6)            |
| T5     | `8629dde` | E2E do registro e da promoção; ajustes da revisão final no commit seguinte |

## 6. Perguntas para o autor

1. **D1:** associação obrigatória só quando o experimento já tem alguma associação, ou prefere marcar experimentos de recomendação de outro jeito (o que exigiria mudança em `packages/db`)?
2. **D6:** arquivar `production` fica sempre recusado (pela unicidade nunca há "outro production"), ou a regra da 8.4 deve ser lida como "arquivar se houver outra versão pronta para promover"?
3. **D5:** recusar `in_experiment` quando as tabelas de features online estão vazias é aceitável, ou basta comparar quando houver features?
4. **D7:** schema de promoção local no console agora, movido para `packages/schemas` na 004?
