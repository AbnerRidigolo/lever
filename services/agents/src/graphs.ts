import type { AgentReport, AgentRunOutcome, Citation } from '@lever/schemas';

import type { GuardianRunContext, RunContext } from './runs/run-context.js';

/** The text was rejected twice by the verifier (AC-2.3). */
export interface GroundingFailure {
  status: 'failed';
  reason: 'grounding_failed';
}

/**
 * The three graphs, implemented by `agents-graphs` and given to `buildApp`. A runner may let
 * `BudgetExceededError` and `LlmError` out: the core turns them into a status and a reason.
 */
export interface GraphRunners {
  report: {
    promptVersion: string;
    /** The core fills `analysisRunId`, `promptVersion` and `tokens` with the values it recorded. */
    run: (ctx: RunContext) => Promise<{ status: 'ready'; report: AgentReport } | GroundingFailure>;
  };
  guardian: {
    promptVersion: string;
    run: (
      ctx: GuardianRunContext,
      input: { analysisRunId: string },
    ) => Promise<{ outcome: AgentRunOutcome }>;
  };
  chat: {
    promptVersion: string;
    run: (
      ctx: RunContext,
      input: { threadId: string; question: string },
    ) => Promise<{ status: 'answered'; text: string; citations: Citation[] } | GroundingFailure>;
  };
}
