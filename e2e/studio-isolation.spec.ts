import { test, expect } from '@playwright/test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { server } from '../src/api.js';
import { createDemo } from '../src/demo.js';

test.use({ viewport: { width: 1440, height: 920 } });

test('A profile cannot send code or a draft to another account or provider', async ({ page }) => {
  test.setTimeout(75_000);
  const temp = await mkdtemp(join(tmpdir(), 'trace-studio-isolation-'));
  try {
    const project = await createDemo(temp);
    await writeFile(
      join(project, 'orders.ts'),
      "export function createOrder(){ function nested(){return 'NESTED_ONLY'} return notify() } " +
        "export function notify(){ return 'HIDDEN_ONLY' }",
    );
    const app = await server({ project, database: join(temp, 'db.sqlite'), ui: resolve('dist') });
    try {
      const origin = await app.listen({ host: '127.0.0.1', port: 0 });
      let revision = 1;
      const sent: { revision: number; prompt: string }[] = [];
      await page.route('**/*', (route) => {
        const req = route.request();
        if (!req.url().startsWith(origin)) return route.abort();
        const path = new URL(req.url()).pathname;
        if (path === '/api/studio/chatgpt/session')
          return route.fulfill({
            json: {
              ready: true,
              revision,
              active: 'a' + revision,
              accounts: [{ id: 'a' + revision, label: 'Synthetic ' + revision }],
              models: [{ id: 'fast', name: 'Fast' }],
            },
          });
        if (path === '/api/studio/models') return route.fulfill({ json: ['local'] });
        if (path === '/api/studio/chatgpt') {
          sent.push(req.postDataJSON());
          return route.fulfill({ status: 403, json: { error: 'No real dispatch' } });
        }
        if (/^\/api\/studio\/(chatgpt|models|ask|claude|codex)/.test(path)) return route.abort();
        return route.continue();
      });

      const button = (name: string) => page.getByRole('button', { name, exact: true });
      const profile = (name: string) => page.locator('.agent').filter({ hasText: name });
      const code = page.getByLabel('Включить фрагменты кода');
      const prompt = page.getByPlaceholder('Что изменить в архитектуре?');
      const check = button('Проверить запрос');
      const choose = async (local = false) => {
        if (local)
          await page
            .locator('.providerChoices')
            .getByRole('button', { name: /Ollama/ })
            .click();
        await button(local ? 'Подключить Ollama' : 'Продолжить с ChatGPT').click();
        if (revision === 1 && !local) await button('Понятно').click();
        await page.getByLabel('Модель', { exact: true }).selectOption(local ? 'local' : 'fast');
        await button('Открыть Studio').click();
        await expect(page.locator('.canvas')).toBeVisible();
      };

      await page.goto(origin + '/?view=studio');
      await choose();
      await page.getByRole('switch', { name: 'createOrder orders.ts', exact: true }).click();
      await code.check();
      await prompt.fill('Review Order');
      await check.click();
      const preview = await page.getByLabel('Текст запроса').inputValue();
      expect(preview).toContain('return notify()');
      expect(preview).not.toMatch(/HIDDEN_ONLY|NESTED_ONLY/);
      await button('Отправить агенту').click();
      await expect(page.getByText('No real dispatch')).toBeVisible();
      expect(sent).toMatchObject([{ revision: 1, prompt: preview }]);

      await profile('Разработчик').click();
      await expect(code).not.toBeChecked();
      await expect(prompt).toHaveValue('');
      revision = 2;
      await button('Сменить агента').click();
      await choose();
      await profile('Архитектор').click();
      await expect(check).toBeDisabled();
      await expect(code).toBeDisabled();
      await expect(code).not.toBeChecked();
      await button('Сменить агента').click();
      await choose();
      await expect(prompt).toHaveValue('');
      await expect(page.getByLabel('Прежний черновик')).toHaveValue('Review Order');

      await profile('Разработчик').click();
      await button('Сменить агента').click();
      await choose(true);
      await prompt.fill('LOCAL ONLY');
      await page.reload();
      await choose();
      await profile('Разработчик').click();
      await expect(page.locator('.assistant h3')).toHaveText('Ollama');
      await expect(prompt).toHaveValue('LOCAL ONLY');
      await expect(check).toBeDisabled();
      await button('Сменить агента').click();
      await choose(true);
      await expect(prompt).toHaveValue('LOCAL ONLY');
      await expect(check).toBeEnabled();
      await expect(code).not.toBeChecked();
      expect(sent).toHaveLength(1);
    } finally {
      await app.close();
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
