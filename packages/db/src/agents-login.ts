import { sql } from 'drizzle-orm';
import { z } from 'zod';

import type { Database } from './client.js';

/** NOLOGIN role created by migration 0006 with the agents' grants (spec 004, AC-4.5). */
export const AGENTS_ROLE = 'lever_agents';

const ROLE_NAME_PATTERN = /^[a-z_][a-z0-9_]{0,62}$/;

export const agentsLoginEnvSchema = z.object({
  AGENTS_DATABASE_URL: z
    .string()
    .regex(/^postgres(?:ql)?:\/\/\S+$/, 'must be a postgres:// connection string'),
});

export interface AgentsLoginCredentials {
  user: string;
  password: string;
}

/** Reads the login role and password of services/agents from its connection string. */
export function parseAgentsLogin(databaseUrl: string): AgentsLoginCredentials {
  const url = new URL(databaseUrl);
  const user = decodeURIComponent(url.username);
  const password = decodeURIComponent(url.password);
  if (!ROLE_NAME_PATTERN.test(user)) {
    throw new Error('AGENTS_DATABASE_URL user must be a lowercase Postgres identifier');
  }
  if (user === AGENTS_ROLE) {
    throw new Error(`AGENTS_DATABASE_URL user must differ from the ${AGENTS_ROLE} group role`);
  }
  if (password.length === 0) throw new Error('AGENTS_DATABASE_URL needs a password');
  return { user, password };
}

function quoteLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/**
 * Creates the login role of services/agents (or resets its password) and makes it a member of
 * `lever_agents` (plan-base D3). Idempotent. Runs with the administrator connection, never in a
 * migration, so no password is committed.
 */
export async function ensureAgentsLogin(
  db: Database,
  credentials: AgentsLoginCredentials,
): Promise<void> {
  const { user, password } = credentials;
  if (!ROLE_NAME_PATTERN.test(user)) throw new Error('invalid role name');
  // Role names and passwords cannot be bind parameters in DDL: the name is validated above and
  // the password is quoted as a literal.
  const role = `"${user}"`;
  await db.transaction(async (tx) => {
    const [existing] = await tx.execute<{ privileged: boolean }>(
      sql`SELECT (rolsuper OR rolcreaterole OR rolcreatedb) AS privileged
          FROM pg_roles WHERE rolname = ${user}`,
    );
    // Never repurpose an administrator (e.g. the DATABASE_URL user) as the agents login.
    if (existing?.privileged === true) {
      throw new Error(`role ${user} is privileged and cannot be the agents login`);
    }
    if (existing !== undefined) {
      // Only a dedicated role may be reused: owning objects or other memberships would widen
      // the agents' access beyond lever_agents (AC-4.5).
      const [usage] = await tx.execute<{ owns: boolean; other_roles: boolean }>(sql`
        SELECT
          EXISTS (SELECT 1 FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner WHERE r.rolname = ${user})
          OR EXISTS (SELECT 1 FROM pg_namespace n JOIN pg_roles r ON r.oid = n.nspowner WHERE r.rolname = ${user})
          OR EXISTS (SELECT 1 FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner WHERE r.rolname = ${user})
          OR EXISTS (SELECT 1 FROM pg_type t JOIN pg_roles r ON r.oid = t.typowner WHERE r.rolname = ${user})
          OR EXISTS (SELECT 1 FROM pg_database d JOIN pg_roles r ON r.oid = d.datdba WHERE r.rolname = ${user})
            AS owns,
          EXISTS (
            SELECT 1 FROM pg_auth_members m
            JOIN pg_roles member ON member.oid = m.member
            JOIN pg_roles grp ON grp.oid = m.roleid
            WHERE member.rolname = ${user} AND grp.rolname <> ${AGENTS_ROLE}
          ) AS other_roles
      `);
      if (usage?.owns === true) {
        throw new Error(`role ${user} owns database objects and cannot be the agents login`);
      }
      if (usage?.other_roles === true) {
        throw new Error(`role ${user} is a member of other roles and cannot be the agents login`);
      }
    }
    const verb = existing === undefined ? 'CREATE' : 'ALTER';
    await tx.execute(
      sql.raw(
        `${verb} ROLE ${role} WITH LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD ${quoteLiteral(password)}`,
      ),
    );
    await tx.execute(sql.raw(`GRANT ${AGENTS_ROLE} TO ${role}`));
  });
}
