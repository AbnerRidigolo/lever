import { describe, expect, it } from 'vitest';

import { loadTrafficEnv } from '../src/env.js';

describe('loadTrafficEnv', () => {
  it('env rejects a non-Lever api key', () => {
    expect(() => loadTrafficEnv({ LEVER_API_KEY: 'sk_live_123' })).toThrow(/LEVER_API_KEY/);
  });

  it('accepts a development key and applies the local defaults', () => {
    const env = loadTrafficEnv({ LEVER_API_KEY: 'lvr_dev_abc123' });
    expect(env.LEVER_DECISION_URL).toBe('http://localhost:4000');
    expect(env.LEVER_COLLECTOR_URL).toBe('http://localhost:4100');
    expect(env.LEVER_STORE_URL).toBeUndefined();
  });

  it('003/AC-7.1: reads the recommendation url with its default and an optional DATABASE_URL', () => {
    const env = loadTrafficEnv({ LEVER_API_KEY: 'lvr_dev_abc123' });
    expect(env.LEVER_RECOMMENDATION_URL).toBe('http://localhost:4300');
    expect(env.DATABASE_URL).toBeUndefined();
    const set = loadTrafficEnv({
      LEVER_API_KEY: 'lvr_dev_abc123',
      DATABASE_URL: 'postgres://u:p@localhost:5432/lever',
    });
    expect(set.DATABASE_URL).toBe('postgres://u:p@localhost:5432/lever');
    expect(() =>
      loadTrafficEnv({ LEVER_API_KEY: 'lvr_dev_abc123', DATABASE_URL: 'mysql://x' }),
    ).toThrow(/DATABASE_URL/);
  });
});
