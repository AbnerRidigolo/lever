import { z } from 'zod';

import { environmentKeySchema, uuidSchema } from './common.js';
import { errorCodeSchema } from './errors.js';

// Contracts of the AI agents (spec 004, section 10). Decision rules live in
// services/agents/src/rules.ts (author); these schemas accept any valid value.

export const AGENT_RUN_KINDS = ['report', 'guardian', 'chat'] as const;
export const agentRunKindSchema = z.enum(AGENT_RUN_KINDS);
export type AgentRunKind = z.infer<typeof agentRunKindSchema>;

export const AGENT_RUN_STATUSES = ['running', 'succeeded', 'failed', 'budget_exceeded'] as const;
export const agentRunStatusSchema = z.enum(AGENT_RUN_STATUSES);
export type AgentRunStatus = z.infer<typeof agentRunStatusSchema>;

/** Outcome of a guardian run (004/AC-3.4, plan-base D5); null for other kinds. */
export const AGENT_RUN_OUTCOMES = ['action_requested', 'no_action'] as const;
export const agentRunOutcomeSchema = z.enum(AGENT_RUN_OUTCOMES);
export type AgentRunOutcome = z.infer<typeof agentRunOutcomeSchema>;

export const AGENT_REPORT_STATUSES = ['pending', 'ready', 'failed'] as const;
export const agentReportStatusSchema = z.enum(AGENT_REPORT_STATUSES);
export type AgentReportStatus = z.infer<typeof agentReportStatusSchema>;

export const AGENT_RECOMMENDATIONS = [
  'ship_variant',
  'keep_control',
  'keep_running',
  'inconclusive',
  'invalid',
] as const;
export const agentRecommendationSchema = z.enum(AGENT_RECOMMENDATIONS);
export type AgentRecommendation = z.infer<typeof agentRecommendationSchema>;

export const AGENT_MESSAGE_ROLES = ['user', 'assistant'] as const;
export const agentMessageRoleSchema = z.enum(AGENT_MESSAGE_ROLES);
export type AgentMessageRole = z.infer<typeof agentMessageRoleSchema>;

export const ACTION_REQUEST_KINDS = ['rollback'] as const;
export const actionRequestKindSchema = z.enum(ACTION_REQUEST_KINDS);
export type ActionRequestKind = z.infer<typeof actionRequestKindSchema>;

export const ACTION_REQUEST_REASONS = ['guardrail', 'srm'] as const;
export const actionRequestReasonSchema = z.enum(ACTION_REQUEST_REASONS);
export type ActionRequestReason = z.infer<typeof actionRequestReasonSchema>;

export const ACTION_REQUEST_STATUSES = ['pending', 'approved', 'rejected', 'expired'] as const;
export const actionRequestStatusSchema = z.enum(ACTION_REQUEST_STATUSES);
export type ActionRequestStatus = z.infer<typeof actionRequestStatusSchema>;

export const CITATION_SOURCES = [
  'experiment_result',
  'srm_check',
  'analysis_run',
  'experiment_plan',
] as const;
export const citationSourceSchema = z.enum(CITATION_SOURCES);
export type CitationSource = z.infer<typeof citationSourceSchema>;

/** Numeric fields a citation may point at, per source (004/AC-2.1, plan-base D8). */
export const CITATION_FIELDS = {
  experiment_result: [
    'users',
    'value',
    'deltaAbs',
    'deltaRel',
    'ciLow',
    'ciHigh',
    'pValue',
    'pValueAdjusted',
  ],
  srm_check: ['pValue', 'excludedUsers'],
  analysis_run: ['excludedUsers'],
  experiment_plan: ['plannedSampleSize', 'mde', 'alpha', 'power'],
} as const satisfies Record<CitationSource, readonly string[]>;

const citationFields: Record<CitationSource, readonly string[]> = CITATION_FIELDS;

/** A number in generated text points at a field of a record read in the same run (004/AC-2.1). */
export const citationSchema = z
  .object({
    source: citationSourceSchema,
    id: uuidSchema,
    field: z.string().min(1),
    value: z.number(), // Zod 4 rejects NaN and Infinity by default.
  })
  .superRefine((citation, ctx) => {
    if (!citationFields[citation.source].includes(citation.field)) {
      ctx.addIssue({
        code: 'custom',
        path: ['field'],
        message: `${citation.field} is not a numeric field of ${citation.source}`,
      });
    }
  });
export type Citation = z.infer<typeof citationSchema>;

/** A decision rule that replaced the LLM recommendation (004/AC-1.3). */
export const ruleOverrideSchema = z.object({
  from: agentRecommendationSchema,
  to: agentRecommendationSchema,
  rule: z.string().min(1),
});
export type RuleOverride = z.infer<typeof ruleOverrideSchema>;

export const agentFindingSchema = z.object({
  text: z.string().min(1),
  citations: z.array(citationSchema),
});
export type AgentFinding = z.infer<typeof agentFindingSchema>;

