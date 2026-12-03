import { gunzipSync } from 'node:zlib';

import { DeleteObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { createDb, auditLog, type DbConnection } from '@lever/db';
import pino, { type Logger } from 'pino';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { extractAuditLog, parseWatermarkKey, watermarkKey } from '../src/audit-extract.js';
import { readObjects, startSeaweedfs, type TestSeaweedfs } from './seaweedfs.js';

const PREFIX = 'bronze/config_changes_raw/';

let connection: DbConnection;
let lake: TestSeaweedfs;
let projectId: string;
let actorId: string;

beforeAll(async () => {
  connection = createDb(inject('databaseUrl'), { maxConnections: 2 });
  lake = await startSeaweedfs();
  const [existing] = await connection.db.select().from(auditLog).limit(1);
  if (existing === undefined) throw new Error('seed has no audit rows');
  projectId = existing.projectId;
  actorId = existing.actorId;
});

afterAll(async () => {
  await lake.close();
  await connection.close();
});

interface Line {
  id: string;
  created_at: string;
  updated_at: string;
  project_id: string;
  after: unknown;
}

function lines(body: Buffer): Line[] {
  return gunzipSync(body)
    .toString('utf8')
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => JSON.parse(l) as Line);
}

async function insertAudit(id: string, createdAt: Date): Promise<void> {
  await connection.db.insert(auditLog).values({
    id,
    projectId,
    actorId,
    action: 'update',
    resourceType: 'flag',
    resourceId: id,
    before: { n: 1 },
    after: { n: 2 },
    createdAt,
  });
}

async function extract(now: Date, batchSize = 1000, lagMs = 0, logger?: Logger) {
  return extractAuditLog({
    ...(logger === undefined ? {} : { logger }),
    lagMs,
    db: connection.db,
    s3: lake.client,
    bucket: lake.bucket,
    now: () => now,
    batchSize,
  });
}

