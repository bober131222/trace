import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import { button, companion, fixtureSite, setup, web } from './studio-connect.js';

test('Direct agent requests require local confirmation and never call cloud endpoints from the website', async ({
  page,
}) => {
  const { server, origin } = await companion();
  try {
    const { calls, unexpected } = await fixtureSite(page, origin);
    await page.goto(web + '?view=studio');
    await button(page, 'Открыть пример').click();
    await expect(page.getByRole('heading', { name: 'Или подключите агента' })).toBeVisible();
    await expect(page.locator('.canvas')).toHaveCount(0);
    await expect(page.getByText('Шаблон')).toHaveCount(0);
    if (process.env.TRACE_SCREEN_DIR)
      await page.screenshot({
        path: resolve(process.env.TRACE_SCREEN_DIR, 'studio-sign-in.png'),
        fullPage: true,
      });
    await setup(page, origin);
    await page.getByLabel('Модель', { exact: true }).selectOption('sample-other');
    const message = page.getByPlaceholder('Что изменить в архитектуре?');
    await message.fill('Добавь очередь перед sendEmail');
    await button(page, 'Проверить запрос').click();
    const prompt = await page.getByLabel('Текст запроса').inputValue();
    expect(prompt).not.toMatch(/saveUser|createSession|async function/);
    expect(prompt).toContain('sendEmail');
    const open = page.waitForEvent('popup');
    await button(page, 'Подтвердить в TRACE').click();
    const local = await open;
    await expect(local.getByLabel('Текст запроса')).toHaveValue(prompt);
    expect(calls).toHaveLength(0);
    await button(local, 'Отправить агенту').click();
    await button(page, 'Применить').click();
    expect(calls).toMatchObject([{ model: 'sample-other', prompt, requestLimit: 3 }]);
    await expect(button(page, 'enqueue')).toBeVisible();
    await expect(page.locator('.usage')).toContainText('301 / 50');
    await message.fill('Добавь обработчик');
    await button(page, 'Проверить запрос').click();
    const modal = page.getByRole('dialog');
    await expect(modal.locator('.nodeTags')).not.toContainText('enqueue');
    await modal.getByRole('button', { name: 'Включить в контекст · enqueue' }).click();
    await button(page, 'Проверить запрос').click();
    await expect(modal.locator('.nodeTags')).toContainText('enqueue');
    await expect(modal.locator('.sendFacts')).toContainText('signup → enqueue');
    await expect(modal.locator('.sendFacts')).toContainText('enqueue → sendEmail');
    await expect(modal.locator('.sendFacts')).toContainText('Без исходного кода');
    await expect(modal.getByLabel('Текст запроса')).not.toBeVisible();
    await modal.getByText(/Полный текст запроса/).click();
    await expect(modal.getByLabel('Текст запроса')).toHaveValue(/enqueue/);
    await button(page, 'Закрыть').click();
    await page.locator('.agent').filter({ hasText: 'Разработчик' }).click();
    await expect(page.getByLabel('Модель', { exact: true })).toHaveValue('sample-fast');
    await expect(message).toHaveValue('');
    await message.fill('x'.repeat(4100));
    await button(page, 'Проверить запрос').click();
    await expect(page.getByRole('alert')).toContainText('Превышен предел');
    await expect(button(page, 'Подтвердить в TRACE')).toBeDisabled();
    expect(calls).toHaveLength(1);
    expect(unexpected).toEqual([]);
  } finally {
    await server.close();
  }
});

test('A failed stream is counted once on the website and blocks a second dispatch', async ({ page }) => {
  const { server, origin } = await companion();
  try {
    await fixtureSite(page, origin);
    let attempts = 0;
    await page.context().route(origin + '/api/studio/codex', (route) => {
      attempts++;
      return route.fulfill({
        status: 502,
        headers: {
          'X-Trace-Usage': JSON.stringify({
            at: new Date().toISOString(),
            status: 'error',
            input: 352,
            output: 110,
          }),
        },
        json: { error: 'Поток остановлен' },
      });
    });
    await page.goto(web + '?view=studio');
    await button(page, 'Открыть пример').click();
    await setup(page, origin);
    await page.getByText(/Ограничения запроса/).click();
    await page.getByLabel('Запросы за 24 ч').selectOption('1');
    await page.getByPlaceholder('Что изменить в архитектуре?').fill('Новая очередь');
    await button(page, 'Проверить запрос').click();
    const open = page.waitForEvent('popup');
    await button(page, 'Подтвердить в TRACE').click();
    const popup = await open;
    await button(popup, 'Отправить агенту').click();
    await expect(popup.getByRole('alert')).toHaveText('Поток остановлен');
    await expect(page.locator('.usage')).toContainText('352 / 110');
    await button(popup, 'Вернуться в Studio').click();
    await expect(page.getByText(/Ограничения запроса/)).toContainText('1 из 1');
    await button(page, 'Проверить запрос').click();
    await expect(button(page, 'Подтвердить в TRACE')).toBeDisabled();
    await expect(page.getByRole('dialog')).toContainText('Достигнут предел');
    expect(attempts).toBe(1);
  } finally {
    await server.close();
  }
});

