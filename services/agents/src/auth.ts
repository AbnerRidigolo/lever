import { createHash, timingSafeEqual } from 'node:crypto';

import { experiments, projectMembers, type Database } from '@lever/db';
import { uuidSchema, type ProjectRole } from '@lever/schemas';
import { HttpError } from '@lever/service-kit';
import { and, eq } from 'drizzle-orm';
import type { FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by `requireConsoleUser`; null in every other route. */
    consoleUserId: string | null;
  }
}

/** Header the console fills with the user of its session (FR-001, plan D2). */
export const USER_ID_HEADER = 'x-lever-user-id';

const BEARER_PATTERN = /^Bearer (\S+)$/;
const ROLE_RANK: Record<ProjectRole, number> = { viewer: 0, editor: 1, admin: 2 };

const digest = (value: string): Buffer => createHash('sha256').update(value).digest();

function checkServiceToken(request: FastifyRequest, expected: Buffer): void {
  const token = BEARER_PATTERN.exec(request.headers.authorization ?? '')?.[1];
  // Digests have the same length, so the comparison takes constant time for any input.
  if (token === undefined || !timingSafeEqual(digest(token), expected)) {
    throw new HttpError('unauthorized', 'Missing or invalid service token');
  }
}

/** preHandler of the routes called by the analysis job; ignores the user header. */
export function requireServiceToken(serviceToken: string): preHandlerAsyncHookHandler {
  const expected = digest(serviceToken);
  return (request) => {
    checkServiceToken(request, expected);
    return Promise.resolve();
  };
}

/**
 * preHandler of the user routes: the service token of the console plus the id of the user. The
 * header is read only after the token is valid, and the id never comes from the body.
 */
export function requireConsoleUser(serviceToken: string): preHandlerAsyncHookHandler {
  const expected = digest(serviceToken);
  return (request) => {
    checkServiceToken(request, expected);
    const userId = uuidSchema.safeParse(request.headers[USER_ID_HEADER]);
    if (!userId.success) {
      throw new HttpError('unauthorized', 'Missing or invalid X-Lever-User-Id');
    }
    request.consoleUserId = userId.data;
    // The id is a pseudonym; it makes the use of a leaked token traceable (plan D2).
    request.log.info({ userId: userId.data }, 'console user');
    return Promise.resolve();
  };
}

/** The user of a request that went through `requireConsoleUser`. */
export function consoleUserOf(request: FastifyRequest): string {
  if (request.consoleUserId === null) {
    throw new HttpError('internal', 'Route is missing the console user preHandler');
  }
  return request.consoleUserId;
}

/**
 * Checks the role of a user in a project, read from the database on every request. Someone
 * outside the project gets 404, so the resource is not revealed; an insufficient role gets 403.
 */
export async function requireProjectRole(
  db: Database,
  access: { userId: string; projectId: string; minimum: ProjectRole },
  notFoundMessage: string,
): Promise<ProjectRole> {
  const [member] = await db
    .select({ role: projectMembers.role })
    .from(projectMembers)
    .where(
      and(eq(projectMembers.projectId, access.projectId), eq(projectMembers.userId, access.userId)),
    );
  if (member === undefined) throw new HttpError('not_found', notFoundMessage);
  if (ROLE_RANK[member.role] < ROLE_RANK[access.minimum]) {
    throw new HttpError('forbidden', `This action requires the ${access.minimum} role`);
  }
  return member.role;
}

/** The project of an experiment the user can act on with at least the `minimum` role. */
export async function requireExperimentAccess(
  db: Database,
  access: { userId: string; experimentId: string; minimum: ProjectRole },
): Promise<{ experimentId: string; projectId: string }> {
  const notFoundMessage = 'Experiment not found';
  const experimentId = uuidSchema.safeParse(access.experimentId);
  if (!experimentId.success) throw new HttpError('not_found', notFoundMessage);

  const [experiment] = await db
    .select({ projectId: experiments.projectId })
    .from(experiments)
    .where(eq(experiments.id, experimentId.data));
  if (experiment === undefined) throw new HttpError('not_found', notFoundMessage);

  const { projectId } = experiment;
  await requireProjectRole(
    db,
    { userId: access.userId, projectId, minimum: access.minimum },
    notFoundMessage,
  );
  return { experimentId: experimentId.data, projectId };
}
