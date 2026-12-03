import { describe, expect, it } from 'vitest';

import { loadPipelineEnv } from '../src/env.js';
import { createLakeClient } from '../src/s3.js';

describe('createLakeClient', () => {
  it('uses path-style addressing and the configured region', async () => {
    const client = createLakeClient(
      loadPipelineEnv({ DATABASE_URL: 'postgres://lever:secret@localhost:5432/lever' }),
    );
    expect(await client.config.region()).toBe('us-east-1');
    expect(client.config.forcePathStyle).toBe(true);
    client.destroy();
  });
});
