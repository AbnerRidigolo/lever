import { randomUUID } from 'node:crypto';
import { getEventListeners } from 'node:events';
import { setTimeout } from 'node:timers/promises';

import { agentRuns } from '@lever/db';
import { AGENT_BUDGETS, type AgentRunKind } from '@lever/schemas';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { DailyBudget } from '../src/budget/daily-budget.js';
import { BudgetExceededError, RUN_CEILINGS, RunBudget } from '../src/budget/run-budget.js';
import { describeError } from '../src/errors.js';
import { FakeLlmClient, type FakeStep } from '../src/llm/fake.js';
import { assertPriced, costOf, maxCostOf } from '../src/llm/pricing.js';
import { LlmError, type LlmUsage } from '../src/llm/types.js';
import { createMetrics } from '../src/metrics.js';
import { endingOf, executeRun, RunAbortedError } from '../src/runs/execute.js';
import { ActiveRuns } from '../src/runs/background.js';
import {
  createRunContext,
  runGraphWithinBudget,
  type RunContext,
} from '../src/runs/run-context.js';
import { RunStore, type AdmittedRun } from '../src/runs/run-store.js';
import { createTestProject, one, silentLogger, useAdminDb, useServiceDb } from './helpers.js';
import { deferred, untilAborted } from './test-app.js';
import { spans } from './span-recorder.js';

const admin = useAdminDb();
const db = useServiceDb();

const MODELS = { report: 'claude-sonnet-5-5', fast: 'claude-haiku-5-5' };
const REPORT_RESERVATION_USD = 0.115;
const NOON = new Date('2026-12-10T12:00:00.000Z');

const usage = (overrides: Partial<LlmUsage> = {}): LlmUsage => ({
  inputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 0,
  ...overrides,
});

function createStore(limitUsd: number, clock = { now: NOON }) {
  const metrics = createMetrics();
  const dailyBudget = new DailyBudget({ limitUsd, models: MODELS });
  const store = new RunStore({ db, dailyBudget, models: MODELS, metrics, now: () => clock.now });
  return { store, metrics };
}

async function newRun(kind: AgentRunKind = 'report') {
  const project = await createTestProject(admin);
  return {
    project,
    run: {
      projectId: project.projectId,
      environmentId: project.developmentId,
      kind,
      promptVersion: 'test-v1',
    },
  };
}

const readRun = async (id: string) =>
  one(await db.select().from(agentRuns).where(eq(agentRuns.id, id)));

describe('token ceiling of a run', () => {
  it('004/NFR-004: report and chat runs use the ceilings of AGENT_BUDGETS', () => {
    expect(RUN_CEILINGS).toEqual({
      report: { inputTokens: 30_000, outputTokens: 4_000 },
      chat: { inputTokens: 15_000, outputTokens: 2_000 },
      guardian: { inputTokens: 15_000, outputTokens: 2_000 },
    });
    expect(RUN_CEILINGS.report).toBe(AGENT_BUDGETS.report);

    const budget = new RunBudget(RUN_CEILINGS.chat);
    expect(budget.nextMaxOutputTokens()).toBe(2_000);
    budget.record(usage({ inputTokens: 1, outputTokens: 1_500 }));
    expect(budget.nextMaxOutputTokens()).toBe(500);
    // Cached input counts, and reaching the ceiling exactly is not passing it.
    budget.record(usage({ inputTokens: 1_999, cacheReadTokens: 10_000, cacheWriteTokens: 3_000 }));
    expect(budget.exceeded).toBe(false);
    expect(() => budget.nextMaxOutputTokens()).toThrow(BudgetExceededError);
    budget.record(usage({ inputTokens: 1 }));
    expect(budget.exceeded).toBe(true);
  });
});

