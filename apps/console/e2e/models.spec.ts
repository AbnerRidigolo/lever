import { expect, test, type Page, type Request } from '@playwright/test';

import { EDITOR_EMAIL, VIEWER_EMAIL } from './env';
import { signIn } from './helpers';

async function openModel(page: Page, kind: 'two_tower' | 'ranker', version: string) {
  await page.goto('/projects/demo-store/models');
  await page.getByTestId(`model-${kind}-${version}`).getByRole('link', { name: version }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText(version);
}

function productionCard(page: Page) {
  return page.locator('section').filter({ has: page.getByRole('heading', { name: 'production' }) });
}

test.describe('model registry', () => {
  test('003/AC-3.5: the registry shows v1 and v2 with metrics and the reco-model experiment', async ({
    page,
  }) => {
    await signIn(page, VIEWER_EMAIL);
    await page.goto('/projects/demo-store');
    await page.getByRole('link', { name: 'Modelos' }).click();
    await expect(page.getByRole('heading', { name: 'Modelos' })).toBeVisible();

    const v1 = page.getByTestId('model-two_tower-v1');
    await expect(v1).toContainText('recall@200 0.41');
    await expect(v1).toContainText('production');
    await expect(v1).toContainText('reco-model (v1)');
    const v2 = page.getByTestId('model-two_tower-v2');
    await expect(v2).toContainText('recall@200 0.47');
    await expect(v2).toContainText('in_experiment');
    await expect(v2).toContainText('reco-model (v2)');
    await expect(page.getByTestId('model-ranker-v2')).toContainText('ndcg@8 0.36');
  });

  test('003/AC-3.7: the viewer sees no promote button and the action returns 403', async ({
    browser,
  }) => {
    const viewerContext = await browser.newContext();
    const viewer = await viewerContext.newPage();
    await signIn(viewer, VIEWER_EMAIL);
    await openModel(viewer, 'two_tower', 'v2');
    await expect(viewer.getByRole('button', { name: /Promover/ })).toHaveCount(0);

    // Records a real promotion call of the editor, rejected for a wrong confirmation...
    const editorContext = await browser.newContext();
    const editor = await editorContext.newPage();
    await signIn(editor, EDITOR_EMAIL);
    await openModel(editor, 'two_tower', 'v2');
    const captured = new Promise<Request>((resolve) => {
      editor.on('request', (request) => {
        if (request.method() === 'POST' && request.headers()['next-action'] !== undefined) {
          resolve(request);
        }
      });
    });
    await editor.getByLabel('Digite v2 para confirmar').fill('v1');
    await editor.getByRole('button', { name: 'Promover para production em production' }).click();
    const original = await captured;
    await expect(
      editor.getByRole('alert').filter({ hasText: 'Digite v2 para confirmar a promoção' }),
    ).toBeVisible();

    // ...and replays it with the viewer's session.
    const body = original.postDataBuffer();
    if (body === null) throw new Error('the action had no body');
    const forged = await viewerContext.request.post(original.url(), {
      headers: {
        'next-action': original.headers()['next-action'] ?? '',
        'content-type': original.headers()['content-type'] ?? '',
        accept: 'text/x-component',
      },
      data: body,
    });
    expect(forged.status()).toBe(403);

    await viewer.reload();
    await expect(productionCard(viewer)).toContainText('in_experiment');
    await Promise.all([viewerContext.close(), editorContext.close()]);
  });

  test('003/AC-3.7: the editor promotes v2 after typing the version and sees v1 archived', async ({
    page,
  }) => {
    await signIn(page, EDITOR_EMAIL);
    await openModel(page, 'two_tower', 'v2');
    const card = productionCard(page);
    await expect(card).toContainText('Arquiva v1 em production em production.');
    await card.getByLabel('Digite v2 para confirmar').fill('v2');
    await card.getByRole('button', { name: 'Promover para production em production' }).click();
    // The form goes away with the page refresh, so the new status is the confirmation.
    await expect(card).toContainText('Status: production');
    await expect(card.getByRole('button', { name: /Promover/ })).toHaveCount(0);

    await page.goto('/projects/demo-store/models');
    await expect(page.getByTestId('model-two_tower-v1')).toContainText('archived');
    await expect(page.getByTestId('model-two_tower-v2')).not.toContainText('in_experiment');
    await expect(page.getByTestId('model-ranker-v1')).toContainText('production');

    await openModel(page, 'two_tower', 'v1');
    await expect(page.getByText('"status": "archived"').first()).toBeVisible();
  });
});
