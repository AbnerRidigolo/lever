import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { SDK_VERSION } from '../src/version.js';

describe('SDK_VERSION (sdk-events D5)', () => {
  it('matches the version in package.json', () => {
    const pkg: unknown = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    );
    expect(pkg).toMatchObject({ version: SDK_VERSION });
  });
});
