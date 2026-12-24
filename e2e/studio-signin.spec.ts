import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Fastify from 'fastify';
import serve from '@fastify/static';
import { generateKeyPair, SignJWT, exportJWK } from 'jose';
import { registerChatGPTAuth } from '../src/studio-chatgpt-auth.js';
import { registerChatGPT } from '../src/studio-chatgpt.js';
import { registerAgents } from '../src/studio-agents.js';
import { guardLocalRequests } from '../src/studio-service.js';
import { button, fixtureSite, web } from './studio-connect.js';

test('Website ChatGPT sign-in, model selection, local approval, streamed result and accounting', async ({
  page,
  context,
}) => {
  const app = Fastify();
  const dir = await mkdtemp(join(tmpdir(), 'trace-signin-'));
  try {
    const pair = await generateKeyPair('RS256');
    const issuer = 'https://auth.openai.com';
    let nonce = '';
    let turns = 0;
    let selected = '';
    const http: typeof fetch = async (url, params) => {
      if (String(url) === issuer + '/.well-known/jwks.json')
        return Response.json({ keys: [{ ...(await exportJWK(pair.publicKey)), alg: 'RS256', kid: 'k1' }] });
      if (String(url) === issuer + '/api/accounts/oauth/token') {
        const client = (params?.body as URLSearchParams).get('client_id')!;
        const id_token = await new SignJWT({ nonce, email: 'private@example.net', email_verified: true })
          .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
          .setIssuedAt()
          .setExpirationTime('1h')
          .setSubject('local-subject')
          .setAudience(client)
          .setIssuer(issuer)
          .sign(pair.privateKey);
        return Response.json({
          token_type: 'Bearer',
          scope: 'chatgpt.tokens.use.direct',
          access_token: 'access-secret',
          refresh_token: 'refresh-secret',
          expires_in: 3600,
          id_token,
        });
      }
      expect(new Headers(params?.headers).get('authorization')).toBe('Bearer access-secret');
      if (String(url) === 'https://api.openai.com/v1/models')
        return Response.json({
          models: [
            { slug: 'demo', display_name: 'Available', visibility: 'list' },
            { slug: 'hidden', visibility: 'hide' },
          ],
        });
      expect(String(url)).toBe('https://api.openai.com/v1/responses');
      turns++;
      selected = JSON.parse(String(params?.body)).model;
      const delta = JSON.stringify({
        message: 'Добавлена очередь',
        nodes: [{ name: 'enqueue', id: 'q', kind: 'queue', file: 'jobs.ts' }],
        edges: [{ from: 'n2', to: 'q' }],
      });
      return new Response(
        [
          { type: 'response.output_text.delta', delta },
          {
            type: 'response.completed',
            response: { status: 'completed', usage: { input_tokens: 303, output_tokens: 55 } },
          },
        ]
          .map((e) => 'data: ' + JSON.stringify(e) + '\n\n')
          .join(''),
      );
    };
    guardLocalRequests(app);
    const auth = registerChatGPTAuth(app, process.cwd(), { directory: join(dir, 'sessions'), http });
    registerChatGPT(app, 'connector', registerAgents(app, 'connector', ':memory:'), auth, http);
    app.get('/api/workspace', async () => ({ projectId: 'connector' }));
    await app.register(serve, { root: resolve('dist') });
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    const { unexpected } = await fixtureSite(page, origin);
    await context.route(origin + '/api/studio/chatgpt**', (route) => route.continue());
    await context.route(origin + '/api/studio/chatgpt/**', (route) => route.continue());
    await context.route(origin + '/auth/**', (route) => route.continue());
    await context.route(issuer + '/**', (route) => {
      const url = new URL(route.request().url());
      expect(url.pathname).toBe('/api/accounts/authorize');
      nonce = url.searchParams.get('nonce')!;
      const dest = new URL(url.searchParams.get('redirect_uri')!);
      expect(dest.href).toBe(origin + '/auth/callback');
      dest.search = new URLSearchParams({
        state: url.searchParams.get('state')!,
        code: 'local-code',
        client_id: 'oaiapp_mock',
      }).toString();
      return route.fulfill({ status: 302, headers: { location: dest.href }, body: '' });
    });
    await page.goto(web + '?view=studio');
    await button(page, 'Открыть пример').click();
    await page.locator('.guide summary').click();
    await page.getByLabel('Порт TRACE').fill(new URL(origin).port);
    const popup = page.waitForEvent('popup');
    await button(page, 'Продолжить с ChatGPT').click();
    const local = await popup;
    const tab = context.waitForEvent('page');
    await button(local, 'Продолжить с ChatGPT').click();
    const result = await tab;
    await expect(result).toHaveURL(origin + '/auth/result?ok=1');
    await result.close();
    await expect(local.getByRole('heading')).toHaveText('Вы используете план ChatGPT');
    await button(local, 'Понятно').click();
    await expect(local.getByText(/Аккаунт 1/).first()).toBeVisible();
    await expect(page.getByLabel('Модель', { exact: true })).toHaveCount(0);
    await button(local, 'Передать список моделей').click();
    const picker = page.getByLabel('Модель', { exact: true });
    await expect(picker.locator('option')).toHaveCount(2);
    await expect(button(page, 'Открыть Studio')).toBeDisabled();
    await picker.selectOption({ label: 'Available' });
    await button(page, 'Открыть Studio').click();
    await page.getByPlaceholder('Что изменить в архитектуре?').fill('Добавь очередь');
    await button(page, 'Проверить запрос').click();
    const approve = page.waitForEvent('popup');
    await button(page, 'Подтвердить в TRACE').click();
    const confirm = await approve;
    await expect(confirm.getByLabel('Текст запроса')).toHaveValue(/Добавь очередь/);
    expect(turns).toBe(0);
    await button(confirm, 'Отправить агенту').click();
    await button(page, 'Применить').click();
    await expect(page.locator('.usage')).toContainText('303 / 55');
    expect(turns).toBe(1);
    expect(selected).toBe('demo');
    expect(unexpected).toEqual([]);
    expect(await page.evaluate(() => document.body.innerText + JSON.stringify(localStorage))).not.toMatch(
      /access-secret|refresh-secret|example\.net|local-subject/,
    );
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
