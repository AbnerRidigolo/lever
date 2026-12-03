import { expect, test } from '@playwright/test';

import { EDITOR_EMAIL } from './env';
import { signIn } from './helpers';

test('002/AC-4.1: creates a conversion metric and attaches it as the primary one', async ({
  page,
}) => {
  await signIn(page, EDITOR_EMAIL);

  await page.goto('/projects/demo-store/metrics');
  await page.getByLabel('Chave', { exact: true }).fill('hero-click-rate');
  await page.getByLabel('Nome', { exact: true }).fill('Hero click rate');
  await page.getByLabel('Tipo').selectOption('conversion');
  await page.getByLabel('Direção desejada').selectOption('increase');
  await page.getByLabel('Evento', { exact: true }).fill('hero_click');
  await page.getByRole('button', { name: 'Criar métrica' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Métrica criada' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'hero-click-rate', exact: true })).toBeVisible();
  await expect(page.getByRole('listitem').filter({ hasText: 'hero-click-rate' })).toContainText(
    'Aumentar',
  );

  // A new draft experiment, so the metrics are not locked by a running one.
  await page.goto('/projects/demo-store/experiments');
  await page.getByLabel('Chave', { exact: true }).fill('metrics-e2e');
  await page.getByLabel('Hipótese').fill('Um destaque novo aumenta os cliques.');
  await page.getByRole('button', { name: 'Criar experimento' }).click();
  await expect(page.getByRole('heading', { name: 'metrics-e2e' })).toBeVisible();

  await page.getByLabel('Papel de Hero click rate').selectOption('primary');
  await page.getByRole('button', { name: 'Salvar métricas' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Métricas salvas' })).toBeVisible();

  await page.reload();
  await expect(page.getByLabel('Papel de Hero click rate')).toHaveValue('primary');
});