const tokenCountSchema = z.int().min(0);

export const agentTokenUsageSchema = z.object({
  input: tokenCountSchema,
  output: tokenCountSchema,
  cache: tokenCountSchema,
});
export type AgentTokenUsage = z.infer<typeof agentTokenUsageSchema>;

/** Structured report of the analyst agent (004/AC-1.2, section 10). */
export const agentReportSchema = z.object({
  summary: z.string().min(1),
  recommendation: agentRecommendationSchema,
  findings: z.array(agentFindingSchema),
  caveats: z.array(z.string().min(1)),
  analysisRunId: uuidSchema,
  promptVersion: z.string().min(1),
  model: z.string().min(1),
  ruleOverrides: z.array(ruleOverrideSchema),
  tokens: agentTokenUsageSchema,
});
export type AgentReport = z.infer<typeof agentReportSchema>;

/** `POST /v1/experiments/:experimentId/reports` (004/AC-1.1, AC-1.7). */
export const createReportRequestSchema = z.object({
  environment: environmentKeySchema,
  force: z.boolean().optional(),
});
export type CreateReportRequest = z.infer<typeof createReportRequestSchema>;

export const createReportResponseSchema = z.object({
  reportId: uuidSchema,
  status: agentReportStatusSchema,
});
export type CreateReportResponse = z.infer<typeof createReportResponseSchema>;

/** `POST /v1/guardian/runs`, called by the analysis job with a service token (004/AC-3.1). */
export const guardianRunRequestSchema = z.object({ analysisRunId: uuidSchema });
export type GuardianRunRequest = z.infer<typeof guardianRunRequestSchema>;

export const guardianRunResponseSchema = z.object({ runId: uuidSchema });
export type GuardianRunResponse = z.infer<typeof guardianRunResponseSchema>;

/** `POST /v1/experiments/:experimentId/conversations` (004/AC-5.1). */
export const createConversationRequestSchema = z.object({ environment: environmentKeySchema });
export type CreateConversationRequest = z.infer<typeof createConversationRequestSchema>;

export const createConversationResponseSchema = z.object({ conversationId: uuidSchema });
export type CreateConversationResponse = z.infer<typeof createConversationResponseSchema>;

/** Largest chat question accepted, in characters. */
export const MAX_CHAT_MESSAGE_LENGTH = 2_000;

/** `POST /v1/experiments/:experimentId/conversations/:id/messages` (004/AC-5.1). */
export const chatMessageRequestSchema = z.object({
  content: z.string().trim().min(1).max(MAX_CHAT_MESSAGE_LENGTH),
});
export type ChatMessageRequest = z.infer<typeof chatMessageRequestSchema>;

/** Server-sent events of the chat stream (004/AC-5.1, plan-base D8). */
export const chatStreamEventSchema = z.discriminatedUnion('event', [
  z.object({ event: z.literal('token'), data: z.object({ text: z.string() }) }),
  z.object({ event: z.literal('citations'), data: z.array(citationSchema) }),
  z.object({ event: z.literal('error'), data: z.object({ code: errorCodeSchema }) }),
  // Sent with `data: {}`: SSE parsers drop events that have no data.
  z.object({ event: z.literal('done'), data: z.object({}).optional() }),
]);
export type ChatStreamEvent = z.infer<typeof chatStreamEventSchema>;

/** Action request as the console reads it (004/US-4). */
export const actionRequestSchema = z.object({
  id: uuidSchema,
  projectId: uuidSchema,
  experimentId: uuidSchema,
  environmentId: uuidSchema,
  kind: actionRequestKindSchema,
  reason: actionRequestReasonSchema,
  status: actionRequestStatusSchema,
  justification: z.string().min(1),
  citations: z.array(citationSchema),
  agentRunId: uuidSchema,
  decidedBy: uuidSchema.nullable(),
  decidedAt: z.date().nullable(),
  rejectionReason: z.string().nullable(),
  expiresAt: z.date(),
  createdAt: z.date(),
});
export type ActionRequest = z.infer<typeof actionRequestSchema>;

export const MAX_REJECTION_REASON_LENGTH = 500;

/** Console decision on a pending action request (004/AC-4.2, AC-4.3). */
export const decideActionRequestSchema = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('approve') }),
  z.object({
    decision: z.literal('reject'),
    reason: z.string().trim().min(1).max(MAX_REJECTION_REASON_LENGTH).optional(),
  }),
]);
export type DecideActionRequest = z.infer<typeof decideActionRequestSchema>;

/** Token ceilings per run (004/NFR-004); the daily project budget comes from the environment. */
export const AGENT_BUDGETS = {
  report: { inputTokens: 30_000, outputTokens: 4_000 },
  chat: { inputTokens: 15_000, outputTokens: 2_000 },
} as const;

/** Hours until a pending action request expires by default (004/AC-4.6, Q13). */
export const DEFAULT_ACTION_EXPIRY_HOURS = 72;