describe('extractAuditLog', () => {
  it('002/AC-3.3: copies only rows newer than the last extraction', async () => {
    const count = (await connection.db.select({ id: auditLog.id }).from(auditLog)).length;
    const far = new Date('2099-01-01T00:00:00Z');

    const first = await extract(far);
    expect(first.rows).toBe(count);
    expect(first.key).toMatch(/^bronze\/config_changes_raw\/.+\.ndjson\.gz$/);

    const m = 3;
    for (let i = 0; i < m; i += 1) {
      await insertAudit(
        `00000000-0000-4000-8000-00000000010${String(i)}`,
        new Date(Date.now() + 1000 * (i + 1)),
      );
    }

    const second = await extract(far);
    expect(second.rows).toBe(m);

    const objects = await readObjects(lake.client, lake.bucket, PREFIX);
    expect(objects).toHaveLength(2);
    const all = objects.flatMap((o) => lines(o.body));
    expect(all).toHaveLength(count + m);
    expect(new Set(all.map((l) => l.id)).size).toBe(count + m);
    // Columns as stored, with microsecond-precision timestamps.
    expect(all[0]?.project_id).toBe(projectId);
    expect(all[0]?.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
  });

  it('a run with nothing new writes no file', async () => {
    const before = await readObjects(lake.client, lake.bucket, PREFIX);
    const result = await extract(new Date('2099-01-01T00:00:00Z'));
    expect(result).toEqual({ rows: 0, key: null });
    const after = await readObjects(lake.client, lake.bucket, PREFIX);
    expect(after.map((o) => o.key)).toEqual(before.map((o) => o.key));
  });

  it('ties on created_at are ordered by id and never skipped', async () => {
    const tie = new Date(Date.now() + 3_600_000);
    const ids = [
      '00000000-0000-4000-8000-0000000002cc',
      '00000000-0000-4000-8000-0000000002aa',
      '00000000-0000-4000-8000-0000000002bb',
    ];
    for (const id of ids) await insertAudit(id, tie);

    const far = new Date('2099-01-01T00:00:00Z');
    // A batch of 2 stops in the middle of the tie; the next run must pick up the third row.
    const a = await extract(far, 2);
    const b = await extract(far, 2);
    expect(a.rows).toBe(2);
    expect(b.rows).toBe(1);

    const objects = await readObjects(lake.client, lake.bucket, PREFIX);
    const tied = objects
      .sort((x, y) => x.key.localeCompare(y.key))
      .flatMap((o) => lines(o.body))
      .filter((l) => ids.includes(l.id))
      .map((l) => l.id);
    expect(tied).toEqual([...ids].sort());
    expect(await extract(far, 2)).toEqual({ rows: 0, key: null });
  });

  it('does not extract rows created after `now`', async () => {
    const future = new Date(Date.now() + 10 * 3_600_000);
    const id = '00000000-0000-4000-8000-000000000301';
    await insertAudit(id, future);
    expect(await extract(new Date())).toEqual({ rows: 0, key: null });
    const result = await extract(new Date(future.getTime() + 1));
    expect(result.rows).toBe(1);
  });
});

describe('watermark key', () => {
  it('round-trips and sorts like (created_at, id)', () => {
    const a = {
      createdAt: '2026-12-02T10:00:00.000009Z',
      id: '00000000-0000-4000-8000-00000000000a',
    };
    const b = {
      createdAt: '2026-12-02T10:00:00.000010Z',
      id: '00000000-0000-4000-8000-000000000001',
    };
    expect(parseWatermarkKey(watermarkKey(a))).toEqual(a);
    expect(watermarkKey(a) < watermarkKey(b)).toBe(true);
    expect(parseWatermarkKey('bronze/config_changes_raw/garbage')).toBeNull();
  });

  it('fails loudly on a foreign object name in the prefix', async () => {
    await lake.client.send(
      new PutObjectCommand({ Bucket: lake.bucket, Key: `${PREFIX}~bad.txt`, Body: 'x' }),
    );
    await expect(extract(new Date())).rejects.toThrow(/unexpected object name/);
    await lake.client.send(
      new DeleteObjectCommand({ Bucket: lake.bucket, Key: `${PREFIX}~bad.txt` }),
    );
  });
});

describe('safety lag', () => {
  const id = '00000000-0000-4000-8000-000000000401';

  it('a row newer than now - lagMs waits for a later run', async () => {
    const createdAt = new Date(Date.now() + 20 * 3_600_000);
    await insertAudit(id, createdAt);
    const lagMs = 30_000;

    // 10 s after the row: still inside the lag window.
    expect(await extract(new Date(createdAt.getTime() + 10_000), 1000, lagMs)).toEqual({
      rows: 0,
      key: null,
    });
    // Advanced past the lag window.
    const later = await extract(new Date(createdAt.getTime() + lagMs), 1000, lagMs);
    expect(later.rows).toBe(1);
  });

  it('rejects a negative or NaN lag instead of disabling the late-commit protection', async () => {
    await expect(extract(new Date(), 1000, -1)).rejects.toThrow(RangeError);
    await expect(extract(new Date(), 1000, Number.NaN)).rejects.toThrow(RangeError);
  });

  it('applies a 60 s default lag when lagMs is omitted', async () => {
    const createdAt = new Date(Date.now() + 30 * 3_600_000);
    await insertAudit('00000000-0000-4000-8000-000000000402', createdAt);
    const run = (offsetMs: number) =>
      extractAuditLog({
        db: connection.db,
        s3: lake.client,
        bucket: lake.bucket,
        now: () => new Date(createdAt.getTime() + offsetMs),
        batchSize: 1000,
      });
    expect(await run(59_000)).toEqual({ rows: 0, key: null });
    expect((await run(60_000)).rows).toBe(1);
  });

  it('logs rows and key without row contents', async () => {
    await insertAudit(
      '00000000-0000-4000-8000-000000000403',
      new Date(Date.now() + 40 * 3_600_000),
    );
    const chunks: string[] = [];
    const logger = pino(
      { level: 'info' },
      {
        write: (line: string) => {
          chunks.push(line);
        },
      },
    );
    const result = await extract(new Date('2099-01-01T00:00:00Z'), 1000, 0, logger);
    const entry = JSON.parse(chunks.join('')) as Record<string, unknown>;
    expect(entry).toMatchObject({ level: 30, rows: 1, key: result.key });
    expect(chunks.join('')).not.toContain('project_id');
  });
});
