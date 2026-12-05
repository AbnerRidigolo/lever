// Deterministic ONNX test models (plan D5): a linear user tower and a linear ranker, encoded by
// hand in the ONNX protobuf format so the tests need nothing from `ml/`. Each model is one MatMul
// of the input by a fixed weight matrix; the expected output is computed here in TypeScript.
import { createHash } from 'node:crypto';

import { EMBEDDING_DIMENSIONS } from '@lever/schemas';

import type { ModelManifest } from '../../src/onnx/session.js';

// --- protobuf wire format ---------------------------------------------------------------------

function varint(value: number): number[] {
  const bytes: number[] = [];
  let rest = value;
  while (rest > 0x7f) {
    bytes.push((rest & 0x7f) | 0x80);
    rest = Math.floor(rest / 128);
  }
  bytes.push(rest);
  return bytes;
}

const tag = (field: number, wireType: 0 | 2): number[] => varint((field << 3) | wireType);
const intField = (field: number, value: number): number[] => [...tag(field, 0), ...varint(value)];
const bytesField = (field: number, bytes: Uint8Array | number[]): number[] => [
  ...tag(field, 2),
  ...varint(bytes.length),
  ...bytes,
];
const stringField = (field: number, value: string): number[] =>
  bytesField(field, [...Buffer.from(value, 'utf8')]);

// --- ONNX messages (field numbers from onnx.proto) ----------------------------------------------

const FLOAT = 1;

/** ValueInfoProto of a float tensor; a string dimension is symbolic (the batch size). */
function valueInfo(name: string, dims: (number | string)[]): number[] {
  const shape = dims.flatMap((dim) =>
    bytesField(1, typeof dim === 'number' ? intField(1, dim) : stringField(2, dim)),
  );
  const tensorType = [...intField(1, FLOAT), ...bytesField(2, shape)];
  return [...stringField(1, name), ...bytesField(2, bytesField(1, tensorType))];
}

function tensor(name: string, dims: number[], values: Float32Array): number[] {
  return [
    ...dims.flatMap((dim) => intField(1, dim)),
    ...intField(2, FLOAT),
    ...stringField(8, name),
    ...bytesField(9, new Uint8Array(values.buffer, values.byteOffset, values.byteLength)),
  ];
}

/** ModelProto computing `output = input · weights`, input `[N, rows]`, output `[N, cols]`. */
export function linearOnnx(
  manifest: Pick<ModelManifest, 'inputName' | 'outputName'>,
  weights: Float32Array,
  rows: number,
  cols: number,
): Uint8Array {
  const node = [
    ...stringField(1, manifest.inputName),
    ...stringField(1, 'weights'),
    ...stringField(2, manifest.outputName),
    ...stringField(3, 'matmul'),
    ...stringField(4, 'MatMul'),
  ];
  const graph = [
    ...bytesField(1, node),
    ...stringField(2, 'linear'),
    ...bytesField(5, tensor('weights', [rows, cols], weights)),
    ...bytesField(11, valueInfo(manifest.inputName, ['N', rows])),
    ...bytesField(12, valueInfo(manifest.outputName, ['N', cols])),
  ];
  const model = [
    ...intField(1, 8),
    ...stringField(2, 'lever-test-fixtures'),
    ...bytesField(7, graph),
    ...bytesField(8, [...stringField(1, ''), ...intField(2, 13)]),
  ];
  return Uint8Array.from(model);
}

// --- deterministic weights and expected outputs ----------------------------------------------

/** Small deterministic pseudo-random generator (mulberry32). */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function randomMatrix(seed: number, length: number): Float32Array {
  const random = seededRandom(seed);
  return Float32Array.from({ length }, () => random() * 2 - 1);
}

/** `input · weights` in float64, the reference the ONNX output is compared with. */
export function matmul(input: Float32Array, weights: Float32Array, rows: number, cols: number) {
  const output = new Float64Array(cols);
  for (let col = 0; col < cols; col += 1) {
    let sum = 0;
    for (let row = 0; row < rows; row += 1)
      sum += (input[row] ?? 0) * (weights[row * cols + col] ?? 0);
    output[col] = sum;
  }
  return output;
}

export interface FixtureModel {
  manifest: ModelManifest;
  onnx: Uint8Array;
  sha256: string;
  weights: Float32Array;
}

export const USER_FEATURE_NAMES = ['views_14d', 'carts_14d', 'purchases_30d', 'avg_ticket'];
export const RANKER_FEATURE_NAMES = ['distance', 'price', 'views_7d'];

export const sha256 = (bytes: Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex');

/** Linear user tower: user features → `vector(64)`. `seed` tells versions apart. */
export function buildUserTower(seed = 1): FixtureModel {
  const manifest: ModelManifest = {
    inputName: 'user_features',
    outputName: 'user_embedding',
    featureNames: USER_FEATURE_NAMES,
    dimensions: EMBEDDING_DIMENSIONS,
  };
  const rows = USER_FEATURE_NAMES.length;
  const weights = randomMatrix(seed, rows * EMBEDDING_DIMENSIONS);
  const onnx = linearOnnx(manifest, weights, rows, EMBEDDING_DIMENSIONS);
  return { manifest, onnx, sha256: sha256(onnx), weights };
}

/** Linear ranker: one candidate row → one score. */
export function buildRanker(seed = 2): FixtureModel {
  const manifest: ModelManifest = {
    inputName: 'candidate_features',
    outputName: 'score',
    featureNames: RANKER_FEATURE_NAMES,
    dimensions: 1,
  };
  const rows = RANKER_FEATURE_NAMES.length;
  const weights = randomMatrix(seed, rows);
  const onnx = linearOnnx(manifest, weights, rows, 1);
  return { manifest, onnx, sha256: sha256(onnx), weights };
}
