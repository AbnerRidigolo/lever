import { z } from 'zod';

import { experimentPlanSchema } from './analysis.js';
import { auditActionSchema, auditResourceTypeSchema } from './audit.js';
import {
  environmentKeySchema,
  projectRoleSchema,
  resourceKeySchema,
  uuidSchema,
} from './common.js';
import { experimentStatusSchema } from './experiment.js';
import { experimentMetricsSchema, metricDefinitionSchema } from './metrics.js';

// Input of the console mutations and filters (console plan, D4).

export const createProjectSchema = z.object({
  name: z.string().trim().min(1).max(120),
  slug: resourceKeySchema,
});
export type CreateProjectInput = z.infer<typeof createProjectSchema>;

export const memberInputSchema = z.object({
  email: z.email().transform((email) => email.toLowerCase()),
  role: projectRoleSchema,
});
export type MemberInput = z.infer<typeof memberInputSchema>;

export const createApiKeySchema = z.object({
  environment: environmentKeySchema,
  name: z.string().trim().min(1).max(120),
});
export type CreateApiKeyInput = z.infer<typeof createApiKeySchema>;

export const experimentTransitionSchema = z.object({
  environment: environmentKeySchema,
  to: experimentStatusSchema,
});
export type ExperimentTransitionInput = z.infer<typeof experimentTransitionSchema>;

export const AUDIT_PAGE_SIZE = 50;

/** Filters of the audit history (AC-6.2): by resource, author and period. */
export const auditFilterSchema = z.object({
  resourceType: auditResourceTypeSchema.optional(),
  resourceId: uuidSchema.optional(),
  actorId: uuidSchema.optional(),
  action: auditActionSchema.optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  page: z.coerce.number().int().min(1).default(1),
});
export type AuditFilter = z.infer<typeof auditFilterSchema>;

/** Largest relative MDE accepted by the plan form, in percent (002/AC-5.4). */
export const MAX_RELATIVE_MDE = 10;

export const metricInputSchema = metricDefinitionSchema;
export type MetricInput = z.infer<typeof metricInputSchema>;

export const experimentMetricsInputSchema = z.object({ metrics: experimentMetricsSchema });
export type ExperimentMetricsInput = z.infer<typeof experimentMetricsInputSchema>;

export const experimentPlanInputSchema = experimentPlanSchema.superRefine((plan, ctx) => {
  if (plan.mde?.kind === 'relative' && plan.mde.value > MAX_RELATIVE_MDE) {
    ctx.addIssue({
      code: 'custom',
      path: ['mde', 'value'],
      message: `relative mde must be at most ${MAX_RELATIVE_MDE}`,
    });
  }
});
export type ExperimentPlanInput = z.infer<typeof experimentPlanInputSchema>;

export const resultsQuerySchema = z.object({
  env: z.string().default('production'),
  adjust: z.enum(['cuped', 'none']).default('cuped'),
});
export type ResultsQuery = z.infer<typeof resultsQuerySchema>;
