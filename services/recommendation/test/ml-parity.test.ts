import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { loadOnnxModel, modelManifestSchema } from '../src/onnx/session.js';

// Real Python × ONNX parity (AC-2.3, NFR-004) against the fixtures the `ml` worktree writes to
// `ml/fixtures/parity/<kind>/` (`model.onnx`, `manifest.json`, `parity.json`). Skipped while they
// do not exist; the service code it touches is covered by onnx-session.test.ts either way.
const FIXTURES = fileURLToPath(new URL('../../../ml/fixtures/parity/', import.meta.url));
const paritySchema = z.object({
  inputs: z.array(z.array(z.number())).min(1),
  outputs: z.array(z.array(z.number())).min(1),
});

describe.each(['two_tower', 'ranker'])('ml parity fixtures: %s', (kind) => {
  const directory = `${FIXTURES}${kind}/`;
  const present = existsSync(`${directory}parity.json`);

  it.skipIf(!present)(
    '003/AC-2.3: the ONNX output matches the Python output of ml/fixtures within 1e-4',
    async () => {
      const manifest = modelManifestSchema.parse(
        JSON.parse(readFileSync(`${directory}manifest.json`, 'utf8')),
      );
      const parity = paritySchema.parse(
        JSON.parse(readFileSync(`${directory}parity.json`, 'utf8')),
      );
      const model = await loadOnnxModel(readFileSync(`${directory}model.onnx`), manifest);
      const output = await model.run(parity.inputs.map((row) => Float32Array.from(row)));
      parity.outputs.flat().forEach((expected, index) => {
        expect(Math.abs(expected - (output[index] ?? NaN))).toBeLessThan(1e-4);
      });
      await model.release();
    },
  );
});
