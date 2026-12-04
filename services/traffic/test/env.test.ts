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
});
