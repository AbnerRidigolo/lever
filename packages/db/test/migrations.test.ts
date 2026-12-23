import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { describe, expect, inject, it } from 'vitest';

import { createDb } from '../src/client.js';
import { MIGRATIONS_FOLDER, runMigrations } from '../src/migrate.js';
import { projects } from '../src/schema/index.js';
import { useTestDb } from './helpers.js';

const db = useTestDb();

describe('migrations', () => {
  it('create every table of the data model (spec 001, section 7)', async () => {
    const rows = await db.execute<{ table_name: string }>(sql`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
      ORDER BY table_name
    `);
    expect(rows.map((row) => row.table_name)).toEqual([
      'accounts',
      'agent_action_requests',
      'agent_conversations',
      'agent_messages',
      'agent_reports',
      'agent_runs',
      'analysis_runs',
      'api_keys',
      'audit_log',
      'config_versions',
      'environments',
      'experiment_environments',
      'experiment_metrics',
      'experiment_results',
      'experiment_variant_models',
      'experiment_variants',
      'experiments',
      'flag_environments',
      'flags',
      'metrics',
      'model_deployments',
      'model_versions',
      'product_embeddings',
      'product_features_online',
      'products',
      'project_members',
      'projects',
      'segments',
      'sessions',
      'srm_checks',
      'store_orders',
      'user_features_online',
      'users',
      'verification_tokens',
    ]);
  });

  it('give every data model table id, created_at and updated_at (spec 001, section 7)', async () => {
    const rows = await db.execute<{ table_name: string; columns: string[] }>(sql`
      SELECT table_name, array_agg(column_name::text) AS columns
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name NOT IN ('accounts', 'sessions', 'verification_tokens')
      GROUP BY table_name
    `);
    expect(rows).toHaveLength(31);
    for (const row of rows) {
      expect(row.columns, row.table_name).toEqual(
        expect.arrayContaining(['id', 'created_at', 'updated_at']),
      );
    }
  });

  it('run on Postgres 17 with the pgvector extension available for phase 3', async () => {
    const [version] = await db.execute<{ server_version_num: string }>(
      sql`SHOW server_version_num`,
    );
    expect(Number(version?.server_version_num)).toBeGreaterThanOrEqual(170_000);
    expect(Number(version?.server_version_num)).toBeLessThan(180_000);

    const extensions = await db.execute<{ name: string }>(
      sql`SELECT name FROM pg_available_extensions WHERE name = 'vector'`,
    );
    expect(extensions).toHaveLength(1);
  });

  it('003/AC-4.4: migrating from 0004 to 0005 keeps existing data', async () => {
    const name = `upgrade_${Date.now()}`;
    await db.execute(sql.raw(`CREATE DATABASE ${name}`));
    const url = new URL(inject('databaseUrl'));
    url.pathname = `/${name}`;
    const upgrade = createDb(url.toString(), { maxConnections: 1 });
    // Migrations folder truncated at 0004: the state before this phase.
    const folder = await mkdtemp(join(tmpdir(), 'lever-migrations-'));
    try {
      await cp(MIGRATIONS_FOLDER, folder, { recursive: true });
      const journalPath = join(folder, 'meta', '_journal.json');
      const journal = JSON.parse(await readFile(journalPath, 'utf8')) as {
        entries: { idx: number }[];
      };
      journal.entries = journal.entries.filter((entry) => entry.idx <= 4);
      await writeFile(journalPath, JSON.stringify(journal));
      await migrate(upgrade.db, { migrationsFolder: folder });

      const before = await upgrade.db.execute<{ count: string }>(
        sql`SELECT count(*) FROM pg_extension WHERE extname = 'vector'`,
      );
      expect(Number(before[0]?.count)).toBe(0);
      await upgrade.db.insert(projects).values({ name: 'Upgrade', slug: 'upgrade' });

      await runMigrations(upgrade.db);

      const rows = await upgrade.db.select().from(projects);
      expect(rows.map((row) => row.slug)).toEqual(['upgrade']);
      const after = await upgrade.db.execute<{ count: string }>(
        sql`SELECT count(*) FROM pg_extension WHERE extname = 'vector'`,
      );
      expect(Number(after[0]?.count)).toBe(1);
    } finally {
      await upgrade.close();
      await db.execute(sql.raw(`DROP DATABASE IF EXISTS ${name}`));
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('004/AC-5.5: migrating from 0005 to 0006 keeps existing data and creates the agent tables', async () => {
    const name = `upgrade_0006_${Date.now()}`;
    await db.execute(sql.raw(`CREATE DATABASE ${name}`));
    const url = new URL(inject('databaseUrl'));
    url.pathname = `/${name}`;
    const upgrade = createDb(url.toString(), { maxConnections: 1 });
    const folder = await mkdtemp(join(tmpdir(), 'lever-migrations-'));
    try {
      await cp(MIGRATIONS_FOLDER, folder, { recursive: true });
      const journalPath = join(folder, 'meta', '_journal.json');
      const journal = JSON.parse(await readFile(journalPath, 'utf8')) as {
        entries: { idx: number }[];
      };
      journal.entries = journal.entries.filter((entry) => entry.idx <= 5);
      await writeFile(journalPath, JSON.stringify(journal));
      await migrate(upgrade.db, { migrationsFolder: folder });
      await upgrade.db.insert(projects).values({ name: 'Upgrade', slug: 'upgrade-0006' });

      await runMigrations(upgrade.db);

      const rows = await upgrade.db.select().from(projects);
      expect(rows.map((row) => row.slug)).toEqual(['upgrade-0006']);
      const tables = await upgrade.db.execute<{ name: string }>(sql`
        SELECT table_schema || '.' || table_name AS name FROM information_schema.tables
        WHERE table_name LIKE 'agent_%' OR table_schema = 'langgraph'
        ORDER BY 1
      `);
      expect(tables.map((row) => row.name)).toEqual([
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
    } finally {
      await upgrade.close();
      await db.execute(sql.raw(`DROP DATABASE IF EXISTS ${name}`));
      await rm(folder, { recursive: true, force: true });
    }
  });
});
