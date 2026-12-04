import { describe, expect, it } from 'vitest';

import { AUDIT_RESOURCE_TYPES } from './audit.js';
import { ERROR_CODES, ERROR_HTTP_STATUS } from './errors.js';
import { eventPropertiesSchema } from './events.js';
import { productDisplaySchema, productSchema } from './products.js';
import {
  canTransitionModelStatus,
  EMBEDDING_DIMENSIONS,
  MODEL_STATUS_TRANSITIONS,
  MODEL_STATUSES,
  modelVersionSchema,
  onlineFeaturesSchema,
  PURCHASE_EXCLUSION_DAYS,
  RECO_CANDIDATES_K,
  RECO_EVENT_NAMES,
  RECO_LIMIT_DEFAULT,
  RECO_LIMIT_MAX,
  recoEventPropertiesSchema,
  recommendationRequestSchema,
  recommendationResponseSchema,
  variantModelSchema,
} from './recommendation.js';

const validModelVersion = {
  kind: 'two_tower',
  version: 'v1',
  artifactUri: 's3://lever-models/two_tower/v1/model.onnx',
  artifactSha256: 'a'.repeat(64),
  featureSchemaVersion: 'fs-1',
  offlineMetrics: { recallAt200: 0.42, ndcgAt8: 0.31 },
  dataThrough: '2026-12-01T00:00:00Z',
  status: 'candidate',
};

describe('recommendationRequestSchema', () => {
  it('003/AC-5.1: recommendation request accepts userId, slot, limit and optional modelVersion', () => {
    expect(recommendationRequestSchema.parse({ userId: 'user-1', slot: 'home', limit: 5 })).toEqual(
      { userId: 'user-1', slot: 'home', limit: 5 },
    );
    const full = recommendationRequestSchema.parse({
      userId: 'user-1',
      slot: 'product_page',
      limit: 20,
      modelVersion: 'v2',
      contextProductId: 'prd-0001',
    });
    expect(full.modelVersion).toBe('v2');
    expect(full.contextProductId).toBe('prd-0001');
    expect(recommendationRequestSchema.safeParse({ userId: 'u', slot: 'cart' }).success).toBe(
      false,
    );
    expect(recommendationRequestSchema.safeParse({ slot: 'home' }).success).toBe(false);
  });

  it('003/AC-5.1: limit outside 1..20 is rejected and defaults to 8', () => {
    expect(recommendationRequestSchema.parse({ userId: 'u', slot: 'home' }).limit).toBe(8);
    expect(RECO_LIMIT_DEFAULT).toBe(8);
    expect(RECO_LIMIT_MAX).toBe(20);
    for (const limit of [0, 21, 1.5, -1]) {
      expect(
        recommendationRequestSchema.safeParse({ userId: 'u', slot: 'home', limit }).success,
      ).toBe(false);
    }
    expect(
      recommendationRequestSchema.safeParse({ userId: 'u', slot: 'home', limit: 1 }).success,
    ).toBe(true);
  });
});

describe('recommendationResponseSchema', () => {
  const base = {
    recommendationId: '6f1c2f0e-6f0a-4b8e-9d55-7f3c9a1b2c3d',
    modelVersion: 'v1',
    items: [{ productId: 'prd-0001', score: 0.9, position: 1 }],
  };

  it('003/AC-5.3: response fallback accepts null, cold_start and error only', () => {
    for (const fallback of [null, 'cold_start', 'error']) {
      expect(recommendationResponseSchema.safeParse({ ...base, fallback }).success).toBe(true);
    }
    for (const fallback of ['timeout', undefined, '']) {
      expect(recommendationResponseSchema.safeParse({ ...base, fallback }).success).toBe(false);
    }
  });

  it('rejects items with a malformed product id or position', () => {
    expect(
      recommendationResponseSchema.safeParse({
        ...base,
        fallback: null,
        items: [{ productId: 'p1', score: 1, position: 1 }],
      }).success,
    ).toBe(false);
    expect(
      recommendationResponseSchema.safeParse({
        ...base,
        fallback: null,
        items: [{ productId: 'prd-0001', score: 1, position: 0 }],
      }).success,
    ).toBe(false);
  });
});

describe('recoEventPropertiesSchema', () => {
  it('003/AC-6.3: reco_impression and reco_click properties pass eventPropertiesSchema', () => {
    expect(RECO_EVENT_NAMES).toEqual(['reco_impression', 'reco_click']);
    const properties = recoEventPropertiesSchema.parse({
      recommendationId: '6f1c2f0e-6f0a-4b8e-9d55-7f3c9a1b2c3d',
      productId: 'prd-0042',
      position: 3,
      slot: 'home',
      modelVersion: 'v2',
    });
    expect(eventPropertiesSchema.safeParse(properties).success).toBe(true);
    expect(recoEventPropertiesSchema.safeParse({ ...properties, position: 0 }).success).toBe(false);
  });
});

