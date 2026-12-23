import { eq, sql } from 'drizzle-orm';
import { beforeAll, describe, expect, inject, it } from 'vitest';

import { AGENTS_ROLE, ensureAgentsLogin, parseAgentsLogin } from '../src/agents-login.js';
import { createDb, type Database } from '../src/client.js';
import {
  agentActionRequests,
  agentConversations,
  agentMessages,
  agentReports,
  agentRuns,
  analysisRuns,
  experimentResults,
  experiments,
  flags,
  metrics,
  modelDeployments,
} from '../src/schema/index.js';
import {
  createTestProject,
  PG_INSUFFICIENT_PRIVILEGE,
  pgErrorCode,
  type TestProject,
  useTestDb,
} from './helpers.js';

const db = useTestDb();

class Rollback extends Error {}

/** Runs `work` as `lever_agents` inside a transaction that is always rolled back. */
async function asAgents<T>(work: (tx: Database) => Promise<T>): Promise<T> {
  let result: T | undefined;
  try {
    await db.transaction(async (tx) => {
      await tx.execute(sql.raw(`SET LOCAL ROLE ${AGENTS_ROLE}`));
      result = await work(tx);
      throw new Rollback();
    });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  }
  return result as T;
}

let project: TestProject;
let experimentId: string;
let metricId: string;
let analysisRunId: string;

beforeAll(async () => {
  project = await createTestProject(db);
  const [experiment] = await db
    .insert(experiments)
    .values({ projectId: project.projectId, key: 'role-exp', hypothesis: 'H', salt: 'salt-role' })
    .returning();
  const [metric] = await db
    .insert(metrics)
    .values({
      projectId: project.projectId,
      key: 'role-metric',
      name: 'Role metric',
      type: 'conversion',
      eventName: 'purchase',
      direction: 'increase',
    })
    .returning();
  const [run] = await db
    .insert(analysisRuns)
    .values({ environmentId: project.developmentId, startedAt: new Date(), status: 'succeeded' })
    .returning();
  if (experiment === undefined || metric === undefined || run === undefined) {
    throw new Error('fixture not inserted');
  }
  experimentId = experiment.id;
  metricId = metric.id;
  analysisRunId = run.id;
}, 60_000);

