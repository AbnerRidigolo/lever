import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import { LANGGRAPH_CHECKPOINT_VERSION } from '@lever/db';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterEach, describe, expect, inject, it, vi } from 'vitest';
import { z } from 'zod';

import { createCheckpointer, type Checkpointer } from '../src/checkpointer.js';
import { captureLogger } from './log-capture.js';
import { silentLogger, useAdminDb } from './helpers.js';

const admin = useAdminDb();
const open: Checkpointer[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(open.splice(0).map((checkpointer) => checkpointer.close()));
});

function openCheckpointer(): Checkpointer {
  const checkpointer = createCheckpointer({
    url: inject('agentsDatabaseUrl'),
    logger: silentLogger,
  });
  open.push(checkpointer);
  return checkpointer;
}

const State = Annotation.Root({
  turns: Annotation<string[]>({ reducer: (all, added) => all.concat(added), default: () => [] }),
});

/** The smallest graph with memory: every turn is appended to the state. */
const graphWith = ({ saver }: Checkpointer) =>
  new StateGraph(State)
    .addNode('answer', (state) => ({ turns: [`answer ${state.turns.length}`] }))
    .addEdge(START, 'answer')
    .addEdge('answer', END)
    .compile({ checkpointer: saver });

const thread = (id: string) => ({ configurable: { thread_id: id } });

describe('checkpointer', () => {
  it('004/AC-5.5: a thread resumes from a new saver and pool', async () => {
    const id = randomUUID();
    const first = openCheckpointer();
    await graphWith(first).invoke({ turns: ['first question'] }, thread(id));
    await first.close();
    open.splice(0);

    const state = await graphWith(openCheckpointer()).invoke(
      { turns: ['second question'] },
      thread(id),
    );
    expect(state.turns).toEqual(['first question', 'answer 1', 'second question', 'answer 3']);
  });

  it("004/AC-5.5: threads do not see each other's state", async () => {
    const graph = graphWith(openCheckpointer());
    const [one, other] = [randomUUID(), randomUUID()];
    await graph.invoke({ turns: ['mine'] }, thread(one));
    const state = await graph.invoke({ turns: ['theirs'] }, thread(other));
    expect(state.turns).toEqual(['theirs', 'answer 1']);
    expect((await graph.getState(thread(one))).values).toEqual({ turns: ['mine', 'answer 1'] });
  });

  it('004/AC-5.5: the installed checkpointer matches the version of migration 0006', async () => {
    const entry = fileURLToPath(
      import.meta.resolve('@langchain/langgraph-checkpoint-postgres/package.json'),
    );
    const { version } = z
      .object({ version: z.string() })
      .parse(JSON.parse(await readFile(entry, 'utf8')));
    expect(version).toBe(LANGGRAPH_CHECKPOINT_VERSION);
  });

  it('004/FR-007: the checkpointer works with the lever_agents login and never calls setup', async () => {
    const setup = vi.spyOn(PostgresSaver.prototype, 'setup');
    const id = randomUUID();
    await graphWith(openCheckpointer()).invoke({ turns: ['question'] }, thread(id));
    expect(setup).not.toHaveBeenCalled();

    const [row] = await admin.execute<{ count: number }>(
      sql`SELECT count(*)::int AS count FROM langgraph.checkpoints WHERE thread_id = ${id}`,
    );
    expect(row?.count).toBeGreaterThan(0);
    // 42501: insufficient_privilege. The login could not run the setup anyway.
    const pool = new pg.Pool({ connectionString: inject('agentsDatabaseUrl'), max: 1 });
    try {
      await expect(pool.query('CREATE TABLE langgraph.extra (id int)')).rejects.toMatchObject({
        code: '42501',
      });
    } finally {
      await pool.end();
    }
  });

  it('004/NFR-010: a dropped idle connection is logged and does not crash the service', async () => {
    const { logger, lines } = captureLogger();
    const on = vi.spyOn(pg.Pool.prototype, 'on');
    const checkpointer = createCheckpointer({ url: inject('agentsDatabaseUrl'), logger });
    open.push(checkpointer);
    const listener = on.mock.calls.find(([event]) => (event as string) === 'error')?.[1] as
      ((error: Error) => void) | undefined;
    listener?.(new Error('terminated: connection string'));
    expect(lines).toHaveLength(1);
    expect(JSON.stringify(lines)).not.toContain('connection string');
    await expect(graphWith(checkpointer).getState(thread(randomUUID()))).resolves.toBeDefined();
  });
});
