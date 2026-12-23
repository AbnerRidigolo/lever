import { sql } from 'drizzle-orm';
import { customType, integer, jsonb, pgSchema, primaryKey, text } from 'drizzle-orm/pg-core';

/**
 * Tables of the LangGraph Postgres checkpointer (spec 004, Q8, plan-base D1), copied from the
 * final state of the six internal migrations of `@langchain/langgraph-checkpoint-postgres`
 * 1.2.0. They live in their own `langgraph` schema and are created by migration 0006, never by
 * the package's `setup()`. Bumping the package needs a new migration reproducing its new
 * internal migrations.
 */
export const LANGGRAPH_CHECKPOINT_VERSION = '1.2.0';
/** Internal migration versions of checkpoint-postgres 1.2.0, pre-filled so `setup()` is a no-op. */
export const LANGGRAPH_CHECKPOINT_MIGRATIONS = [0, 1, 2, 3, 4, 5] as const;

export const langgraphSchema = pgSchema('langgraph');

const bytea = customType<{ data: Buffer }>({
  dataType: () => 'bytea',
});

export const checkpointMigrations = langgraphSchema.table('checkpoint_migrations', {
  v: integer('v').primaryKey(),
});

export const checkpoints = langgraphSchema.table(
  'checkpoints',
  {
    threadId: text('thread_id').notNull(),
    checkpointNs: text('checkpoint_ns').notNull().default(''),
    checkpointId: text('checkpoint_id').notNull(),
    parentCheckpointId: text('parent_checkpoint_id'),
    type: text('type'),
    checkpoint: jsonb('checkpoint').notNull(),
    metadata: jsonb('metadata')
      .notNull()
      .default(sql`'{}'`),
  },
  (table) => [
    primaryKey({
      name: 'checkpoints_pkey',
      columns: [table.threadId, table.checkpointNs, table.checkpointId],
    }),
  ],
);

export const checkpointBlobs = langgraphSchema.table(
  'checkpoint_blobs',
  {
    threadId: text('thread_id').notNull(),
    checkpointNs: text('checkpoint_ns').notNull().default(''),
    channel: text('channel').notNull(),
    version: text('version').notNull(),
    type: text('type').notNull(),
    blob: bytea('blob'),
  },
  (table) => [
    primaryKey({
      name: 'checkpoint_blobs_pkey',
      columns: [table.threadId, table.checkpointNs, table.channel, table.version],
    }),
  ],
);

export const checkpointWrites = langgraphSchema.table(
  'checkpoint_writes',
  {
    threadId: text('thread_id').notNull(),
    checkpointNs: text('checkpoint_ns').notNull().default(''),
    checkpointId: text('checkpoint_id').notNull(),
    taskId: text('task_id').notNull(),
    idx: integer('idx').notNull(),
    channel: text('channel').notNull(),
    type: text('type'),
    blob: bytea('blob').notNull(),
    taskPath: text('task_path').notNull().default(''),
  },
  (table) => [
    primaryKey({
      name: 'checkpoint_writes_pkey',
      columns: [table.threadId, table.checkpointNs, table.checkpointId, table.taskId, table.idx],
    }),
  ],
);
