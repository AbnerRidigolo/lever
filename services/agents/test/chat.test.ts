import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { connect, type AddressInfo } from 'node:net';

import { HumanMessage } from '@langchain/core/messages';
import { agentConversations, agentMessages, agentRuns } from '@lever/db';
import { apiErrorSchema, createConversationResponseSchema, type Citation } from '@lever/schemas';
import { asc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { BudgetExceededError } from '../src/budget/run-budget.js';
import type { GraphRunners } from '../src/graphs.js';
import { AnthropicLlmClient } from '../src/llm/anthropic.js';
import { FakeLlmClient } from '../src/llm/fake.js';
import { LlmError } from '../src/llm/types.js';
import { startAnthropicStub } from './anthropic-stub.js';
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
import { captureLogger } from './log-capture.js';
import { spans } from './span-recorder.js';
import { readStream } from './sse.js';
import { createTestApp, deferred, fakeGraphs, untilAborted } from './test-app.js';

type ChatRunner = GraphRunners['chat']['run'];

const WAIT = { timeout: 50_000, interval: 20 };
const QUESTION = 'Which variant wins, zebra-question?';

const admin = useAdminDb();
const db = useServiceDb();
const apps: FastifyInstance[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
}, HOOK_TIMEOUT_MS);

/** Reads the results and answers with a value of them, as a graph does. */
const answered: ChatRunner = async ({ tools }) => {
  const { data } = await tools.run('getLatestResults', {});
  const [result] = z.array(z.object({ resultId: z.string() })).parse(data);
  if (result === undefined) throw new Error('no results');
  const citation: Citation = {
    source: 'experiment_result',
    id: result.resultId,
    field: 'users',
    value: 777,
  };
  return { status: 'answered', text: 'Foram 777 usuários.', citations: [citation] };
};
const CITATIONS = [
  { source: 'experiment_result', id: expect.any(String) as string, field: 'users', value: 777 },
];
const waiting: ChatRunner = ({ signal }) => untilAborted(signal);

/** A listening app with a conversation owned by a viewer of the project. */
async function setup(
  runner: ChatRunner = answered,
  overrides: Parameters<typeof createTestApp>[1] = {},
  options: { analysis?: boolean } = {},
) {
  const project = await createTestProject(admin);
  const viewer = await createUser(admin, project.projectId, 'viewer');
  if (options.analysis !== false) {
    await insertAnalysisRun(admin, { ...project, environmentId: project.developmentId });
  }
  const run = vi.fn(runner);
  const app = createTestApp(db, { graphs: fakeGraphs({ chat: run }), ...overrides });
  apps.push(app);
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });

  const send = (path: string, body: unknown, userId = viewer, signal?: AbortSignal) =>
    fetch(`${origin}/v1/experiments/${path}`, {
      method: 'POST',
      headers: { ...userHeaders(userId), 'content-type': 'application/json' },
      body: JSON.stringify(body),
      ...(signal === undefined ? {} : { signal }),
    });
  const create = (body: unknown = { environment: 'development' }, userId = viewer) =>
    send(`${project.experimentId}/conversations`, body, userId);
  const { conversationId } = createConversationResponseSchema.parse(await (await create()).json());
  const ask = (
    where: { conversationId?: string; experimentId?: string; userId?: string } = {},
    content: unknown = QUESTION,
    signal?: AbortSignal,
  ) =>
    send(
      `${where.experimentId ?? project.experimentId}/conversations/${where.conversationId ?? conversationId}/messages`,
      { content },
      where.userId ?? viewer,
      signal,
    );
  const messages = () =>
    db
      .select()
      .from(agentMessages)
      .where(eq(agentMessages.conversationId, conversationId))
      .orderBy(asc(agentMessages.createdAt));
  const runs = () => db.select().from(agentRuns).where(eq(agentRuns.projectId, project.projectId));
  return { app, project, viewer, run, create, ask, messages, runs, conversationId };
}

const codeOf = async (response: Response) => apiErrorSchema.parse(await response.json()).error.code;

