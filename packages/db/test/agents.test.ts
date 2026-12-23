import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';

import {
  agentActionRequests,
  agentConversations,
  agentMessages,
  agentReports,
  agentRuns,
  analysisRuns,
  experiments,
  projects,
  users,
} from '../src/schema/index.js';
import {
  createTestProject,
  PG_CHECK_VIOLATION,
  PG_FOREIGN_KEY_VIOLATION,
  PG_UNIQUE_VIOLATION,
  pgErrorCode,
  type TestProject,
  useTestDb,
} from './helpers.js';

const db = useTestDb();
const NOT_NULL_VIOLATION = '23502';
const HOUR_MS = 3_600_000;

let project: TestProject;
let experimentId: string;
let analysisRunId: string;

beforeAll(async () => {
  project = await createTestProject(db);
  const [experiment] = await db
    .insert(experiments)
    .values({
      projectId: project.projectId,
      key: 'agents-exp',
      hypothesis: 'Agents hypothesis',
      salt: 'salt-agents',
    })
    .returning();
  const [run] = await db
    .insert(analysisRuns)
    .values({ environmentId: project.developmentId, startedAt: new Date(), status: 'succeeded' })
    .returning();
  if (experiment === undefined || run === undefined) throw new Error('fixture not inserted');
  experimentId = experiment.id;
  analysisRunId = run.id;
}, 60_000);

async function insertAgentRun(
  values: Partial<typeof agentRuns.$inferInsert> = {},
): Promise<typeof agentRuns.$inferSelect> {
  const [run] = await db
    .insert(agentRuns)
    .values({
      projectId: project.projectId,
      environmentId: project.developmentId,
      kind: 'report',
      status: 'running',
      promptVersion: 'report-v1',
      ...values,
    })
    .returning();
  if (run === undefined) throw new Error('agent run not inserted');
  return run;
}

function reportValues(agentRunId: string, promptVersion: string, forced = false) {
  return {
    agentRunId,
    experimentId,
    environmentId: project.developmentId,
    analysisRunId,
    promptVersion,
    status: 'pending' as const,
    forced,
  };
}

function actionRequestValues(agentRunId: string, experiment = experimentId) {
  return {
    projectId: project.projectId,
    experimentId: experiment,
    environmentId: project.developmentId,
    kind: 'rollback' as const,
    reason: 'guardrail' as const,
    justification: 'Checkout error rate got worse.',
    citations: [],
    agentRunId,
    expiresAt: new Date(Date.now() + 72 * HOUR_MS),
  };
}

async function insertExperiment(key: string): Promise<string> {
  const [experiment] = await db
    .insert(experiments)
    .values({ projectId: project.projectId, key, hypothesis: 'H', salt: `salt-${key}` })
    .returning();
  if (experiment === undefined) throw new Error('experiment not inserted');
  return experiment.id;
}

describe('agent_runs', () => {
  it('004/AC-6.1: agent_runs stores input, output and cache tokens, model and cost in micros', async () => {
    const run = await insertAgentRun({
      status: 'succeeded',
      model: 'claude-sonnet-5-5',
      inputTokens: 12_345,
      outputTokens: 2_100,
      cacheTokens: 8_000,
      costUsdMicros: 68_535,
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      finishedAt: new Date(),
    });
    const [row] = await db.select().from(agentRuns).where(eq(agentRuns.id, run.id));
    expect(row).toMatchObject({
      model: 'claude-sonnet-5-5',
      inputTokens: 12_345,
      outputTokens: 2_100,
      cacheTokens: 8_000,
      costUsdMicros: 68_535,
    });
    expect(row?.startedAt).toBeInstanceOf(Date);
  });

  it('004/AC-6.1: token counts and cost default to zero and cannot be negative', async () => {
    const run = await insertAgentRun();
    expect(run).toMatchObject({
      inputTokens: 0,
      outputTokens: 0,
      cacheTokens: 0,
      costUsdMicros: 0,
    });
    expect(await pgErrorCode(insertAgentRun({ inputTokens: -1 }))).toBe(PG_CHECK_VIOLATION);
    expect(await pgErrorCode(insertAgentRun({ costUsdMicros: -1 }))).toBe(PG_CHECK_VIOLATION);
  });

  it('004/AC-6.2: agent_runs accepts the budget_exceeded status', async () => {
    const run = await insertAgentRun({ status: 'budget_exceeded', failureReason: 'budget' });
    expect(run.status).toBe('budget_exceeded');
  });

  it('004/AC-3.4: guardian runs record the no_action outcome and other kinds reject an outcome', async () => {
    const guardian = await insertAgentRun({
      kind: 'guardian',
      status: 'succeeded',
      outcome: 'no_action',
      promptVersion: 'guardian-v1',
    });
    expect(guardian.outcome).toBe('no_action');
    expect(guardian.model).toBeNull();
    expect(await pgErrorCode(insertAgentRun({ kind: 'report', outcome: 'no_action' }))).toBe(
      PG_CHECK_VIOLATION,
    );
    expect(await pgErrorCode(insertAgentRun({ kind: 'chat', outcome: 'action_requested' }))).toBe(
      PG_CHECK_VIOLATION,
    );
  });
});

