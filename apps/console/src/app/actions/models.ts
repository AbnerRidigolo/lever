'use server';

import { revalidatePath } from 'next/cache';

import type { ActionState } from '@/lib/action-state';
import { text, variantModelsFromForm } from '@/lib/form';
import { runAction } from '@/server/action';
import { archiveModelVersion, promoteModelVersion, setVariantModels } from '@/server/models';

export async function setVariantModelsAction(
  slug: string,
  experimentId: string,
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const state = await runAction(async (ctx) => {
    await setVariantModels(ctx, { slug }, experimentId, variantModelsFromForm(form));
  }, 'Modelos salvos');
  revalidatePath(`/projects/${slug}/experiments/${experimentId}`);
  revalidatePath(`/projects/${slug}/models`);
  return state;
}

export async function promoteModelAction(
  slug: string,
  versionId: string,
  environment: string,
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const state = await runAction(async (ctx) => {
    await promoteModelVersion(ctx, { slug }, versionId, {
      environment,
      confirm: text(form, 'confirm'),
    });
  }, `Promovida para production em ${environment}`);
  revalidatePath(`/projects/${slug}/models`, 'layout');
  return state;
}

export async function archiveModelAction(
  slug: string,
  versionId: string,
  environment: string,
  _state: ActionState,
  _form: FormData,
): Promise<ActionState> {
  const state = await runAction(async (ctx) => {
    await archiveModelVersion(ctx, { slug }, versionId, { environment });
  }, `Arquivada em ${environment}`);
  revalidatePath(`/projects/${slug}/models`, 'layout');
  return state;
}