describe('conversations', () => {
  it('004/AC-5.1: creating a conversation requires an environment', async () => {
    const { create, project, conversationId, viewer } = await setup();
    expect((await create({})).status).toBe(422);
    expect((await create({ environment: 'staging' })).status).toBe(422);
    expect((await create(undefined, await createUser(admin))).status).toBe(404);
    const response = await create({ environment: 'production' });
    expect(response.status).toBe(201);

    expect(
      one(
        await db.select().from(agentConversations).where(eq(agentConversations.id, conversationId)),
      ),
    ).toMatchObject({
      projectId: project.projectId,
      experimentId: project.experimentId,
      environmentId: project.developmentId,
      userId: viewer,
    });
  });

  it('004/FR-001: without graphs the chat routes answer 503', async () => {
    const { project, viewer, conversationId } = await setup();
    const app = createTestApp(db);
    apps.push(app);
    const base = `/v1/experiments/${project.experimentId}/conversations`;
    for (const url of [base, `${base}/${conversationId}/messages`]) {
      const response = await app.inject({
        method: 'POST',
        url,
        headers: userHeaders(viewer),
        payload: { environment: 'development', content: QUESTION },
      });
      expect(response.statusCode).toBe(503);
    }
  });
});

describe('chat stream', () => {
  it('004/AC-5.1: the stream sends token, citations and done with an empty data object, in order', async () => {
    const { ask, run, project, conversationId } = await setup();
    const response = await ask();
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const { events, raw } = await readStream(response);
    expect(events).toEqual([
      { event: 'token', data: { text: 'Foram 777 usuários.' } },
      { event: 'citations', data: CITATIONS },
      { event: 'done', data: {} },
    ]);
    expect(raw.endsWith('event: done\ndata: {}\n\n')).toBe(true);
    expect(run.mock.calls[0]?.[0].scope).toMatchObject({
      experimentId: project.experimentId,
      environmentId: project.developmentId,
    });
    expect(run.mock.calls[0]?.[1]).toEqual({ threadId: conversationId, question: QUESTION });
  });

  it('004/NFR-002: headers are sent before the answer and comments keep the stream open', async () => {
    const release = deferred();
    const { ask } = await setup(
      async (...args) => {
        await release.promise;
        return answered(...args);
      },
      { keepAliveMs: 1 },
    );
    // `fetch` resolves with the headers, while the runner is still waiting.
    const response = await ask();
    expect(response.status).toBe(200);
    release.resolve();
    const { comments, events } = await readStream(response);
    expect(comments).toBeGreaterThan(0);
    expect(events.at(-1)?.event).toBe('done');
  });

  it('004/AC-5.2: a rejected answer sends only a grounding_failed error event and is not stored', async () => {
    const { ask, messages, runs } = await setup(() =>
      Promise.resolve({ status: 'failed', reason: 'grounding_failed' }),
    );
    const { events } = await readStream(await ask());
    expect(events).toEqual([{ event: 'error', data: { code: 'grounding_failed' } }]);
    expect((await messages()).map((message) => message.role)).toEqual(['user']);
    expect(one(await runs())).toMatchObject({
      kind: 'chat',
      status: 'failed',
      failureReason: 'grounding_failed',
    });
  });

  it('004/NFR-010: failures of the run become error events', async () => {
    const { ask, run } = await setup();
    for (const [error, code] of [
      [new LlmError('provider_error', 'HTTP 500'), 'service_unavailable'],
      [new BudgetExceededError(), 'internal'],
      [new Error('bug'), 'internal'],
    ] as const) {
      run.mockImplementation(() => Promise.reject(error));
      const { events } = await readStream(await ask());
      expect(events).toEqual([{ event: 'error', data: { code } }]);
    }
  });

  it('004/NFR-010: a graph that retries after an LLM timeout ends with service_unavailable', async () => {
    const { ask, runs } = await setup(
      async ({ llm }) => {
        const call = () =>
          llm.complete({
            node: 'draft',
            model: 'claude-sonnet-5-5',
            effort: 'low',
            messages: [new HumanMessage('Go.')],
            output: { name: 'answer', schema: z.object({ text: z.string() }) },
          });
        await call().catch(call);
        throw new Error('the second call is refused');
      },
      { llm: new FakeLlmClient({ draft: [new LlmError('timeout', 'no answer')] }) },
    );
    const { events } = await readStream(await ask());
    expect(events).toEqual([{ event: 'error', data: { code: 'service_unavailable' } }]);
    // The estimate of the lost call took all the output: the provider is the cause.
    expect(one(await runs())).toMatchObject({ status: 'failed', failureReason: 'llm_timeout' });
  });

  it('004/NFR-010: a chat past its deadline ends with service_unavailable', async () => {
    const { ask, runs } = await setup(waiting, {
      deadlinesMs: { chat: 1 },
    });
    const { events } = await readStream(await ask());
    expect(events).toEqual([{ event: 'error', data: { code: 'service_unavailable' } }]);
    await vi.waitFor(async () => {
      expect(one(await runs()).failureReason).toBe('timeout');
    }, WAIT);
  });

  it('004/NFR-010: a client disconnect aborts the run', async () => {
    const started = deferred<AbortSignal>();
    const { ask, runs, messages } = await setup((ctx) => {
      started.resolve(ctx.signal);
      return untilAborted(ctx.signal);
    });
    const client = new AbortController();
    await ask({}, QUESTION, client.signal);
    const signal = await started.promise;
    expect(signal.aborted).toBe(false);
    client.abort();
    await vi.waitFor(async () => {
      expect(one(await runs())).toMatchObject({
        status: 'failed',
        failureReason: 'client_disconnected',
      });
    }, WAIT);
    expect(signal.aborted).toBe(true);
    expect(await messages()).toHaveLength(1);
  });

  it('004/NFR-010: shutdown ends the open streams', async () => {
    const { ask, app, runs } = await setup(() => new Promise<never>(() => undefined), {
      shutdownGraceMs: 1,
    });
    const response = await ask();
    const [{ events }] = await Promise.all([readStream(response), app.close()]);
    expect(events).toEqual([{ event: 'error', data: { code: 'service_unavailable' } }]);
    expect(one(await runs()).failureReason).toBe('interrupted');
  });
});

