import type { AgentReport, Citation, RuleOverride } from '@lever/schemas';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { analysisRuns } from './analysis.js';
import { id, timestamps } from './columns.js';
import {
  actionRequestKindEnum,
  actionRequestReasonEnum,
  actionRequestStatusEnum,
  agentMessageRoleEnum,
  agentReportStatusEnum,
  agentRunKindEnum,
  agentRunOutcomeEnum,
  agentRunStatusEnum,
} from './enums.js';
import { experiments } from './experiments.js';
import { environments, projects } from './projects.js';
import { users } from './users.js';

/** One execution of an agent graph (spec 004, section 7.1, AC-6.1). */
export const agentRuns = pgTable(
  'agent_runs',
  {
    id: id(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => environments.id, { onDelete: 'cascade' }),
    kind: agentRunKindEnum('kind').notNull(),
    status: agentRunStatusEnum('status').notNull(),
    /** Guardian result only (AC-3.4, plan-base D5). */
    outcome: agentRunOutcomeEnum('outcome'),
    failureReason: text('failure_reason'),
    /** Null when no LLM was called (guardian with the fixed template). */
    model: text('model'),
    promptVersion: text('prompt_version').notNull(),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    cacheTokens: integer('cache_tokens').notNull().default(0),
    /** Estimated cost in millionths of a dollar, an integer to avoid float rounding (D9). */
    costUsdMicros: bigint('cost_usd_micros', { mode: 'number' }).notNull().default(0),
    traceId: text('trace_id'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    check(
      'agent_runs_outcome_guardian_only',
      sql`${table.outcome} IS NULL OR ${table.kind} = 'guardian'`,
    ),
    check(
      'agent_runs_usage_non_negative',
      sql`${table.inputTokens} >= 0 AND ${table.outputTokens} >= 0 AND ${table.cacheTokens} >= 0 AND ${table.costUsdMicros} >= 0`,
    ),
    // Daily budget sums per project (AC-6.3, D9).
    index('agent_runs_project_id_started_at_idx').on(table.projectId, table.startedAt),
    index('agent_runs_environment_id_idx').on(table.environmentId),
  ],
);

/** Analyst report of an experiment for one analysis run (AC-1.1, AC-1.6, AC-1.7). */
export const agentReports = pgTable(
  'agent_reports',
  {
    id: id(),
    agentRunId: uuid('agent_run_id')
      .notNull()
      .references(() => agentRuns.id),
    experimentId: uuid('experiment_id')
      .notNull()
      .references(() => experiments.id, { onDelete: 'cascade' }),
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => environments.id, { onDelete: 'cascade' }),
    analysisRunId: uuid('analysis_run_id')
      .notNull()
      .references(() => analysisRuns.id, { onDelete: 'cascade' }),
    promptVersion: text('prompt_version').notNull(),
    status: agentReportStatusEnum('status').notNull(),
    /** `agentReportSchema`; null until the report is ready. */
    body: jsonb('body').$type<AgentReport>(),
    ruleOverrides: jsonb('rule_overrides').$type<RuleOverride[]>().notNull().default([]),
    /** Requested with `force: true`; outside the idempotency index (D6). */
    forced: boolean('forced').notNull().default(false),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('agent_reports_unforced_unique_idx')
      .on(table.experimentId, table.environmentId, table.analysisRunId, table.promptVersion)
      .where(sql`${table.forced} = false`),
    index('agent_reports_experiment_id_environment_id_created_at_idx').on(
      table.experimentId,
      table.environmentId,
      table.createdAt,
    ),
    index('agent_reports_agent_run_id_idx').on(table.agentRunId),
    index('agent_reports_analysis_run_id_idx').on(table.analysisRunId),
  ],
);

/** Chat about one experiment, owned by one user (AC-5.5). */
export const agentConversations = pgTable(
  'agent_conversations',
  {
    id: id(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    experimentId: uuid('experiment_id')
      .notNull()
      .references(() => experiments.id, { onDelete: 'cascade' }),
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => environments.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    ...timestamps(),
  },
  (table) => [
    index('agent_conversations_user_id_experiment_id_idx').on(table.userId, table.experimentId),
    index('agent_conversations_experiment_id_idx').on(table.experimentId),
    index('agent_conversations_environment_id_idx').on(table.environmentId),
    index('agent_conversations_project_id_idx').on(table.projectId),
  ],
);

/** One chat message; the user's text is stored but never logged (section 7.1). */
export const agentMessages = pgTable(
  'agent_messages',
  {
    id: id(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => agentConversations.id, { onDelete: 'cascade' }),
    role: agentMessageRoleEnum('role').notNull(),
    content: text('content').notNull(),
    citations: jsonb('citations').$type<Citation[]>().notNull().default([]),
    /** The run that produced an assistant message; null for user messages. */
    agentRunId: uuid('agent_run_id').references(() => agentRuns.id),
    ...timestamps(),
  },
  (table) => [
    index('agent_messages_conversation_id_created_at_idx').on(
      table.conversationId,
      table.createdAt,
    ),
    index('agent_messages_agent_run_id_idx').on(table.agentRunId),
  ],
);

/** Action proposed by the guardian, decided by a human in the console (US-3, US-4). */
export const agentActionRequests = pgTable(
  'agent_action_requests',
  {
    id: id(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    experimentId: uuid('experiment_id')
      .notNull()
      .references(() => experiments.id, { onDelete: 'cascade' }),
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => environments.id, { onDelete: 'cascade' }),
    kind: actionRequestKindEnum('kind').notNull(),
    reason: actionRequestReasonEnum('reason').notNull(),
    status: actionRequestStatusEnum('status').notNull().default('pending'),
    justification: text('justification').notNull(),
    citations: jsonb('citations').$type<Citation[]>().notNull(),
    agentRunId: uuid('agent_run_id')
      .notNull()
      .references(() => agentRuns.id),
    decidedBy: uuid('decided_by').references(() => users.id, { onDelete: 'set null' }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    rejectionReason: text('rejection_reason'),
    /** Computed by the writer from AGENTS_ACTION_EXPIRY_HOURS (AC-4.6, D7); no database default. */
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    ...timestamps(),
  },
  (table) => [
    // One pending request per experiment and environment (AC-3.3).
    uniqueIndex('agent_action_requests_one_pending_idx')
      .on(table.experimentId, table.environmentId)
      .where(sql`${table.status} = 'pending'`),
    check(
      'agent_action_requests_decided_at_when_decided',
      sql`(${table.status} IN ('approved', 'rejected')) = (${table.decidedAt} IS NOT NULL)`,
    ),
    index('agent_action_requests_project_id_status_idx').on(table.projectId, table.status),
    index('agent_action_requests_environment_id_idx').on(table.environmentId),
    index('agent_action_requests_agent_run_id_idx').on(table.agentRunId),
    index('agent_action_requests_decided_by_idx').on(table.decidedBy),
  ],
);
