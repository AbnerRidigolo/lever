import { AGENT_BUDGETS, type AgentRunKind } from '@lever/schemas';

import type { LlmError, LlmUsage } from '../llm/types.js';

export interface TokenCeiling {
  inputTokens: number;
  outputTokens: number;
}

/** Ceilings per run (NFR-004). The spec sets none for the guardian: it uses the chat one (D5). */
export const RUN_CEILINGS: Record<AgentRunKind, TokenCeiling> = {
  report: AGENT_BUDGETS.report,
  chat: AGENT_BUDGETS.chat,
  guardian: AGENT_BUDGETS.chat,
};

/** The run spent its tokens; it ends as `budget_exceeded` (AC-6.2). */
export class BudgetExceededError extends Error {
  /** The lost call whose estimated usage took the budget, when the real usage did not. */
  readonly lostCall: LlmError | undefined;

  constructor(message = 'Token budget of the run exceeded', lostCall?: LlmError) {
    super(message);
    this.name = 'BudgetExceededError';
    this.lostCall = lostCall;
  }
}

/** Every input token, cached or not. */
export const totalInput = (usage: LlmUsage): number =>
  usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;

/**
 * Tokens of one run, summed over all its calls. The input of a call is known only after the
 * answer, so a run may pass its ceiling in one call before it stops (plan D5).
 */
export class RunBudget {
  private readonly ceiling: TokenCeiling;
  private input = 0;
  private output = 0;

  constructor(ceiling: TokenCeiling) {
    this.ceiling = ceiling;
  }

  record(usage: LlmUsage): void {
    this.input += totalInput(usage);
    this.output += usage.outputTokens;
  }

  /** More than the ceiling was spent: even the answer in hand is too expensive. */
  get exceeded(): boolean {
    return this.input > this.ceiling.inputTokens || this.output > this.ceiling.outputTokens;
  }

  /** Nothing is left for another call. */
  get spent(): boolean {
    return this.input >= this.ceiling.inputTokens || this.output >= this.ceiling.outputTokens;
  }

  /** `max_tokens` of the next call: the output still available. */
  nextMaxOutputTokens(): number {
    if (this.spent) throw new BudgetExceededError();
    return this.ceiling.outputTokens - this.output;
  }
}
