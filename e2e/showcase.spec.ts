import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import Fastify from 'fastify';
import serve from '@fastify/static';

test('the published exercise works without API requests or uploading code', async ({ page }) => {
  const app = Fastify();
  await app.register(serve, { root: resolve('.trace/site') });
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });
  const calls: string[] = [];
  page.on('request', (req) => {
    if (
      req.method() !== 'GET' ||
      (!req.url().startsWith(origin + '/') && !req.url().startsWith('data:')) ||
      req.url().includes('/api/')
    )
      calls.push(req.url());
  });
  try {
    await page.goto(origin);
    const title = (name: string) => page.getByRole('heading', { name, exact: true });
    const press = (name: string) => page.getByRole('button', { name, exact: true }).click();
    await expect(title('Что изменил ИИ в коде?')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Разобрать изменения' })).toBeInViewport();
    const before = page.locator('.storyComparison code');
    await press('Было');
    await expect(before).toHaveText('expect(charge(1000)).toBe(50)');
    await press('Сравнить с прежним тестом');
    await expect(page.getByText('Прежний тест упал')).toBeVisible();
    await press('Стало');
    await expect(page.getByText('Прежний тест упал')).toHaveCount(0);
    await expect(before).toHaveText('expect(charge(1000)).toBe(0)');
    await page.getByRole('link', { name: 'Разобрать изменения' }).click();
    const code = page.locator('.rv-code');
    await expect(title('Новый тест прошёл, прежний упал')).toBeVisible();
    await expect(code).toContainText('n === 1000');
    await expect(page.locator('.rv-criterion')).toContainText('toBe(50)');
    await expect(page.locator('.rv-criterion')).toContainText('toBe(0)');
    await press('entry.test.ts:3');
    await expect(code).toContainText('toBe(50)');
    await expect(code).toContainText('toBe(0)');
    const probe = page.getByRole('region', { name: 'Расчёт кешбэка' });
    await page.getByText('Проверить сумму', { exact: true }).click();
    await expect(probe).toContainText('Было 50 ₽ · Сейчас 0 ₽');
    await press('999');
    await expect(probe).toContainText('Было 0 ₽ · Сейчас 0 ₽');
    await press('1 001');
    await expect(probe).toContainText('Было 50,05 ₽ · Сейчас 50,05 ₽');
    const amount = probe.getByLabel('Сумма покупки, ₽');
    await amount.fill('xyz');
    await expect(amount).toHaveAttribute('aria-invalid', 'true');
    await expect(probe).not.toContainText('Начисление совпало');
    await amount.fill('10000000');
    await expect(amount).toHaveValue('10000000');
    await expect(amount).toHaveAttribute('aria-invalid', 'true');
    await amount.fill('3500');
    await expect(probe).toContainText('Было 175 ₽ · Сейчас 175 ₽');
    await press('1 000');
    await press('Показать условие в коде');
    await expect(code).toContainText('n === 1000');
    await press('Вызов charge() → decline(), Добавлено, entry.ts:3');
    await expect(code).toContainText('n === 1000');
    await expect(page.getByRole('button', { name: 'Принять результат' })).toHaveCount(0);
    await page.getByLabel('Версия отчёта').selectOption('3');
    await expect(title('Тесты прошли')).toBeVisible();
    await expect(code).toContainText('n < 1000');
    await page.getByText('Проверить сумму', { exact: true }).click();
    await expect(probe).toContainText('Было 50 ₽ · Сейчас 50 ₽');
    await page.getByLabel('Версия отчёта').selectOption('0');
    await expect(title('Результат принят')).toBeVisible();
    await page.getByLabel('Версия отчёта').selectOption('1');
    await expect(title('Проверка не прошла')).toBeVisible();
    await expect(page.locator('input[type=file]')).toHaveCount(0);
    await page.getByRole('link', { name: 'План и вызовы' }).click();
    await press('Утвердить план');
    await press('Ошибка на границе');
    await press('Запустить проверку');
    await expect(page.getByText('Вызов пропущен')).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: /^История/ }).click();
    await press('Открыть отчёт №1');
    await expect(page.getByRole('button', { name: 'Ошибка на границе', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText('Вызов пропущен')).toBeVisible();
    expect(calls).toEqual([]);
  } finally {
    await app.close();
  }
});
