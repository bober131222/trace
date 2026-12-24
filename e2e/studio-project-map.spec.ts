import { test, expect } from '@playwright/test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDemo } from '../src/demo.js';
import { server } from '../src/api.js';
import { button } from './studio-connect.js';

test('Обзор открывает вызовы за пределами холста и передаёт фрагмент на сверку', async ({ page }) => {
  test.setTimeout(75000);
  const home = await mkdtemp(join(tmpdir(), 'trace-project-map-'));
  const root = await createDemo(home);
  for (const name of ['.trace', 'trace-adapter', 'cases.ts', 'payment.ts', 'payment.test.ts'])
    await rm(join(root, name), { recursive: true, force: true });
  // The target pair is beyond both the 60-node and the 100-link canvas limits.
  const path = (n: number) => 'unit' + String(n).padStart(3, '0');
  for (let i = 0; i < 111; i++) {
    const body =
      i === 110
        ? 'export function step110() { return 1; }'
        : [
            'import { step' + (i + 1) + " } from './" + path(i + 1) + "';",
            'export function step' + i + '() {',
            '  return step' + (i + 1) + '();',
            '}',
          ].join('\n');
    await writeFile(join(root, path(i) + '.ts'), body);
  }
  await writeFile(join(root, 'tokens.ts'), 'export function hiddenSecret() {}');
  const app = await server({ project: root, database: join(home, 'history.sqlite'), ui: resolve('dist') });
  try {
    const url = await app.listen({ host: '127.0.0.1', port: 0 });
    const unexpected: string[] = [];
    await page.route(/\/api\/studio\/(?:codex|claude|chatgpt|models|ask)(?:\/.*)?$/, async (route) => {
      if (route.request().method() === 'GET' && route.request().url().endsWith('/codex/session'))
        return route.fulfill({
          json: { ready: true, installed: true, models: [{ id: 'sample', name: 'Sample' }], message: 'OK' },
        });
      unexpected.push(route.request().url());
      return route.abort();
    });
    await page.setViewportSize({ width: 1440, height: 920 });
    await page.goto(url + '/?view=studio');
    await page.locator('.providerChoices').getByRole('button', { name: /Codex/ }).click();
    await button(page, 'Подключить Codex').click();
    await page.getByLabel('Модель', { exact: true }).selectOption('sample');
    await button(page, 'Открыть Studio').click();
    await expect(page.locator('.canvas .node')).toHaveCount(60);
    await expect(button(page, 'step109')).toHaveCount(0);
    await button(page, 'Обзор').click();
    const map = page.locator('.projectMap');
    await expect(map).toContainText('111 из 111');
    await expect(map).toContainText('Неполный снимок');
    await map.locator('.crossLinks summary').click();
    await expect(map.locator('.crossLinks option')).toHaveCount(8);
    await map.locator('.crossRef').filter({ hasText: 'Вызов' }).first().click();
    await expect(map.locator('.pmHot')).toContainText('return step');
    await button(page, 'Закрыть код').click();
    await map.locator('.atlasGraph button').first().click();
    await expect(map.locator('.overviewHeading button')).toBeVisible();
    await map.locator('.overviewHeading button').click();
    await expect(map.locator('.atlasGraph button')).toHaveCount(9);
    const search = map.getByRole('searchbox');
    await search.fill('hiddenSecret');
    await expect(map).toContainText('Совпадений нет');
    await search.fill('unit109.ts');
    await map.getByRole('button', { name: /unit109.ts/ }).click();
    await expect(map.locator('.pm-incoming')).toContainText('step108');
    await expect(map.locator('.pm-outgoing')).toContainText('step110');
    await map.getByRole('button', { name: /Импорты ·/ }).click();
    await expect(map.locator('.pm-outgoing')).toContainText('unit110.ts');
    await expect(map.locator('.pm-outgoing')).not.toContainText('step110');
    await map.getByRole('button', { name: /Вызовы ·/ }).click();
    await search.fill('step109');
    await map.getByRole('button', { name: /step109/ }).click();
    await button(page, 'Код · step109 → step110 · 3').click();
    await expect(map.locator('.pmHot')).toContainText('return step110();');
    if (process.env.TRACE_SCREEN_DIR)
      await page.screenshot({ path: join(process.env.TRACE_SCREEN_DIR, 'studio-project-map.png') });
    await page.setViewportSize({ width: 375, height: 720 });
    expect(await map.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
    await page.setViewportSize({ width: 1440, height: 920 });
    page.once('dialog', (d) => d.accept());
    await button(page, 'На холст с этой связью').click();
    await expect(button(page, 'step109')).toBeVisible();
    await expect(button(page, 'step110')).toBeVisible();
    await button(page, 'Сверка').click();
    await expect(page.locator('.checks .matched')).toHaveCount(2);
    expect(unexpected).toEqual([]);
  } finally {
    await app.close();
    await rm(home, { recursive: true, force: true });
  }
});
