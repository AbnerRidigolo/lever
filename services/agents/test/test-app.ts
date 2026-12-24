import type { Database } from '@lever/db';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';

import { buildApp, type AppDeps } from '../src/app.js';
import type { GraphRunners } from '../src/graphs.js';
import { FakeLlmClient } from '../src/llm/fake.js';
import { SERVICE_TOKEN, silentLogger } from './helpers.js';

export const PROMPT_VERSION = 'test-v1';

const notScripted = () => Promise.reject(new Error('runner not scripted in this test'));

/** Fake graphs: each test gives only the runners it needs. */
export function fakeGraphs(runners: {
  report?: GraphRunners['report']['run'];
  guardian?: GraphRunners['guardian']['run'];
  chat?: GraphRunners['chat']['run'];
}): GraphRunners {
  return {
    report: { promptVersion: PROMPT_VERSION, run: runners.report ?? notScripted },
    guardian: { promptVersion: PROMPT_VERSION, run: runners.guardian ?? notScripted },
    chat: { promptVersion: PROMPT_VERSION, run: runners.chat ?? notScripted },
  };
}

export function createTestApp(
  db: Database,
  overrides: Partial<AppDeps> & { logger?: FastifyBaseLogger } = {},
): FastifyInstance {
  return buildApp({
    logger: silentLogger,
    db,
    llm: new FakeLlmClient(),
    models: { report: 'claude-sonnet-5-5', fast: 'claude-haiku-5-5' },
    dailyBudgetUsd: 100,
    tracePromptContent: false,
    serviceToken: SERVICE_TOKEN,
    shutdownGraceMs: 60_000,
    graphs: null,
    ...overrides,
  });
}

/** Work that goes on until its signal aborts, as a graph given `ctx.signal` does. */
export function untilAborted(signal: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    const stop = (): void => {
      reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
    };
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });
}

/** A promise settled by the test. */
export function deferred<T = void>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}
