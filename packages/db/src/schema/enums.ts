import {
  ACTION_REQUEST_KINDS,
  ACTION_REQUEST_REASONS,
  ACTION_REQUEST_STATUSES,
  AGENT_MESSAGE_ROLES,
  AGENT_REPORT_STATUSES,
  AGENT_RUN_KINDS,
  AGENT_RUN_OUTCOMES,
  AGENT_RUN_STATUSES,
  ANALYSIS_RUN_STATUSES,
  AUDIT_ACTIONS,
  AUDIT_RESOURCE_TYPES,
  ENVIRONMENT_KEYS,
  EXPERIMENT_STATUSES,
  FLAG_TYPES,
  MDE_KINDS,
  METRIC_DIRECTIONS,
  METRIC_ROLES,
  METRIC_TYPES,
  MODEL_KINDS,
  MODEL_STATUSES,
  PROJECT_ROLES,
  RESULT_METHODS,
  STORE_ORDER_STATUSES,
} from '@lever/schemas';
import { pgEnum } from 'drizzle-orm/pg-core';

// Enum values come from @lever/schemas, the source of truth for shared types.
export const projectRoleEnum = pgEnum('project_role', PROJECT_ROLES);
export const environmentKeyEnum = pgEnum('environment_key', ENVIRONMENT_KEYS);
export const flagTypeEnum = pgEnum('flag_type', FLAG_TYPES);
export const experimentStatusEnum = pgEnum('experiment_status', EXPERIMENT_STATUSES);
export const auditActionEnum = pgEnum('audit_action', AUDIT_ACTIONS);
export const auditResourceTypeEnum = pgEnum('audit_resource_type', AUDIT_RESOURCE_TYPES);
export const metricTypeEnum = pgEnum('metric_type', METRIC_TYPES);
export const metricDirectionEnum = pgEnum('metric_direction', METRIC_DIRECTIONS);
export const metricRoleEnum = pgEnum('metric_role', METRIC_ROLES);
export const mdeKindEnum = pgEnum('mde_kind', MDE_KINDS);
export const analysisRunStatusEnum = pgEnum('analysis_run_status', ANALYSIS_RUN_STATUSES);
export const resultMethodEnum = pgEnum('result_method', RESULT_METHODS);
export const storeOrderStatusEnum = pgEnum('store_order_status', STORE_ORDER_STATUSES);
export const modelKindEnum = pgEnum('model_kind', MODEL_KINDS);
export const modelStatusEnum = pgEnum('model_status', MODEL_STATUSES);
export const agentRunKindEnum = pgEnum('agent_run_kind', AGENT_RUN_KINDS);
export const agentRunStatusEnum = pgEnum('agent_run_status', AGENT_RUN_STATUSES);
export const agentRunOutcomeEnum = pgEnum('agent_run_outcome', AGENT_RUN_OUTCOMES);
export const agentReportStatusEnum = pgEnum('agent_report_status', AGENT_REPORT_STATUSES);
export const agentMessageRoleEnum = pgEnum('agent_message_role', AGENT_MESSAGE_ROLES);
export const actionRequestKindEnum = pgEnum('action_request_kind', ACTION_REQUEST_KINDS);
export const actionRequestReasonEnum = pgEnum('action_request_reason', ACTION_REQUEST_REASONS);
export const actionRequestStatusEnum = pgEnum('action_request_status', ACTION_REQUEST_STATUSES);
