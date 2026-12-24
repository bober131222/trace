import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import Fastify from 'fastify';
import serve from '@fastify/static';

const answer = {
  message: 'Добавлена очередь',
  nodes: [{ id: 'q', kind: 'queue', name: 'enqueue', file: 'jobs.ts' }],
  edges: [
    { from: 'n2', to: 'q' },
    { from: 'q', to: 'n3' },
  ],
  removeEdges: [{ from: 'n2', to: 'n3' }],
};
test('Public Studio can exchange compact JSON with a personal chat without contacting a provider', async ({
  page,
}) => {
  const app = Fastify();
  await app.register(serve, { root: resolve('.trace/site') });
  const url = await app.listen({ host: '127.0.0.1', port: 0 });
  try {
    const network: string[] = [];
    page.on('request', (req) => {
      if (!req.url().startsWith(url + '/') || req.url().startsWith(url + '/api/') || req.method() !== 'GET')
        network.push(req.url());
    });
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(url + '/?view=studio');
    const modes = page.getByLabel('Режим помощника');
    await expect(modes).toHaveValue('template');
    await modes.selectOption('manual');
    const message = page.getByPlaceholder('Что изменить в архитектуре?');
    await message.fill('Добавь очередь перед sendEmail');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('Проверить запрос').click();
    const preview = page.getByLabel('Текст запроса');
    await expect(preview).toHaveValue(/sendEmail/);
    expect(await preview.inputValue()).not.toMatch(/saveUser|createSession|async function/);
    await expect(page.getByRole('link', { name: 'ChatGPT' })).toHaveAttribute(
      'href',
      'https://chatgpt.com/',
    );
    const paste = page.getByLabel('Ответ чата в JSON');
    await paste.fill('oops');
    await button('Показать на холсте').click();
    await expect(page.getByRole('alert')).toBeVisible();
    await paste.fill(JSON.stringify(answer));
    await button('Показать на холсте').click();
    await button('Применить').click();
    await expect(button('enqueue')).toBeVisible();
    await page.locator('.agent').filter({ hasText: 'Разработчик' }).click();
    await expect(modes).toHaveValue('template');
    await modes.selectOption('manual');
    await expect(message).toHaveValue('');
    await message.fill('x'.repeat(4100));
    await button('Проверить запрос').click();
    await expect(page.getByRole('alert')).toContainText('Превышен предел');
    await expect(button('Скопировать')).toHaveCount(0);
    expect(network).toEqual([]);
  } finally {
    await app.close();
  }
});
