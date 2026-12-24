import type { Database } from '@lever/db';
import type { AgentReport, Citation } from '@lever/schemas';
import type { FastifyBaseLogger } from 'fastify';

import { BudgetExceededError, RUN_CEILINGS, RunBudget, totalInput } from '../budget/run-budget.js';
import { verifyReport } from '../grounding/report.js';
import { verifyText, type GroundingResult } from '../grounding/verify.js';
import { estimateMaxUsage } from '../llm/estimate.js';
import { assertPriced } from '../llm/pricing.js';
import { canonicalJson, describeRequest } from '../llm/request-hash.js';
import {
  LlmError,
  type LlmClient,
  type LlmRequest,
  type LlmResponse,
  type LlmUsage,
} from '../llm/types.js';
import type { Metrics } from '../metrics.js';
import type { ToolContext } from '../tools/context.js';
import { ReadLedger } from '../tools/ledger.js';
import { ToolRegistry } from '../tools/registry.js';
import { setLlmUsage, withLlmSpan, withNodeSpan } from '../tracing.js';
import type { AdmittedRun, RunStore } from './run-store.js';

/** What every kind of run gets from the core. */
export interface BaseRunContext {
  runId: string;
  llm: {
    /**
     * The budget of the run fills the output limit and the core fills the signal. Calls of the
     * same run wait for each other.
     */
    complete<T>(
      request: Omit<LlmRequest<T>, 'maxOutputTokens' | 'signal'>,
    ): Promise<LlmResponse<T>>;
  };
  /** False for a guardian admitted with the daily budget exhausted: use the fixed text. */
  llmAllowed: boolean;
  /** Aborted at the deadline, at shutdown and when the chat client disconnects. */
  signal: AbortSignal;
  /** Runs a graph node inside its span. */
  node<T>(name: string, work: () => Promise<T>): Promise<T>;
  logger: FastifyBaseLogger;
  /** Set once a call passed the token ceiling, or was refused because it was spent. */
  overrun(): BudgetExceededError | undefined;
  /** Settles after the last LLM call was accounted, including one the graph did not wait for. */
  callsSettled(): Promise<void>;
}

/** The only way a graph reaches the LLM, the tools and the verifier. */
export interface RunContext extends BaseRunContext {
  scope: ToolContext;
  /** Every read goes to the ledger used by `verifyText` and `verifyReport`. */
  tools: ToolRegistry;
  verifyText(text: string, citations: readonly Citation[]): GroundingResult;
  verifyReport(report: Pick<AgentReport, 'summary' | 'findings' | 'caveats'>): GroundingResult;
}

/** The guardian covers every running experiment of an analysis run, one scope at a time. */
export interface GuardianRunContext extends BaseRunContext {
  /** Tools and ledger of one experiment; the token budget is the one of the whole run. */
  forExperiment(experimentId: string): RunContext;
}

export interface RunContextDeps {
  db: Database;
  llm: LlmClient;
  metrics: Metrics;
  store: RunStore;
  logger: FastifyBaseLogger;
  /** AGENTS_TRACE_PROMPT_CONTENT. */
  tracePromptContent: boolean;
}

