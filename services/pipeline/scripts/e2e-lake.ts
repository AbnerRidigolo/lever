/**
 * Fixtures for `infra/lakehouse/pipeline-e2e.sh` (T7). Everything it writes carries the run id,
 * so the e2e can assert on its own rows in a stack that also holds other synthetic data.
 *
 *   node services/pipeline/scripts/e2e-lake.ts seed <runId>
 *     Inserts one pending order into `store_orders` (with a fictitious customer name and street)
 *     and writes two collector files under `bronze/events_raw/e2e-<runId>/`: file B repeats one
 *     event of file A (deduplication) and holds one invalid event (quarantine).
 *   node services/pipeline/scripts/e2e-lake.ts scan <needle>...
 *     Reads every object of the bucket (gunzipping .gz files) and exits 1 if any holds a needle
 *     (002/AC-3.4).
 *
 * Needs DATABASE_URL for `seed`; the LAKE_* variables default to the local stack.
 */
import { randomUUID } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';

import {
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { createDb, storeOrders } from '@lever/db';

const DEVELOPMENT_ENV = '00000000-0000-4000-8000-000000000020';
const API_KEY_ID = '00000000-0000-4000-8000-0000000000e2';
const SDK = { name: '@lever/sdk', version: '0.0.0-e2e' };

const bucket = process.env.LAKE_BUCKET ?? 'lever-lake';
const s3 = new S3Client({
  endpoint: process.env.LAKE_S3_ENDPOINT ?? 'http://127.0.0.1:8333',
  region: process.env.LAKE_S3_REGION ?? 'us-east-1',
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.LAKE_S3_ACCESS_KEY ?? 'lever-local-access-key',
    secretAccessKey: process.env.LAKE_S3_SECRET_KEY ?? 'lever-local-secret-key',
  },
});

/** Names the e2e greps for; fictitious. */
const customerName = (runId: string) => `E2E Cliente ${runId}`;
const customerStreet = (runId: string) => `Rua Ficticia ${runId}`;

type Line = Record<string, unknown>;

function line(event: Line, receivedAt: Date): string {
  return JSON.stringify({
    event,
    receivedAt: receivedAt.toISOString(),
    environmentId: DEVELOPMENT_ENV,
    apiKeyId: API_KEY_ID,
  });
}

async function put(key: string, lines: string[]): Promise<void> {
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: gzipSync(lines.map((l) => `${l}\n`).join('')),
      ContentType: 'application/x-ndjson',
      ContentEncoding: 'gzip',
    }),
  );
}

async function seed(runId: string): Promise<void> {
  const now = Date.now();
  const receivedAt = new Date(now - 60_000);
  const t0 = now - 30 * 60_000;
  const at = (offsetMs: number) => new Date(t0 + offsetMs).toISOString();
  const user = (n: number) => `e2e-${runId}-u${n}`;
  const exposure = (n: number, variantKey: string, offsetMs: number): Line => ({
    type: 'exposure',
    eventId: randomUUID(),
    experimentKey: 'checkout-layout',
    variantKey,
    userId: user(n),
    configVersion: 1,
    timestamp: at(offsetMs),
    sdk: SDK,
  });
  const track = (n: number, name: string, offsetMs: number, properties: Line = {}): Line => ({
    type: 'track',
    eventId: randomUUID(),
    name,
    userId: user(n),
    timestamp: at(offsetMs),
    properties,
    sdk: SDK,
  });

  const minute = 60_000;
  const u1Purchase = track(1, 'purchase', 4 * minute, { revenueCents: 1500 });
  const fileA = [
    // u1: one-page; 2 views, 1 add to cart, 1 purchase of 1500.
    exposure(1, 'one-page', 0),
    track(1, 'product_view', minute),
    track(1, 'product_view', 2 * minute),
    track(1, 'add_to_cart', 3 * minute),
    u1Purchase,
    // u2: multi-step; a purchase of 700 three days before the exposure (CUPED covariate), 1 view.
    track(2, 'purchase', -3 * 24 * 60 * minute, { revenueCents: 700 }),
    exposure(2, 'multi-step', 0),
    track(2, 'product_view', minute),
    // u3: saw both variants, so it is excluded (AC-6.6).
    exposure(3, 'one-page', 0),
    exposure(3, 'multi-step', minute),
  ];
  const invalidId = randomUUID();
  const invalid = {
    ...track(4, 'purchase', 5 * minute),
    eventId: invalidId,
    name: 'Not Snake Case',
  };
  const fileB = [u1Purchase, invalid];

  const prefix = `bronze/events_raw/e2e-${runId}/`;
  await put(
    `${prefix}a.ndjson.gz`,
    fileA.map((e) => line(e, receivedAt)),
  );
  await put(
    `${prefix}b.ndjson.gz`,
    fileB.map((e) => line(e, receivedAt)),
  );

  const databaseUrl = process.env.DATABASE_URL;
  if (databaseUrl === undefined) throw new Error('DATABASE_URL is required');
  const { db, close } = createDb(databaseUrl);
  try {
    await db.insert(storeOrders).values({
      orderId: `e2e-${runId}-o1`,
      userId: user(1),
      items: [{ productId: 'p-e2e', quantity: 1, unitPriceCents: 1500 }],
      totalCents: 1500,
      customerName: customerName(runId),
      address: { street: customerStreet(runId), city: 'Sao Paulo', state: 'SP' },
      placedAt: new Date(t0 + 4 * minute),
    });
  } finally {
    await close();
  }
  console.log(
    `E2E_SEEDED run=${runId} events=${fileA.length + fileB.length} invalid_event=${invalidId}`,
  );
}

async function scan(needles: string[]): Promise<void> {
  let objects = 0;
  const hits: string[] = [];
  let token: string | undefined;
  do {
    const page = await s3.send(
      new ListObjectsV2Command({ Bucket: bucket, ContinuationToken: token }),
    );
    for (const item of page.Contents ?? []) {
      if (item.Key === undefined) continue;
      const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: item.Key }));
      if (object.Body === undefined) continue;
      let bytes = Buffer.from(await object.Body.transformToByteArray());
      if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes);
      const text = bytes.toString('latin1');
      objects += 1;
      for (const needle of needles) if (text.includes(needle)) hits.push(`${item.Key}: ${needle}`);
    }
    token = page.NextContinuationToken;
  } while (token !== undefined);

  console.log(`E2E_SCANNED objects=${objects} hits=${hits.length}`);
  if (hits.length > 0) {
    for (const hit of hits) console.error(`personal data found in ${hit}`);
    process.exitCode = 1;
  }
}

const [command, ...args] = process.argv.slice(2);
if (command === 'seed' && args[0] !== undefined) await seed(args[0]);
else if (command === 'scan' && args.length > 0) await scan(args);
else {
  console.error('usage: e2e-lake.ts seed <runId> | scan <needle>...');
  process.exitCode = 2;
}
s3.destroy();
