import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

import { ListObjectsV2Command, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { auditLog, type Database } from '@lever/db';
import { and, asc, lte, sql } from 'drizzle-orm';

const gzipAsync = promisify(gzip);

export const AUDIT_PREFIX = 'bronze/config_changes_raw/';

export interface ExtractAuditLogOptions {
  db: Database;
  s3: S3Client;
  bucket: string;
  /** Rows created after this instant are left for a later run. */
  now: () => Date;
  /** Maximum rows in the file written by this run. */
  batchSize: number;
}

export interface ExtractAuditLogResult {
  rows: number;
  /** Key of the file written, or `null` when there was nothing new. */
  key: string | null;
}

export interface Watermark {
  createdAt: string;
  id: string;
}

const TIMESTAMP_PATTERN = '\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{6}Z';
const KEY_PATTERN = new RegExp(
  `^${AUDIT_PREFIX}(${TIMESTAMP_PATTERN})_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\\.ndjson\\.gz$`,
);

/**
 * File key format: `bronze/config_changes_raw/<createdAt>_<id>.ndjson.gz`, where `<createdAt>` is
 * the UTC timestamp of the LAST row in the file with exactly 6 fractional digits (Postgres
 * microsecond precision, e.g. `2026-12-02T10:00:00.123456Z`) and `<id>` is that row's lowercase
 * uuid. Fixed width and a fixed layout make plain string order equal to `(created_at, id)` order
 * (the uuid part compares like Postgres does: byte-wise on lowercase hex), so the greatest key
 * in the prefix is the watermark (D3). No state outside the bucket is needed.
 */
export function watermarkKey(mark: Watermark): string {
  return `${AUDIT_PREFIX}${mark.createdAt}_${mark.id}.ndjson.gz`;
}

export function parseWatermarkKey(key: string): Watermark | null {
  const match = KEY_PATTERN.exec(key);
  if (match?.[1] === undefined || match[2] === undefined) return null;
  return { createdAt: match[1], id: match[2] };
}

/** The greatest key in the prefix. Keys that do not follow the format are an error, not ignored. */
async function readWatermark(s3: S3Client, bucket: string): Promise<Watermark | null> {
  let greatest: string | null = null;
  let token: string | undefined;
  do {
    const page = await s3.send(
      new ListObjectsV2Command({ Bucket: bucket, Prefix: AUDIT_PREFIX, ContinuationToken: token }),
    );
    for (const item of page.Contents ?? []) {
      if (item.Key !== undefined && (greatest === null || item.Key > greatest)) greatest = item.Key;
    }
    token = page.NextContinuationToken;
  } while (token !== undefined);

  if (greatest === null) return null;
  const mark = parseWatermarkKey(greatest);
  if (mark === null) throw new Error(`unexpected object name in ${AUDIT_PREFIX}: ${greatest}`);
  return mark;
}

const isoMicros = (column: typeof auditLog.createdAt | typeof auditLog.updatedAt) =>
  sql<string>`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/**
 * Copies `audit_log` rows with `(created_at, id)` above the watermark into one gzip NDJSON file in
 * the bronze (FR-004, 002/AC-3.3). Rows come ordered by `(created_at, id)`, at most `batchSize`
 * per run, so a backlog drains over successive runs. The file is only ever created (AC-3.1); if
 * the put fails nothing is written and the next run selects the same rows again.
 *
 * Each line holds the row as stored (snake_case column names; timestamps as microsecond ISO
 * strings so no precision is lost; `before`/`after` as JSON).
 *
 * Caveat: a transaction that commits late with an older `created_at` than a row already extracted
 * would be skipped. `now` bounds the extraction so the caller can leave a safety lag.
 */
export async function extractAuditLog(
  options: ExtractAuditLogOptions,
): Promise<ExtractAuditLogResult> {
  const { db, s3, bucket, batchSize } = options;
  const mark = await readWatermark(s3, bucket);

  const createdAtText = isoMicros(auditLog.createdAt);
  const after =
    mark === null
      ? undefined
      : sql`(${auditLog.createdAt}, ${auditLog.id}) > (${mark.createdAt}::timestamptz, ${mark.id}::uuid)`;

  const rows = await db
    .select({
      id: auditLog.id,
      project_id: auditLog.projectId,
      actor_id: auditLog.actorId,
      action: auditLog.action,
      resource_type: auditLog.resourceType,
      resource_id: auditLog.resourceId,
      before: auditLog.before,
      after: auditLog.after,
      created_at: createdAtText,
      updated_at: isoMicros(auditLog.updatedAt),
    })
    .from(auditLog)
    .where(and(lte(auditLog.createdAt, options.now()), after))
    .orderBy(asc(auditLog.createdAt), asc(auditLog.id))
    .limit(batchSize);

  const last = rows.at(-1);
  if (last === undefined) return { rows: 0, key: null };

  const key = watermarkKey({ createdAt: last.created_at, id: last.id });
  const body = await gzipAsync(rows.map((row) => `${JSON.stringify(row)}\n`).join(''));
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: 'application/x-ndjson',
      ContentEncoding: 'gzip',
    }),
  );
  return { rows: rows.length, key };
}