describe('agent_reports', () => {
  it('004/AC-1.7: a second unforced report for the same run and prompt version conflicts', async () => {
    const run = await insertAgentRun();
    await db.insert(agentReports).values(reportValues(run.id, 'idempotent-v1'));
    expect(
      await pgErrorCode(db.insert(agentReports).values(reportValues(run.id, 'idempotent-v1'))),
    ).toBe(PG_UNIQUE_VIOLATION);

    // The route inserts with ON CONFLICT DO NOTHING and reads the existing report back (D6).
    const inserted = await db
      .insert(agentReports)
      .values(reportValues(run.id, 'idempotent-v1'))
      .onConflictDoNothing()
      .returning();
    expect(inserted).toEqual([]);
    // Another prompt version is a different report.
    await db.insert(agentReports).values(reportValues(run.id, 'idempotent-v2'));
  });

  it('004/AC-1.7: a forced report for the same run and prompt version is accepted', async () => {
    const run = await insertAgentRun();
    await db.insert(agentReports).values(reportValues(run.id, 'forced-v1'));
    await db.insert(agentReports).values(reportValues(run.id, 'forced-v1', true));
    await db.insert(agentReports).values(reportValues(run.id, 'forced-v1', true));
    const rows = await db
      .select()
      .from(agentReports)
      .where(eq(agentReports.promptVersion, 'forced-v1'));
    expect(rows).toHaveLength(3);
  });

  it('004/AC-1.6: a report keeps its analysis_run_id', async () => {
    const run = await insertAgentRun();
    const [report] = await db
      .insert(agentReports)
      .values({
        ...reportValues(run.id, 'keeps-run-v1'),
        status: 'ready',
        ruleOverrides: [{ from: 'ship_variant', to: 'invalid', rule: 'srm' }],
      })
      .returning();
    expect(report?.analysisRunId).toBe(analysisRunId);
    expect(report?.ruleOverrides).toEqual([{ from: 'ship_variant', to: 'invalid', rule: 'srm' }]);
    expect(report?.forced).toBe(false);
    expect(
      await pgErrorCode(
        db.insert(agentReports).values({
          ...reportValues(run.id, 'keeps-run-v2'),
          analysisRunId: '00000000-0000-4000-8000-0000000fffff',
        }),
      ),
    ).toBe(PG_FOREIGN_KEY_VIOLATION);
  });
});

describe('agent_action_requests', () => {
  it('004/AC-3.3: a second pending action request for the same experiment and environment is rejected', async () => {
    const run = await insertAgentRun({ kind: 'guardian', status: 'succeeded' });
    const experiment = await insertExperiment('pending-twice');
    await db.insert(agentActionRequests).values(actionRequestValues(run.id, experiment));
    expect(
      await pgErrorCode(
        db.insert(agentActionRequests).values(actionRequestValues(run.id, experiment)),
      ),
    ).toBe(PG_UNIQUE_VIOLATION);
    // Another environment is independent.
    await db
      .insert(agentActionRequests)
      .values({ ...actionRequestValues(run.id, experiment), environmentId: project.productionId });
  });

  it('004/AC-3.3: a new pending request is accepted after the previous one is decided', async () => {
    const run = await insertAgentRun({ kind: 'guardian', status: 'succeeded' });
    const experiment = await insertExperiment('pending-after-decision');
    const [first] = await db
      .insert(agentActionRequests)
      .values(actionRequestValues(run.id, experiment))
      .returning();
    if (first === undefined) throw new Error('request not inserted');
    await db
      .update(agentActionRequests)
      .set({
        status: 'rejected',
        decidedAt: new Date(),
        decidedBy: project.userId,
        rejectionReason: 'Expected noise',
      })
      .where(eq(agentActionRequests.id, first.id));
    const [second] = await db
      .insert(agentActionRequests)
      .values(actionRequestValues(run.id, experiment))
      .returning();
    expect(second?.status).toBe('pending');
  });

  it('004/AC-4.6: action requests require expires_at', async () => {
    const run = await insertAgentRun({ kind: 'guardian', status: 'succeeded' });
    const experiment = await insertExperiment('needs-expiry');
    const { expiresAt: _omitted, ...values } = actionRequestValues(run.id, experiment);
    expect(
      await pgErrorCode(
        db
          .insert(agentActionRequests)
          // @ts-expect-error expires_at is required; the database must refuse it too.
          .values(values),
      ),
    ).toBe(NOT_NULL_VIOLATION);
    const [expired] = await db
      .insert(agentActionRequests)
      .values({ ...actionRequestValues(run.id, experiment), status: 'expired' })
      .returning();
    expect(expired?.status).toBe('expired');
  });

  it('004/AC-4.2: approved or rejected requests require decided_at', async () => {
    const run = await insertAgentRun({ kind: 'guardian', status: 'succeeded' });
    const experiment = await insertExperiment('needs-decided-at');
    expect(
      await pgErrorCode(
        db
          .insert(agentActionRequests)
          .values({ ...actionRequestValues(run.id, experiment), status: 'approved' }),
      ),
    ).toBe(PG_CHECK_VIOLATION);
    expect(
      await pgErrorCode(
        db.insert(agentActionRequests).values({
          ...actionRequestValues(run.id, experiment),
          status: 'pending',
          decidedAt: new Date(),
        }),
      ),
    ).toBe(PG_CHECK_VIOLATION);
    const [approved] = await db
      .insert(agentActionRequests)
      .values({
        ...actionRequestValues(run.id, experiment),
        status: 'approved',
        decidedAt: new Date(),
        decidedBy: project.userId,
      })
      .returning();
    expect(approved?.decidedBy).toBe(project.userId);
  });
});

