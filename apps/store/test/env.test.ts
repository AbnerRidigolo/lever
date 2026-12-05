import { EnvValidationError, parseEnv } from '@lever/schemas';
import { describe, expect, it } from 'vitest';

import { storeEnvSchema } from '@/server/env';

const SECRET = 'fictitious-store-secret-0123';
const KEY = 'lvr_dev_fictitious-key-for-tests';

describe('store env', () => {
  it('uses the SDK by default and requires its API key', () => {
    const env = parseEnv(storeEnvSchema, { STORE_SESSION_SECRET: SECRET, LEVER_API_KEY: KEY });
    expect(env.LEVER_ADAPTER).toBe('sdk');
    expect(env.LEVER_DECISION_URL).toBe('http://localhost:4000');
    expect(env.LEVER_API_KEY).toBe(KEY);

    expect(() => parseEnv(storeEnvSchema, { STORE_SESSION_SECRET: SECRET })).toThrow(
      /LEVER_API_KEY: is required when LEVER_ADAPTER=sdk/,
    );
  });

  it('treats an empty API key as absent', () => {
    expect(() =>
      parseEnv(storeEnvSchema, { STORE_SESSION_SECRET: SECRET, LEVER_API_KEY: '' }),
    ).toThrow(EnvValidationError);
  });

  it('runs the stub without an API key', () => {
    const env = parseEnv(storeEnvSchema, { STORE_SESSION_SECRET: SECRET, LEVER_ADAPTER: 'stub' });
    expect(env.LEVER_ADAPTER).toBe('stub');
    expect(env.LEVER_API_KEY).toBeUndefined();
  });

  it('002/AC-10.3: the collector and database urls are optional, and empty means absent', () => {
    const base = { STORE_SESSION_SECRET: SECRET, LEVER_ADAPTER: 'stub' };
    const bare = parseEnv(storeEnvSchema, base);
    expect(bare.LEVER_COLLECTOR_URL).toBeUndefined();
    expect(bare.DATABASE_URL).toBeUndefined();
    const empty = parseEnv(storeEnvSchema, { ...base, LEVER_COLLECTOR_URL: '', DATABASE_URL: '' });
    expect(empty.LEVER_COLLECTOR_URL).toBeUndefined();
    const set = parseEnv(storeEnvSchema, { ...base, LEVER_COLLECTOR_URL: 'http://localhost:4100' });
    expect(set.LEVER_COLLECTOR_URL).toBe('http://localhost:4100');
    expect(() => parseEnv(storeEnvSchema, { ...base, LEVER_COLLECTOR_URL: 'nope' })).toThrow(
      EnvValidationError,
    );
  });

  it('requires a session secret of at least 16 characters', () => {
    expect(() =>
      parseEnv(storeEnvSchema, { STORE_SESSION_SECRET: 'short', LEVER_ADAPTER: 'stub' }),
    ).toThrow(EnvValidationError);
    expect(() => parseEnv(storeEnvSchema, { LEVER_ADAPTER: 'stub' })).toThrow(EnvValidationError);
  });

  it('rejects an unknown adapter', () => {
    expect(() =>
      parseEnv(storeEnvSchema, { STORE_SESSION_SECRET: SECRET, LEVER_ADAPTER: 'remote' }),
    ).toThrow(EnvValidationError);
  });

  it('003/AC-6.6: the recommendation url is optional and the timeout defaults to 150 ms', () => {
    const base = { STORE_SESSION_SECRET: SECRET, LEVER_ADAPTER: 'stub' };
    const bare = parseEnv(storeEnvSchema, base);
    expect(bare.LEVER_RECOMMENDATION_URL).toBeUndefined();
    expect(bare.RECOMMENDATION_TIMEOUT_MS).toBe(150);
    expect(bare.STORE_PROJECT_SLUG).toBe('demo-store');
    const set = parseEnv(storeEnvSchema, {
      ...base,
      LEVER_RECOMMENDATION_URL: 'http://localhost:4300',
      RECOMMENDATION_TIMEOUT_MS: '400',
    });
    expect(set.LEVER_RECOMMENDATION_URL).toBe('http://localhost:4300');
    expect(set.RECOMMENDATION_TIMEOUT_MS).toBe(400);
    expect(() => parseEnv(storeEnvSchema, { ...base, RECOMMENDATION_TIMEOUT_MS: '0' })).toThrow(
      EnvValidationError,
    );
  });
});