describe('lever_agents role', () => {
  it('004/AC-4.5: lever_agents cannot update experiments', async () => {
    const code = await asAgents((tx) =>
      pgErrorCode(
        tx.update(experiments).set({ status: 'completed' }).where(eq(experiments.id, experimentId)),
      ),
    );
    expect(code).toBe(PG_INSUFFICIENT_PRIVILEGE);
  });

  it('004/AC-4.5: lever_agents cannot write flags, model_deployments or experiment_results', async () => {
    const flagCode = await asAgents((tx) =>
      pgErrorCode(
        tx.insert(flags).values({
          projectId: project.projectId,
          key: 'agent-flag',
          type: 'boolean',
          defaultValue: false,
          salt: 'salt-agent-flag',
        }),
      ),
    );
    const deploymentCode = await asAgents((tx) =>
      pgErrorCode(tx.update(modelDeployments).set({ status: 'archived' })),
    );
    const resultCode = await asAgents((tx) =>
      pgErrorCode(
        tx.insert(experimentResults).values({
          analysisRunId,
          experimentId,
          environmentId: project.developmentId,
          metricId,
          variantKey: 'control',
          users: 1,
          value: 0.1,
          cuped: false,
          method: 'z_test_proportions',
        }),
      ),
    );
    const deleteCode = await asAgents((tx) =>
      pgErrorCode(tx.delete(experiments).where(eq(experiments.id, experimentId))),
    );
    expect([flagCode, deploymentCode, resultCode, deleteCode]).toEqual([
      PG_INSUFFICIENT_PRIVILEGE,
      PG_INSUFFICIENT_PRIVILEGE,
      PG_INSUFFICIENT_PRIVILEGE,
      PG_INSUFFICIENT_PRIVILEGE,
    ]);
  });

  it('004/AC-4.5: lever_agents can insert and update agent tables', async () => {
    const statuses = await asAgents(async (tx) => {
      const [run] = await tx
        .insert(agentRuns)
        .values({
          projectId: project.projectId,
          environmentId: project.developmentId,
          kind: 'report',
          status: 'running',
          promptVersion: 'report-v1',
        })
        .returning();
      if (run === undefined) throw new Error('run not inserted');
      await tx
        .update(agentRuns)
        .set({ status: 'succeeded', finishedAt: new Date() })
        .where(eq(agentRuns.id, run.id));
      await tx.insert(agentReports).values({
        agentRunId: run.id,
        experimentId,
        environmentId: project.developmentId,
        analysisRunId,
        promptVersion: 'report-v1',
        status: 'pending',
      });
      await tx
        .update(agentReports)
        .set({ status: 'ready' })
        .where(eq(agentReports.agentRunId, run.id));
      const [conversation] = await tx
        .insert(agentConversations)
        .values({
          projectId: project.projectId,
          experimentId,
          environmentId: project.developmentId,
          userId: project.userId,
        })
        .returning();
      if (conversation === undefined) throw new Error('conversation not inserted');
      await tx
        .insert(agentMessages)
        .values({ conversationId: conversation.id, role: 'user', content: 'Question' });
      await tx.insert(agentActionRequests).values({
        projectId: project.projectId,
        experimentId,
        environmentId: project.developmentId,
        kind: 'rollback',
        reason: 'guardrail',
        justification: 'Guardrail got worse.',
        citations: [],
        agentRunId: run.id,
        expiresAt: new Date(Date.now() + 3_600_000),
      });
      await tx
        .update(agentActionRequests)
        .set({ status: 'expired' })
        .where(eq(agentActionRequests.agentRunId, run.id));
      const [row] = await tx.select().from(agentRuns).where(eq(agentRuns.id, run.id));
      return row?.status;
    });
    expect(statuses).toBe('succeeded');
  });

  it('004/AC-4.5: lever_agents can read experiments, metrics and analysis results', async () => {
    const counts = await asAgents(async (tx) => {
      const tables = [
        'projects',
        'project_members',
        'environments',
        'experiments',
        'experiment_variants',
        'experiment_environments',
        'metrics',
        'experiment_metrics',
        'analysis_runs',
        'experiment_results',
        'srm_checks',
        'model_versions',
        'model_deployments',
        'experiment_variant_models',
      ];
      const readable: string[] = [];
      for (const table of tables) {
        await tx.execute(sql.raw(`SELECT 1 FROM "public"."${table}" LIMIT 1`));
        readable.push(table);
      }
      return readable.length;
    });
    expect(counts).toBe(14);
  });

  it('004/NFR-007: lever_agents cannot read users, accounts, sessions, api_keys or store_orders', async () => {
    const forbidden = [
      'users',
      'accounts',
      'sessions',
      'verification_tokens',
      'api_keys',
      'audit_log',
      'store_orders',
      'flags',
      'flag_environments',
      'segments',
      'config_versions',
      'products',
      'product_embeddings',
      'user_features_online',
      'product_features_online',
    ];
    for (const table of forbidden) {
      const code = await asAgents((tx) =>
        pgErrorCode(tx.execute(sql.raw(`SELECT 1 FROM "public"."${table}" LIMIT 1`))),
      );
      expect(code, table).toBe(PG_INSUFFICIENT_PRIVILEGE);
    }
  });

  it('004/AC-4.5: lever_agents grants cover exactly the listed tables', async () => {
    const rows = await db.execute<{ name: string; privileges: string }>(sql`
      SELECT table_schema || '.' || table_name AS name,
             string_agg(privilege_type, ',' ORDER BY privilege_type) AS privileges
      FROM information_schema.role_table_grants
      WHERE grantee = ${AGENTS_ROLE}
      GROUP BY 1 ORDER BY 1
    `);
    const writes = rows.filter((row) => row.privileges !== 'SELECT').map((row) => row.name);
    expect(writes).toEqual([
      'langgraph.checkpoint_blobs',
      'langgraph.checkpoint_migrations',
      'langgraph.checkpoint_writes',
      'langgraph.checkpoints',
      'public.agent_action_requests',
      'public.agent_conversations',
      'public.agent_messages',
      'public.agent_reports',
      'public.agent_runs',
    ]);
    expect(rows).toHaveLength(9 + 14);
  });

  it('004/AC-5.5: lever_agents can write langgraph checkpoint tables', async () => {
    const remaining = await asAgents(async (tx) => {
      await tx.execute(sql`
        INSERT INTO langgraph.checkpoints (thread_id, checkpoint_id, checkpoint)
        VALUES ('thread-role', 'cp-1', '{}'::jsonb)
      `);
      await tx.execute(sql`
        INSERT INTO langgraph.checkpoint_blobs (thread_id, channel, version, type, blob)
        VALUES ('thread-role', 'messages', '1', 'json', NULL)
      `);
      await tx.execute(sql`
        INSERT INTO langgraph.checkpoint_writes (thread_id, checkpoint_id, task_id, idx, channel, blob)
        VALUES ('thread-role', 'cp-1', 'task-1', 0, 'messages', '\\x00'::bytea)
      `);
      await tx.execute(
        sql`UPDATE langgraph.checkpoints SET metadata = '{"step":1}' WHERE thread_id = 'thread-role'`,
      );
      await tx.execute(
        sql`DELETE FROM langgraph.checkpoint_writes WHERE thread_id = 'thread-role'`,
      );
      const rows = await tx.execute<{ count: string }>(
        sql`SELECT count(*) FROM langgraph.checkpoint_migrations`,
      );
      return Number(rows[0]?.count);
    });
    expect(remaining).toBe(6);
  });
});