describe('modelVersionSchema', () => {
  it('003/AC-3.1: model version requires kind, sha256, artifact uri, feature schema version, metrics and data_through', () => {
    expect(modelVersionSchema.safeParse(validModelVersion).success).toBe(true);
    for (const field of [
      'kind',
      'version',
      'artifactUri',
      'artifactSha256',
      'featureSchemaVersion',
      'offlineMetrics',
      'dataThrough',
      'status',
    ]) {
      const copy = Object.fromEntries(
        Object.entries(validModelVersion).filter(([key]) => key !== field),
      );
      expect(modelVersionSchema.safeParse(copy).success, field).toBe(false);
    }
    expect(
      modelVersionSchema.safeParse({ ...validModelVersion, artifactSha256: 'xyz' }).success,
    ).toBe(false);
    expect(modelVersionSchema.safeParse({ ...validModelVersion, kind: 'mf' }).success).toBe(false);
    expect(
      modelVersionSchema.safeParse({
        ...validModelVersion,
        offlineMetrics: { recall: Number.POSITIVE_INFINITY },
      }).success,
    ).toBe(false);
  });
});

describe('canTransitionModelStatus', () => {
  it('003/AC-3.2: status transitions follow section 8.4 and reject the others', () => {
    const allowed = new Set([
      'candidate>in_experiment',
      'in_experiment>production',
      'in_experiment>candidate',
      'candidate>archived',
      'production>archived',
    ]);
    for (const from of MODEL_STATUSES) {
      for (const to of MODEL_STATUSES) {
        expect(canTransitionModelStatus(from, to), `${from}>${to}`).toBe(
          allowed.has(`${from}>${to}`),
        );
      }
    }
    expect(MODEL_STATUS_TRANSITIONS.archived).toEqual([]);
  });
});

describe('variantModelSchema', () => {
  it('003/AC-6.1 (contract): associates an experiment variant with both model versions', () => {
    expect(
      variantModelSchema.safeParse({
        experimentKey: 'reco-model',
        variantKey: 'v1',
        twoTowerVersion: 'v1',
        rankerVersion: 'v1',
      }).success,
    ).toBe(true);
    expect(
      variantModelSchema.safeParse({ experimentKey: 'reco-model', variantKey: 'v1' }).success,
    ).toBe(false);
  });
});

describe('onlineFeaturesSchema', () => {
  it('003/AC-1.4 (contract): online features are a flat map of finite numbers', () => {
    expect(onlineFeaturesSchema.safeParse({ a: 1, b: 0.5 }).success).toBe(true);
    expect(onlineFeaturesSchema.safeParse({ a: 'x' }).success).toBe(false);
    expect(onlineFeaturesSchema.safeParse({ a: Number.NaN }).success).toBe(false);
  });
});

describe('audit and errors', () => {
  it('003/AC-3.4: model_version is an audited resource type', () => {
    expect(AUDIT_RESOURCE_TYPES).toContain('model_version');
  });

  it('003/AC-5.7: model_version_not_found is a known error code', () => {
    expect(ERROR_CODES).toContain('model_version_not_found');
    expect(ERROR_HTTP_STATUS.model_version_not_found).toBe(404);
  });
});

describe('constants', () => {
  it('003/AC-4.1: embedding dimension constant is 64 and K is 200', () => {
    expect(EMBEDDING_DIMENSIONS).toBe(64);
    expect(RECO_CANDIDATES_K).toBe(200);
    expect(PURCHASE_EXCLUSION_DAYS).toBe(30);
  });
});

describe('productSchema', () => {
  it('003/AC-1.1 (contract): products use prd-NNNN ids and the four store categories', () => {
    const product = {
      productId: 'prd-0001',
      name: 'Cesto Cerrado',
      description: 'Cesto da linha Cerrado.',
      category: 'casa',
      priceCents: 12790,
      active: true,
      display: { hue: 165, shape: 'square' },
    };
    expect(productSchema.safeParse(product).success).toBe(true);
    expect(productSchema.safeParse({ ...product, productId: 'prd-1' }).success).toBe(false);
    expect(productSchema.safeParse({ ...product, category: 'moda' }).success).toBe(false);
    expect(productDisplaySchema.safeParse({ hue: 360, shape: 'square' }).success).toBe(false);
  });
});