test('Moving from the review to Studio preserves the selected snapshot and returns to the same test', async ({
  page,
}) => {
  const { server, origin } = await companion();
  try {
    const { calls, unexpected } = await fixtureSite(page, origin);
    await page.goto(web);
    await button(page, 'Ревью кода').click();
    await page.getByRole('link', { name: 'Найти ошибку в коде' }).click();
    await page.getByLabel('Версия отчёта').selectOption('1');
    await page.getByRole('link', { name: 'Studio', exact: true }).click();
    await expect(page.locator('.studioIntro')).toContainText('cashback-service · Ошибка на границе');
    await button(page, 'Исходный тест').click();
    await expect(page.locator('.pathTrack')).toContainText('50 ₽');
    await button(page, 'Ошибка на границе').click();
    await expect(page.locator('.pathTrack')).toContainText('decline');
    await setup(page, origin);
    await expect(button(page, 'charge')).toBeVisible();
    await expect(button(page, 'inclusive boundary')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Вернуться в TRACE' })).toHaveAttribute(
      'href',
      '?exercise=1',
    );
    await expect(button(page, 'signup')).toHaveCount(0);
    await button(page, 'Код').click();
    await expect(page.locator('article pre')).toContainText('n === 1000');
    await page.getByRole('link', { name: 'Ревью TRACE' }).click();
    await expect(page.getByRole('heading', { name: 'Проверка не прошла' })).toBeVisible();
    expect(calls).toHaveLength(0);
    expect(unexpected).toEqual([]);
  } finally {
    // Chromium can retain a speculative connection to the companion after returning.
    await page.close();
    server.server.closeAllConnections();
    await server.close();
  }
});

test('Studio keeps the code, graph and canvas drafts of different review projects separate', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  const { calls, unexpected } = await fixtureSite(page, 'http://127.0.0.1:4317');
  const memo = button(page, 'Заметка Только формат ID');
  for (const [index, project, version, symbol, fragment, edges] of [
    [5, 'id-format', 2, 'ID prefix', '() => {}', 0],
    [4, 'id-format', 1, 'ID prefix', 'expect(format(4))', 1],
    [7, 'path-utils', 2, 'normalizePath', 'value.slice(0, -1)', 1],
    [6, 'path-utils', 1, 'normalizePath', 'return path.trim()', 1],
  ] as const) {
    await page.goto(web + '?exercise=' + index);
    await page.getByRole('link', { name: 'Studio', exact: true }).click();
    await expect(page.locator('.studioIntro')).toContainText(project + ' · версия ' + version);
    await expect(page.locator('.studioIntro')).not.toContainText('кешбэк');
    await button(page, 'Открыть холст без подключения').click();
    await expect(page.locator('.canvas .node')).toHaveCount(2);
    await expect(page.locator('.canvas .edges .hit')).toHaveCount(edges);
    await expect(button(page, 'charge')).toHaveCount(0);
    await expect(memo).toHaveCount(0);
    if (index === 5) {
      await button(page, 'Добавить заметку').click();
      await page.getByLabel('Текст заметки').fill('Только формат ID');
      await button(page, 'Сохранить заметку').click();
      await expect(memo).toBeVisible();
    }
    await button(page, 'Открыть код ' + symbol).click();
    await expect(page.locator('article pre')).toContainText(fragment);
    await page.getByRole('link', { name: 'Ревью TRACE' }).click();
    await expect(page).toHaveURL(web + '?exercise=' + index);
    await expect(page.getByLabel('Версия отчёта')).toHaveValue(String(index));
  }
  await page.goto(web + '?view=studio&exercise=5');
  await button(page, 'Открыть холст без подключения').click();
  await expect(memo).toBeVisible();
  expect({ calls, unexpected }).toEqual({ calls: [], unexpected: [] });
});

test('Studio returns to the chosen code comparison without forwarding unrelated parameters', async ({ page }) => {
  await fixtureSite(page, 'http://127.0.0.1:4317');
  await page.goto(web + '?exercise=3&base=previous');
  await page.getByRole('link', { name: 'Studio', exact: true }).click();
  await expect(page.getByRole('link', { name: 'К ревью' })).toHaveAttribute('href', '?exercise=3&base=previous');
  await button(page, 'Открыть холст без подключения').click();
  await page.getByRole('link', { name: 'Ревью TRACE' }).click();
  await expect(page).toHaveURL(web + '?exercise=3&base=previous');
  await page.goto(web + '?view=studio&exercise=7&base=previous&private=test');
  await expect(page.getByRole('link', { name: 'К ревью' })).toHaveAttribute('href', '?exercise=7');
});
