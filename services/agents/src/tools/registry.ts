import { z } from 'zod';

import type { AgentTool } from '../llm/types.js';
import type { Metrics } from '../metrics.js';
import { withToolSpan } from '../tracing.js';
import { getAnalysisRun } from './get-analysis-run.js';
import { getExperimentPlan } from './get-experiment-plan.js';
import { getExperiment } from './get-experiment.js';
import { getLatestResults } from './get-latest-results.js';
import { getMetrics } from './get-metrics.js';
import { getModelVersions } from './get-model-versions.js';
import { getSrmCheck } from './get-srm-check.js';
import { serializeToolResult } from './serialize.js';
import type { ToolDefinition, ToolDeps } from './tool.js';

/** The whole list of section 8.2. All of them read stored values; none computes (AC-2.4). */
const TOOLS = {
  getExperiment,
  getExperimentPlan,
  getMetrics,
  getLatestResults,
  getSrmCheck,
  getAnalysisRun,
  getModelVersions,
} as const;

export type ToolName = keyof typeof TOOLS;
export type ToolData<N extends ToolName> =
  (typeof TOOLS)[N] extends ToolDefinition<infer T> ? T : never;

/** Tools take no arguments: the scope comes from the server (AC-5.3). */
export const toolInputSchema = z.strictObject({});

/** What the model sees of each tool, in a fixed order. */
export const AGENT_TOOLS: readonly AgentTool[] = Object.entries(TOOLS).map(
  ([name, { description }]) => ({ name, description, schema: toolInputSchema }),
);

export interface ToolResult<T = unknown> {
  /** For code, such as the decision rules. */
  data: T;
  /** For the prompt: delimited and escaped (AC-5.4). */
  content: string;
}

/** The model asked for a tool that does not exist or sent arguments. Safe to send back to it. */
export class ToolInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolInputError';
  }
}

const isToolName = (name: string): name is ToolName => Object.hasOwn(TOOLS, name);

/** Runs the tools of one run within its scope, registering in the ledger what they read. */
export class ToolRegistry {
  readonly tools = AGENT_TOOLS;
  private readonly deps: ToolDeps;
  private readonly metrics: Metrics;

  constructor(deps: ToolDeps & { metrics: Metrics }) {
    const { metrics, ...toolDeps } = deps;
    this.deps = toolDeps;
    this.metrics = metrics;
  }

  run<N extends ToolName>(name: N, args: unknown): Promise<ToolResult<ToolData<N>>>;
  run(name: string, args: unknown): Promise<ToolResult>;
  async run(name: string, args: unknown): Promise<ToolResult> {
    if (!isToolName(name)) throw new ToolInputError('Unknown tool');
    if (!toolInputSchema.safeParse(args).success) {
      throw new ToolInputError(`${name} takes no arguments`);
    }
    const tool: ToolDefinition<unknown> = TOOLS[name];
    this.metrics.toolCalls.inc({ tool: name });
    const data = await withToolSpan(name, () => tool.read(this.deps));
    return { data, content: serializeToolResult(name, data) };
  }
}
