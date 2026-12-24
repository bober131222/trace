import { test, expect, type Page } from '@playwright/test';
import { web, button, fixtureSite } from './studio-connect.js';
import { createHash } from 'node:crypto';

const service = 'https://trace-github-connect.danilashmachilin.chatgpt.site';
const commit = 'abcde12345'.repeat(4);
const tree = '76543210'.repeat(5);
const token = 'ghu_trace_placeholder';
const app = { clientId: 'Iv1.test', slug: 'trace-test' };
const repo = { full_name: 'space/map', private: false, default_branch: 'main' };
const entry = "import {ping} from './fn';\nexport function execute(){return ping()}";
const fn = "export function ping(){return 'SOURCE_PRIVATE'}";
async function fixture(page: Page, login = false) {
  const result = await fixtureSite(page, 'http://127.0.0.1:4317');
  const api = 'https://api.github.com';
  const base = api + '/repos/space/map';
  const desc = { ...repo, private: login };
  const data = new Map<string, unknown>([
    [api + '/user', { login: 'space' }],
    [api + (login ? '/user' : '/users/space') + '/repos?per_page=50&page=1&sort=updated', [desc]],
    [base, desc],
    [base + '/commits?sha=main&per_page=1', [{ sha: commit, commit: { tree: { sha: tree } } }]],
    [
      base + '/git/trees/' + tree + '?recursive=1',
      {
        sha: tree,
        truncated: false,
        tree: [
          { path: 'src/main.ts', size: entry.length, sha: commit, type: 'blob', mode: '100644' },
          { path: 'src/fn.ts', size: fn.length, sha: tree, type: 'blob', mode: '100644' },
          { path: 'src/secret.ts', size: 55, sha: 'a'.repeat(40), type: 'blob', mode: '100644' },
        ],
      },
    ],
  ]);
  const leaked: string[] = [];
  const exchanges: string[] = [];
  page.context().on('request', (req) => {
    if (
      req.url().includes(token) ||
      req.postData()?.includes(token) ||
      req.postData()?.includes('SOURCE_PRIVATE') ||
      (req.headers().authorization && !req.url().startsWith(api + '/'))
    )
      leaked.push(req.url());
  });
  await page.context().route(service + '/**', async (route) => {
    const req = route.request();
    if (req.url() === service + '/config') return route.fulfill({ json: login ? app : {} });
    if (req.url() === service + '/exchange') {
      const { code, verifier } = req.postDataJSON();
      expect(code).toBe('auth-code');
      exchanges.push(createHash('sha256').update(verifier).digest('base64url'));
      return route.fulfill({ json: { token, slug: app.slug } });
    }
    return route.abort();
  });
  await page.context().route(api + '/**', async (route) => {
    const req = route.request();
    expect(req.headers().authorization).toBe(login ? 'Bearer ' + token : undefined);
    if (data.has(req.url())) return route.fulfill({ json: data.get(req.url()) });
    if (login && [tree, commit].some((sha) => req.url() === base + '/git/blobs/' + sha))
      return route.fulfill({ body: req.url().endsWith(commit) ? entry : fn });
    return route.fallback();
  });
  if (!login)
    await page
      .context()
      .route('https://raw.githubusercontent.com/space/map/' + commit + '/src/**', (route) =>
        route.fulfill({ body: route.request().url().endsWith('fn.ts') ? fn : entry }),
      );
  return { ...result, leaked, exchanges };
}
for (const login of [false, true])
  test(
    'Карта GitHub без локального TRACE · ' + (login ? 'с входом' : 'открытый профиль'),
    async ({ page }) => {
      test.setTimeout(65000);
      const { leaked, calls, unexpected, exchanges } = await fixture(page, login);
      await page.setViewportSize({ width: login ? 1440 : 375, height: 825 });
      await page.goto(web);
      await button(page, 'Карта GitHub').click();
      await expect(page.getByText(/Код и тесты здесь не запускаются/)).toBeVisible();
      await expect(page.getByRole('link', { name: 'Как запустить ревью локально' }))
        .toHaveAttribute('href', /docs\/project-review\.md$/);
      if (login) {
        let challenge = '';
        await page.context().route('https://github.com/login/oauth/authorize?**', (route) => {
          const params = new URL(route.request().url()).searchParams;
          expect(params.get('client_id')).toBe(app.clientId);
          expect(params.get('code_challenge_method')).toBe('S256');
          expect(params.has('scope')).toBeFalsy();
          challenge = params.get('code_challenge')!;
          // Browser navigations following a route.fulfill 302 bypass Playwright's
          // interception for the next document. A fresh navigation uses our built bundle.
          const target = web + '?view=studio&github=1&code=auth-code&state=' + params.get('state');
          return route.fulfill({
            contentType: 'text/html',
            body: '<script>location.replace(' + JSON.stringify(target) + ')</script>',
          });
        });
        await button(page, 'Войти через GitHub').click();
        await expect(page.getByText('@space')).toBeVisible();
        expect(exchanges).toEqual([challenge]);
        expect(page.url()).toBe(web + '?view=studio&github=1');
      } else {
        await page.getByLabel('Имя владельца или ссылка на репозиторий').fill('space');
        await button(page, 'Найти').click();
      }
      await page.getByRole('button', { name: /space\/map/ }).click();
      const map = page.locator('.projectMap');
      await expect(map).toContainText('2 из 2', { timeout: 25000 });
      await expect(map).toContainText('Без запуска тестов');
      await expect(map.getByRole('link', { name: /abcde12/ })).toHaveAttribute(
        'href',
        'https://github.com/space/map/commit/' + commit,
      );
      await map.getByRole('searchbox').fill('ping');
      await map.getByRole('button', { name: /^ping src/ }).click();
      await button(page, 'Код · execute → ping · 2').click();
      await expect(map.locator('.pmHot')).toContainText('return ping()');
      expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(
        /SOURCE_PRIVATE|space\/map|ghu_trace_placeholder|trace.github.pkce/,
      );
      expect({ leaked, calls, unexpected }).toEqual({ leaked: [], calls: [], unexpected: [] });
    },
  );
