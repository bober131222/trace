import { test, expect } from '@playwright/test';
import { button, companion, fixtureSite, web } from './studio-connect.js';

test('Старое окно TRACE закрывается, повтор на другом порту доходит до входа ChatGPT', async ({
  page,
  context,
}) => {
  const { server, origin } = await companion();
  try {
    const { calls, unexpected } = await fixtureSite(page, origin);
    await context.route('http://127.0.0.1:4317/**', (route) =>
      route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: '<p>Нет связи с TRACE. Повторяем подключение…</p>',
      }),
    );
    await context.route(origin + '/api/studio/chatgpt/session', (route) =>
      route.fulfill({ json: { ready: false, models: [] } }),
    );
    await page.goto(web + '?view=studio&provider=chatgpt');
    const old = page.waitForEvent('popup');
    await button(page, 'Продолжить с ChatGPT').click();
    const legacy = await old;
    await expect(legacy.getByText('Нет связи с TRACE', { exact: false })).toBeVisible();
    await expect(page.getByRole('alert')).toContainText('4317', { timeout: 14000 });
    await expect.poll(() => legacy.isClosed()).toBe(true);
    await page.setViewportSize({ width: 320, height: 660 });
    await button(page, 'Выбрать порт 4318').click();
    const field = page.getByLabel('Порт TRACE');
    await expect(field).toHaveValue('4318');
    await expect(page.locator('.commandLine code')).toHaveText('node scripts/connect.mjs --port 4318');
    expect(await page.locator('.setup').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    const retry = button(page, 'Повторить подключение');
    await field.fill('65536');
    await expect(retry).toBeDisabled();
    await expect(button(page, 'Скопировать команду')).toHaveCount(0);
    await field.fill(new URL(origin).port);
    const next = page.waitForEvent('popup');
    await retry.click();
    const local = await next;
    await expect(button(local, 'Продолжить с ChatGPT')).toBeVisible();
    await button(local, 'Отмена').click();
    await expect(button(page, 'Продолжить с ChatGPT')).toBeVisible();
    expect({ calls, unexpected }).toEqual({ calls: [], unexpected: [] });
  } finally {
    await server.close();
  }
});

test('Заблокированное окно не оставляет пользователя в ожидании', async ({ page }) => {
  const { calls, unexpected } = await fixtureSite(page, 'http://127.0.0.1:4317');
  await page.addInitScript(() => {
    window.open = () => null;
  });
  await page.goto(web + '?view=studio&provider=chatgpt');
  await button(page, 'Продолжить с ChatGPT').click();
  await expect(page.getByRole('alert')).toContainText('Разрешите всплывающие окна');
  await button(page, 'На главную').click();
  await expect(page).toHaveURL(web);
  await page.reload();
  await expect(button(page, 'Карта GitHub')).toBeVisible();
  expect({ calls, unexpected }).toEqual({ calls: [], unexpected: [] });
});

test('Локальное окно восстанавливается после недоступного API и распознаёт сервер подключения', async ({
  page,
}) => {
  const { server, origin } = await companion();
  try {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const workspace = origin + '/api/workspace';
    await page.route(workspace, (r) => r.fulfill({ status: 503, body: 'Unavailable' }));
    await page.goto(origin + '/index.html');
    await expect(page.getByRole('alert')).toContainText('Локальный TRACE не отвечает');
    await expect(page.getByRole('link', { name: 'Посмотреть карту GitHub без установки', exact: true })).toHaveAttribute(
      'href',
      web + '?view=studio&github=1',
    );
    await page.unroute(workspace);
    await button(page, 'Повторить подключение').click();
    await expect(page).toHaveURL(origin + '/?view=connect');
    await expect(page.getByRole('heading', { name: 'TRACE запущен' })).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    // The redirected page is still open, and Chromium may keep a speculative
    // loopback socket alive. Release the client before draining this fixture.
    await page.close();
    server.server.closeAllConnections();
    await server.close();
  }
});

test('Карта кешбэка открывается без локального TRACE и подключения к агенту', async ({ page }) => {
  const { calls, unexpected } = await fixtureSite(page, 'http://127.0.0.1:4317');
  await page.goto(web + '?view=studio&exercise=2');
  await button(page, 'Открыть холст без подключения').click();
  await expect(button(page, 'charge')).toBeVisible();
  await expect(page.getByRole('link', { name: /Ревью TRACE/ })).toHaveAttribute('href', '?exercise=2');
  expect({ calls, unexpected }).toEqual({ calls: [], unexpected: [] });
});

test('Заблокированное подключение не мешает открыть проект на GitHub', async ({ page }) => {
  const { calls, unexpected } = await fixtureSite(page, 'http://127.0.0.1:4317');
  await page
    .context()
    .route('https://trace-github-connect.danilashmachilin.chatgpt.site/config', (r) =>
      r.fulfill({ json: {} }),
    );
  await page.addInitScript(() => {
    window.open = () => null;
  });
  await page.goto(web + '?view=studio&provider=chatgpt');
  await button(page, 'Продолжить с ChatGPT').click();
  await expect(page.getByRole('alert')).toContainText('Разрешите всплывающие окна');
  await button(page, 'Открыть проект с GitHub без установки').click();
  await expect(page).toHaveURL(web + '?view=studio&github=1');
  await expect(page.locator('#ghSource')).toBeVisible();
  expect({ calls, unexpected }).toEqual({ calls: [], unexpected: [] });
});
