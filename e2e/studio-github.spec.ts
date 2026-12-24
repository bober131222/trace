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
      await button(page, 'Открыть проект').click();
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
