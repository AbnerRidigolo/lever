import { gunzipSync } from 'node:zlib';

import {
  apiKeys,
  createDb,
  environments,
  generateApiKey,
  projects,
  runMigrations,
  seed,
} from '@lever/db';
import { bronzeEventRecordSchema, type BronzeEventRecord } from '@lever/schemas';
import { and, eq } from 'drizzle-orm';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';

import { POSTGRES_IMAGE } from './postgres-image.js';
import {
  TEST_ACCESS_KEY,
  TEST_REGION,
  TEST_SECRET_KEY,
  readObjects,
  startSeaweedfs,
  type TestSeaweedfs,
} from './seaweedfs.js';
import { freePort, ServiceProcess, serviceMain } from './service-process.js';

/**
 * The real path of AC-9.1: Postgres (migrated and seeded), the decision service, the collector
 * and SeaweedFS as the bronze. Services run as child processes from their built `dist`.
 */
export interface TestStack {
  databaseUrl: string;
  apiKey: string;
  decision: ServiceProcess;
  collector: ServiceProcess;
  storage: TestSeaweedfs;
  /** Stops the collector gracefully (flushing its buffer) and reads every bronze record. */
  drainBronze(): Promise<BronzeEventRecord[]>;
  close(): Promise<void>;
}

export async function startStack(): Promise<TestStack> {
  const [postgres, storage] = await Promise.all([
    new PostgreSqlContainer(POSTGRES_IMAGE).start(),
    startSeaweedfs(),
  ]);
  const container: StartedPostgreSqlContainer = postgres;
  const databaseUrl = container.getConnectionUri();

  const { db, close } = createDb(databaseUrl, { maxConnections: 1 });
  const generated = generateApiKey('development');
  try {
    await runMigrations(db);
    await seed(db);
    // checkout-layout is running only in development (plan-traffic, D7).
    const [environment] = await db
      .select({ id: environments.id })
      .from(environments)
      .innerJoin(projects, eq(projects.id, environments.projectId))
      .where(and(eq(projects.slug, 'demo-store'), eq(environments.key, 'development')));
    if (environment === undefined) throw new Error('seeded development environment not found');
    await db.insert(apiKeys).values({
      environmentId: environment.id,
      name: 'traffic test',
      keyPrefix: generated.prefix,
      keyHash: generated.hash,
    });
  } finally {
    await close();
  }

  const decisionPort = await freePort();
  const collectorPort = await freePort();
  const decision = new ServiceProcess(
    'decision',
    serviceMain('@lever/decision'),
    {
      DATABASE_URL: databaseUrl,
      DECISION_HOST: '127.0.0.1',
      DECISION_PORT: String(decisionPort),
      LOG_LEVEL: 'warn',
    },
    decisionPort,
  );
  const collector = new ServiceProcess(
    'collector',
    serviceMain('@lever/collector'),
    {
      DATABASE_URL: databaseUrl,
      COLLECTOR_HOST: '127.0.0.1',
      COLLECTOR_PORT: String(collectorPort),
      LOG_LEVEL: 'warn',
      LAKE_S3_ENDPOINT: storage.endpoint,
      LAKE_S3_ACCESS_KEY: TEST_ACCESS_KEY,
      LAKE_S3_SECRET_KEY: TEST_SECRET_KEY,
      LAKE_S3_REGION: TEST_REGION,
      LAKE_BUCKET: storage.bucket,
      COLLECTOR_FLUSH_INTERVAL_MS: '200',
    },
    collectorPort,
  );
  await Promise.all([decision.start(), collector.start()]);

  return {
    databaseUrl,
    apiKey: generated.key,
    decision,
    collector,
    storage,
    drainBronze: async () => {
      await collector.stop();
      const objects = await readObjects(storage.client, storage.bucket, 'bronze/events_raw/');
      return objects.flatMap((object) =>
        gunzipSync(object.body)
          .toString('utf8')
          .split('\n')
          .filter((line) => line.length > 0)
          .map((line) => bronzeEventRecordSchema.parse(JSON.parse(line))),
      );
    },
    close: async () => {
      await Promise.allSettled([decision.stop(), collector.stop()]);
      await Promise.allSettled([storage.close(), container.stop()]);
    },
  };
}
