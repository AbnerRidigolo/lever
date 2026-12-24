import { analysisRuns, environments } from '@lever/db';
import {
  agentRunOutcomeSchema,
  guardianRunRequestSchema,
  type GuardianRunResponse,
} from '@lever/schemas';
import { HttpError } from '@lever/service-kit';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';

import { requireServiceToken } from '../auth.js';
import { executeRun } from '../runs/execute.js';
import { createGuardianContext, runGraph } from '../runs/run-context.js';
import type { RunServices } from '../runs/services.js';

/** `POST /v1/guardian/runs`, called by the analysis job after each succeeded run (AC-3.1). */
export const guardianRoutes: FastifyPluginAsync<{
  services: RunServices;
  serviceToken: string;
}> = (app, { services, serviceToken }) => {
  const { db, store, active, context, deadlinesMs } = services;

  app.post(
    '/v1/guardian/runs',
    { preHandler: requireServiceToken(serviceToken) },
    async (request, reply): Promise<GuardianRunResponse> => {
      const { guardian } = services.graphs();
      const { analysisRunId } = guardianRunRequestSchema.parse(request.body);
      const [analysis] = await db
        .select({
          status: analysisRuns.status,
          environmentId: analysisRuns.environmentId,
          projectId: environments.projectId,
        })
        .from(analysisRuns)
        .innerJoin(environments, eq(environments.id, analysisRuns.environmentId))
        .where(eq(analysisRuns.id, analysisRunId));
      if (analysis === undefined) throw new HttpError('not_found', 'Analysis run not found');
      if (analysis.status !== 'succeeded') {
        throw new HttpError('conflict', 'The analysis run has not succeeded', [
          { path: 'status', message: analysis.status },
        ]);
      }

      const { environmentId, projectId } = analysis;
      const run = await store.admit({
        projectId,
        environmentId,
        kind: 'guardian',
        promptVersion: guardian.promptVersion,
      });
      // Not awaited: `executeRun` turns failures into a status and only a dead database rejects.
      active
        .start(deadlinesMs.guardian, (signals) =>
          executeRun(context, run, signals, async () => {
            const scope = { projectId, environmentId, analysisRunId };
            const guardianContext = createGuardianContext(context, run, signals.signal, scope);
            const { outcome } = await runGraph(guardianContext, () =>
              guardian.run(guardianContext, { analysisRunId }),
            );
            return {
              ending: { status: 'succeeded', outcome: agentRunOutcomeSchema.parse(outcome) },
            };
          }),
        )
        .catch(services.onLostRun(run));
      void reply.status(202);
      return { runId: run.id };
    },
  );

  return Promise.resolve();
};
