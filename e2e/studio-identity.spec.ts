import { test, expect } from '@playwright/test';
import { button, fixtureSite, web } from './studio-connect.js';

test.use({ viewport: { width: 393, height: 660 }, hasTouch: true });

test('На телефоне можно выбрать любой сервис и увидеть кнопку подключения без прокрутки', async ({
  page,
}) => {
  const { calls, unexpected } = await fixtureSite(page, 'http://127.0.0.1:4317');
  await page.goto(web + '?view=studio&provider=invalid');
  await expect(button(page, 'Продолжить с ChatGPT')).toBeVisible();
  const marks = page.locator('.providerChoices img');
  await expect(marks).toHaveCount(4);
  await marks.evaluateAll(async (items) => {
    await document.fonts.ready;
    await Promise.all(items.map((img) => (img as HTMLImageElement).decode()));
  });
  const group = page.getByRole('group', { name: 'Сервисы' });
  for (const name of ['Codex', 'Ollama', 'ChatGPT', 'Claude Code']) {
    const option = group.getByRole('button', { name: new RegExp(name) });
    await option.click();
    await expect(option).toHaveAttribute('aria-pressed', 'true');
    await expect(group.locator('[aria-pressed=true]')).toHaveCount(1);
    const action = button(page, name === 'ChatGPT' ? 'Продолжить с ChatGPT' : 'Подключить ' + name);
    await expect(action).toBeInViewport({ ratio: 1 });
    expect(await page.locator('.setup').evaluate((el) => el.scrollTop)).toBe(0);
  }
  await expect(page.getByText(/ANTHROPIC_API_KEY/)).toBeInViewport();
  await page.setViewportSize({ width: 320, height: 568 });
  await expect(button(page, 'Подключить Claude Code')).toBeInViewport({ ratio: 1 });
  await button(page, 'Как запустить?').click();
  await expect(page.getByRole('link', { name: 'Скачайте ZIP' })).toBeVisible();
  expect(await page.locator('.setup').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect({ calls, unexpected }).toEqual({ calls: [], unexpected: [] });
});

test('Ссылка на Studio переносит только сервис и упражнение, без подключения и отправки кода', async ({
  page,
}) => {
  const { calls, unexpected } = await fixtureSite(page, 'http://127.0.0.1:4317');
  await page
    .context()
    .grantPermissions(['clipboard-write', 'clipboard-read'], { origin: new URL(web).origin });
  await page.goto(web + '?view=studio&exercise=2&private=example&port=1111#fragment');
  await page.getByRole('button', { name: /Claude Code/ }).click();
  await button(page, 'Скопировать ссылку').click();
  const read = () => page.evaluate(() => navigator.clipboard.readText());
  const link = web + '?view=studio&exercise=2&provider=claude';
  await expect.poll(read).toBe(link);
  await page.goto(link);
  await expect(button(page, 'Подключить Claude Code')).toBeVisible();
  await expect(page.getByRole('link', { name: 'К ревью' })).toHaveAttribute('href', '?exercise=2');
  await button(page, 'Скопировать команду').click();
  await expect.poll(read).toBe('node scripts/connect.mjs');
  expect({ calls, unexpected }).toEqual({ calls: [], unexpected: [] });
});

test('Без доступа к буферу обмена Studio оставляет ссылку для ручного копирования', async ({ page }) => {
  const { calls, unexpected } = await fixtureSite(page, 'http://127.0.0.1:4317');
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
  await page.goto(web + '?view=studio&exercise=invalid&provider=ollama');
  await button(page, 'Скопировать ссылку').click();
  const field = page.getByLabel('Ссылка на Studio');
  await expect(field).toHaveValue(web + '?view=studio&provider=ollama');
  await page.getByRole('button', { name: /Установленный Codex CLI/i }).click();
  await expect(field).toHaveCount(0);
  await button(page, 'Скопировать ссылку').click();
  await expect(field).toHaveValue(web + '?view=studio&provider=codex');
  expect({ calls, unexpected }).toEqual({ calls: [], unexpected: [] });
});
