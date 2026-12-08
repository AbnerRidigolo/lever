import { expect, test } from '@playwright/test';

import { FAKE_RECO_URL } from './env';
import { FIRST_PRODUCT } from './helpers';

async function setFakeMode(mode: 'up' | 'down'): Promise<void> {
  const response = await fetch(`${FAKE_RECO_URL}/__mode`, { method: 'POST', body: mode });
  expect(response.status).toBe(204);
}

test.afterEach(async () => {
  await setFakeMode('up');
});

test('003/AC-6.3: home and product page show "Recomendados para você"', async ({ page }) => {
  await page.goto('/');
  const home = page.getByTestId('recommendations');
  await expect(home.getByRole('heading', { name: 'Recomendados para você' })).toBeVisible();
  await expect(home.getByTestId('reco-card')).toHaveCount(4);

  // A click goes through the click route (reco_click) and lands on the product.
  const first = home.getByTestId('reco-card').first();
  const name = (await first.locator('span.font-medium').textContent()) ?? '';
  await first.click();
  await expect(page).toHaveURL(/\/products\/[a-z0-9-]+-\d{4}$/);
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();

  await page.goto(`/products/${FIRST_PRODUCT.slug}`);
  const productPage = page.getByTestId('recommendations');
  await expect(productPage).toHaveAttribute('data-slot', 'product_page');
  await expect(productPage.getByTestId('reco-card')).toHaveCount(4);
});

test('003/AC-6.6: the page renders without the showcase when the service is down', async ({
  page,
}) => {
  await setFakeMode('down');
  await page.goto('/');
  await expect(page.getByTestId('product-card')).toHaveCount(24);
  await expect(page.getByTestId('recommendations')).toHaveCount(0);

  const response = await page.goto(`/products/${FIRST_PRODUCT.slug}`);
  expect(response?.status()).toBe(200);
  await expect(page.getByRole('heading', { name: FIRST_PRODUCT.name })).toBeVisible();
  await expect(page.getByTestId('recommendations')).toHaveCount(0);
});
