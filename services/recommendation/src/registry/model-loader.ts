import type { ModelKind } from '@lever/schemas';

import { loadOnnxModel, modelManifestSchema, type OnnxModel } from '../onnx/session.js';
import { manifestUriOf, verifySha256, type ArtifactStore } from './artifact-store.js';

/** A model version as the registry lists it. */
export interface RegistryVersion {
  id: string;
  kind: ModelKind;
  version: string;
  artifactUri: string;
  artifactSha256: string;
}

export const MODEL_LOAD_ERROR_REASONS = ['download', 'integrity', 'manifest', 'session'] as const;
export type ModelLoadErrorReason = (typeof MODEL_LOAD_ERROR_REASONS)[number];

/** A version that could not be loaded, with the step that failed. */
export class ModelLoadError extends Error {
  readonly reason: ModelLoadErrorReason;
  readonly version: RegistryVersion;

  constructor(reason: ModelLoadErrorReason, version: RegistryVersion, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(`failed to load ${version.kind} ${version.version} (${reason}): ${detail}`, { cause });
    this.name = 'ModelLoadError';
    this.reason = reason;
    this.version = version;
  }
}

export type LoadVersionFn = (version: RegistryVersion) => Promise<OnnxModel>;

async function step<T>(
  reason: ModelLoadErrorReason,
  version: RegistryVersion,
  action: () => Promise<T> | T,
): Promise<T> {
  try {
    return await action();
  } catch (error) {
    throw new ModelLoadError(reason, version, error);
  }
}

/**
 * Downloads an artifact, checks its SHA-256 against the registry (AC-3.3), reads the manifest and
 * opens the ONNX session. Every failure is a `ModelLoadError` naming the step.
 */
export function createModelLoader(store: ArtifactStore): LoadVersionFn {
  return async (version) => {
    const bytes = await step('download', version, () => store.read(version.artifactUri));
    await step('integrity', version, () => {
      verifySha256(version.artifactUri, bytes, version.artifactSha256);
    });
    const manifest = await step('manifest', version, async () => {
      const raw = await store.read(manifestUriOf(version.artifactUri));
      return modelManifestSchema.parse(JSON.parse(Buffer.from(raw).toString('utf8')));
    });
    return step('session', version, () => loadOnnxModel(bytes, manifest));
  };
}
