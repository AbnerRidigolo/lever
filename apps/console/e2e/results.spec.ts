import { expect, test, type Page } from '@playwright/test';

import { VIEWER_EMAIL } from './env';
import { signIn } from './helpers';

/** Opens the results of the seeded `checkout-layout` experiment (production, seeded run). */
async function openResults(page: Page, query = ''): Promise<void> {
  await page.goto('/projects/demo-store/experiments');
  const href = await page
    .getByRole('link', { name: 'checkout-layout', exact: true })
    .getAttribute('href');
  if (href === null) throw new Error('experiment link has no href');
  await page.goto(`${href}/results${query}`);
  await expect(page.getByRole('heading', { name: 'Resultados: checkout-layout' })).toBeVisible();
}

test.describe('results', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page, VIEWER_EMAIL);
  });

  test('002/AC-7.2: the SRM alert shows above the results and nothing is significant', async ({
    page,
  }) => {
    await openResults(page);

    const alert = page.getByRole('alert').filter({ hasText: 'Alerta de SRM' });
    await expect(alert).toBeVisible();
    const alertBox = await alert.boundingBox();
    const table = await page.getByRole('table').first().boundingBox();
    if (alertBox === null || table === null) throw new Error('layout boxes missing');
    expect(alertBox.y).toBeLessThan(table.y);

    // The primary metric has a tiny adjusted p-value and the planned size is reached, so only
    // the SRM alert keeps it from being marked.
    // The effect values do render, so the absence below is not an empty page.
    await expect(page.getByRole('cell', { name: '+1,10 p.p.' })).toBeVisible();
    await expect(page.getByText('significativo', { exact: true })).toHaveCount(0);
    await expect(page.getByText('na direção desejada')).toHaveCount(0);
    await expect(page.getByText('contra a direção desejada')).toHaveCount(0);
    await expect(page.getByRole('note').filter({ hasText: 'Olhar antes do fim' })).toHaveCount(0);
  });

  test('002/AC-3.7: shows the date of the data behind the results', async ({ page }) => {
    await openResults(page);
    await expect(page.getByText(/Dados até: 20\/11\/2026.*14:30/)).toBeVisible();
    await expect(page.getByText('Usuários excluídos: 12')).toBeVisible();
  });

  test('002/AC-8.2: the adjustment selector swaps the tables', async ({ page }) => {
    await openResults(page);

    // CUPED first: the adjusted rows of the primary metric.
    await expect(page.getByText('com CUPED', { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('cell', { name: '+1,10 p.p.' })).toBeVisible();
    await expect(page.getByRole('cell', { name: '+1,20 p.p.' })).toHaveCount(0);

    await page.getByRole('link', { name: 'sem ajuste', exact: true }).click();
    await expect(page).toHaveURL(/adjust=none/);
    await expect(page.getByRole('cell', { name: '+1,20 p.p.' })).toBeVisible();
    await expect(page.getByRole('cell', { name: '+1,10 p.p.' })).toHaveCount(0);

    await page.getByRole('link', { name: 'com CUPED', exact: true }).click();
    await expect(page).toHaveURL(/adjust=cuped/);
    await expect(page.getByRole('cell', { name: '+1,10 p.p.' })).toBeVisible();
  });

  test('Q12: an unknown environment falls back to production; development is marked as test and shows significance without SRM', async ({
    page,
  }) => {
    await openResults(page, '?env=staging');
    await expect(page.getByText('Alerta de SRM')).toBeVisible();
    await expect(page.getByRole('link', { name: 'production', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page.getByText('ambiente de teste')).toHaveCount(0);

    await page.getByRole('link', { name: 'development', exact: true }).click();
    await expect(page.getByText('ambiente de teste')).toBeVisible();
    await expect(page.getByRole('link', { name: 'development', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );

    // Positive control for the `toHaveCount(0)` checks above: with no SRM alert and the planned
    // size reached, the same page does mark results.
    await expect(page.getByRole('alert').filter({ hasText: 'Alerta de SRM' })).toHaveCount(0);
    await expect(page.getByText('significativo', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('na direção desejada').first()).toBeVisible();
  });
});
