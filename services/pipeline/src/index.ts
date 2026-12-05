export {
  AUDIT_PREFIX,
  DEFAULT_LAG_MS,
  extractAuditLog,
  parseWatermarkKey,
  watermarkKey,
} from './audit-extract.js';
export type { ExtractAuditLogOptions, ExtractAuditLogResult, Watermark } from './audit-extract.js';
export { loadPipelineEnv, pipelineEnvSchema, type PipelineEnv } from './env.js';
export {
  FEATURES_SYNC_FAILED_EXIT_CODE,
  UNSET_FEATURE_SCHEMA_VERSION,
  goldFeatureRowSchema,
  latestGoldFeaturesSql,
  readGoldFeatures,
  syncOnlineFeatures,
  upsertOnlineFeatures,
} from './features-sync.js';
export type { FeatureKind, GoldFeatureRow, SyncFeaturesOptions } from './features-sync.js';
export { TRINO_FAILED_EXIT_CODE, queryTrino, trinoLiteral } from './trino.js';
export type { TrinoConfig, TrinoParam, TrinoRow } from './trino.js';
export { compareFeatureSamples } from './features-parity.js';
export type { FeatureMismatch, FeatureSample, ParityResult } from './features-parity.js';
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
