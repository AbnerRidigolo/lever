import { expect, test } from '@playwright/test';

import { ADMIN_EMAIL } from './env';
import { signIn } from './helpers';

// 003/AC-6.5, last step: after infra/lakehouse/reco-e2e.sh ran the generator and the pipeline, the
// console shows the reco-model result with the CTR per variant. Runs with playwright.reco.config.ts
// only (RECO_AUTHOR_READY=1); playwright.config.ts ignores this file.

test('003/AC-6.5: console shows reco-ctr per variant', async ({ page }) => {
  await signIn(page, ADMIN_EMAIL);
  await page.goto('/projects/demo-store/experiments');
  const href = await page
    .getByRole('link', { name: 'reco-model', exact: true })
    .getAttribute('href');
  if (href === null) throw new Error('reco-model link has no href');
  await page.goto(`${href}/results?env=development`);
  await expect(page.getByRole('heading', { name: 'Resultados: reco-model' })).toBeVisible();

  const block = page.locator('section, div').filter({ hasText: 'Recommendation CTR' }).last();
  await expect(block).toBeVisible();
  await expect(block.getByRole('cell', { name: 'v1', exact: true })).toBeVisible();
  await expect(block.getByRole('cell', { name: 'v2', exact: true })).toBeVisible();
});
