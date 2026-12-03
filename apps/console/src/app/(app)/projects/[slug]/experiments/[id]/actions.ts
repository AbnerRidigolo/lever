'use server';

import { revalidatePath } from 'next/cache';

import type { ActionState } from '@/lib/action-state';
import { planFromForm, metricsFromForm } from '@/lib/form';
import { runAction } from '@/server/action';
import { setExperimentMetrics, setExperimentPlan } from '@/server/experiment-metrics';

export async function setExperimentMetricsAction(
  slug: string,
  experimentId: string,
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const state = await runAction(async (ctx) => {
    await setExperimentMetrics(ctx, { slug }, experimentId, metricsFromForm(form));
  }, 'Métricas salvas');
  revalidatePath(`/projects/${slug}/experiments/${experimentId}`);
  return state;
}

export async function setExperimentPlanAction(
  slug: string,
  experimentId: string,
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const state = await runAction(async (ctx) => {
    await setExperimentPlan(ctx, { slug }, experimentId, planFromForm(form));
  }, 'Plano salvo');
  revalidatePath(`/projects/${slug}/experiments/${experimentId}`);
  return state;
}