describe('prices', () => {
  it('004/AC-6.1: cost is priced per model and rounded up to whole micros', () => {
    const million = usage({
      inputTokens: 1_000_000,
      cacheReadTokens: 1_000_000,
      cacheWriteTokens: 1_000_000,
      outputTokens: 1_000_000,
    });
    expect(costOf('claude-sonnet-5-5', million)).toBe(14_600_000);
    expect(costOf('claude-sonnet-5-6', million)).toBe(14_600_000);
    expect(costOf('claude-haiku-5-5', million)).toBe(735_000);
    expect(costOf('claude-opus-5-5', million)).toBe(29_200_000);
    // 0.1 micro-dollar becomes 1.
    expect(costOf('claude-haiku-5-5', usage({ inputTokens: 1 }))).toBe(1);
    expect(costOf('claude-haiku-5-5', usage())).toBe(0);
    expect(maxCostOf(MODELS.report, RUN_CEILINGS.report)).toBe(115_000);
  });

  it('004/FR-010: a model without a price stops the boot', () => {
    expect(() => {
      assertPriced(Object.values(MODELS));
    }).not.toThrow();
    for (const model of ['claude-unknown', 'toString']) {
      expect(() => {
        assertPriced([MODELS.fast, model]);
      }).toThrow(/No price/);
    }
  });
});

describe('daily budget', () => {
  it('004/AC-6.3: concurrent admissions never reserve more than the daily budget', async () => {
    const { run } = await newRun();
    // Room for three reports, and not for a fourth.
    const { store } = createStore(REPORT_RESERVATION_USD * 3 + 0.05);
    const outcomes = await Promise.allSettled(Array.from({ length: 6 }, () => store.admit(run)));
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(3);
    for (const outcome of outcomes) {
      if (outcome.status === 'rejected') {
        expect(outcome.reason).toMatchObject({ code: 'budget_exhausted' });
      }
    }
    expect(
      await db.select().from(agentRuns).where(eq(agentRuns.projectId, run.projectId)),
    ).toHaveLength(3);
  });

  it('004/AC-6.3: a finished run frees its reservation and keeps its cost', async () => {
    const { run } = await newRun();
    const { store } = createStore(REPORT_RESERVATION_USD + 0.01);
    const first = await store.admit(run);
    await expect(store.admit(run)).rejects.toMatchObject({ code: 'budget_exhausted' });
    await store.recordCall(first, MODELS.report, usage({ outputTokens: 1_000 })); // US$ 0.01
    await store.finish(first.id, { status: 'succeeded' });
    const second = await store.admit(run);
    await store.recordCall(second, MODELS.report, usage({ outputTokens: 1 }));
    await store.finish(second.id, { status: 'failed', failureReason: 'internal' });
    await expect(store.admit(run)).rejects.toMatchObject({ code: 'budget_exhausted' });
  });

  it('004/AC-6.3: the budget is per project and resets at midnight UTC', async () => {
    const { run } = await newRun();
    const { run: other } = await newRun();
    const clock = { now: new Date('2026-12-10T23:59:59.999Z') };
    const { store } = createStore(REPORT_RESERVATION_USD, clock);
    const first = await store.admit(run);
    await store.recordCall(first, MODELS.report, usage({ outputTokens: 1 }));
    await expect(store.admit(run)).rejects.toMatchObject({ code: 'budget_exhausted' });
    await expect(store.admit(other)).resolves.toMatchObject({ llmAllowed: true });

    clock.now = new Date('2026-12-11T00:00:00.000Z');
    // Yesterday's run is still running and can still spend.
    await expect(store.admit(run)).rejects.toMatchObject({ code: 'budget_exhausted' });
    await store.finish(first.id, { status: 'succeeded' });
    await expect(store.admit(run)).resolves.toMatchObject({ llmAllowed: true });
  });

  it('004/AC-6.3: the guardian is admitted without LLM when the budget is exhausted', async () => {
    const { run } = await newRun('guardian');
    const { store } = createStore(0.000_001);
    const admitted = await store.admit(run);
    expect(admitted.llmAllowed).toBe(false);
    expect(await readRun(admitted.id)).toMatchObject({ status: 'running', model: null });
    expect((await createStore(2).store.admit(run)).llmAllowed).toBe(true);

    // And the context does not let it call the LLM.
    const { context, llm } = await contextFor(admitted, []);
    await expect(ask(context)).rejects.toBeInstanceOf(BudgetExceededError);
    expect(llm.requests).toHaveLength(0);
  });
});

