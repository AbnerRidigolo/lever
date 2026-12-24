import { randomUUID } from 'node:crypto';

import { agentReports, agentRuns } from '@lever/db';
import {
  agentReportSchema,
  apiErrorSchema,
  createReportResponseSchema,
  type AgentReport,
} from '@lever/schemas';
import { count, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { GraphRunners } from '../src/graphs.js';
import { LlmError } from '../src/llm/types.js';
import { createMetrics } from '../src/metrics.js';
import {
  createTestProject,
  createUser,
  HOOK_TIMEOUT_MS,
  insertAnalysisRun,
  one,
  useAdminDb,
  userHeaders,
  useServiceDb,
} from './helpers.js';
import { createTestApp, deferred, fakeGraphs, PROMPT_VERSION, untilAborted } from './test-app.js';

type ReportRunner = GraphRunners['report']['run'];
type ReportResult = Awaited<ReturnType<ReportRunner>>;

const WAIT = { timeout: 50_000, interval: 20 };
const MINUTE_MS = 60_000;

const admin = useAdminDb();
const db = useServiceDb();
const apps: FastifyInstance[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
}, HOOK_TIMEOUT_MS);

const reportBody = (overrides: Partial<AgentReport> = {}): AgentReport => ({
  summary: 'The variant converts more.',
  recommendation: 'keep_running',
  findings: [{ text: 'The primary metric improved.', citations: [] }],
  caveats: [],
  analysisRunId: randomUUID(),
  promptVersion: 'filled by the core',
  model: 'claude-sonnet-5-5',
  ruleOverrides: [],
  tokens: { input: 0, output: 0, cache: 0 },
  ...overrides,
});
const ready = (): Promise<ReportResult> =>
  Promise.resolve({ status: 'ready', report: reportBody() });

/** A project with an analysis run, an editor and an app over the given runner. */
async function setup(
  runner: ReportRunner = ready,
  overrides: Parameters<typeof createTestApp>[1] = {},
  options: { analysis?: boolean } = {},
) {
  const project = await createTestProject(admin);
  const editor = await createUser(admin, project.projectId, 'editor');
  const analysisRunId =
    options.analysis === false
      ? null
      : await insertAnalysisRun(admin, { ...project, environmentId: project.developmentId });
  const run = vi.fn(runner);
  const open = (extra: Parameters<typeof createTestApp>[1] = {}) => {
    const app = createTestApp(db, {
      graphs: fakeGraphs({ report: run }),
      ...overrides,
      ...extra,
    });
    apps.push(app);
    return app;
  };
  const app = open();
  const post = (
    body: Record<string, unknown> = { environment: 'development' },
    request: { userId?: string; experimentId?: string; app?: FastifyInstance } = {},
  ) =>
    (request.app ?? app).inject({
      method: 'POST',
      url: `/v1/experiments/${request.experimentId ?? project.experimentId}/reports`,
      headers: userHeaders(request.userId ?? editor),
      payload: body,
    });
  const get = (reportId: string, userId = editor) =>
    app.inject({ method: 'GET', url: `/v1/reports/${reportId}`, headers: userHeaders(userId) });
  return { project, editor, analysisRunId, run, app, open, post, get };
}

const created = (response: { json: () => unknown }) =>
  createReportResponseSchema.parse(response.json());
const errorOf = (response: { json: () => unknown }) => apiErrorSchema.parse(response.json()).error;

const readReport = async (id: string) =>
  one(
    await db
      .select({ report: agentReports, run: agentRuns })
      .from(agentReports)
      .innerJoin(agentRuns, eq(agentRuns.id, agentReports.agentRunId))
      .where(eq(agentReports.id, id)),
  );

async function waitForStatus(id: string, status: 'ready' | 'failed') {
  await vi.waitFor(async () => {
    expect((await readReport(id)).report.status).toBe(status);
  }, WAIT);
  return readReport(id);
}

async function countRows(projectId: string, experimentId: string) {
  const [runs] = await db
    .select({ value: count() })
    .from(agentRuns)
    .where(eq(agentRuns.projectId, projectId));
  const [reports] = await db
    .select({ value: count() })
    .from(agentReports)
    .where(eq(agentReports.experimentId, experimentId));
  return { runs: runs?.value, reports: reports?.value };
}