/** Builds the context of one run. */
export function createGuardianContext(
  deps: RunContextDeps,
  run: AdmittedRun,
  signal: AbortSignal,
  scope: Omit<ToolContext, 'experimentId'>,
): GuardianRunContext {
  const { metrics, store } = deps;
  const { kind } = run;
  const budget = new RunBudget(RUN_CEILINGS[kind]);
  const logger = deps.logger.child({ runId: run.id, kind });

  async function charge(model: string, usage: LlmUsage): Promise<void> {
    budget.record(usage);
    await store.recordCall(run, model, usage);
  }

  // The budget without the estimates, to tell a run that spent it from a provider that is down.
  const confirmed = new RunBudget(RUN_CEILINGS[kind]);
  let lostCall: LlmError | undefined;
  let exceeded: BudgetExceededError | undefined;
  const overrun = (): BudgetExceededError => {
    exceeded = new BudgetExceededError(undefined, confirmed.spent ? undefined : lostCall);
    return exceeded;
  };

  async function call<T>(
    partial: Omit<LlmRequest<T>, 'maxOutputTokens' | 'signal'>,
  ): Promise<LlmResponse<T>> {
    if (!run.llmAllowed) throw new BudgetExceededError('Daily LLM budget exhausted');
    signal.throwIfAborted();
    // Before sending: a call that cannot be priced would be charged and not counted.
    assertPriced([partial.model]);
    if (budget.spent) throw overrun();
    const request: LlmRequest<T> = {
      ...partial,
      maxOutputTokens: budget.nextMaxOutputTokens(),
      signal,
    };
    // Chat prompts carry the question of the user: never recorded (NFR-007).
    const content =
      deps.tracePromptContent && kind !== 'chat'
        ? { promptContent: canonicalJson(describeRequest(request).messages) }
        : {};
    return withLlmSpan({ node: request.node, model: request.model, ...content }, async (span) => {
      const account = async (usage: LlmUsage, estimated = false) => {
        if (!estimated) confirmed.record(usage);
        setLlmUsage(span, {
          inputTokens: totalInput(usage),
          outputTokens: usage.outputTokens,
        });
        await charge(request.model, usage);
      };
      let response: LlmResponse<T>;
      try {
        response = await deps.llm.complete(request);
      } catch (error) {
        if (error instanceof LlmError) {
          metrics.llmErrors.inc({ reason: error.reason });
          if (error.usage !== undefined) await account(error.usage);
          // The output limit is what was left of the budget: cut there means budget spent.
          if (budget.exceeded || (error.reason === 'truncated' && budget.spent)) throw overrun();
        }
        // Aborted or lost after it was sent: the provider may charge it, so the project pays the
        // most it can cost (AC-6.3).
        if (!(error instanceof LlmError) || error.unanswered) {
          const usage = estimateMaxUsage(request);
          logger.warn(
            { node: request.node, model: request.model, usage },
            'LLM call ended without usage: charged an upper estimate',
          );
          if (error instanceof LlmError) lostCall ??= error;
          await account(usage, true);
        }
        throw error;
      }
      await account(response.usage);
      if (budget.exceeded) throw overrun();
      return response;
    });
  }

  // One call at a time: each may use all the output left, so parallel calls would share it.
  let lastCall: Promise<unknown> = Promise.resolve();
  function complete<T>(
    partial: Omit<LlmRequest<T>, 'maxOutputTokens' | 'signal'>,
  ): Promise<LlmResponse<T>> {
    const turn = lastCall.then(() => call(partial));
    lastCall = turn.catch(() => undefined);
    return turn;
  }

  const base: BaseRunContext = {
    runId: run.id,
    llm: { complete },
    llmAllowed: run.llmAllowed,
    signal,
    node: withNodeSpan,
    logger,
    overrun: () => exceeded,
    callsSettled: async () => {
      await lastCall;
    },
  };
  const counted = (result: GroundingResult): GroundingResult => {
    if (!result.ok) metrics.groundingFailures.inc({ kind });
    return result;
  };
  return {
    ...base,
    forExperiment(experimentId) {
      const ledger = new ReadLedger();
      const fullScope: ToolContext = { ...scope, experimentId };
      return {
        ...base,
        scope: fullScope,
        tools: new ToolRegistry({ db: deps.db, scope: fullScope, ledger, metrics }),
        verifyText: (text, citations) => counted(verifyText(text, citations, ledger)),
        verifyReport: (report) => counted(verifyReport(report, ledger)),
      };
    },
  };
}

/** The context of a report or of a chat message, which have a single experiment. */
export function createRunContext(
  deps: RunContextDeps,
  run: AdmittedRun,
  signal: AbortSignal,
  scope: ToolContext,
): RunContext {
  return createGuardianContext(deps, run, signal, scope).forExperiment(scope.experimentId);
}

/**
 * Runs a graph and waits for its LLM calls to be accounted, so the reservation of the run is not
 * freed before its cost is stored.
 */
export async function runGraph<T>(context: BaseRunContext, graph: () => Promise<T>): Promise<T> {
  try {
    return await graph();
  } finally {
    await context.callsSettled();
  }
}

/**
 * The same for a report or a chat answer: past its ceiling the run ends as `budget_exceeded`,
 * even if the graph handled the error and returned something (AC-6.2). The guardian goes on with
 * its fixed text (AC-3.5).
 */
export async function runGraphWithinBudget<T>(
  context: BaseRunContext,
  graph: () => Promise<T>,
): Promise<T> {
  const result = await runGraph(context, graph);
  const exceeded = context.overrun();
  if (exceeded !== undefined) throw exceeded;
  return result;
}
