import type { Database } from '@lever/db';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { createExperiment } from '@/server/experiments';

import { connectTestDb, createTestProject, type TestProject } from './helpers';

// The session and the database handle come from the test; stats is not written yet (plan D1).
const session = vi.hoisted(() => ({ userId: '', db: null as Database | null }));

vi.mock('@/auth', () => ({ auth: () => Promise.resolve({ user: { id: session.userId } }) }));
vi.mock('@/server/db', () => ({ db: () => session.db }));
vi.mock('@lever/stats', () => ({
  sampleSizePerVariant: () => {
    throw new Error('not implemented: reserved for author');
  },
}));

const { calculateSampleSizeAction } =
  await import('@/app/(app)/projects/[slug]/experiments/[id]/actions');

const db = connectTestDb();
let project: TestProject;
let experimentId: string;

beforeAll(async () => {
  project = await createTestProject(db);
  session.userId = project.admin.userId;
  session.db = db;
  const experiment = await createExperiment(
    project.admin,
    { projectId: project.projectId },
    {
      key: 'action-exp',
      hypothesis: 'A hypothesis',
      variants: [
        { key: 'control', weightBps: 5_000, isControl: true },
        { key: 'treatment', weightBps: 5_000, isControl: false },
      ],
      segmentKey: null,
    },
  );
  experimentId = experiment.id;
});

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

describe('calculateSampleSizeAction', () => {
  it('002/AC-5.1: unavailable stats shows "cálculo ainda indisponível"', async () => {
    const state = await calculateSampleSizeAction(
      project.slug,
      experimentId,
      { status: 'idle' },
      form({
        metricType: 'conversion',
        baseRate: '0.1',
        mde: '0.1',
        mdeKind: 'relative',
        alpha: '0.05',
        power: '0.8',
      }),
    );
    expect(state).toMatchObject({
      status: 'error',
      error: { code: 'service_unavailable', message: 'cálculo ainda indisponível' },
    });
  });
});
