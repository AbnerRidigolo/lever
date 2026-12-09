import { EnvValidationError } from '@lever/schemas';
import { describe, expect, it } from 'vitest';

import { loadPipelineEnv } from '../src/env.js';

const DATABASE_URL = 'postgres://lever:secret@localhost:5432/lever';

describe('loadPipelineEnv', () => {
  it('003/section 11 (plan-quality D1): PIPELINE_PUSHGATEWAY_URL is optional and must be a URL', () => {
    expect(loadPipelineEnv({ DATABASE_URL }).PIPELINE_PUSHGATEWAY_URL).toBeUndefined();
    expect(
      loadPipelineEnv({ DATABASE_URL, PIPELINE_PUSHGATEWAY_URL: 'http://127.0.0.1:9091' })
        .PIPELINE_PUSHGATEWAY_URL,
    ).toBe('http://127.0.0.1:9091');
    expect(() => loadPipelineEnv({ DATABASE_URL, PIPELINE_PUSHGATEWAY_URL: 'nope' })).toThrow(
      EnvValidationError,
    );
  });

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
      TRINO_URL: 'http://127.0.0.1:8080',
      TRINO_USER: 'lever-pipeline',
      FEATURES_SYNC_BATCH_SIZE: 1000,
    });
  });

  it('env defaults for TRINO_URL and the sync batch size, and their validation', () => {
    const env = loadPipelineEnv({
      DATABASE_URL,
      TRINO_URL: 'http://trino:8080',
      FEATURES_SYNC_BATCH_SIZE: '50',
    });
    expect(env.TRINO_URL).toBe('http://trino:8080');
    expect(env.FEATURES_SYNC_BATCH_SIZE).toBe(50);
    expect(() => loadPipelineEnv({ DATABASE_URL, FEATURES_SYNC_BATCH_SIZE: '0' })).toThrow(
      EnvValidationError,
    );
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
