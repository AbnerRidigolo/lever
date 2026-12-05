import { EnvValidationError } from '@lever/schemas';
import { describe, expect, it } from 'vitest';

import { loadRecommendationEnv } from '../src/env.js';

const DATABASE_URL = 'postgres://lever:secret@localhost:5432/lever';

describe('loadRecommendationEnv', () => {
  it('003/plan-D3/D6/D8/D9: applies the defaults of the plan (port 4300, polling, ef_search, timeout, bucket)', () => {
    expect(loadRecommendationEnv({ DATABASE_URL })).toEqual({
      DATABASE_URL,
      RECOMMENDATION_HOST: '0.0.0.0',
      RECOMMENDATION_PORT: 4300,
      LOG_LEVEL: 'info',
      API_KEY_CACHE_TTL_MS: 30_000,
      LAKE_S3_ENDPOINT: 'http://localhost:8333',
      LAKE_S3_ACCESS_KEY: 'lever-local-access-key',
      LAKE_S3_SECRET_KEY: 'lever-local-secret-key',
      LAKE_S3_REGION: 'us-east-1',
      LEVER_MODELS_BUCKET: 'lever-models',
      RECO_MODEL_TIMEOUT_MS: 100,
      RECO_REGISTRY_POLL_MS: 5_000,
      RECO_POPULARITY_REFRESH_MS: 60_000,
      RECO_HNSW_EF_SEARCH: 100,
      RECO_MODEL_RELEASE_GRACE_MS: 30_000,
      OTEL_SERVICE_NAME: 'lever-recommendation',
    });
  });

  it('003/plan-D8: parses numbers and the optional OTLP endpoint', () => {
    expect(
      loadRecommendationEnv({
        DATABASE_URL,
        RECOMMENDATION_PORT: '4400',
        RECO_MODEL_TIMEOUT_MS: '80',
        OTEL_EXPORTER_OTLP_ENDPOINT: 'http://localhost:4318',
      }),
    ).toMatchObject({
      RECOMMENDATION_PORT: 4400,
      RECO_MODEL_TIMEOUT_MS: 80,
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://localhost:4318',
    });
  });

  it('003/plan-D6: rejects a missing database URL and invalid numbers', () => {
    expect(() => loadRecommendationEnv({})).toThrow(EnvValidationError);
    expect(() => loadRecommendationEnv({ DATABASE_URL, RECOMMENDATION_PORT: '0' })).toThrow(
      EnvValidationError,
    );
    expect(() => loadRecommendationEnv({ DATABASE_URL, RECO_HNSW_EF_SEARCH: 'x' })).toThrow(
      EnvValidationError,
    );
  });
});