const outputSchema = z.object({ text: z.string() });
const ask = (context: RunContext) =>
  context.llm.complete({
    node: 'draft',
    model: MODELS.report,
    effort: 'low',
    messages: [],
    output: { name: 'answer', schema: outputSchema },
  });

/** A context over a scripted LLM. */
async function contextFor(
  run: AdmittedRun,
  steps: FakeStep[],
  options: { signal?: AbortSignal; tracePromptContent?: boolean; limitUsd?: number } = {},
) {
  const { store, metrics } = createStore(options.limitUsd ?? 2);
  const llm = new FakeLlmClient({ draft: steps });
  const deps = {
    db,
    llm,
    metrics,
    store,
    logger: silentLogger,
    tracePromptContent: options.tracePromptContent ?? false,
  };
  const context = createRunContext(deps, run, options.signal ?? new AbortController().signal, {
    projectId: run.projectId,
    environmentId: run.environmentId,
    experimentId: randomUUID(),
    analysisRunId: randomUUID(),
  });
  return Promise.resolve({ context, llm, metrics, deps });
}

const answer = (spent: Partial<LlmUsage>): FakeStep => ({
  output: { text: 'ok' },
  usage: usage(spent),
});

async function admitNew() {
  const { run } = await newRun();
  return { admitted: await createStore(2).store.admit(run) };
}