describe('agents login', () => {
  it('004/AC-4.5: agents-login creates a login role that inherits lever_agents and is idempotent', async () => {
    const base = new URL(inject('databaseUrl'));
    const user = `agents_login_${Date.now()}`;
    const login = (password: string) => {
      const url = new URL(base.toString());
      url.username = user;
      url.password = password;
      return url.toString();
    };

    await ensureAgentsLogin(db, parseAgentsLogin(login('first-fictitious-password')));
    await ensureAgentsLogin(db, parseAgentsLogin(login('second-fictitious-password')));

    const agents = createDb(login('second-fictitious-password'), { maxConnections: 1 });
    try {
      const [who] = await agents.db.execute<{ current_user: string; member: boolean }>(
        sql`SELECT current_user, pg_has_role(current_user, ${AGENTS_ROLE}, 'USAGE') AS member`,
      );
      expect(who).toEqual({ current_user: user, member: true });
      const rows = await agents.db
        .select()
        .from(experiments)
        .where(eq(experiments.id, experimentId));
      expect(rows).toHaveLength(1);
      expect(
        await pgErrorCode(
          agents.db
            .update(experiments)
            .set({ status: 'completed' })
            .where(eq(experiments.id, experimentId)),
        ),
      ).toBe(PG_INSUFFICIENT_PRIVILEGE);
    } finally {
      await agents.close();
      await db.execute(sql.raw(`DROP ROLE IF EXISTS "${user}"`));
    }
  });

  it('004/AC-4.5: agents-login refuses privileged roles and invalid credentials', async () => {
    const admin = new URL(inject('databaseUrl'));
    await expect(
      ensureAgentsLogin(db, { user: decodeURIComponent(admin.username), password: 'x' }),
    ).rejects.toThrow(/privileged/);
    expect(() => parseAgentsLogin('postgres://Bad-Name:pw@localhost:5432/lever')).toThrow();
    expect(() => parseAgentsLogin('postgres://lever_agents:pw@localhost:5432/lever')).toThrow();
    expect(() => parseAgentsLogin('postgres://agents_app@localhost:5432/lever')).toThrow(
      /password/,
    );
    expect(parseAgentsLogin("postgres://agents_app:it's%40secret@localhost:5432/lever")).toEqual({
      user: 'agents_app',
      password: "it's@secret",
    });
  });

  it('004/AC-4.5: agents-login refuses an existing role that owns objects', async () => {
    const user = `agents_owner_${Date.now()}`;
    await db.execute(sql.raw(`CREATE ROLE "${user}" LOGIN`));
    await db.execute(sql.raw(`CREATE TABLE "public"."${user}_t" (id int)`));
    await db.execute(sql.raw(`ALTER TABLE "public"."${user}_t" OWNER TO "${user}"`));
    try {
      await expect(ensureAgentsLogin(db, { user, password: 'fictitious-pw' })).rejects.toThrow(
        /owns database objects/,
      );
    } finally {
      await db.execute(sql.raw(`DROP TABLE "public"."${user}_t"`));
      await db.execute(sql.raw(`DROP ROLE "${user}"`));
    }
  });

  it('004/AC-4.5: agents-login refuses an existing role that is a member of other roles', async () => {
    const user = `agents_member_${Date.now()}`;
    const group = `${user}_group`;
    await db.execute(sql.raw(`CREATE ROLE "${group}" NOLOGIN`));
    await db.execute(sql.raw(`CREATE ROLE "${user}" LOGIN IN ROLE "${group}"`));
    try {
      await expect(ensureAgentsLogin(db, { user, password: 'fictitious-pw' })).rejects.toThrow(
        /member of other roles/,
      );
      const [member] = await db.execute<{ member: boolean }>(
        sql`SELECT pg_has_role(${user}, ${AGENTS_ROLE}, 'MEMBER') AS member`,
      );
      expect(member?.member).toBe(false);
    } finally {
      await db.execute(sql.raw(`DROP ROLE "${user}"`));
      await db.execute(sql.raw(`DROP ROLE "${group}"`));
    }
  });
});
