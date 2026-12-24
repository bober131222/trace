import { expect, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { connector } from '../src/studio-service.js';

export const web = 'https://bober131222.github.io/trace/';
export const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

export async function companion() {
  const server = await connector({ database: ':memory:', ui: resolve('dist') });
  const origin = await server.listen({ host: '127.0.0.1', port: 0 });
  return { server, origin };
}

// Intercept the published origin with the EXACT static bundle. A real loopback
// HTTP server supplies the local popup. No login or model is contacted.
export async function fixtureSite(page: Page, origin: string) {
  const calls: Array<{ model: string; prompt: string; requestLimit: number }> = [];
  const context = page.context();
  const unexpected: string[] = [];
  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.url().startsWith(web) && req.method() === 'GET') {
      const path = url.pathname.slice('/trace/'.length);
      if (!path || /^assets\/[a-zA-Z0-9._-]+$/.test(path))
        return route.fulfill({ path: resolve('.trace/site', path || 'index.html') });
    }
    if (url.origin === origin) {
      if (url.pathname === '/api/studio/codex/session')
        return route.fulfill({
          json: {
            ready: true,
            models: [
              { id: 'sample-fast', name: 'Test Fast' },
              { id: 'sample-other', name: 'Test Other' },
            ],
          },
        });
      if (url.pathname === '/api/studio/codex' && req.method() === 'POST') {
        const data = req.postDataJSON();
        calls.push(data);
        const content = JSON.stringify({
          message: 'Предложена очередь',
          nodes: [{ name: 'enqueue', id: 'q', kind: 'queue', file: 'jobs.ts' }],
          edges: [
            { from: 'n2', to: 'q' },
            { from: 'q', to: 'n3' },
          ],
          removeEdges: [{ from: 'n2', to: 'n3' }],
        });
        return route.fulfill({ json: { content, input: 301, output: 50 } });
      }
      if (
        req.method() === 'GET' &&
        (url.pathname === '/' || url.pathname.startsWith('/assets/') || url.pathname === '/api/workspace')
      )
        return route.continue();
    }
    unexpected.push(url.origin + url.pathname);
    return route.abort();
  });
  return { calls, unexpected };
}
export async function setup(page: Page, origin: string, project = false) {
  await page.getByRole('button', { name: /Codex.*установленный/i }).click();
  await page.locator('.guide summary').click();
  await page.getByLabel('Порт TRACE').fill(new URL(origin).port);
  const popup = page.waitForEvent('popup');
  await button(page, 'Подключить Codex').click();
  const local = await popup;
  await button(local, 'Передать список моделей').click();
  const next = button(page, project ? 'Перейти к проекту' : 'Открыть Studio');
  await expect(next).toBeDisabled();
  await page.getByLabel('Модель', { exact: true }).selectOption('sample-fast');
  await next.click();
  if (project) {
    await expect(page.locator('.projectPicker')).toBeVisible();
    return;
  }
  await expect(page.locator('.app')).toBeVisible();
}
export async function submit(page: Page) {
  await page.getByPlaceholder('Что изменить в архитектуре?').fill('Добавь очередь');
  await button(page, 'Проверить запрос').click();
  const open = page.waitForEvent('popup');
  await button(page, 'Подтвердить в TRACE').click();
  const local = await open;
  await button(local, 'Отправить агенту').click();
  await expect(button(page, 'Отклонить')).toBeVisible();
}
