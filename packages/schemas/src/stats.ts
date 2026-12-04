import { z } from 'zod';

import { DEFAULT_ALPHA, DEFAULT_POWER, mdeKindSchema, resultMethodSchema } from './analysis.js';
import { resourceKeySchema } from './common.js';

const mdeSchema = z.object({ kind: mdeKindSchema, value: z.number().gt(0) });

const sharedSampleSizeFields = {
  alpha: z.number().min(0.001).max(0.2).default(DEFAULT_ALPHA),
  power: z.number().min(0.5).max(0.99).default(DEFAULT_POWER),
  /** Number of variants, control included. */
  variants: z.int().min(2),
};

/** Input of the sample-size calculator for conversion and mean metrics (002/AC-5.1 to AC-5.3). */
export const sampleSizeInputSchema = z
  .discriminatedUnion('metricType', [
    z.object({
      metricType: z.literal('conversion'),
      baseRate: z.number().gt(0).lt(1),
      mde: mdeSchema,
      ...sharedSampleSizeFields,
    }),
    z.object({
      metricType: z.literal('mean'),
      baseMean: z.number(),
      baseSd: z.number().gt(0),
      mde: mdeSchema,
      ...sharedSampleSizeFields,
    }),
  ])
  .superRefine((input, ctx) => {
    if (input.metricType === 'conversion') {
      const absolute =
        input.mde.kind === 'absolute' ? input.mde.value : input.mde.value * input.baseRate;
      if (input.baseRate + absolute >= 1) {
        ctx.addIssue({
          code: 'custom',
          path: ['mde', 'value'],
          message: 'base rate plus the absolute mde must stay below 1',
        });
      }
      return;
    }
    if (input.mde.kind === 'relative' && input.baseMean === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['baseMean'],
        message: 'a relative mde needs a base mean different from 0',
      });
    }
  });
export type SampleSizeInput = z.infer<typeof sampleSizeInputSchema>;

export const sampleSizeResultSchema = z.object({
  perVariant: z.int().min(1),
  total: z.int(),
  alphaPerComparison: z.number(),
  raw: z.number(),
});
export type SampleSizeResult = z.infer<typeof sampleSizeResultSchema>;

export const COMPARISON_ALTERNATIVES = ['two-sided', 'greater', 'less'] as const;
export const comparisonAlternativeSchema = z.enum(COMPARISON_ALTERNATIVES);
export type ComparisonAlternative = z.infer<typeof comparisonAlternativeSchema>;

/** One-sided tests serve the guardrail metrics (spec 002, 8.4). */
export const comparisonOptionsSchema = z.object({
  alpha: z.number().min(0.001).max(0.2).default(DEFAULT_ALPHA),
  alternative: comparisonAlternativeSchema.default('two-sided'),
});
export type ComparisonOptions = z.infer<typeof comparisonOptionsSchema>;

/** Fields line up one to one with experimentResultSchema so the analysis job builds the row directly. */
export const comparisonResultSchema = z.object({
  method: resultMethodSchema,
  valueControl: z.number(),
  valueTreatment: z.number(),
  deltaAbs: z.number(),
  deltaRel: z.number(),
  ciLow: z.number(),
  ciHigh: z.number(),
  ciRelLow: z.number(),
  ciRelHigh: z.number(),
  statistic: z.number(),
  df: z.number().nullable(),
  pValue: z.number().min(0).max(1),
  cuped: z.boolean(),
  theta: z.number().nullable(),
});
export type ComparisonResult = z.infer<typeof comparisonResultSchema>;

export const srmResultSchema = z.object({
  chi2: z.number().min(0),
  df: z.int().min(1),
  pValue: z.number().min(0).max(1),
  expected: z.record(resourceKeySchema, z.number().min(0)),
  mismatch: z.boolean(),
});
export type SrmResult = z.infer<typeof srmResultSchema>;
