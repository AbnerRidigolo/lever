export {
  AUDIT_PREFIX,
  DEFAULT_LAG_MS,
  extractAuditLog,
  parseWatermarkKey,
  watermarkKey,
} from './audit-extract.js';
export type { ExtractAuditLogOptions, ExtractAuditLogResult, Watermark } from './audit-extract.js';
export { loadPipelineEnv, pipelineEnvSchema, type PipelineEnv } from './env.js';
export { createLakeClient } from './s3.js';
export { ORDERS_PREFIX, handleOrdersBatch } from './orders-etl.js';
export type { HandleOrdersBatchOptions, HandleOrdersBatchResult } from './orders-etl.js';
export {
  PIPELINE_STEPS,
  StepFailedError,
  dbtBuildArgs,
  dockerStep,
  drain,
  runCommand,
  runPipeline,
  sparkJobArgs,
} from './run.js';
export type {
  CommandRunner,
  DrainResult,
  PipelineRunResult,
  PipelineStep,
  PipelineStepName,
  PipelineSteps,
  RunPipelineOptions,
  StepOutcome,
  StepReport,
} from './run.js';
