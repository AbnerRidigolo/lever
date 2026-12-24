import { EnvValidationError } from '@lever/schemas';
import { describe, expect, it } from 'vitest';

import { loadAgentsEnv } from '../src/env.js';

const required = {
  AGENTS_DATABASE_URL: 'postgres://lever_agents_app:fictitious@localhost:5432/lever',
  AGENTS_SERVICE_TOKEN: 'fictitious-agents-service-token-0123',
};

describe('loadAgentsEnv', () => {
  it('004/FR-012: applies the defaults of the spec (models, budget, expiry, port 4400)', () => {
    expect(loadAgentsEnv(required)).toEqual({
      ...required,
      AGENTS_HOST: '0.0.0.0',
      AGENTS_PORT: 4400,
      LOG_LEVEL: 'info',
      AGENTS_LLM_MODE: 'fake',
      AGENTS_MODEL_REPORT: 'claude-sonnet-5-5',
      AGENTS_MODEL_FAST: 'claude-haiku-5-5',
      AGENTS_LLM_TIMEOUT_MS: 30_000,
      AGENTS_DAILY_BUDGET_USD: 2,
      AGENTS_ACTION_EXPIRY_HOURS: 72,
      AGENTS_TRACE_PROMPT_CONTENT: false,
      AGENTS_SHUTDOWN_GRACE_MS: 10_000,
      OTEL_SERVICE_NAME: 'lever-agents',
    });
  });

  it('004/FR-012: AGENTS_LLM_MODE accepts fake, recorded and live only', () => {
    for (const mode of ['fake', 'recorded', 'live']) {
      const env = loadAgentsEnv({
        ...required,
        AGENTS_LLM_MODE: mode,
        ANTHROPIC_API_KEY: 'sk-ant-fictitious-example',
      });
      expect(env.AGENTS_LLM_MODE).toBe(mode);
    }
    expect(() => loadAgentsEnv({ ...required, AGENTS_LLM_MODE: 'openai' })).toThrow(
      EnvValidationError,
    );
  });

  it('004/FR-012: live mode requires ANTHROPIC_API_KEY and the other modes do not', () => {
    for (const key of [undefined, '']) {
      expect(() =>
        loadAgentsEnv({ ...required, AGENTS_LLM_MODE: 'live', ANTHROPIC_API_KEY: key }),
      ).toThrow(/ANTHROPIC_API_KEY/);
      for (const mode of ['fake', 'recorded']) {
        expect(() =>
          loadAgentsEnv({ ...required, AGENTS_LLM_MODE: mode, ANTHROPIC_API_KEY: key }),
        ).not.toThrow();
      }
    }
  });

  it('004/FR-001: the service token must have at least 32 characters', () => {
    expect(() => loadAgentsEnv({ ...required, AGENTS_SERVICE_TOKEN: 'x'.repeat(31) })).toThrow(
      /AGENTS_SERVICE_TOKEN/,
    );
    expect(() =>
      loadAgentsEnv({ ...required, AGENTS_SERVICE_TOKEN: 'x'.repeat(32) }),
    ).not.toThrow();
  });

  it('004/NFR-007: startup fails when LangSmith tracing is enabled', () => {
    for (const name of [
      'LANGSMITH_TRACING',
      'LANGSMITH_TRACING_V2',
      'LANGCHAIN_TRACING',
      'LANGCHAIN_TRACING_V2',
    ]) {
      expect(() => loadAgentsEnv({ ...required, [name]: 'true' })).toThrow(/LangSmith/);
      expect(() => loadAgentsEnv({ ...required, [name]: 'false' })).not.toThrow();
    }
  });
});
