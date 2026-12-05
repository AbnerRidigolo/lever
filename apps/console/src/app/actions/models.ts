'use server';

import { revalidatePath } from 'next/cache';

import type { ActionState } from '@/lib/action-state';
import { variantModelsFromForm } from '@/lib/form';
import { runAction } from '@/server/action';
import { setVariantModels } from '@/server/models';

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
