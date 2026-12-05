import { createHash } from 'node:crypto';

import {
  CreateBucketCommand,
  GetObjectCommand,
  HeadBucketCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';

/** Reads immutable artifacts of the model registry (FR-004). */
export interface ArtifactStore {
  read(uri: string): Promise<Uint8Array>;
}

export interface S3Location {
  bucket: string;
  key: string;
}

const S3_URI = /^s3:\/\/([^/]+)\/(.+)$/;

/** `s3://bucket/key/of/model.onnx` → bucket and key. */
export function parseS3Uri(uri: string): S3Location {
  const match = S3_URI.exec(uri);
  if (match?.[1] === undefined || match[2] === undefined) {
    throw new Error(`not an s3:// artifact URI: ${uri}`);
  }
  return { bucket: match[1], key: match[2] };
}

/** The manifest lives next to the artifact, as `manifest.json` (plan D5). */
export function manifestUriOf(artifactUri: string): string {
  const { bucket, key } = parseS3Uri(artifactUri);
  const slash = key.lastIndexOf('/');
  return `s3://${bucket}/${slash === -1 ? '' : key.slice(0, slash + 1)}manifest.json`;
}

/** The artifact's hash does not match the registry (AC-3.3). */
export class ArtifactIntegrityError extends Error {
  constructor(uri: string, expected: string, actual: string) {
    super(`sha256 of ${uri} is ${actual}, the registry expects ${expected}`);
    this.name = 'ArtifactIntegrityError';
  }
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Throws `ArtifactIntegrityError` unless `bytes` hash to `expected` (AC-3.3). */
export function verifySha256(uri: string, bytes: Uint8Array, expected: string): void {
  const actual = sha256Hex(bytes);
  if (actual !== expected.toLowerCase()) throw new ArtifactIntegrityError(uri, expected, actual);
}

export interface S3ClientOptions {
  endpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/** Path-style client, as SeaweedFS needs (no bucket subdomains). */
export function createS3Client(options: S3ClientOptions): S3Client {
  return new S3Client({
    endpoint: options.endpoint,
    region: options.region,
    forcePathStyle: true,
    credentials: { accessKeyId: options.accessKeyId, secretAccessKey: options.secretAccessKey },
  });
}

export function createS3ArtifactStore(client: S3Client): ArtifactStore {
  return {
    async read(uri) {
      const { bucket, key } = parseS3Uri(uri);
      const response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      if (response.Body === undefined) throw new Error(`empty body for ${uri}`);
      return response.Body.transformToByteArray();
    },
  };
}

/** Creates the models bucket when it does not exist; idempotent (plan D9). */
export async function ensureBucket(client: S3Client, bucket: string): Promise<void> {
  try {
    await client.send(new HeadBucketCommand({ Bucket: bucket }));
    return;
  } catch (error) {
    if (!(error instanceof S3ServiceException) || error.$metadata.httpStatusCode !== 404) {
      throw error;
    }
  }
  try {
    await client.send(new CreateBucketCommand({ Bucket: bucket }));
  } catch (error) {
    // Another instance may have created it in between.
    if (error instanceof S3ServiceException && error.name === 'BucketAlreadyOwnedByYou') return;
    throw error;
  }
}