describe('one question at a time', () => {
  it('004/AC-5.5: a second question while one is answered gets 409 and is not stored', async () => {
    const release = deferred();
    const { ask, create, messages, run } = await setup(async (...args) => {
      await release.promise;
      return answered(...args);
    });
    const responses = await Promise.all([ask(), ask()]);
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 409]);
    const [accepted, refused] = z
      .tuple([z.instanceof(Response), z.instanceof(Response)])
      .parse(responses.sort((left, right) => left.status - right.status));
    expect(await codeOf(refused)).toBe('conflict');
    expect(await messages()).toHaveLength(1);
    // Another conversation of the same person is free.
    const other = createConversationResponseSchema.parse(await (await create()).json());
    const parallel = await ask(other);
    expect(parallel.status).toBe(200);

    release.resolve();
    await Promise.all([readStream(accepted), readStream(parallel)]);
    expect((await readStream(await ask())).events.at(-1)?.event).toBe('done');
    expect(await messages()).toHaveLength(4);
    expect(run).toHaveBeenCalledTimes(3);
  });

  it('004/AC-5.5: an aborted question keeps the conversation busy until the graph stops, at most five minutes', async () => {
    const clock = { now: new Date() };
    const started = deferred<AbortSignal>();
    const { ask, run, runs } = await setup(
      ({ signal }) => {
        started.resolve(signal);
        return new Promise<never>(() => undefined);
      },
      { shutdownGraceMs: 1, now: () => clock.now },
    );
    const client = new AbortController();
    await ask({}, QUESTION, client.signal);
    const signal = await started.promise;
    client.abort();
    await vi.waitFor(() => {
      expect(signal.aborted).toBe(true);
    }, WAIT);
    // This graph never stops, and could still write to the thread.
    expect(await codeOf(await ask())).toBe('conflict');
    expect(one(await runs()).status).toBe('running');

    clock.now = new Date(clock.now.getTime() + 5 * 60_000 + 1);
    run.mockImplementation(() => Promise.resolve({ status: 'failed', reason: 'grounding_failed' }));
    const response = await ask();
    expect(response.status).toBe(200);
    await readStream(response);
    expect((await runs()).map(({ failureReason }) => failureReason).sort()).toEqual([
      'grounding_failed',
      'interrupted',
    ]);
  });

  it('004/NFR-010: the error is sent at the deadline, before the graph stops', async () => {
    const stopped = deferred();
    const { ask, runs } = await setup(
      async () => {
        await stopped.promise;
        return { status: 'failed', reason: 'grounding_failed' };
      },
      { deadlinesMs: { chat: 1_000 } },
    );
    const { events } = await readStream(await ask());
    expect(events).toEqual([{ event: 'error', data: { code: 'service_unavailable' } }]);
    stopped.resolve();
    await vi.waitFor(async () => {
      expect(one(await runs()).failureReason).toBe('timeout');
    }, WAIT);
  });
});

