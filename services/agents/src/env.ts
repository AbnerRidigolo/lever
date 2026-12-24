import { agentsLoginEnvSchema } from '@lever/db';
import { DEFAULT_ACTION_EXPIRY_HOURS, parseEnv } from '@lever/schemas';
import { z } from 'zod';

const positiveInt = (fallback: number) => z.coerce.number().int().positive().default(fallback);

/** LangSmith would send prompts to an external service (spec 004, Q7, plan D16). */
const tracingMustBeOff = z
  .string()
  .optional()
  .refine((value) => value?.trim().toLowerCase() !== 'true', {
    message: 'LangSmith tracing must stay off (spec 004, Q7); traces go to OpenTelemetry',
  });

export const LLM_MODES = ['fake', 'recorded', 'live'] as const;
export type LlmMode = (typeof LLM_MODES)[number];

/** The variables alone; `telemetry.ts` picks from it. */
export const agentsEnvFields = z.object({
  AGENTS_DATABASE_URL: agentsLoginEnvSchema.shape.AGENTS_DATABASE_URL,
  AGENTS_HOST: z.string().min(1).default('0.0.0.0'),
  AGENTS_PORT: z.coerce.number().int().min(1).max(65_535).default(4400),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** Shared by the console and the analysis job (plan D2). */
  AGENTS_SERVICE_TOKEN: z.string().min(32),
  AGENTS_LLM_MODE: z.enum(LLM_MODES).default('fake'),
  ANTHROPIC_API_KEY: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().min(1).optional(),
  ),
  AGENTS_MODEL_REPORT: z.string().min(1).default('claude-sonnet-5-5'),
  AGENTS_MODEL_FAST: z.string().min(1).default('claude-haiku-5-5'),
  /** Total time of one LLM call, retry included. */
  AGENTS_LLM_TIMEOUT_MS: positiveInt(30_000),
  AGENTS_DAILY_BUDGET_USD: z.coerce.number().positive().default(2),
  AGENTS_ACTION_EXPIRY_HOURS: positiveInt(DEFAULT_ACTION_EXPIRY_HOURS),
  /** Development only: records prompts in traces, never the chat question (section 8.3). */
  AGENTS_TRACE_PROMPT_CONTENT: z.stringbool().default(false),
  /** How long shutdown waits for runs before marking them as interrupted (plan D10). */
  AGENTS_SHUTDOWN_GRACE_MS: positiveInt(10_000),
  /** Traces are exported only when this is set. */
  OTEL_EXPORTER_OTLP_ENDPOINT: z.url().optional(),
  OTEL_SERVICE_NAME: z.string().min(1).default('lever-agents'),
  LANGSMITH_TRACING: tracingMustBeOff,
  LANGSMITH_TRACING_V2: tracingMustBeOff,
  LANGCHAIN_TRACING: tracingMustBeOff,
  LANGCHAIN_TRACING_V2: tracingMustBeOff,
});

export const agentsEnvSchema = agentsEnvFields.superRefine((env, ctx) => {
  if (env.AGENTS_LLM_MODE === 'live' && env.ANTHROPIC_API_KEY === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['ANTHROPIC_API_KEY'],
      message: 'required when AGENTS_LLM_MODE=live',
    });
  }
});
export type AgentsEnv = z.infer<typeof agentsEnvSchema>;

export function loadAgentsEnv(source: Record<string, string | undefined> = process.env): AgentsEnv {
  return parseEnv(agentsEnvSchema, source);
}