describe('agent conversations', () => {
  it('004/AC-5.5: messages belong to a conversation of one user and experiment', async () => {
    const [conversation] = await db
      .insert(agentConversations)
      .values({
        projectId: project.projectId,
        experimentId,
        environmentId: project.developmentId,
        userId: project.userId,
      })
      .returning();
    if (conversation === undefined) throw new Error('conversation not inserted');
    const run = await insertAgentRun({ kind: 'chat', status: 'succeeded' });
    await db.insert(agentMessages).values([
      { conversationId: conversation.id, role: 'user', content: 'Why did v2 not win?' },
      {
        conversationId: conversation.id,
        role: 'assistant',
        content: 'The difference was not significant.',
        agentRunId: run.id,
      },
    ]);

    const history = await db.query.agentConversations.findFirst({
      where: eq(agentConversations.id, conversation.id),
      with: { messages: true },
    });
    expect(history?.userId).toBe(project.userId);
    expect(history?.experimentId).toBe(experimentId);
    expect(history?.messages.map((message) => message.role).sort()).toEqual(['assistant', 'user']);
    expect(history?.messages.find((m) => m.role === 'user')?.citations).toEqual([]);

    expect(
      await pgErrorCode(
        db.insert(agentMessages).values({
          conversationId: '00000000-0000-4000-8000-0000000fffff',
          role: 'user',
          content: 'orphan',
        }),
      ),
    ).toBe(PG_FOREIGN_KEY_VIOLATION);
  });

  it('004/FR-008: deleting a project removes its agent data', async () => {
    const other = await createTestProject(db);
    const [run] = await db
      .insert(agentRuns)
      .values({
        projectId: other.projectId,
        environmentId: other.developmentId,
        kind: 'guardian',
        status: 'succeeded',
        promptVersion: 'guardian-v1',
      })
      .returning();
    const [experiment] = await db
      .insert(experiments)
      .values({ projectId: other.projectId, key: 'cascade', hypothesis: 'H', salt: 'salt-cascade' })
      .returning();
    const [analysis] = await db
      .insert(analysisRuns)
      .values({ environmentId: other.developmentId, startedAt: new Date(), status: 'succeeded' })
      .returning();
    if (run === undefined || experiment === undefined || analysis === undefined) {
      throw new Error('fixture not inserted');
    }
    await db.insert(agentReports).values({
      agentRunId: run.id,
      experimentId: experiment.id,
      environmentId: other.developmentId,
      analysisRunId: analysis.id,
      promptVersion: 'report-v1',
      status: 'ready',
    });
    await db.insert(agentActionRequests).values({
      projectId: other.projectId,
      experimentId: experiment.id,
      environmentId: other.developmentId,
      kind: 'rollback',
      reason: 'srm',
      justification: 'SRM alert.',
      citations: [],
      agentRunId: run.id,
      expiresAt: new Date(Date.now() + HOUR_MS),
    });

    await db.delete(projects).where(eq(projects.id, other.projectId));
    expect(await db.select().from(agentRuns).where(eq(agentRuns.id, run.id))).toEqual([]);
    await db.delete(users).where(eq(users.id, other.userId));
  });
});
