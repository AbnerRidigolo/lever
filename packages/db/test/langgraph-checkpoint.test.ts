import { readFile } from 'node:fs/promises';

import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { LANGGRAPH_CHECKPOINT_MIGRATIONS } from '../src/schema/index.js';
import { useTestDb } from './helpers.js';

const db = useTestDb();

const FIXTURE = new URL('./fixtures/langgraph-checkpoint-postgres-1.2.0.sql', import.meta.url);

async function packageStatements(schema: string): Promise<string[]> {
  const text = await readFile(FIXTURE, 'utf8');
  return text
    .split('--> statement-breakpoint')
    .map((statement) =>
      statement
        .split('\n')
        .filter((line) => !line.startsWith('--'))
        .join('\n')
        .replaceAll('"langgraph".', `"${schema}".`)
        .trim(),
    )
    .filter((statement) => statement.length > 0);
}

interface ColumnShape extends Record<string, unknown> {
  table_name: string;
  column_name: string;
  data_type: string;
  is_nullable: string;
  column_default: string | null;
}

async function describeSchema(schema: string) {
  const columns = await db.execute<ColumnShape>(sql`
    SELECT table_name, column_name, data_type, is_nullable, column_default
    FROM information_schema.columns
    WHERE table_schema = ${schema}
    ORDER BY table_name, ordinal_position
  `);
  const keys = await db.execute<{
    table_name: string;
    constraint_name: string;
    columns: string[];
  }>(sql`
    SELECT tc.table_name, tc.constraint_name,
           array_agg(kcu.column_name::text ORDER BY kcu.ordinal_position) AS columns
    FROM information_schema.table_constraints tc
    JOIN information_schema.key_column_usage kcu
      ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema
    WHERE tc.table_schema = ${schema} AND tc.constraint_type = 'PRIMARY KEY'
    GROUP BY tc.table_name, tc.constraint_name
    ORDER BY tc.table_name
  `);
  return { columns: [...columns], keys: [...keys] };
}

describe('langgraph checkpoint tables', () => {
  it('004/AC-5.5: migrations create the langgraph checkpoint tables matching checkpoint-postgres 1.2.0', async () => {
    // Build the reference in a scratch schema from the package statements, then compare.
    const reference = `lg_reference_${Date.now()}`;
    await db.execute(sql.raw(`CREATE SCHEMA ${reference}`));
    try {
      for (const statement of await packageStatements(reference)) {
        await db.execute(sql.raw(statement));
      }
      const expected = await describeSchema(reference);
      const actual = await describeSchema('langgraph');
      expect(actual.columns.map((c) => c.table_name)).toContain('checkpoint_writes');
      expect(actual).toEqual(expected);
    } finally {
      await db.execute(sql.raw(`DROP SCHEMA ${reference} CASCADE`));
    }
  });

  it('004/AC-5.5: running the 1.2.0 setup statements on a migrated database changes nothing', async () => {
    const before = await describeSchema('langgraph');
    // PostgresSaver.setup() reads the latest version and runs only newer migrations: none.
    const [latest] = await db.execute<{ v: number }>(
      sql`SELECT v FROM langgraph.checkpoint_migrations ORDER BY v DESC LIMIT 1`,
    );
    const statements = await packageStatements('langgraph');
    expect(statements).toHaveLength(6);
    expect(latest?.v).toBe(statements.length - 1);
    // Even running all six (IF NOT EXISTS and idempotent ALTERs) leaves the schema unchanged.
    for (const statement of statements) await db.execute(sql.raw(statement));
    expect(await describeSchema('langgraph')).toEqual(before);
  });

  it('004/AC-5.5: checkpoint_migrations holds versions 0 to 5', async () => {
    const rows = await db.execute<{ v: number }>(
      sql`SELECT v FROM langgraph.checkpoint_migrations ORDER BY v`,
    );
    expect(rows.map((row) => row.v)).toEqual([...LANGGRAPH_CHECKPOINT_MIGRATIONS]);
  });
});
