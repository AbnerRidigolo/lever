CREATE SCHEMA "langgraph";
--> statement-breakpoint
CREATE TYPE "public"."action_request_kind" AS ENUM('rollback');--> statement-breakpoint
CREATE TYPE "public"."action_request_reason" AS ENUM('guardrail', 'srm');--> statement-breakpoint
CREATE TYPE "public"."action_request_status" AS ENUM('pending', 'approved', 'rejected', 'expired');--> statement-breakpoint
CREATE TYPE "public"."agent_message_role" AS ENUM('user', 'assistant');--> statement-breakpoint
CREATE TYPE "public"."agent_report_status" AS ENUM('pending', 'ready', 'failed');--> statement-breakpoint
CREATE TYPE "public"."agent_run_kind" AS ENUM('report', 'guardian', 'chat');--> statement-breakpoint
CREATE TYPE "public"."agent_run_outcome" AS ENUM('action_requested', 'no_action');--> statement-breakpoint
CREATE TYPE "public"."agent_run_status" AS ENUM('running', 'succeeded', 'failed', 'budget_exceeded');--> statement-breakpoint
ALTER TYPE "public"."audit_resource_type" ADD VALUE 'agent_action_request';--> statement-breakpoint
CREATE TABLE "agent_action_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"experiment_id" uuid NOT NULL,
	"environment_id" uuid NOT NULL,
	"kind" "action_request_kind" NOT NULL,
	"reason" "action_request_reason" NOT NULL,
	"status" "action_request_status" DEFAULT 'pending' NOT NULL,
	"justification" text NOT NULL,
	"citations" jsonb NOT NULL,
	"agent_run_id" uuid NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"rejection_reason" text,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_action_requests_decided_at_when_decided" CHECK (("agent_action_requests"."status" IN ('approved', 'rejected')) = ("agent_action_requests"."decided_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "agent_conversations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"experiment_id" uuid NOT NULL,
	"environment_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"role" "agent_message_role" NOT NULL,
	"content" text NOT NULL,
	"citations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"agent_run_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agent_run_id" uuid NOT NULL,
	"experiment_id" uuid NOT NULL,
	"environment_id" uuid NOT NULL,
	"analysis_run_id" uuid NOT NULL,
	"prompt_version" text NOT NULL,
	"status" "agent_report_status" NOT NULL,
	"body" jsonb,
	"rule_overrides" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"forced" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"environment_id" uuid NOT NULL,
	"kind" "agent_run_kind" NOT NULL,
	"status" "agent_run_status" NOT NULL,
	"outcome" "agent_run_outcome",
	"failure_reason" text,
	"model" text,
	"prompt_version" text NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"cache_tokens" integer DEFAULT 0 NOT NULL,
	"cost_usd_micros" bigint DEFAULT 0 NOT NULL,
	"trace_id" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_runs_outcome_guardian_only" CHECK ("agent_runs"."outcome" IS NULL OR "agent_runs"."kind" = 'guardian'),
	CONSTRAINT "agent_runs_usage_non_negative" CHECK ("agent_runs"."input_tokens" >= 0 AND "agent_runs"."output_tokens" >= 0 AND "agent_runs"."cache_tokens" >= 0 AND "agent_runs"."cost_usd_micros" >= 0)
);
--> statement-breakpoint
CREATE TABLE "langgraph"."checkpoint_blobs" (
	"thread_id" text NOT NULL,
	"checkpoint_ns" text DEFAULT '' NOT NULL,
	"channel" text NOT NULL,
	"version" text NOT NULL,
	"type" text NOT NULL,
	"blob" "bytea",
	CONSTRAINT "checkpoint_blobs_pkey" PRIMARY KEY("thread_id","checkpoint_ns","channel","version")
);
--> statement-breakpoint
CREATE TABLE "langgraph"."checkpoint_migrations" (
	"v" integer PRIMARY KEY NOT NULL
);
--> statement-breakpoint
CREATE TABLE "langgraph"."checkpoint_writes" (
	"thread_id" text NOT NULL,
	"checkpoint_ns" text DEFAULT '' NOT NULL,
	"checkpoint_id" text NOT NULL,
	"task_id" text NOT NULL,
	"idx" integer NOT NULL,
	"channel" text NOT NULL,
	"type" text,
	"blob" "bytea" NOT NULL,
	"task_path" text DEFAULT '' NOT NULL,
	CONSTRAINT "checkpoint_writes_pkey" PRIMARY KEY("thread_id","checkpoint_ns","checkpoint_id","task_id","idx")
);
--> statement-breakpoint
CREATE TABLE "langgraph"."checkpoints" (
	"thread_id" text NOT NULL,
	"checkpoint_ns" text DEFAULT '' NOT NULL,
	"checkpoint_id" text NOT NULL,
	"parent_checkpoint_id" text,
	"type" text,
	"checkpoint" jsonb NOT NULL,
	"metadata" jsonb DEFAULT '{}' NOT NULL,
	CONSTRAINT "checkpoints_pkey" PRIMARY KEY("thread_id","checkpoint_ns","checkpoint_id")
);
--> statement-breakpoint
ALTER TABLE "agent_action_requests" ADD CONSTRAINT "agent_action_requests_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_action_requests" ADD CONSTRAINT "agent_action_requests_experiment_id_experiments_id_fk" FOREIGN KEY ("experiment_id") REFERENCES "public"."experiments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_action_requests" ADD CONSTRAINT "agent_action_requests_environment_id_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_action_requests" ADD CONSTRAINT "agent_action_requests_agent_run_id_agent_runs_id_fk" FOREIGN KEY ("agent_run_id") REFERENCES "public"."agent_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_action_requests" ADD CONSTRAINT "agent_action_requests_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_conversations" ADD CONSTRAINT "agent_conversations_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_conversations" ADD CONSTRAINT "agent_conversations_experiment_id_experiments_id_fk" FOREIGN KEY ("experiment_id") REFERENCES "public"."experiments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_conversations" ADD CONSTRAINT "agent_conversations_environment_id_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_conversations" ADD CONSTRAINT "agent_conversations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_messages" ADD CONSTRAINT "agent_messages_conversation_id_agent_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."agent_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_messages" ADD CONSTRAINT "agent_messages_agent_run_id_agent_runs_id_fk" FOREIGN KEY ("agent_run_id") REFERENCES "public"."agent_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_reports" ADD CONSTRAINT "agent_reports_agent_run_id_agent_runs_id_fk" FOREIGN KEY ("agent_run_id") REFERENCES "public"."agent_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_reports" ADD CONSTRAINT "agent_reports_experiment_id_experiments_id_fk" FOREIGN KEY ("experiment_id") REFERENCES "public"."experiments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_reports" ADD CONSTRAINT "agent_reports_environment_id_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_reports" ADD CONSTRAINT "agent_reports_analysis_run_id_analysis_runs_id_fk" FOREIGN KEY ("analysis_run_id") REFERENCES "public"."analysis_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_environment_id_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_action_requests_one_pending_idx" ON "agent_action_requests" USING btree ("experiment_id","environment_id") WHERE "agent_action_requests"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "agent_action_requests_project_id_status_idx" ON "agent_action_requests" USING btree ("project_id","status");--> statement-breakpoint
CREATE INDEX "agent_action_requests_environment_id_idx" ON "agent_action_requests" USING btree ("environment_id");--> statement-breakpoint
CREATE INDEX "agent_action_requests_agent_run_id_idx" ON "agent_action_requests" USING btree ("agent_run_id");--> statement-breakpoint
CREATE INDEX "agent_action_requests_decided_by_idx" ON "agent_action_requests" USING btree ("decided_by");--> statement-breakpoint
CREATE INDEX "agent_conversations_user_id_experiment_id_idx" ON "agent_conversations" USING btree ("user_id","experiment_id");--> statement-breakpoint
CREATE INDEX "agent_conversations_experiment_id_idx" ON "agent_conversations" USING btree ("experiment_id");--> statement-breakpoint
CREATE INDEX "agent_conversations_environment_id_idx" ON "agent_conversations" USING btree ("environment_id");--> statement-breakpoint
CREATE INDEX "agent_conversations_project_id_idx" ON "agent_conversations" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "agent_messages_conversation_id_created_at_idx" ON "agent_messages" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_messages_agent_run_id_idx" ON "agent_messages" USING btree ("agent_run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_reports_unforced_unique_idx" ON "agent_reports" USING btree ("experiment_id","environment_id","analysis_run_id","prompt_version") WHERE "agent_reports"."forced" = false;--> statement-breakpoint
CREATE INDEX "agent_reports_experiment_id_environment_id_created_at_idx" ON "agent_reports" USING btree ("experiment_id","environment_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_reports_agent_run_id_idx" ON "agent_reports" USING btree ("agent_run_id");--> statement-breakpoint
CREATE INDEX "agent_reports_analysis_run_id_idx" ON "agent_reports" USING btree ("analysis_run_id");--> statement-breakpoint
CREATE INDEX "agent_runs_project_id_started_at_idx" ON "agent_runs" USING btree ("project_id","started_at");--> statement-breakpoint
CREATE INDEX "agent_runs_environment_id_idx" ON "agent_runs" USING btree ("environment_id");--> statement-breakpoint
-- Hand-written (plan-base D1): mark the six internal migrations of
-- @langchain/langgraph-checkpoint-postgres 1.2.0 as applied, so an accidental setup() is a no-op.
INSERT INTO "langgraph"."checkpoint_migrations" ("v") VALUES (0), (1), (2), (3), (4), (5);
--> statement-breakpoint
-- Hand-written (plan-base D2): role of services/agents. NOLOGIN; the login role is created by
-- `pnpm --filter @lever/db db:agents-login` (D3). Explicit grants per table, no ALL TABLES nor
-- default privileges, so a new table is never visible by accident (FR-007, AC-4.5, NFR-007).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lever_agents') THEN
    CREATE ROLE lever_agents NOLOGIN;
  END IF;
END
$$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA "public", "langgraph" TO lever_agents;
--> statement-breakpoint
GRANT SELECT ON
  "public"."projects",
  "public"."project_members",
  "public"."environments",
  "public"."experiments",
  "public"."experiment_variants",
  "public"."experiment_environments",
  "public"."metrics",
  "public"."experiment_metrics",
  "public"."analysis_runs",
  "public"."experiment_results",
  "public"."srm_checks",
  "public"."model_versions",
  "public"."model_deployments",
  "public"."experiment_variant_models"
TO lever_agents;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON
  "public"."agent_runs",
  "public"."agent_reports",
  "public"."agent_conversations",
  "public"."agent_messages",
  "public"."agent_action_requests"
TO lever_agents;
--> statement-breakpoint
-- DELETE too: PostgresSaver uses it in deleteThread and pruning (approved deviation from 7.1).
GRANT SELECT, INSERT, UPDATE, DELETE ON
  "langgraph"."checkpoint_migrations",
  "langgraph"."checkpoints",
  "langgraph"."checkpoint_blobs",
  "langgraph"."checkpoint_writes"
TO lever_agents;
