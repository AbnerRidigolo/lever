import { createHttpMetrics, type HttpMetrics } from '@lever/service-kit';
import { Counter, Histogram, Registry } from 'prom-client';

/** `type` label of `agents_llm_tokens_total`. */
export const TOKEN_TYPES = ['input', 'output', 'cache_read', 'cache_write'] as const;
export type TokenType = (typeof TOKEN_TYPES)[number];

/** Series of spec 004, section 11. */
export interface Metrics extends HttpMetrics {
  runs: Counter<'kind' | 'status'>;
  runDuration: Histogram<'kind'>;
  llmTokens: Counter<'kind' | 'type'>;
  llmCostUsd: Counter<'project'>;
  groundingFailures: Counter<'kind'>;
  ruleOverrides: Counter<'rule'>;
  toolCalls: Counter<'tool'>;
  actionRequests: Counter<'reason' | 'status'>;
  llmErrors: Counter<'reason'>;
}

const PREFIX = 'agents_';

/** Agents metrics in a registry of their own (one per app). */
export function createMetrics(): Metrics {
  const registry = new Registry();
  const registers = [registry];

  return {
    ...createHttpMetrics(registry, PREFIX),
    runs: new Counter({
      name: `${PREFIX}runs_total`,
      help: 'Finished agent runs by kind and final status',
      labelNames: ['kind', 'status'] as const,
      registers,
    }),
    runDuration: new Histogram({
      name: `${PREFIX}run_duration_seconds`,
      help: 'Duration of an agent run, from admission to its final status',
      labelNames: ['kind'] as const,
      // Targets: guardian 10 s, chat 20 s and report 60 s (NFR-001 to NFR-003).
      buckets: [0.5, 1, 2, 3, 5, 10, 15, 20, 30, 45, 60, 90, 120, 240],
      registers,
    }),
    llmTokens: new Counter({
      name: `${PREFIX}llm_tokens_total`,
      help: 'LLM tokens by run kind and type (input, output, cache_read, cache_write)',
      labelNames: ['kind', 'type'] as const,
      registers,
    }),
    llmCostUsd: new Counter({
      name: `${PREFIX}llm_cost_usd_total`,
      help: 'Estimated LLM cost in US dollars by project id',
      labelNames: ['project'] as const,
      registers,
    }),
    groundingFailures: new Counter({
      name: `${PREFIX}grounding_failures_total`,
      help: 'Texts rejected by the grounding verifier, by run kind',
      labelNames: ['kind'] as const,
      registers,
    }),
    ruleOverrides: new Counter({
      name: `${PREFIX}rule_overrides_total`,
      help: 'LLM recommendations replaced by a decision rule',
      labelNames: ['rule'] as const,
      registers,
    }),
    toolCalls: new Counter({
      name: `${PREFIX}tool_calls_total`,
      help: 'Tool calls by tool',
      labelNames: ['tool'] as const,
      registers,
    }),
    actionRequests: new Counter({
      name: `${PREFIX}action_requests_total`,
      help: 'Action requests by reason and status',
      labelNames: ['reason', 'status'] as const,
      registers,
    }),
    llmErrors: new Counter({
      name: `${PREFIX}llm_errors_total`,
      help: 'Failed LLM calls by reason',
      labelNames: ['reason'] as const,
      registers,
    }),
  };
}
