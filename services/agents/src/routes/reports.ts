import { agentReports, agentRuns, experiments, type Database } from '@lever/db';
import {
  agentReportSchema,
  createReportRequestSchema,
  uuidSchema,
  type AgentReport,
  type CreateReportResponse,
} from '@lever/schemas';
import { HttpError } from '@lever/service-kit';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';

import {
  consoleUserOf,
  requireConsoleUser,
  requireExperimentAccess,
  requireProjectRole,
} from '../auth.js';
import { executeRun, groundingFailed, type WorkResult } from '../runs/execute.js';
import { createRunContext, runGraphWithinBudget } from '../runs/run-context.js';
import type { AdmittedRun } from '../runs/run-store.js';
import type { RunServices } from '../runs/services.js';
import type { ToolContext } from '../tools/context.js';
import { requireAnalysisScope, requireEnvironmentId } from './lookups.js';

/** Another request created the report first: the transaction is undone and it is read again. */
class ReportAlreadyExistsError extends Error {}

/** The most recent report of the same analysis and prompt, in any status (AC-1.7, D10). */
async function findReport(
  db: Database,
  scope: ToolContext,
  promptVersion: string,
): Promise<CreateReportResponse | undefined> {
  const [report] = await db
    .select({ reportId: agentReports.id, status: agentReports.status })
    .from(agentReports)
    .where(
      and(
        eq(agentReports.experimentId, scope.experimentId),
        eq(agentReports.environmentId, scope.environmentId),
        eq(agentReports.analysisRunId, scope.analysisRunId),
        eq(agentReports.promptVersion, promptVersion),
      ),
    )
    .orderBy(desc(agentReports.createdAt))
    .limit(1);
  return report;
}

/** Inserts the run and its pending report in one transaction, within the daily budget. */
async function admitReport(
  services: RunServices,
  scope: ToolContext,
  promptVersion: string,
  forced: boolean,
): Promise<{ run: AdmittedRun; reportId: string }> {
  let reportId: string | undefined;
  const run = await services.store.admit(
    {
      projectId: scope.projectId,
      environmentId: scope.environmentId,
      kind: 'report',
      promptVersion,
    },
    async (tx, agentRunId) => {
      const [report] = await tx
        .insert(agentReports)
        .values({
          agentRunId,
          experimentId: scope.experimentId,
          environmentId: scope.environmentId,
          analysisRunId: scope.analysisRunId,
          promptVersion,
          status: 'pending',
          forced,
        })
        .onConflictDoNothing()
        .returning({ id: agentReports.id });
      // The login cannot delete the run just inserted: the whole transaction has to go.
      if (report === undefined) throw new ReportAlreadyExistsError();
      reportId = report.id;
    },
  );
  if (reportId === undefined) throw new Error('report was not inserted');
  return { run, reportId };
}

/** Runs the graph and stores the report it wrote, in the transaction that ends the run. */
async function writeReport(
  services: RunServices,
  run: AdmittedRun,
  reportId: string,
  scope: ToolContext,
  signal: AbortSignal,
): Promise<WorkResult> {
  const context = createRunContext(services.context, run, signal, scope);
  const result = await runGraphWithinBudget(context, () => services.graphs().report.run(context));
  if (result.status === 'failed') {
    return { ending: { status: 'failed', failureReason: result.reason } };
  }
  const report = agentReportSchema.parse(result.report);
  // The graph verifies too, to revise; what is stored never depends on it (AC-2.1).
  if (!context.verifyReport(report).ok) return groundingFailed(context);
  return {
    ending: { status: 'succeeded' },
    alongside: async (tx) => {
      const [tokens] = await tx
        .select({
          input: agentRuns.inputTokens,
          output: agentRuns.outputTokens,
          cache: agentRuns.cacheTokens,
        })
        .from(agentRuns)
        .where(eq(agentRuns.id, run.id));
      const body: AgentReport = {
        ...report,
        analysisRunId: scope.analysisRunId,
        promptVersion: run.promptVersion,
        tokens: tokens ?? report.tokens,
      };
      await tx
        .update(agentReports)
        .set({ status: 'ready', body, ruleOverrides: report.ruleOverrides })
        .where(eq(agentReports.id, reportId));
      for (const { rule } of report.ruleOverrides) services.metrics.ruleOverrides.inc({ rule });
    },
  };
}

/** Report routes of section 10. */
export const reportRoutes: FastifyPluginAsync<{
  services: RunServices;
  serviceToken: string;
}> = (app, { services, serviceToken }) => {
  const { db, stale, active, context, deadlinesMs } = services;
  const preHandler = requireConsoleUser(serviceToken);

  app.post<{ Params: { experimentId: string } }>(
    '/v1/experiments/:experimentId/reports',
    { preHandler },
    async (request, reply): Promise<CreateReportResponse> => {
      const { promptVersion } = services.graphs().report;
      const { experimentId, projectId } = await requireExperimentAccess(db, {
        userId: consoleUserOf(request),
        experimentId: request.params.experimentId,
        minimum: 'editor',
      });
      const { environment, force = false } = createReportRequestSchema.parse(request.body);
      const environmentId = await requireEnvironmentId(db, projectId, environment);
      await stale.sweep({ experimentId });
      const scope = await requireAnalysisScope(db, { projectId, environmentId, experimentId });

      const existing = force ? undefined : await findReport(db, scope, promptVersion);
      if (existing !== undefined) return existing;

      let admitted: Awaited<ReturnType<typeof admitReport>>;
      try {
        admitted = await admitReport(services, scope, promptVersion, force);
      } catch (error) {
        const lostTheRace =
          error instanceof ReportAlreadyExistsError ||
          // The other request may have taken the last of the budget with the same report.
          (error instanceof HttpError && error.code === 'budget_exhausted');
        const winner =
          lostTheRace && !force ? await findReport(db, scope, promptVersion) : undefined;
        if (winner === undefined) throw error;
        return winner;
      }

      const { run, reportId } = admitted;
      // Not awaited: `executeRun` turns failures into a status and only a dead database rejects.
      active
        .start(deadlinesMs.report, (signals) =>
          executeRun(context, run, signals, () =>
            writeReport(services, run, reportId, scope, signals.signal),
          ),
        )
        .catch(services.onLostRun(run));
      void reply.status(202);
      return { reportId, status: 'pending' };
    },
  );

  app.get<{ Params: { reportId: string } }>(
    '/v1/reports/:reportId',
    { preHandler },
    async (request): Promise<AgentReport> => {
      const notFoundMessage = 'Report not found';
      const id = uuidSchema.safeParse(request.params.reportId);
      if (!id.success) throw new HttpError('not_found', notFoundMessage);
      const [report] = await db
        .select({
          projectId: experiments.projectId,
          status: agentReports.status,
          body: agentReports.body,
        })
        .from(agentReports)
        .innerJoin(experiments, eq(experiments.id, agentReports.experimentId))
        .where(eq(agentReports.id, id.data));
      if (report === undefined) throw new HttpError('not_found', notFoundMessage);
      await requireProjectRole(
        db,
        { userId: consoleUserOf(request), projectId: report.projectId, minimum: 'viewer' },
        notFoundMessage,
      );
      if (report.status !== 'ready') {
        throw new HttpError('conflict', 'The report is not ready', [
          { path: 'status', message: report.status },
        ]);
      }
      return agentReportSchema.parse(report.body);
    },
  );

  return Promise.resolve();
};
