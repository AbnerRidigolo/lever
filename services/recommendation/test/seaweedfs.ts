import { PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';

import { createS3Client, ensureBucket } from '../src/registry/artifact-store.js';

/** Same image and fictitious credentials as `infra/docker-compose.yml` and `.env.example`. */
const SEAWEEDFS_IMAGE = 'chrislusf/seaweedfs:4.53';
const TEST_ACCESS_KEY = 'lever-local-access-key';
const TEST_SECRET_KEY = 'lever-local-secret-key';
export const TEST_BUCKET = 'lever-models';

export interface TestSeaweedfs {
  client: S3Client;
  bucket: string;
  put(key: string, body: Uint8Array | string): Promise<string>;
  close(): Promise<void>;
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** Retries `action` until it succeeds or `timeoutMs` passes (SeaweedFS needs a moment after start). */
async function retry<T>(action: () => Promise<T>, timeoutMs: number): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await action();
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await sleep(500);
    }
  }
}

/**
 * A real SeaweedFS with its S3 gateway and the models bucket, created by the service's own
 * `ensureBucket` (plan D9). Readiness is a log line plus retrying through the SDK.
 */
export async function startSeaweedfs(): Promise<TestSeaweedfs> {
  const container: StartedTestContainer = await new GenericContainer(SEAWEEDFS_IMAGE)
    .withCommand(['server', '-dir=/data', '-s3', '-s3.port=8333'])
    .withEnvironment({ AWS_ACCESS_KEY_ID: TEST_ACCESS_KEY, AWS_SECRET_ACCESS_KEY: TEST_SECRET_KEY })
    .withExposedPorts(8333)
    .withWaitStrategy(Wait.forLogMessage(/Start Seaweed S3 API Server/))
    .withStartupTimeout(120_000)
    .start();

  const client = createS3Client({
    endpoint: `http://${container.getHost()}:${container.getMappedPort(8333)}`,
    region: 'us-east-1',
    accessKeyId: TEST_ACCESS_KEY,
    secretAccessKey: TEST_SECRET_KEY,
  });
  await retry(() => ensureBucket(client, TEST_BUCKET), 90_000);

  return {
    client,
    bucket: TEST_BUCKET,
    async put(key, body) {
      await client.send(new PutObjectCommand({ Bucket: TEST_BUCKET, Key: key, Body: body }));
      return `s3://${TEST_BUCKET}/${key}`;
    },
    close: async () => {
      client.destroy();
      await container.stop();
    },
  };
}
