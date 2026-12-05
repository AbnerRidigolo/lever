import type { OnlineFeatures } from '@lever/schemas';
import { InferenceSession, Tensor } from 'onnxruntime-node';
import { z } from 'zod';

/**
 * Manifest stored next to each ONNX artifact (`manifest.json`, plan D5): tensor names, the feature
 * order of the input row and the width of the output row.
 */
export const modelManifestSchema = z.object({
  inputName: z.string().min(1),
  outputName: z.string().min(1),
  featureNames: z.array(z.string().min(1)).min(1),
  dimensions: z.int().positive(),
});
export type ModelManifest = z.infer<typeof modelManifestSchema>;

/** A loaded ONNX model that takes `[N, featureNames.length]` and returns `[N, dimensions]`. */
export interface OnnxModel {
  readonly manifest: ModelManifest;
  /** Runs a batch of rows; the result is the rows' outputs, concatenated. */
  run(rows: readonly Float32Array[]): Promise<Float32Array>;
  release(): Promise<void>;
}

/** Creates an ONNX session from the artifact bytes and checks it against the manifest. */
export async function loadOnnxModel(
  bytes: Uint8Array,
  manifest: ModelManifest,
): Promise<OnnxModel> {
  const session = await InferenceSession.create(bytes);
  if (!session.inputNames.includes(manifest.inputName)) {
    await session.release();
    throw new Error(`ONNX model has no input named ${manifest.inputName}`);
  }
  if (!session.outputNames.includes(manifest.outputName)) {
    await session.release();
    throw new Error(`ONNX model has no output named ${manifest.outputName}`);
  }

  const width = manifest.featureNames.length;
  return {
    manifest,
    async run(rows) {
      const input = new Float32Array(rows.length * width);
      rows.forEach((row, index) => {
        if (row.length !== width) {
          throw new Error(`row ${index} has ${row.length} features, the model expects ${width}`);
        }
        input.set(row, index * width);
      });
      const feeds = { [manifest.inputName]: new Tensor('float32', input, [rows.length, width]) };
      const results = await session.run(feeds);
      const output = results[manifest.outputName];
      if (output?.type !== 'float32' || !(output.data instanceof Float32Array)) {
        throw new Error(`ONNX output ${manifest.outputName} is not a float32 tensor`);
      }
      if (output.data.length !== rows.length * manifest.dimensions) {
        throw new Error(
          `ONNX output has ${output.data.length} values, expected ${rows.length * manifest.dimensions}`,
        );
      }
      return output.data;
    },
    release: () => session.release(),
  };
}

/** The user-tower input row, in the manifest's order; a missing feature counts as 0. */
export function userFeatureRow(manifest: ModelManifest, features: OnlineFeatures): Float32Array {
  return Float32Array.from(manifest.featureNames, (name) => features[name] ?? 0);
}
