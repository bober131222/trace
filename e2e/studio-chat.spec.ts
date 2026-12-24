import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import { button, companion, fixtureSite, setup, web } from './studio-connect.js';

test('Website requires a connected agent, sends only after local confirmation and never calls cloud endpoints', async ({
  page,
}) => {
  const { server, origin } = await companion();
  try {
    const { calls, unexpected } = await fixtureSite(page, origin);
    await page.goto(web + '?view=studio');
    await expect(page.getByRole('heading', { name: 'Подключите агента' })).toBeVisible();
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