describe('execution of a run', () => {
  const signals = { signal: new AbortController().signal };

  it('004/AC-6.2: a run past its ceiling ends as budget_exceeded and makes no further call', async () => {
    const cases: { steps: FakeStep[]; calls: number }[] = [
      // Past the input ceiling in the second call.
      { steps: [answer({ inputTokens: 20_000 }), answer({ inputTokens: 10_001 })], calls: 2 },
      // Exactly at the ceiling: the answer is good, and the next call is not made.
      { steps: [answer({ inputTokens: 30_000 })], calls: 1 },
      { steps: [answer({ outputTokens: 4_000 })], calls: 1 },
      // The provider cut the answer at the limit, which was all the output left.
      {
        steps: [new LlmError('truncated', 'max_tokens', usage({ outputTokens: 4_000 }))],
        calls: 1,
      },
    ];
    for (const { steps, calls } of cases) {
      const { run } = await newRun();
      const admitted = await createStore(2).store.admit(run);
      const { context, llm, deps, metrics } = await contextFor(admitted, steps);
      const ending = await executeRun(deps, admitted, signals, async () => {
        for (;;) await ask(context);
      });
      expect(ending).toEqual({ status: 'budget_exceeded', failureReason: 'budget_exceeded' });
      expect(llm.requests).toHaveLength(calls);
      const stored = await readRun(admitted.id);
      expect(stored.status).toBe('budget_exceeded');
      expect(stored.costUsdMicros).toBeGreaterThan(0);
      expect((await metrics.runs.get()).values).toMatchObject([
        { labels: { kind: 'report', status: 'budget_exceeded' }, value: 1 },
      ]);
    }
  });

  it('004/AC-6.2: each call may use only the output left', async () => {
    const { run } = await newRun();
    const admitted = await createStore(2).store.admit(run);
    const { context, llm } = await contextFor(admitted, [
      answer({ outputTokens: 1_500 }),
      answer({ outputTokens: 10 }),
    ]);
    await ask(context);
    await ask(context);
    expect(llm.requests.map((request) => request.maxOutputTokens)).toEqual([4_000, 2_500]);
  });

  it('004/AC-6.1: a run records tokens, model, cost and trace id', async () => {
    spans.reset();
    const { run } = await newRun();
    const admitted = await createStore(2).store.admit(run);
    const { context, deps, metrics } = await contextFor(admitted, [
      answer({ inputTokens: 100, cacheWriteTokens: 1_000, outputTokens: 50 }),
      // Charged even though the answer is useless.
      new LlmError('refusal', 'declined', usage({ cacheReadTokens: 1_000, outputTokens: 1 })),
    ]);
    const ending = await executeRun(deps, admitted, signals, async () => {
      await context.node('draft', () => ask(context));
      await ask(context);
      return { ending: { status: 'succeeded' } };
    });
    expect(ending).toEqual({ status: 'failed', failureReason: 'llm_refusal' });

    const root = spans.named('agent.run report');
    expect(await readRun(admitted.id)).toMatchObject({
      status: 'failed',
      failureReason: 'llm_refusal',
      model: MODELS.report,
      inputTokens: 100,
      cacheTokens: 2_000,
      outputTokens: 51,
      // 200 + 2500 + 500, then 100 + 10.
      costUsdMicros: 3_310,
      traceId: root.spanContext().traceId,
      startedAt: NOON,
      finishedAt: NOON,
    });
    const names = spans.all().map((span) => span.name);
    expect(names).toEqual(expect.arrayContaining(['agent.node draft', `chat ${MODELS.report}`]));
    expect((await metrics.llmErrors.get()).values).toMatchObject([
      { labels: { reason: 'refusal' }, value: 1 },
    ]);
    expect((await metrics.llmTokens.get()).values).toContainEqual({
      labels: { kind: 'report', type: 'cache_write' },
      value: 1_000,
    });
  });

  it('004/AC-6.1: a run without LLM calls records no model', async () => {
    const { run } = await newRun('guardian');
    const { store } = createStore(2);
    const { id } = await store.admit(run);
    expect(await store.finish(id, { status: 'succeeded', outcome: 'no_action' })).toBe(true);
    expect(await readRun(id)).toMatchObject({ model: null, outcome: 'no_action' });
  });

  it('004/AC-6.1: a run is finalized only once', async () => {
    const { run } = await newRun();
    const { store, metrics } = createStore(2);
    const { id } = await store.admit(run);
    let written = 0;
    const alongside = () => {
      written += 1;
      return Promise.resolve();
    };
    const results = await Promise.all([
      store.finish(id, { status: 'succeeded' }, alongside),
      store.finish(id, { status: 'failed', failureReason: 'interrupted' }, alongside),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(written).toBe(1);
    const [counted] = (await metrics.runs.get()).values;
    expect(counted?.value).toBe(1);
    expect(counted?.labels.status).toBe((await readRun(id)).status);
  });

  it('004/AC-6.2: parallel calls share the output ceiling and end the run', async () => {
    const { run } = await newRun('chat');
    const admitted = await createStore(2).store.admit(run);
    const { context, llm, deps } = await contextFor(
      admitted,
      Array.from({ length: 4 }, () => answer({ outputTokens: 2_000 })),
    );
    const ending = await executeRun(deps, admitted, signals, async () => {
      // The graph handles the errors and returns as if nothing had happened.
      await runGraphWithinBudget(context, () =>
        Promise.allSettled(Array.from({ length: 4 }, () => ask(context))),
      );
      return { ending: { status: 'succeeded' } };
    });
    expect(ending?.status).toBe('budget_exceeded');
    expect(llm.requests).toHaveLength(1);
    expect(await readRun(admitted.id)).toMatchObject({ outputTokens: 2_000 });
  });

  it('004/AC-6.2: a graph that hides an exceeded budget still ends as budget_exceeded', async () => {
    const { run } = await newRun('chat');
    const admitted = await createStore(2).store.admit(run);
    const { context } = await contextFor(admitted, [answer({ inputTokens: 15_001 })]);
    const work = runGraphWithinBudget(context, () => ask(context).catch(() => 'fixed text'));
    await expect(work).rejects.toBeInstanceOf(BudgetExceededError);
  });

  it('004/AC-6.2: real usage past the ceiling is budget_exceeded even after a lost call', async () => {
    for (const [steps, reason] of [
      [[new LlmError('timeout', 'no answer')], 'llm_timeout'],
      [[answer({ inputTokens: 15_001 })], 'budget_exceeded'],
      // The first answer spends the real ceiling of input; the graph calls again.
      [[answer({ inputTokens: 15_000 })], 'budget_exceeded'],
    ] as [FakeStep[], string][]) {
      const { run } = await newRun('chat');
      const admitted = await createStore(2).store.admit(run);
      const { context, deps } = await contextFor(admitted, steps);
      const ending = await executeRun(deps, admitted, signals, async () => {
        await runGraphWithinBudget(context, async () => {
          await ask(context).catch(() => undefined);
          await ask(context).catch(() => undefined);
        });
        return { ending: { status: 'succeeded' } };
      });
      expect(ending?.failureReason).toBe(reason);
    }
  });

  it('004/AC-6.3: a call without usage is charged an upper estimate', async () => {
    const lost: FakeStep[] = [
      new LlmError('timeout', 'no answer'),
      new LlmError('provider_error', 'connection failed', undefined, true),
    ];
    for (const step of lost) {
      const { run } = await newRun('chat');
      const admitted = await createStore(2).store.admit(run);
      const { context } = await contextFor(admitted, [step]);
      await expect(ask(context)).rejects.toBeInstanceOf(LlmError);
      const stored = await readRun(admitted.id);
      expect(stored.outputTokens).toBe(2_000);
      expect(stored.cacheTokens).toBeGreaterThan(0);
      expect(stored.costUsdMicros).toBeGreaterThan(20_000);
    }
    // An HTTP error is an answer: nothing was charged.
    const { run } = await newRun('chat');
    const admitted = await createStore(2).store.admit(run);
    const { context } = await contextFor(admitted, [new LlmError('provider_error', 'HTTP 500')]);
    await expect(ask(context)).rejects.toBeInstanceOf(LlmError);
    expect((await readRun(admitted.id)).costUsdMicros).toBe(0);
  });

  it('004/AC-6.3: an aborted run keeps its reservation until the lost call is charged', async () => {
    const { run } = await newRun('chat');
    const { store } = createStore(0.06);
    const admitted = await store.admit(run);
    const controller = new AbortController();
    const sent = deferred();
    const { context, deps } = await contextFor(
      admitted,
      [
        async ({ signal }) => {
          sent.resolve();
          await untilAborted(signal).catch(() => undefined);
          // The client takes a while to notice.
          await setTimeout(200);
          return { output: { text: 'never used' } };
        },
      ],
      { signal: controller.signal, limitUsd: 0.06 },
    );
    const running = executeRun(deps, admitted, { signal: controller.signal }, () =>
      // The graph gives up without waiting for its call.
      runGraphWithinBudget(context, () => {
        void ask(context).catch(() => undefined);
        return untilAborted(controller.signal);
      }),
    );
    await sent.promise;
    controller.abort(new RunAbortedError('client_disconnected'));
    expect(await running).toMatchObject({ failureReason: 'client_disconnected' });
    expect((await readRun(admitted.id)).costUsdMicros).toBeGreaterThan(20_000);
    await expect(store.admit(run)).rejects.toMatchObject({ code: 'budget_exhausted' });
  });

  it('004/AC-6.1: a model without a price is refused before the call', async () => {
    const { run } = await newRun();
    const admitted = await createStore(2).store.admit(run);
    const { context, llm } = await contextFor(admitted, [answer({ inputTokens: 1 })]);
    await expect(
      context.llm.complete({
        node: 'draft',
        model: 'claude-unknown',
        effort: 'low',
        messages: [],
        output: { name: 'answer', schema: outputSchema },
      }),
    ).rejects.toThrow(/No price/);
    expect(llm.requests).toHaveLength(0);
  });

  it('004/AC-6.1: usage that arrives after the end of the run records its model', async () => {
    const { run } = await newRun();
    const { store } = createStore(2);
    const admitted = await store.admit(run);
    await store.finish(admitted.id, { status: 'failed', failureReason: 'interrupted' });
    expect((await readRun(admitted.id)).model).toBeNull();
    await store.recordCall(admitted, MODELS.report, usage({ inputTokens: 500 }));
    expect(await readRun(admitted.id)).toMatchObject({ model: MODELS.report, inputTokens: 500 });
  });

  it('004/NFR-010: a finished run leaves no listener on the signals it was given', async () => {
    const { deps } = await contextFor((await admitNew()).admitted, []);
    const controller = new AbortController();
    const giveUp = new AbortController();
    const works: (() => Promise<{ ending: { status: 'succeeded' } }>)[] = [
      () => Promise.resolve({ ending: { status: 'succeeded' } }),
      () => Promise.reject(new Error('bug')),
    ];
    for (const work of works) {
      const { admitted } = await admitNew();
      let during = 0;
      await executeRun(deps, admitted, { signal: controller.signal, giveUp: giveUp.signal }, () => {
        during = getEventListeners(giveUp.signal, 'abort').length;
        return work();
      });
      expect(during).toBe(1);
      expect(getEventListeners(giveUp.signal, 'abort')).toHaveLength(0);
      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
    }
  });

  it('004/NFR-010: an aborted run ends when its work settles, or when the process gives up', async () => {
    const { run } = await newRun();
    const admitted = await createStore(2).store.admit(run);
    const controller = new AbortController();
    const { deps } = await contextFor(admitted, []);
    const slow = deferred<{ ending: { status: 'succeeded' } }>();
    const aborted = deferred<unknown>();
    const running = executeRun(
      deps,
      admitted,
      { signal: controller.signal, onAborted: aborted.resolve },
      () => slow.promise,
    );
    controller.abort(new RunAbortedError('timeout'));
    const timeout = { status: 'failed', failureReason: 'timeout' };
    expect(await aborted.promise).toEqual(timeout);
    expect((await readRun(admitted.id)).status).toBe('running');
    // Its late result does not count.
    slow.resolve({ ending: { status: 'succeeded' } });
    expect(await running).toEqual(timeout);

    const stuck = await createStore(2).store.admit(run);
    const giveUp = AbortSignal.abort();
    const ending = executeRun(deps, stuck, { signal: controller.signal, giveUp }, () =>
      Promise.reject(new Error('must not run')),
    );
    expect(await ending).toEqual(timeout);
    // Aborted before it starts.
    const late = await createStore(2).store.admit(run);
    expect(
      await executeRun(deps, late, { signal: AbortSignal.abort('shutdown') }, () =>
        Promise.reject(new Error('must not run')),
      ),
    ).toEqual({ status: 'failed', failureReason: 'interrupted' });
  });

  it('004/NFR-007: prompt content goes to spans only when allowed, and never in chat', async () => {
    for (const [kind, tracePromptContent, recorded] of [
      ['report', true, true],
      ['report', false, false],
      ['chat', true, false],
    ] as const) {
      spans.reset();
      const { run } = await newRun(kind);
      const admitted = await createStore(2).store.admit(run);
      const { context } = await contextFor(admitted, [answer({ inputTokens: 1 })], {
        tracePromptContent,
      });
      await ask(context);
      const { attributes } = spans.named(`chat ${MODELS.report}`);
      expect('gen_ai.input.messages' in attributes).toBe(recorded);
    }
  });

  it('004/NFR-010: shutdown waits for runs started meanwhile and gives up on stuck ones', async () => {
    const active = new ActiveRuns(1);
    const ended: string[] = [];
    void active.start(60_000, async ({ giveUp }) => {
      await untilAborted(giveUp).catch(() => undefined);
      ended.push('stuck');
      // Admitted by a request while the service was already closing.
      void active.start(60_000, async ({ signal }) => {
        expect(signal.aborted).toBe(true);
        await setTimeout(50);
        ended.push('late');
      });
    });
    await active.close(1);
    expect(ended).toEqual(['stuck', 'late']);
  });

  it('004/NFR-007: a message shaped like a stack frame is not logged', () => {
    const error = new Error('failed\n    at my secret card 4111:1:1\n    at x (4111:1:1)');
    const { frames } = describeError(error);
    expect(frames.length).toBeGreaterThan(0);
    expect(JSON.stringify(frames)).not.toContain('4111');
    error.message = 'changed later';
    expect(describeError(error).frames).toEqual([]);
  });

  it('004/NFR-007: logs describe an error without its message', () => {
    const error = new Error('Failed query, params: my question', {
      cause: Object.assign(new Error('duplicate'), { code: '23505' }),
    });
    const description = describeError(error);
    expect(description).toMatchObject({ type: 'Error', code: '23505' });
    expect(description.frames.length).toBeGreaterThan(0);
    expect(JSON.stringify(description)).not.toContain('my question');
    expect(describeError('text')).toEqual({ type: 'string', code: undefined, frames: [] });
    expect(endingOf(error)).toEqual({ status: 'failed', failureReason: 'internal' });
  });
});