test('Чужой state отбрасывается без обмена кода', async ({ page }) => {
  const { exchanges } = await fixture(page, true);
  await page.goto(web + '?view=studio&github=1&code=auth-code&state=forged');
  await expect(page.getByRole('alert')).toContainText('Не удалось завершить вход');
  expect(page.url()).toBe(web + '?view=studio&github=1');
  expect(exchanges).toEqual([]);
});

test('Произвольные расширения, Python и Unreal C++ открываются вместе. ChatGPT без установки не отправляет код', async ({
  page,
}) => {
  test.setTimeout(80000);
  const { calls, unexpected, leaked } = await fixture(page);
  const files = new Map([
    ['Source/Game/Public/FuelTankComponent.h', 'class FuelTankComponent {};'],
    [
      'Source/Game/Private/EngineComponent.cpp',
      '#include "EngineComponent.h"\n#include "FuelTankComponent.h"\n// SOURCE_PRIVATE',
    ],
    ['src/main.py', 'from helper import run'],
    ['src/helper.py', 'def run(): pass'],
    ['bin/run', '#!/usr/bin/env python3'],
    ['schema.unlisted', 'first\nsecond\nthird\nfourth\nfifth\nlast'],
  ]);
  const root = 'https://api.github.com/repos/space/map/git/trees/' + tree + '?recursive=1';
  await page
    .context()
    .route(root, (r) =>
      r.fulfill({
        json: {
          sha: tree,
          truncated: false,
          tree: [...files].map(([path, code]) => ({
            path,
            size: code.length,
            type: 'blob',
            mode: '100644',
            sha: commit,
          })),
        },
      }),
    );
  await page.context().route('https://raw.githubusercontent.com/space/map/' + commit + '/**', (r) =>
    r.fulfill({
      body: files.get(
        r
          .request()
          .url()
          .split(commit + '/')[1],
      )!,
    }),
  );
  await page.addInitScript(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async () => {
          throw Error('denied');
        },
      },
    }),
  );
  await page.goto(web + '?view=studio&github=1');
  await page.locator('#ghSource').fill('https://github.com/space/map');
  await button(page, 'Открыть').click();
  await expect(page.locator('.projectMap')).toContainText('6 из 6', { timeout: 25000 });
  const focus = async (name: string) => {
    await page.getByRole('searchbox').fill(name);
    await page.locator('.pmInventory button').first().click();
  };
  await focus('schema.unlisted');
  await button(page, 'Посмотреть код').click();
  await button(page, 'Показать весь файл').click();
  await expect(page.locator('.pmWhole')).toContainText('last');
  await button(page, 'К фрагменту').click();
  await button(page, 'Закрыть код').click();
  await focus('main.py');
  await button(page, 'Код · main.py → helper.py · 1').click();
  await expect(page.locator('.pmHot')).toContainText('from helper import run');
  await focus('EngineComponent.cpp');
  await button(page, 'Код · EngineComponent.cpp → FuelTankComponent.h · 2').click();
  await expect(page.locator('.pmHot')).toContainText('#include "FuelTankComponent.h"');
  page.once('dialog', (d) => d.accept());
  await button(page, 'На холст с этой связью').click();
  await button(page, 'Выбрать все').click();
  await page.getByLabel('Задача для ChatGPT').fill('Добавь сервис');
  await button(page, 'Подготовить запрос').click();
  const request = page.getByLabel('Текст для ChatGPT');
  expect(await request.inputValue()).toContain('EngineComponent.cpp');
  expect(await request.inputValue()).not.toMatch(/SOURCE_PRIVATE|helper.py|ghu_trace_placeholder/);
  await expect(page.getByRole('link', { name: 'Открыть ChatGPT' })).toHaveAttribute(
    'href',
    'https://chatgpt.com/',
  );
  await button(page, 'Скопировать запрос').click();
  await expect(page.getByText('Скопируйте выделенный текст вручную')).toBeVisible();
  expect(
    await request.evaluate(
      (el: HTMLTextAreaElement) => el.selectionEnd - el.selectionStart === el.value.length,
    ),
  ).toBe(true);
  const answer = page.getByLabel('2. Ответ ChatGPT');
  await answer.fill('bad json');
  await button(page, 'Проверить ответ').click();
  await expect(page.getByRole('alert')).toContainText('JSON');
  await answer.fill(
    JSON.stringify({
      message: 'Добавлен сервис',
      nodes: [{ name: 'FuelService', id: 's', kind: 'service', file: '' }],
      edges: [{ from: 'n1', to: 's' }],
      removeEdges: [],
    }),
  );
  await button(page, 'Проверить ответ').click();
  await button(page, 'Применить').click();
  await expect(button(page, 'FuelService')).toBeVisible();
  expect({ calls, unexpected, leaked }).toEqual({ calls: [], unexpected: [], leaked: [] });
});