describe('POST /v1/experiments/:id/reports', () => {
  it('004/AC-1.1: an editor gets 202 and the report goes from pending to ready', async () => {
    const result = deferred<ReportResult>();
    const metrics = createMetrics();
    const { post, get, analysisRunId, project, run } = await setup(() => result.promise, {
      metrics,
    });
    const response = await post();
    expect(response.statusCode).toBe(202);
    const { reportId, status } = created(response);
    expect(status).toBe('pending');

    const pending = await get(reportId);
    expect(pending.statusCode).toBe(409);
    expect(errorOf(pending)).toMatchObject({
      code: 'conflict',
      details: [{ path: 'status', message: 'pending' }],
    });

    const ruleOverrides = [
      { from: 'ship_variant' as const, to: 'keep_running' as const, rule: 'sample_size' },
    ];
    result.resolve({ status: 'ready', report: reportBody({ ruleOverrides }) });
    const stored = await waitForStatus(reportId, 'ready');
    expect(stored.run).toMatchObject({ kind: 'report', status: 'succeeded' });
    expect(stored.report.ruleOverrides).toEqual(ruleOverrides);
    expect((await metrics.ruleOverrides.get()).values).toMatchObject([
      { labels: { rule: 'sample_size' }, value: 1 },
    ]);

    expect(run.mock.calls[0]?.[0].scope).toEqual({
      projectId: project.projectId,
      environmentId: project.developmentId,
      experimentId: project.experimentId,
      analysisRunId,
    });
    const viewer = await createUser(admin, project.projectId, 'viewer');
    const read = await get(reportId, viewer);
    expect(read.statusCode).toBe(200);
    expect(agentReportSchema.parse(read.json())).toMatchObject({
      analysisRunId,
      promptVersion: PROMPT_VERSION,
      ruleOverrides,
    });
  });

  it('004/AC-1.1: viewers, strangers and invalid requests create nothing', async () => {
    const { post, get, project, run } = await setup();
    const viewer = await createUser(admin, project.projectId, 'viewer');
    const stranger = await createUser(admin);
    expect((await post(undefined, { userId: viewer })).statusCode).toBe(403);
    expect((await post(undefined, { userId: stranger })).statusCode).toBe(404);
    expect((await post(undefined, { experimentId: randomUUID() })).statusCode).toBe(404);
    expect((await post({ environment: 'staging' })).statusCode).toBe(422);
    expect(await countRows(project.projectId, project.experimentId)).toEqual({
      runs: 0,
      reports: 0,
    });

    const { reportId } = created(await post());
    expect((await get(reportId, stranger)).statusCode).toBe(404);
    expect((await get(randomUUID())).statusCode).toBe(404);
    expect((await get('not-a-uuid')).statusCode).toBe(404);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('004/AC-1.5: without a succeeded run the route answers 409 no_analysis_run and never calls the runner', async () => {
    const { post, project, run } = await setup(ready, {}, { analysis: false });
    await insertAnalysisRun(
      admin,
      { ...project, environmentId: project.developmentId },
      { status: 'failed' },
    );
    // Succeeded, but in another environment.
    await insertAnalysisRun(admin, { ...project, environmentId: project.productionId });
    const response = await post();
    expect(response.statusCode).toBe(409);
    expect(errorOf(response).code).toBe('no_analysis_run');
    expect(run).not.toHaveBeenCalled();
    expect((await countRows(project.projectId, project.experimentId)).runs).toBe(0);
  });

  it('004/FR-001: without graphs the route answers 503 and creates nothing', async () => {
    const { post, project, open } = await setup();
    const response = await post(undefined, { app: open({ graphs: null }) });
    expect(response.statusCode).toBe(503);
    expect(errorOf(response).code).toBe('service_unavailable');
    expect((await countRows(project.projectId, project.experimentId)).runs).toBe(0);
  });
});

describe('idempotency', () => {
  it('004/AC-1.6: the report is stored with the analysis run it used', async () => {
    const { post, project, analysisRunId } = await setup();
    const first = created(await post());
    await waitForStatus(first.reportId, 'ready');
    const newer = await insertAnalysisRun(
      admin,
      { ...project, environmentId: project.developmentId },
      { startedAt: new Date('2026-12-06T00:00:00.000Z') },
    );
    const second = created(await post());
    expect(second.reportId).not.toBe(first.reportId);
    expect((await readReport(first.reportId)).report.analysisRunId).toBe(analysisRunId);
    expect((await readReport(second.reportId)).report.analysisRunId).toBe(newer);
  });

  it('004/AC-1.7: the same run and prompt returns the existing report with 200', async () => {
    const { post, run } = await setup();
    const first = created(await post());
    await waitForStatus(first.reportId, 'ready');
    const again = await post({ environment: 'development', force: false });
    expect(again.statusCode).toBe(200);
    expect(created(again)).toEqual({ reportId: first.reportId, status: 'ready' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('004/AC-1.7: two simultaneous requests create one report and one run', async () => {
    const { post, project, run } = await setup();
    const responses = await Promise.all([post(), post(), post()]);
    expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 200, 202]);
    expect(new Set(responses.map((response) => created(response).reportId)).size).toBe(1);
    expect(await countRows(project.projectId, project.experimentId)).toEqual({
      runs: 1,
      reports: 1,
    });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('004/AC-1.7: without force the most recent report is returned, even failed or forced', async () => {
    let attempt = 0;
    const { post } = await setup(() => {
      attempt += 1;
      return attempt === 2 ? ready() : Promise.resolve(failedGrounding);
    });
    const failed = created(await post());
    await waitForStatus(failed.reportId, 'failed');
    expect(created(await post())).toEqual({ reportId: failed.reportId, status: 'failed' });

    const forced = await post({ environment: 'development', force: true });
    expect(forced.statusCode).toBe(202);
    const { reportId } = created(forced);
    await waitForStatus(reportId, 'ready');
    expect(created(await post())).toEqual({ reportId, status: 'ready' });
  });

  it('004/AC-1.7: force creates a new report even while another is pending', async () => {
    const result = deferred<ReportResult>();
    const { post, project } = await setup(() => result.promise);
    const first = created(await post());
    const forced = await post({ environment: 'development', force: true });
    expect(forced.statusCode).toBe(202);
    expect(created(forced).reportId).not.toBe(first.reportId);
    expect(await countRows(project.projectId, project.experimentId)).toEqual({
      runs: 2,
      reports: 2,
    });
    result.resolve(await ready());
    await waitForStatus(first.reportId, 'ready');
    await waitForStatus(created(forced).reportId, 'ready');
  });
});

const failedGrounding = { status: 'failed', reason: 'grounding_failed' } as const;

describe('failures', () => {
  it('004/AC-1.7: a report left pending by a crash is failed after five minutes and force creates a new one', async () => {
    const clock = { now: new Date() };
    const stuck = deferred<ReportResult>();
    const { post, run } = await setup(() => stuck.promise, { now: () => clock.now });
    const first = created(await post());
    const start = clock.now.getTime();

    clock.now = new Date(start + 5 * MINUTE_MS);
    expect(created(await post())).toEqual({ reportId: first.reportId, status: 'pending' });

    clock.now = new Date(start + 5 * MINUTE_MS + 1);
    expect(created(await post())).toEqual({ reportId: first.reportId, status: 'failed' });
    expect((await readReport(first.reportId)).run).toMatchObject({
      status: 'failed',
      failureReason: 'interrupted',
    });
    run.mockImplementation(ready);
    const forced = await post({ environment: 'development', force: true });
    expect(forced.statusCode).toBe(202);
    await waitForStatus(created(forced).reportId, 'ready');
    stuck.resolve(await ready());
  });

  it('004/AC-1.7: a late runner cannot finish a run already marked as interrupted', async () => {
    const clock = { now: new Date() };
    const slow = deferred<ReportResult>();
    const { post, app } = await setup(() => slow.promise, { now: () => clock.now });
    const { reportId } = created(await post());
    clock.now = new Date(clock.now.getTime() + 6 * MINUTE_MS);
    expect(created(await post()).status).toBe('failed');

    slow.resolve(await ready());
    // Waits for the late runner to try to finish.
    await app.close();
    const { report, run } = await readReport(reportId);
    expect(report).toMatchObject({ status: 'failed', body: null });
    expect(run).toMatchObject({ status: 'failed', failureReason: 'interrupted' });
  });

  it('004/AC-2.3: a grounding failure stores failed with grounding_failed and no body', async () => {
    const { post, get } = await setup(() => Promise.resolve(failedGrounding));
    const { reportId } = created(await post());
    const { report, run } = await waitForStatus(reportId, 'failed');
    expect(report.body).toBeNull();
    expect(run).toMatchObject({ status: 'failed', failureReason: 'grounding_failed' });
    expect(errorOf(await get(reportId)).details).toEqual([{ path: 'status', message: 'failed' }]);
  });

  it('004/AC-2.1: the core verifies the report even if the graph did not', async () => {
    const findings = [{ text: 'Subiu 99%.', citations: [] }];
    const { post } = await setup(() =>
      Promise.resolve({ status: 'ready', report: reportBody({ findings }) }),
    );
    const { report, run } = await waitForStatus(created(await post()).reportId, 'failed');
    expect(report.body).toBeNull();
    expect(run.failureReason).toBe('grounding_failed');
  });

  it('004/AC-6.3: an exhausted daily budget answers 429 budget_exhausted', async () => {
    const { post, project, run } = await setup(ready, { dailyBudgetUsd: 0.01 });
    const response = await post();
    expect(response.statusCode).toBe(429);
    expect(errorOf(response).code).toBe('budget_exhausted');
    expect(run).not.toHaveBeenCalled();
    expect(await countRows(project.projectId, project.experimentId)).toEqual({
      runs: 0,
      reports: 0,
    });
  });

  it('004/NFR-010: a runner that throws marks the run and the report as failed and the service keeps serving', async () => {
    const { post, run, app } = await setup();
    for (const [runner, failureReason] of [
      [() => Promise.reject(new Error('bug')), 'internal'],
      [() => Promise.reject(new LlmError('provider_error', 'HTTP 500')), 'llm_provider_error'],
      // Not a valid report.
      [() => Promise.resolve({ status: 'ready', report: reportBody({ summary: '' }) }), 'internal'],
    ] as [ReportRunner, string][]) {
      run.mockImplementation(runner);
      const { reportId } = created(await post({ environment: 'development', force: true }));
      const stored = await waitForStatus(reportId, 'failed');
      expect(stored.run).toMatchObject({ status: 'failed', failureReason });
      expect(stored.report.body).toBeNull();
    }
    expect((await app.inject({ url: '/healthz' })).statusCode).toBe(200);
    run.mockImplementation(ready);
    const { reportId } = created(await post({ environment: 'development', force: true }));
    await waitForStatus(reportId, 'ready');
  });

  it('004/NFR-010: interrupted and stale runs become failed', async () => {
    const never = () => new Promise<never>(() => undefined);
    const clock = { now: new Date() };
    const { post, app, open, run } = await setup(never, {
      now: () => clock.now,
      shutdownGraceMs: 1,
    });
    // Shutdown does not wait for a run that never ends.
    const { reportId } = created(await post());
    await app.close();
    expect((await readReport(reportId)).run.failureReason).toBe('interrupted');
    expect((await readReport(reportId)).report.status).toBe('failed');

    // A run past its deadline.
    run.mockImplementation((ctx) => untilAborted(ctx.signal));
    const impatient = open({ deadlinesMs: { report: 1 } });
    const force = { environment: 'development', force: true };
    const late = created(await post(force, { app: impatient }));
    expect((await waitForStatus(late.reportId, 'failed')).run.failureReason).toBe('timeout');

    run.mockImplementation(never);
    // Left behind by a process that died: ended by the boot of the next one.
    const crashed = created(await post(force, { app: open() }));
    clock.now = new Date(clock.now.getTime() + 6 * MINUTE_MS);
    await open().ready();
    expect((await readReport(crashed.reportId)).run.failureReason).toBe('interrupted');
  });
});
