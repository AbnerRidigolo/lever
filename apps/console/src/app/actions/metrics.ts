'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import type { ActionState } from '@/lib/action-state';
import { metricFromForm } from '@/lib/form';
import { runAction } from '@/server/action';
import { createMetric, deleteMetric, updateMetric } from '@/server/metrics';

export async function createMetricAction(
  slug: string,
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const state = await runAction(async (ctx) => {
    await createMetric(ctx, { slug }, metricFromForm(form));
  }, 'Métrica criada');
  revalidatePath(`/projects/${slug}/metrics`);
  return state;
}

export async function updateMetricAction(
  slug: string,
  metricId: string,
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const state = await runAction(async (ctx) => {
    await updateMetric(ctx, { slug }, metricId, metricFromForm(form));
  }, 'Métrica salva');
  revalidatePath(`/projects/${slug}/metrics`);
  revalidatePath(`/projects/${slug}/metrics/${metricId}`);
  return state;
}

export async function deleteMetricAction(
  slug: string,
  metricId: string,
  _state: ActionState,
  _form: FormData,
): Promise<ActionState> {
  const state = await runAction(async (ctx) => {
    await deleteMetric(ctx, { slug }, metricId);
  });
  revalidatePath(`/projects/${slug}/metrics`);
  if (state.status === 'success') redirect(`/projects/${slug}/metrics`);
  return state;
}
