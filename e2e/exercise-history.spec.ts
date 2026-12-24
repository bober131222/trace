import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import Fastify from 'fastify';
import serve from '@fastify/static';

const app = Fastify();
let origin: string;

test.beforeAll(async () => {
  await app.register(serve, { root: resolve('.trace/site') });
  origin = await app.listen({ host: '127.0.0.1', port: 0 });
});

test.afterAll(async () => { await app.close(); });

test('public review keeps notes, decisions and the selected attempt across reloads', async ({ page }) => {
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const note = page.getByRole('textbox', { name: 'Заметка к этой версии' });
  await page.goto(origin + '/?exercise=2');
  await expect(button('Одобрить')).toBeDisabled();
  await note.fill('Вернуть 50 ₽ при оплате ровно 1 000 ₽');
  await button('На доработку').click();
  await expect(button('На доработку')).toHaveAttribute('aria-pressed', 'true');
  await button('Далее · Исправление').click();
  await expect(page).toHaveURL(origin + '/?exercise=3');
  await expect(note).toHaveValue('');
  await button('Одобрить').click();
  await note.fill('Порог исправлен');
  await page.reload();
  await expect(button('Исправление')).toHaveAttribute('aria-pressed', 'true');
  await expect(button('Одобрить')).toHaveAttribute('aria-pressed', 'true');
  await expect(note).toHaveValue('Порог исправлен');
  await page.getByText('История ревью · 2').click();
  await page.getByRole('button', { name: /Тест изменён · На доработку/ }).click();
  await expect(note).toHaveValue('Вернуть 50 ₽ при оплате ровно 1 000 ₽');
  await expect(button('На доработку')).toHaveAttribute('aria-pressed', 'true');
  await button('На доработку').click();
  await note.clear();
  await page.reload();
  await expect(note).toHaveValue('');
  await expect(button('На доработку')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByText('История ревью · 1')).toBeVisible();
});

test('blocked storage keeps edits in memory and shows a warning on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() { throw new DOMException('Storage blocked', 'SecurityError'); },
    });
  });
  await page.goto(origin + '/?exercise=2');
  const note = page.getByRole('textbox', { name: 'Заметка к этой версии' });
  await note.fill('Важно проверить сумму');
  await expect(page.getByText(/Сохранить не удалось/)).toBeVisible();
  await page.getByRole('button', { name: 'Далее · Исправление' }).click();
  await page.getByRole('button', { name: 'Тест изменён', exact: true }).click();
  await expect(note).toHaveValue('Важно проверить сумму');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('two tabs independently edit a legacy note and decision even with delayed storage events', async ({
  page, context,
}) => {
  const url = origin + '/?exercise=2';
  await page.goto(url);
  await page.evaluate(() => localStorage.setItem('trace:cashback-review:v1:2', JSON.stringify({
    note: 'Старая заметка', decision: 'На доработку',
  })));
  const other = await context.newPage();
  // Register before the app so browser-specific target listener order cannot
  // deliver an event to React before the delay takes effect. Reload restores it.
  await other.addInitScript(() => {
    if (sessionStorage.getItem('delayed')) return;
    sessionStorage.setItem('delayed', '1');
    window.addEventListener('storage', (event) => event.stopImmediatePropagation());
  });
  await Promise.all([page.reload(), other.goto(url)]);
  const note = page.getByLabel('Заметка к этой версии');
  const otherNote = other.getByLabel('Заметка к этой версии');
  const button = { name: 'На доработку', exact: true };
  await expect(note).toHaveValue('Старая заметка');
  await expect(other.getByRole('button', button)).toHaveAttribute('aria-pressed', 'true');

  // A stale tab must write only the clicked field, even before receiving the new note.
  await note.fill('Новая заметка');
  await expect(otherNote).toHaveValue('Старая заметка');
  await other.getByRole('button', button).click();
  await expect(page.getByRole('button', button)).toHaveAttribute('aria-pressed', 'false');
  await expect(note).toHaveValue('Новая заметка');
  await other.reload();
  await expect(otherNote).toHaveValue('Новая заметка');
  await expect(other.getByRole('button', button)).toHaveAttribute('aria-pressed', 'false');
  await otherNote.clear();
  await expect(note).toHaveValue('');
  await page.reload();
  await expect(note).toHaveValue('');
});
