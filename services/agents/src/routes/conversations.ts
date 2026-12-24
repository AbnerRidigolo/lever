import { agentConversations, agentMessages, agentRuns } from '@lever/db';
import {
  chatMessageRequestSchema,
  citationSchema,
  createConversationRequestSchema,
  uuidSchema,
  type ChatStreamEvent,
  type Citation,
  type CreateConversationResponse,
  type ErrorCode,
} from '@lever/schemas';
import { HttpError } from '@lever/service-kit';
import { and, eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import { consoleUserOf, requireConsoleUser, requireExperimentAccess } from '../auth.js';
import type { Transaction } from '../budget/daily-budget.js';
import { describeError } from '../errors.js';
import { executeRun, groundingFailed, RunAbortedError, type RunSignals } from '../runs/execute.js';
import { createRunContext, runGraphWithinBudget } from '../runs/run-context.js';
import type { AdmittedRun, RunEnding } from '../runs/run-store.js';
import type { RunServices } from '../runs/services.js';
import { ChatStream } from '../sse.js';
import { requireAnalysisScope, requireEnvironmentId } from './lookups.js';

const DEFAULT_KEEP_ALIVE_MS = 10_000;

const answerSchema = z.object({ text: z.string().min(1), citations: z.array(citationSchema) });

/** Code of the `error` event (plan D11). */
function errorCodeOf(ending: RunEnding | null): ErrorCode {
  const reason = ending?.failureReason ?? 'internal';
  if (reason === 'grounding_failed') return 'grounding_failed';
  if (reason === 'timeout' || reason === 'interrupted' || reason.startsWith('llm_')) {
    return 'service_unavailable';
  }
  // Includes the token ceiling: `budget_exhausted` would make the console blame the daily one.
  return 'internal';
}

const errorEvent = (ending: RunEnding | null): ChatStreamEvent => ({
  event: 'error',
  data: { code: errorCodeOf(ending) },
});

/**
 * One question at a time: the memory of the graph has a single thread per conversation, and two
 * runs on it would lose messages (AC-5.5).
 */
async function requireIdleConversation(tx: Transaction, conversationId: string): Promise<void> {
  const [busy] = await tx
    .select({ id: agentRuns.id })
    .from(agentMessages)
    .innerJoin(agentRuns, eq(agentRuns.id, agentMessages.agentRunId))
    .where(and(eq(agentMessages.conversationId, conversationId), eq(agentRuns.status, 'running')))
    .limit(1);
  if (busy !== undefined) {
    throw new HttpError('conflict', 'The previous question is still being answered');
  }
}

/** Conversation routes of section 10 (US-5). */
export const conversationRoutes: FastifyPluginAsync<{
  services: RunServices;
  serviceToken: string;
  keepAliveMs?: number;
}> = (app, { services, serviceToken, keepAliveMs = DEFAULT_KEEP_ALIVE_MS }) => {
  const { db, store, active, stale, context, deadlinesMs } = services;
  const preHandler = requireConsoleUser(serviceToken);

  app.post<{ Params: { experimentId: string } }>(
    '/v1/experiments/:experimentId/conversations',
    { preHandler },
    async (request, reply): Promise<CreateConversationResponse> => {
      services.graphs();
      const userId = consoleUserOf(request);
      const { experimentId, projectId } = await requireExperimentAccess(db, {
        userId,
        experimentId: request.params.experimentId,
        minimum: 'viewer',
      });
      const { environment } = createConversationRequestSchema.parse(request.body);
      const environmentId = await requireEnvironmentId(db, projectId, environment);
      const [conversation] = await db
        .insert(agentConversations)
        .values({ projectId, experimentId, environmentId, userId })
        .returning({ id: agentConversations.id });
      if (conversation === undefined) throw new Error('conversation was not inserted');
      void reply.status(201);
      return { conversationId: conversation.id };
    },
  );

  app.post<{ Params: { experimentId: string; conversationId: string } }>(
    '/v1/experiments/:experimentId/conversations/:conversationId/messages',
    { preHandler },
    async (request, reply): Promise<void> => {
      const { chat } = services.graphs();
      const userId = consoleUserOf(request);
      const { experimentId, projectId } = await requireExperimentAccess(db, {
        userId,
        experimentId: request.params.experimentId,
        minimum: 'viewer',
      });
      const conversationId = uuidSchema.safeParse(request.params.conversationId);
      if (!conversationId.success) throw new HttpError('not_found', 'Conversation not found');
      const threadId = conversationId.data;
      // The conversation of someone else does not exist for this user (AC-5.3).
      const [conversation] = await db
        .select({ environmentId: agentConversations.environmentId })
        .from(agentConversations)
        .where(
          and(
            eq(agentConversations.id, threadId),
            eq(agentConversations.experimentId, experimentId),
            eq(agentConversations.userId, userId),
          ),
        );
      if (conversation === undefined) throw new HttpError('not_found', 'Conversation not found');

      const { content: question } = chatMessageRequestSchema.parse(request.body);
      if (question.includes('\0')) {
        // Postgres cannot store it in a text column.
        throw new HttpError('validation_failed', 'Request validation failed', [
          { path: 'content', message: 'must not contain null characters' },
        ]);
      }
      const { environmentId } = conversation;
      const scope = await requireAnalysisScope(db, { projectId, environmentId, experimentId });

      await stale.sweep({ conversationId: threadId });
      let run: AdmittedRun;
      try {
        run = await store.admit(
          { projectId, environmentId, kind: 'chat', promptVersion: chat.promptVersion },
          async (tx, agentRunId) => {
            // Under the lock of the project, so two questions cannot both pass.
            await requireIdleConversation(tx, threadId);
            await tx.insert(agentMessages).values({
              conversationId: threadId,
              role: 'user',
              content: question,
              agentRunId,
            });
          },
        );
      } catch (error) {
        if (error instanceof HttpError) throw error;
        // The error of the driver carries the question: it must not reach the error handler.
        request.log.error({ error: describeError(error) }, 'could not store a chat message');
        throw new HttpError('internal', 'Could not store the message');
      }

      // From here on, errors go inside the stream.
      reply.hijack();
      const stream = new ChatStream(reply.raw, {
        keepAliveMs,
        disconnectReason: () => new RunAbortedError('client_disconnected'),
      });

      const work = async (signals: Pick<RunSignals, 'signal' | 'giveUp'>): Promise<void> => {
        let answer: { text: string; citations: Citation[] } | undefined;
        let ending: RunEnding | null = null;
        try {
          ending = await executeRun(
            context,
            run,
            // The person gets the error at once; the conversation stays busy until the graph stops.
            { ...signals, onAborted: (aborted) => void stream.end([errorEvent(aborted)]) },
            async () => {
              const runContext = createRunContext(context, run, signals.signal, scope);
              const result = await runGraphWithinBudget(runContext, () =>
                chat.run(runContext, { threadId, question }),
              );
              if (result.status === 'failed') {
                return { ending: { status: 'failed', failureReason: result.reason } };
              }
              const { text, citations } = answerSchema.parse(result);
              // The graph verifies too, to revise; what is sent never depends on it (AC-5.2).
              if (!runContext.verifyText(text, citations).ok) return groundingFailed(runContext);
              answer = { text, citations };
              return {
                ending: { status: 'succeeded' },
                alongside: async (tx) => {
                  await tx.insert(agentMessages).values({
                    conversationId: threadId,
                    role: 'assistant',
                    content: text,
                    citations,
                    agentRunId: run.id,
                  });
                },
              };
            },
          );
        } catch (error) {
          services.onLostRun(run)(error);
        }
        await stream.end(
          ending?.status === 'succeeded' && answer !== undefined
            ? [
                { event: 'token', data: { text: answer.text } },
                { event: 'citations', data: answer.citations },
                { event: 'done', data: {} },
              ]
            : [errorEvent(ending)],
        );
      };
      await active.start(deadlinesMs.chat, work, stream.disconnected);
    },
  );

  return Promise.resolve();
};
