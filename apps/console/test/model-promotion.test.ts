import { auditLog, environments, modelDeployments } from '@lever/db';
import { and, asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { ZodError } from 'zod';

import { archiveModelVersion, getModelVersion, promoteModelVersion } from '@/server/models';

import {
  connectTestDb,
  createTestProject,
  environmentId,
  expectCode,
  insertModelVersion,
  memberWith,
  setDeployment,
  type TestProject,
} from './helpers';

const db = connectTestDb();
let project: TestProject;
let ref: { projectId: string };
let v1: string;
let v2: string;
let v3: string;

beforeEach(async () => {
  project = await createTestProject(db);
  ref = { projectId: project.projectId };
  v1 = await insertModelVersion(db, project.projectId, { kind: 'two_tower', version: 'v1' });
  v2 = await insertModelVersion(db, project.projectId, { kind: 'two_tower', version: 'v2' });
  v3 = await insertModelVersion(db, project.projectId, { kind: 'two_tower', version: 'v3' });
  await setDeployment(db, project.projectId, v1, 'production', 'production');
  await setDeployment(db, project.projectId, v2, 'production', 'in_experiment');
});

async function statusIn(versionId: string) {
  return (await getModelVersion(project.admin, ref, versionId)).statuses.production;
}

async function auditOf(versionId: string) {
  return db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.resourceType, 'model_version'), eq(auditLog.resourceId, versionId)))
    .orderBy(asc(auditLog.createdAt));
}

describe('promotion to production', () => {
  it('003/AC-3.7: an editor promotes an in_experiment version and the previous production is archived', async () => {
    const editor = await memberWith(project, 'editor');
    const result = await promoteModelVersion(editor, ref, v2, {
      environment: 'production',
      confirm: 'v2',
    });
    expect(result).toEqual({ archived: 'v1' });
    expect(await statusIn(v2)).toBe('production');
    expect(await statusIn(v1)).toBe('archived');
    // Other environments are not touched.
    expect((await getModelVersion(editor, ref, v1)).statuses.development).toBe('candidate');
  });

  it('003/AC-3.7: promotion without a matching confirmation is rejected', async () => {
    await expect(
      promoteModelVersion(project.admin, ref, v2, { environment: 'production', confirm: 'v1' }),
    ).rejects.toBeInstanceOf(ZodError);
    await expect(
      promoteModelVersion(project.admin, ref, v2, { environment: 'production', confirm: '' }),
    ).rejects.toBeInstanceOf(ZodError);
    expect(await statusIn(v2)).toBe('in_experiment');
    expect(await statusIn(v1)).toBe('production');
  });

  it('003/AC-3.7: a viewer gets forbidden (403) when promoting', async () => {
    const viewer = await memberWith(project, 'viewer');
    await expectCode(
      promoteModelVersion(viewer, ref, v2, { environment: 'production', confirm: 'v2' }),
      'forbidden',
    );
    await expectCode(
      archiveModelVersion(viewer, ref, v3, { environment: 'production' }),
      'forbidden',
    );
    expect(await statusIn(v2)).toBe('in_experiment');
  });

  it('003/AC-3.7: promotion writes audit entries for the new and the previous version', async () => {
    await promoteModelVersion(project.admin, ref, v2, {
      environment: 'production',
      confirm: 'v2',
    });
    const [promoted] = await auditOf(v2);
    expect([promoted?.action, promoted?.before, promoted?.after]).toEqual([
      'update',
      { environment: 'production', status: 'in_experiment' },
      { environment: 'production', status: 'production' },
    ]);
    const [archived] = await auditOf(v1);
    expect([archived?.before, archived?.after]).toEqual([
      { environment: 'production', status: 'production' },
      { environment: 'production', status: 'archived' },
    ]);
    expect(archived?.actorId).toBe(project.admin.userId);
  });

  it('003/AC-3.7: the first production of a kind archives nothing', async () => {
    await setDeployment(db, project.projectId, v3, 'development', 'in_experiment');
    const result = await promoteModelVersion(project.admin, ref, v3, {
      environment: 'development',
      confirm: 'v3',
    });
    expect(result).toEqual({ archived: null });
  });

  it('003/AC-3.2: a candidate version cannot be promoted', async () => {
    await expectCode(
      promoteModelVersion(project.admin, ref, v3, { environment: 'production', confirm: 'v3' }),
      'conflict',
    );
    await expectCode(
      promoteModelVersion(project.admin, ref, crypto.randomUUID(), {
        environment: 'production',
        confirm: 'v3',
      }),
      'not_found',
    );
    expect(await statusIn(v3)).toBe('candidate');
  });

  it('003/AC-3.2: two concurrent promotions leave a single production per kind and environment', async () => {
    await setDeployment(db, project.projectId, v3, 'production', 'in_experiment');
    const outcomes = await Promise.allSettled([
      promoteModelVersion(project.admin, ref, v2, { environment: 'production', confirm: 'v2' }),
      promoteModelVersion(project.admin, ref, v3, { environment: 'production', confirm: 'v3' }),
    ]);
    expect(outcomes.some((outcome) => outcome.status === 'fulfilled')).toBe(true);
    for (const outcome of outcomes) {
      if (outcome.status === 'rejected') {
        expect((outcome.reason as { code?: string }).code).toBe('conflict');
      }
    }
    const envId = await environmentId(db, project.projectId, 'production');
    const production = await db
      .select()
      .from(modelDeployments)
      .where(
        and(
          eq(modelDeployments.environmentId, envId),
          eq(modelDeployments.kind, 'two_tower'),
          eq(modelDeployments.status, 'production'),
        ),
      );
    expect(production).toHaveLength(1);
    expect(await statusIn(v1)).toBe('archived');
  });
});

describe('manual archiving', () => {
  it('003/AC-3.2: an editor archives a candidate version, with an audit entry', async () => {
    const editor = await memberWith(project, 'editor');
    await archiveModelVersion(editor, ref, v3, { environment: 'production' });
    expect(await statusIn(v3)).toBe('archived');
    const [entry] = await auditOf(v3);
    expect(entry?.after).toEqual({ environment: 'production', status: 'archived' });
    await expectCode(
      archiveModelVersion(editor, ref, v3, { environment: 'production' }),
      'conflict',
    );
  });

  it('003/AC-3.2: archiving the only production is rejected', async () => {
    await expectCode(
      archiveModelVersion(project.admin, ref, v1, { environment: 'production' }),
      'conflict',
    );
    await expectCode(
      archiveModelVersion(project.admin, ref, v2, { environment: 'production' }),
      'conflict',
    );
    expect(await statusIn(v1)).toBe('production');
  });

  it('003/AC-3.2: only a candidate can be archived, in_experiment included (D6)', async () => {
    await expectCode(
      archiveModelVersion(project.admin, ref, v2, { environment: 'production' }),
      'conflict',
    );
    expect(await statusIn(v2)).toBe('in_experiment');
    expect(await auditOf(v2)).toHaveLength(0);
  });

  it('a missing environment is not_found', async () => {
    const envId = await environmentId(db, project.projectId, 'development');
    await db.delete(environments).where(eq(environments.id, envId));
    await expectCode(
      archiveModelVersion(project.admin, ref, v3, { environment: 'development' }),
      'not_found',
    );
    await expectCode(
      promoteModelVersion(project.admin, ref, v3, { environment: 'development', confirm: 'v3' }),
      'not_found',
    );
  });
});