test('GitHub с телефона сохраняет поиск по страницам и показывает ошибку без прокрутки', async ({
  page,
}) => {
  await fixture(page);
  await page.setViewportSize({ width: 320, height: 650 });
  const base = 'https://api.github.com/users/space/repos?per_page=50&page=';
  await page
    .context()
    .route(base + '1&sort=updated', (r) =>
      r.fulfill({ json: Array.from({ length: 50 }, (_, i) => ({ ...repo, full_name: 'space/a' + i })) }),
    );
  await page.context().route(base + '2&sort=updated', (r) => r.fulfill({ json: [repo] }));
  await page.goto(web);
  await button(page, 'Карта GitHub').click();
  await expect(page).toHaveURL(web + '?view=studio&github=1');
  await page.reload();
  await page.locator('#ghSource').fill('github.com/space/map/tree/main');
  await button(page, 'Открыть').click();
  await expect(page.getByRole('alert')).toBeInViewport();
  await page.locator('#ghSource').fill('space');
  await button(page, 'Найти').click();
  const search = page.getByLabel('Поиск по списку');
  await search.fill('map');
  await button(page, 'Показать ещё').click();
  await expect(page.locator('.ghRepos button')).toHaveCount(1);
  await expect(search).toHaveValue('map');
  await expect(page.locator('.ghRepos')).toContainText('space/map');
});

test('GitHub и недоступный ChatGPT · выход к той же схеме сохраняет черновик', async ({ page }) => {
  test.setTimeout(60_000);
  const { calls, unexpected, leaked } = await fixture(page);
  await page
    .context()
    .route('http://127.0.0.1:4317/**', (route) =>
      route.fulfill({ body: 'Нет связи с TRACE. Повторяем подключение…' }),
    );
  await page.goto(web + '?view=studio&github=1');
  await page.locator('#ghSource').fill('space/map');
  await button(page, 'Открыть').click();
  const map = page.locator('.projectMap');
  await expect(map).toContainText('2 из 2', { timeout: 25000 });
  await map.getByRole('searchbox').fill('ping');
  await map.getByRole('button', { name: /^ping src/ }).click();
  await button(page, 'Код · execute → ping · 2').click();
  page.once('dialog', (d) => d.accept());
  await button(page, 'На холст с этой связью').click();
  const task = page.getByLabel('Задача для ChatGPT');
  await task.fill('Что вызывает ping?');
  await button(page, 'Подключить локальный TRACE').click();
  const leave = button(page, 'Вернуться к проекту');
  await expect(leave).toBeVisible();
  const opening = page.waitForEvent('popup');
  await button(page, 'Продолжить с ChatGPT').click();
  const popup = await opening;
  await expect(page.getByRole('alert')).toContainText('4317', { timeout: 14000 });
  await expect.poll(() => popup.isClosed()).toBe(true);
  await page.setViewportSize({ width: 375, height: 660 });
  await expect(leave).toBeInViewport();
  await leave.click();
  await page.setViewportSize({ width: 1280, height: 780 });
  await expect(task).toHaveValue('Что вызывает ping?');
  await expect(button(page, 'ping')).toBeVisible();
  expect({ calls, unexpected, leaked }).toEqual({ calls: [], unexpected: [], leaked: [] });
});
