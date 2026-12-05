import { describe, expect, it } from 'vitest';

import { loadOnnxModel, modelManifestSchema, userFeatureRow } from '../src/onnx/session.js';
import { buildRanker, buildUserTower, matmul, seededRandom } from './fixtures/build-models.js';

const TOLERANCE = 1e-4;

describe('ONNX sessions', () => {
  it('003/AC-2.3: the user tower and ranker outputs match the fixtures within 1e-4', async () => {
    const random = seededRandom(42);
    for (const fixture of [buildUserTower(), buildRanker()]) {
      const model = await loadOnnxModel(fixture.onnx, fixture.manifest);
      const width = fixture.manifest.featureNames.length;
      const { dimensions } = fixture.manifest;
      // 1,000 fixed examples, as in AC-2.3.
      const rows = Array.from({ length: 1_000 }, () =>
        Float32Array.from({ length: width }, () => random() * 10 - 5),
      );
      const output = await model.run(rows);
      expect(output).toHaveLength(rows.length * dimensions);
      let maxError = 0;
      rows.forEach((row, index) => {
        const expected = matmul(row, fixture.weights, width, dimensions);
        expected.forEach((value, col) => {
          maxError = Math.max(
            maxError,
            Math.abs(value - (output[index * dimensions + col] ?? NaN)),
          );
        });
      });
      expect(maxError).toBeLessThan(TOLERANCE);
      await model.release();
    }
  });

  it('builds the user row in manifest order with 0 for missing features', () => {
    const { manifest } = buildUserTower();
    expect([...userFeatureRow(manifest, { avg_ticket: 3, views_14d: 1, extra: 9 })]).toEqual([
      1, 0, 0, 3,
    ]);
  });

  it('an invalid manifest is refused', async () => {
    expect(modelManifestSchema.safeParse({ inputName: 'x', outputName: 'y' }).success).toBe(false);
    expect(
      modelManifestSchema.safeParse({
        inputName: 'x',
        outputName: 'y',
        featureNames: [],
        dimensions: 1,
      }).success,
    ).toBe(false);
    const tower = buildUserTower();
    await expect(
      loadOnnxModel(tower.onnx, { ...tower.manifest, inputName: 'other' }),
    ).rejects.toThrow('no input named other');
    await expect(
      loadOnnxModel(tower.onnx, { ...tower.manifest, outputName: 'other' }),
    ).rejects.toThrow('no output named other');
  });

  it('rejects rows of the wrong width and outputs of the wrong size', async () => {
    const tower = buildUserTower();
    const model = await loadOnnxModel(tower.onnx, tower.manifest);
    await expect(model.run([new Float32Array(2)])).rejects.toThrow('expects 4');
    const wrongDims = await loadOnnxModel(tower.onnx, { ...tower.manifest, dimensions: 3 });
    await expect(wrongDims.run([new Float32Array(4)])).rejects.toThrow('expected 3');
    await model.release();
    await wrongDims.release();
  });

  it('refuses bytes that are not an ONNX model', async () => {
    await expect(
      loadOnnxModel(Uint8Array.from([1, 2, 3]), buildRanker().manifest),
    ).rejects.toThrow();
  });
});
