import {
  sampleSizeInputSchema,
  type MdeKind,
  type SampleSizeInput,
  type SampleSizeResult,
} from '@lever/schemas';
import { sampleSizePerVariant } from '@lever/stats';

import { requireRole, type ProjectRef } from './authz';
import type { ServiceContext } from './context';
import { DomainError } from './errors';
import { getExperiment } from './experiments';

export type SampleSizeOutcome =
  { ok: true; perVariant: number } | { ok: false; reason: 'invalid' | 'unavailable' };

export const SAMPLE_SIZE_UNAVAILABLE_MESSAGE = 'cálculo ainda indisponível';

const NOT_IMPLEMENTED = 'not implemented';

function isNotImplemented(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith(NOT_IMPLEMENTED);
}

/**
 * Validates the input and asks `@lever/stats` for the sample size; the console never computes
 * statistics itself (plan D1). While the function is not written it throws `not implemented`,
 * which becomes `unavailable`; any other error is rethrown, never swallowed.
 */
export function calculateSampleSize(
  input: unknown,
  compute: (input: SampleSizeInput) => SampleSizeResult = sampleSizePerVariant,
): SampleSizeOutcome {
  const parsed = sampleSizeInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: 'invalid' };
  try {
    return { ok: true, perVariant: compute(parsed.data).perVariant };
  } catch (error) {
    if (isNotImplemented(error)) return { ok: false, reason: 'unavailable' };
    throw error;
  }
}

export interface ExperimentSampleSize {
  perVariant: number;
  mde: { kind: MdeKind; value: number };
  alpha: number;
  power: number;
}

/**
 * Sample size for an experiment: the variant count comes from the experiment (002/AC-5.3), the
 * rest from the form (002/AC-5.1, AC-5.2).
 */
export async function calculateExperimentSampleSize(
  ctx: ServiceContext,
  where: ProjectRef,
  experimentId: string,
  form: Record<string, unknown>,
  compute?: (input: SampleSizeInput) => SampleSizeResult,
): Promise<ExperimentSampleSize> {
  await requireRole(ctx, where, 'viewer');
  // Also proves that the experiment belongs to the project.
  const experiment = await getExperiment(ctx, where, experimentId);
  const variants = experiment.variants.length;

  const parsed = sampleSizeInputSchema.parse({ ...form, variants });
  const outcome = calculateSampleSize(parsed, compute);
  if (!outcome.ok) {
    throw outcome.reason === 'unavailable'
      ? new DomainError('service_unavailable', SAMPLE_SIZE_UNAVAILABLE_MESSAGE)
      : new DomainError('validation_failed', 'Dados inválidos para o cálculo');
  }
  return {
    perVariant: outcome.perVariant,
    mde: parsed.mde,
    alpha: parsed.alpha,
    power: parsed.power,
  };
}
