import { EnvValidationError } from '@lever/schemas';
import { describe, expect, it } from 'vitest';

import { loadPipelineEnv } from '../src/env.js';

const DATABASE_URL = 'postgres://lever:secret@localhost:5432/lever';

describe('loadPipelineEnv', () => {
  it('applies defaults', () => {
    expect(loadPipelineEnv({ DATABASE_URL })).toEqual({
      DATABASE_URL,
      LOG_LEVEL: 'info',
      LAKE_S3_ENDPOINT: 'http://127.0.0.1:8333',
      LAKE_S3_ACCESS_KEY: 'lever-local-access-key',
      LAKE_S3_SECRET_KEY: 'lever-local-secret-key',
      LAKE_S3_REGION: 'us-east-1',
      LAKE_BUCKET: 'lever-lake',
      PIPELINE_AUDIT_BATCH_SIZE: 5000,
      PIPELINE_S3_TIMEOUT_MS: 10_000,
      PIPELINE_AUDIT_LAG_MS: 60_000,
      PIPELINE_ORDERS_BATCH_SIZE: 500,
      PIPELINE_MAX_BATCHES: 100,
    });
  });

  it('002/D9: validates the audit extraction lag, which may be zero', () => {
    expect(
      loadPipelineEnv({ DATABASE_URL, PIPELINE_AUDIT_LAG_MS: '0' }).PIPELINE_AUDIT_LAG_MS,
    ).toBe(0);
    expect(() => loadPipelineEnv({ DATABASE_URL, PIPELINE_AUDIT_LAG_MS: '-1' })).toThrow(
      EnvValidationError,
    );
    expect(() => loadPipelineEnv({ DATABASE_URL, PIPELINE_AUDIT_LAG_MS: 'soon' })).toThrow(
      EnvValidationError,
    );
  });

  it('rejects an invalid value', () => {
    expect(() => loadPipelineEnv({ DATABASE_URL, PIPELINE_AUDIT_BATCH_SIZE: '0' })).toThrow(
      EnvValidationError,
    );
  });
});