describe('core checks', () => {
  it('004/AC-5.2: the core verifies the answer even if the graph did not', async () => {
    const { ask, messages, runs } = await setup(() =>
      Promise.resolve({ status: 'answered', text: 'Subiu 99%.', citations: [] }),
    );
    const { raw, events } = await readStream(await ask());
    expect(events).toEqual([{ event: 'error', data: { code: 'grounding_failed' } }]);
    expect(raw).not.toContain('99');
    expect(await messages()).toHaveLength(1);
    expect(one(await runs()).failureReason).toBe('grounding_failed');
  });

  it('004/AC-6.3: questions abandoned before the answer spend the daily budget', async () => {
    const stub = await startAnthropicStub();
    try {
      stub.reply('hang');
      const { ask, runs } = await setup(
        async ({ llm }) => {
          await llm.complete({
            node: 'draft',
            model: 'claude-sonnet-5-5',
            effort: 'low',
            messages: [new HumanMessage('Go.')],
            output: { name: 'answer', schema: z.object({ text: z.string() }) },
          });
          throw new Error('the stub never answers');
        },
        {
          // One chat reservation is US$ 0.0575.
          dailyBudgetUsd: 0.06,
          llm: new AnthropicLlmClient({
            apiKey: 'sk-ant-fictitious',
            timeoutMs: 60_000,
            baseUrl: stub.baseUrl,
          }),
        },
      );
      const statuses: number[] = [];
      for (let index = 0; index < 12; index += 1) {
        const client = new AbortController();
        const response = await ask({}, QUESTION, client.signal);
        statuses.push(response.status);
        if (response.status !== 200) {
          await response.body?.cancel();
          continue;
        }
        await vi.waitFor(() => {
          expect(stub.requests).toHaveLength(statuses.length);
        }, WAIT);
        client.abort();
        await vi.waitFor(async () => {
          expect((await runs()).every(({ status }) => status === 'failed')).toBe(true);
        }, WAIT);
      }
      expect(statuses).toEqual([200, ...Array.from({ length: 11 }, () => 429)]);
      expect(one(await runs())).toMatchObject({
        failureReason: 'client_disconnected',
        model: 'claude-sonnet-5-5',
        outputTokens: 2_000,
      });
    } finally {
      await stub.close();
    }
  });

  it('004/NFR-010: an open connection does not hold the shutdown, and the last event arrives', async () => {
    const { ask, app } = await setup(waiting, { shutdownGraceMs: 1 });
    const { port } = app.server.address() as AddressInfo;
    // Half a request and then silence: Node does not count this connection as idle.
    const idle = connect(port, '127.0.0.1');
    idle.on('error', () => undefined);
    await once(idle, 'connect');
    idle.write('GET /healthz HTTP/1.1\r\n');
    const closed = once(idle, 'close');

    const response = await ask();
    const [{ events }] = await Promise.all([readStream(response), app.close(), closed]);
    expect(events).toEqual([{ event: 'error', data: { code: 'service_unavailable' } }]);
  });
});

