import { randomUUID } from 'node:crypto';

import { agentRuns } from '@lever/db';
import { apiErrorSchema, guardianRunResponseSchema } from '@lever/schemas';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { GraphRunners } from '../src/graphs.js';
import {
  createTestProject,
  HOOK_TIMEOUT_MS,
  insertAnalysisRun,
  one,
  SERVICE_TOKEN,
  useAdminDb,
  useServiceDb,
} from './helpers.js';
import { createTestApp, fakeGraphs, PROMPT_VERSION } from './test-app.js';

type GuardianRunner = GraphRunners['guardian']['run'];

const admin = useAdminDb();
const db = useServiceDb();
const apps: FastifyInstance[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
}, HOOK_TIMEOUT_MS);

async function setup(runner: GuardianRunner, overrides: Parameters<typeof createTestApp>[1] = {}) {
  const project = await createTestProject(admin);
  const where = { ...project, environmentId: project.developmentId };
  const analysisRunId = await insertAnalysisRun(admin, where);
  const run = vi.fn(runner);
  const app = createTestApp(db, { graphs: fakeGraphs({ guardian: run }), ...overrides });
  apps.push(app);
  const post = (payload: Record<string, unknown>, token = SERVICE_TOKEN) =>
    app.inject({
      method: 'POST',
      url: '/v1/guardian/runs',
      headers: { authorization: `Bearer ${token}` },
      payload,
    });
  return { app, project, where, analysisRunId, run, post };
}

const readRun = async (id: string) =>
  one(await db.select().from(agentRuns).where(eq(agentRuns.id, id)));
const codeOf = (response: { json: () => unknown }) =>
  apiErrorSchema.parse(response.json()).error.code;

describe('POST /v1/guardian/runs', () => {
  it('004/AC-3.1: the guardian route takes the service token and answers 202 with the run id', async () => {
    const seen: unknown[] = [];
    const { app, project, analysisRunId, run, post } = await setup(async (ctx) => {
      const { scope, tools } = ctx.forExperiment(project.experimentId);
      seen.push(scope, (await tools.run('getLatestResults', {})).data);
      return { outcome: 'no_action' };
    });
    expect((await post({ analysisRunId }, 'wrong-token')).statusCode).toBe(401);
    const response = await post({ analysisRunId });
    expect(response.statusCode).toBe(202);
    const { runId } = guardianRunResponseSchema.parse(response.json());

    // Waits for the background run.
    await app.close();
    expect(await readRun(runId)).toMatchObject({
      kind: 'guardian',
      status: 'succeeded',
      outcome: 'no_action',
      promptVersion: PROMPT_VERSION,
      projectId: project.projectId,
      environmentId: project.developmentId,
    });
    expect(run.mock.calls[0]?.[1]).toEqual({ analysisRunId });
    expect(seen).toMatchObject([
      { analysisRunId, experimentId: project.experimentId },
      [{ users: 777 }],
    ]);
  });

  it('004/AC-3.1: an unknown analysis run gets 404 and an unfinished one 409', async () => {
    const { where, run, post } = await setup(() => Promise.resolve({ outcome: 'no_action' }));
    const unknown = await post({ analysisRunId: randomUUID() });
    expect([unknown.statusCode, codeOf(unknown)]).toEqual([404, 'not_found']);
    for (const status of ['running', 'failed'] as const) {
      const response = await post({
        analysisRunId: await insertAnalysisRun(admin, where, { status }),
      });
      expect([response.statusCode, codeOf(response)]).toEqual([409, 'conflict']);
    }
    expect((await post({})).statusCode).toBe(422);
    expect(run).not.toHaveBeenCalled();
  });

  it('004/AC-3.5: with the daily budget exhausted the guardian runs without LLM', async () => {
    const { app, analysisRunId, run, post } = await setup(
      () => Promise.resolve({ outcome: 'action_requested' }),
      { dailyBudgetUsd: 0.000_001 },
    );
    const response = await post({ analysisRunId });
    expect(response.statusCode).toBe(202);
    await app.close();
    expect(run.mock.calls[0]?.[0].llmAllowed).toBe(false);
    expect(await readRun(guardianRunResponseSchema.parse(response.json()).runId)).toMatchObject({
      status: 'succeeded',
      outcome: 'action_requested',
      model: null,
    });
  });

  it('004/NFR-010: a guardian that throws ends as failed', async () => {
    const { app, analysisRunId, post } = await setup(() => Promise.reject(new Error('bug')));
    const response = await post({ analysisRunId });
    await app.close();
    expect(await readRun(guardianRunResponseSchema.parse(response.json()).runId)).toMatchObject({
      status: 'failed',
      failureReason: 'internal',
      outcome: null,
    });
  });
});
