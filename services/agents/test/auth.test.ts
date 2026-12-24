import { randomUUID } from 'node:crypto';

import { projectMembers } from '@lever/db';
import { apiErrorSchema } from '@lever/schemas';
import { registerErrorHandlers } from '@lever/service-kit';
import { eq } from 'drizzle-orm';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  consoleUserOf,
  requireConsoleUser,
  requireExperimentAccess,
  requireServiceToken,
} from '../src/auth.js';
import {
  createTestProject,
  createUser,
  HOOK_TIMEOUT_MS,
  SERVICE_TOKEN,
  useAdminDb,
  userHeaders,
  useServiceDb,
  type TestProject,
} from './helpers.js';
import { captureLogger } from './log-capture.js';

const admin = useAdminDb();
const db = useServiceDb();
const { logger, lines } = captureLogger();
let app: FastifyInstance;
let project: TestProject;

beforeAll(async () => {
  project = await createTestProject(admin);
  app = Fastify({ loggerInstance: logger });
  registerErrorHandlers(app);
  app.decorateRequest('consoleUserId', null);
  app.post('/job', { preHandler: requireServiceToken(SERVICE_TOKEN) }, (request) => ({
    userId: request.consoleUserId,
  }));
  for (const minimum of ['viewer', 'editor'] as const) {
    app.post<{ Params: { id: string } }>(
      `/experiments/:id/${minimum}`,
      { preHandler: requireConsoleUser(SERVICE_TOKEN) },
      async (request) => {
        const userId = consoleUserOf(request);
        const access = await requireExperimentAccess(db, {
          userId,
          experimentId: request.params.id,
          minimum,
        });
        return { userId, ...access };
      },
    );
  }
  app.post('/unprotected', (request) => ({ userId: consoleUserOf(request) }));
  await app.ready();
}, HOOK_TIMEOUT_MS);

afterAll(() => app.close(), HOOK_TIMEOUT_MS);

const post = (url: string, headers: Record<string, string>, payload: object = {}) =>
  app.inject({ method: 'POST', url, headers, payload });

const errorCode = (response: { json: () => unknown }) =>
  apiErrorSchema.parse(response.json()).error.code;

describe('service token', () => {
  it('004/FR-001: requests without a valid service token get 401', async () => {
    const editor = await createUser(admin, project.projectId, 'editor');
    for (const headers of [
      {},
      { authorization: 'Bearer nope' },
      { authorization: SERVICE_TOKEN },
      { authorization: `Bearer ${SERVICE_TOKEN}x` },
      { authorization: `Basic ${SERVICE_TOKEN}` },
    ]) {
      for (const url of ['/job', `/experiments/${project.experimentId}/viewer`]) {
        const response = await post(url, { ...headers, 'x-lever-user-id': editor });
        expect(response.statusCode).toBe(401);
        expect(errorCode(response)).toBe('unauthorized');
      }
    }
    const job = await post('/job', userHeaders(editor));
    expect(job.statusCode).toBe(200);
    expect(job.json()).toEqual({ userId: null });
  });

  it('004/NFR-007: the service token never reaches the logs', async () => {
    const editor = await createUser(admin, project.projectId, 'editor');
    await post(`/experiments/${project.experimentId}/viewer`, userHeaders(editor));
    await post('/job', { authorization: `Bearer ${SERVICE_TOKEN}-wrong` });
    expect(lines.length).toBeGreaterThan(0);
    expect(JSON.stringify(lines)).not.toContain(SERVICE_TOKEN);
    expect(lines).toContainEqual(expect.objectContaining({ userId: editor, msg: 'console user' }));
  });
});

describe('console user', () => {
  it('004/FR-001: user routes require a valid X-Lever-User-Id and ignore any user id in the body', async () => {
    const url = `/experiments/${project.experimentId}/viewer`;
    const editor = await createUser(admin, project.projectId, 'editor');
    const token = { authorization: `Bearer ${SERVICE_TOKEN}` };
    for (const headers of [token, { ...token, 'x-lever-user-id': 'admin' }]) {
      const response = await post(url, headers, { userId: editor });
      expect(response.statusCode).toBe(401);
      expect(errorCode(response)).toBe('unauthorized');
    }

    const viewer = await createUser(admin, project.projectId, 'viewer');
    const response = await post(url, userHeaders(viewer), { userId: editor });
    expect(response.json()).toMatchObject({ userId: viewer, projectId: project.projectId });
  });

  it('004/AC-1.1: a viewer cannot request a report and an editor can', async () => {
    const url = `/experiments/${project.experimentId}/editor`;
    const viewer = await createUser(admin, project.projectId, 'viewer');
    const denied = await post(url, userHeaders(viewer));
    expect(denied.statusCode).toBe(403);
    expect(errorCode(denied)).toBe('forbidden');

    for (const role of ['editor', 'admin'] as const) {
      const allowed = await createUser(admin, project.projectId, role);
      expect((await post(url, userHeaders(allowed))).statusCode).toBe(200);
    }
  });

  it('004/FR-001: a user outside the project gets 404', async () => {
    const other = await createTestProject(admin);
    const outsider = await createUser(admin, other.projectId, 'admin');
    const editor = await createUser(admin, project.projectId, 'editor');
    const attempts = [
      { userId: outsider, experimentId: project.experimentId },
      { userId: randomUUID(), experimentId: project.experimentId },
      { userId: editor, experimentId: randomUUID() },
      { userId: editor, experimentId: 'not-a-uuid' },
    ];
    const bodies = [];
    for (const { userId, experimentId } of attempts) {
      const response = await post(`/experiments/${experimentId}/viewer`, userHeaders(userId));
      expect(response.statusCode).toBe(404);
      bodies.push(apiErrorSchema.parse(response.json()).error.message);
    }
    // The answer does not reveal whether the experiment exists.
    expect(new Set(bodies).size).toBe(1);
  });

  it('004/FR-001: a role change applies to the next request', async () => {
    const url = `/experiments/${project.experimentId}/editor`;
    const user = await createUser(admin, project.projectId, 'viewer');
    expect((await post(url, userHeaders(user))).statusCode).toBe(403);
    await admin
      .update(projectMembers)
      .set({ role: 'editor' })
      .where(eq(projectMembers.userId, user));
    expect((await post(url, userHeaders(user))).statusCode).toBe(200);
    await admin.delete(projectMembers).where(eq(projectMembers.userId, user));
    expect((await post(url, userHeaders(user))).statusCode).toBe(404);
  });

  it('004/FR-001: a route without the preHandler fails instead of running without a user', async () => {
    const response = await post('/unprotected', userHeaders(randomUUID()));
    expect(response.statusCode).toBe(500);
    expect(errorCode(response)).toBe('internal');
  });
});
