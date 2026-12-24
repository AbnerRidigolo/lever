import type { Database } from '@lever/db';

import type { ToolContext } from './context.js';
import type { ReadLedger } from './ledger.js';

export interface ToolDeps {
  db: Database;
  scope: ToolContext;
  ledger: ReadLedger;
}

/** One read-only tool: reads within the scope and registers what it read. */
export interface ToolDefinition<T> {
  description: string;
  read: (deps: ToolDeps) => Promise<T>;
}

/** Dates leave the tools as ISO 8601 text. */
export const iso = (date: Date | null): string | null => date?.toISOString() ?? null;

/** A stored double as JSON can carry it: NaN and Infinity become null. */
export const finite = (value: number | null): number | null =>
  value !== null && Number.isFinite(value) ? value : null;
