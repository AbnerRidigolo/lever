-- The six internal migrations of @langchain/langgraph-checkpoint-postgres 1.2.0
-- (dist/migrations.js, getMigrations("langgraph")), copied verbatim on 2026-12-23.
-- Used by test/langgraph-checkpoint.test.ts to prove migration 0006 creates the same tables.
CREATE TABLE IF NOT EXISTS "langgraph".checkpoint_migrations (
    v INTEGER PRIMARY KEY
  );
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "langgraph".checkpoints (
    thread_id TEXT NOT NULL,
    checkpoint_ns TEXT NOT NULL DEFAULT '',
    checkpoint_id TEXT NOT NULL,
    parent_checkpoint_id TEXT,
    type TEXT,
    checkpoint JSONB NOT NULL,
    metadata JSONB NOT NULL DEFAULT '{}',
    PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id)
  );
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "langgraph".checkpoint_blobs (
    thread_id TEXT NOT NULL,
    checkpoint_ns TEXT NOT NULL DEFAULT '',
    channel TEXT NOT NULL,
    version TEXT NOT NULL,
    type TEXT NOT NULL,
    blob BYTEA,
    PRIMARY KEY (thread_id, checkpoint_ns, channel, version)
  );
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "langgraph".checkpoint_writes (
    thread_id TEXT NOT NULL,
    checkpoint_ns TEXT NOT NULL DEFAULT '',
    checkpoint_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    idx INTEGER NOT NULL,
    channel TEXT NOT NULL,
    type TEXT,
    blob BYTEA NOT NULL,
    PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id, task_id, idx)
  );
--> statement-breakpoint
ALTER TABLE "langgraph".checkpoint_blobs ALTER COLUMN blob DROP not null;
--> statement-breakpoint
ALTER TABLE "langgraph".checkpoint_writes ADD COLUMN IF NOT EXISTS task_path TEXT NOT NULL DEFAULT '';
