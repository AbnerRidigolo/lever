import { z } from 'zod';

import { StepFailedError } from './run.js';

/** Where and as whom the pipeline queries Trino (plan-features D4). */
export interface TrinoConfig {
  url: string;
  user: string;
  /** Injectable for tests; defaults to the global fetch. */
  fetch?: typeof fetch;
}

/** A query parameter, rendered as a SQL literal in `EXECUTE ... USING`. */
export type TrinoParam = string | number | boolean | Date;

const columnSchema = z.object({ name: z.string(), type: z.string() });

const pageSchema = z.object({
  id: z.string(),
  nextUri: z.string().optional(),
  columns: z.array(columnSchema).optional(),
  data: z.array(z.array(z.unknown())).optional(),
  error: z
    .object({
      message: z.string(),
      errorName: z.string().optional(),
      errorCode: z.number().optional(),
    })
    .optional(),
});

export type TrinoRow = Record<string, unknown>;

/** Exit code of a step that failed on a Trino query (no process exit code to forward). */
export const TRINO_FAILED_EXIT_CODE = 1;

/** Renders a parameter as a Trino literal; strings are quoted with '' escaping, never spliced raw. */
export function trinoLiteral(value: TrinoParam): string {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('non-finite Trino parameter');
    return String(value);
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (value instanceof Date) {
    const iso = value.toISOString().replace('T', ' ').replace('Z', '');
    return `TIMESTAMP '${iso} UTC'`;
  }
  return `'${value.replaceAll("'", "''")}'`;
}

/**
 * Runs one statement through the Trino HTTP API (`POST /v1/statement`, then the `nextUri` pages
 * until the last one) and returns the rows as objects keyed by column name. With parameters,
 * the statement is sent as a prepared statement (`X-Trino-Prepared-Statement`) and run with
 * `EXECUTE ... USING`, so values are never concatenated into the SQL text. A Trino error, an
 * HTTP error or an unexpected response becomes a `StepFailedError`.
 */
export async function queryTrino(
  config: TrinoConfig,
  sql: string,
  params: readonly TrinoParam[] = [],
): Promise<TrinoRow[]> {
  const doFetch = config.fetch ?? fetch;
  const headers: Record<string, string> = { 'X-Trino-User': config.user };
  let body = sql;
  if (params.length > 0) {
    headers['X-Trino-Prepared-Statement'] = `stmt=${encodeURIComponent(sql)}`;
    body = `EXECUTE stmt USING ${params.map(trinoLiteral).join(', ')}`;
  }

  const fail = (message: string): never => {
    throw new StepFailedError(`trino: ${message}`, TRINO_FAILED_EXIT_CODE);
  };

  let response = await doFetch(new URL('/v1/statement', config.url), {
    method: 'POST',
    headers,
    body,
  });
  let columns: z.infer<typeof columnSchema>[] | undefined;
  const rows: TrinoRow[] = [];
  for (;;) {
    if (!response.ok) fail(`HTTP ${response.status}`);
    const parsed = pageSchema.safeParse(await response.json());
    if (!parsed.success) return fail('unexpected response');
    const page = parsed.data;
    if (page.error !== undefined) fail(`${page.error.errorName ?? 'error'}: ${page.error.message}`);
    columns ??= page.columns;
    const names = (columns ?? []).map((column) => column.name);
    for (const values of page.data ?? []) {
      if (values.length !== names.length) fail('row without columns');
      rows.push(Object.fromEntries(names.map((name, i) => [name, values[i]])));
    }
    if (page.nextUri === undefined) return rows;
    response = await doFetch(page.nextUri, { headers: { 'X-Trino-User': config.user } });
  }
}