describe('messages', () => {
  it('004/AC-5.5: messages are stored per user and experiment', async () => {
    const { ask, messages, runs, run } = await setup();
    await readStream(await ask());
    run.mockImplementation(() =>
      Promise.resolve({ status: 'answered', text: 'Sem dados sobre isso.', citations: [] }),
    );
    await readStream(await ask({}, '  E a receita?  '));
    const stored = await messages();
    expect(stored.map(({ role, content }) => [role, content])).toEqual([
      ['user', QUESTION],
      ['assistant', 'Foram 777 usuários.'],
      ['user', 'E a receita?'],
      ['assistant', 'Sem dados sobre isso.'],
    ]);
    expect(stored[1]?.citations).toEqual(CITATIONS);
    const runIds = (await runs()).map(({ id }) => id);
    expect(runIds).toContain(stored[1]?.agentRunId);
    // The question points to its run, which tells whether the conversation is busy.
    expect(stored[0]?.agentRunId).toBe(stored[1]?.agentRunId);
  });

  it("004/AC-5.3: another user's conversation answers 404", async () => {
    const { ask, project, messages, run } = await setup();
    const colleague = await createUser(admin, project.projectId, 'admin');
    const other = await setup();
    for (const where of [
      { userId: colleague },
      { userId: await createUser(admin) },
      { conversationId: randomUUID() },
      { conversationId: 'not-a-uuid' },
      { conversationId: other.conversationId },
      { experimentId: other.project.experimentId },
    ]) {
      const response = await ask(where);
      expect(response.status).toBe(404);
      await response.body?.cancel();
    }
    expect(await messages()).toEqual([]);
    expect(run).not.toHaveBeenCalled();
  });

  it('004/AC-6.3: an exhausted budget answers 429 as JSON before the stream starts', async () => {
    const { ask, messages, run } = await setup(answered, { dailyBudgetUsd: 0.001 });
    const response = await ask();
    expect(response.status).toBe(429);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await codeOf(response)).toBe('budget_exhausted');
    expect(await messages()).toEqual([]);
    expect(run).not.toHaveBeenCalled();
  });

  it('004/AC-5.1: invalid questions and experiments without analysis get JSON errors', async () => {
    const { ask, messages } = await setup();
    for (const content of ['', '   ', 'x'.repeat(2_001), 'null \0 character', 7]) {
      const response = await ask({}, content);
      expect(response.status).toBe(422);
      expect(await codeOf(response)).toBe('validation_failed');
    }
    expect(await messages()).toEqual([]);

    const empty = await setup(answered, {}, { analysis: false });
    const response = await empty.ask();
    expect(response.status).toBe(409);
    expect(await codeOf(response)).toBe('no_analysis_run');
  });

  it('004/NFR-007: the question never appears in logs or spans', async () => {
    spans.reset();
    const { logger, lines } = captureLogger();
    const { ask, run } = await setup(answered, { logger, tracePromptContent: true });
    await readStream(await ask());
    run.mockImplementation((_ctx, { question }) => Promise.reject(new Error(question)));
    await readStream(await ask());

    // A database failure whose message carries the parameters of the query.
    const spy = vi
      .spyOn(db, 'transaction')
      .mockImplementationOnce(() =>
        Promise.reject(new Error(`Failed query: insert, params: ${QUESTION}`)),
      );
    const response = await ask();
    spy.mockRestore();
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain('zebra');

    const logged = JSON.stringify(lines);
    expect(logged).toContain('could not store a chat message');
    expect(logged).toContain('agent run failed');
    expect(logged).not.toContain('zebra');
    const recorded = spans
      .all()
      .map(({ name, attributes, events, status }) => ({ name, attributes, events, status }));
    expect(recorded.length).toBeGreaterThan(0);
    expect(JSON.stringify(recorded)).not.toContain('zebra');
  });
});
