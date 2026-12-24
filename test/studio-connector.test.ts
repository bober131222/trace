import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { connector } from '../src/studio-service.js';

const host = '127.0.0.1:4317';
const local = { host, origin: 'http://' + host, 'x-trace': 'review', 'content-type': 'application/json' };

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'trace-connector-'));
  const ui = join(home, 'site');
  await mkdir(ui);
  await writeFile(join(ui, 'index.html'), '<!doctype html><title>Standalone</title>');
  // No real credentials or CLIs can be used by any provider status request.
  vi.stubEnv('TRACE_HOME', home);
  vi.stubEnv('PATH', home);
  vi.stubEnv('ANTHROPIC_API_KEY', undefined);
  const app = await connector({ database: join(home, 'connector.sqlite'), ui });
  onTestFinished(async () => {
    await app.close();
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  });
  return app;
}

it('serves the connection window and agent endpoints without a Git project, review API or filesystem access', async () => {
  const app = await fixture();
  const get = (url: string) => app.inject({ method: 'GET', url, headers: { host } });
  expect((await get('/')).headers.location).toBe('/?view=connect');
  const page = await get('/?view=connect');
  expect(page.statusCode).toBe(200);
  expect(page.body).toContain('Standalone');
  expect(page.headers['cache-control']).toBe('no-store');
  expect(page.headers['content-security-policy']).toContain("frame-ancestors 'none'");
  expect((await get('/api/workspace')).json()).toEqual({ projectId: 'connector' });
  expect((await get('/api/studio/usage')).json()).toEqual({ projectId: 'connector', usage: [] });
  for (const provider of ['claude', 'codex', 'chatgpt']) {
    expect((await get('/api/studio/' + provider + '/session')).json()).toMatchObject({
      ready: false,
      models: [],
    });
  }
  for (const url of [
    '/api/review',
    '/api/state',
    '/api/studio/code',
    '/api/studio/board',
    '/api/studio/graph',
    '/connector.sqlite',
  ]) {
    expect((await get(url)).statusCode).toBe(404);
  }
  for (const url of ['/api/check', '/api/trust', '/api/studio/context']) {
    expect((await app.inject({ method: 'POST', url, headers: local, payload: {} })).statusCode).toBe(404);
  }
});

it('refuses cross-origin calls, browser preflights and unmarked posts, preserving OAuth callback routing', async () => {
  const app = await fixture();
  const url = '/api/studio/claude';
  const foreign = { ...local, origin: 'https://example.net' };
  for (const headers of [
    foreign,
    { ...local, host: 'example.net' },
    { ...local, 'x-trace': '' },
    { ...local, origin: '' },
    { ...local, 'content-type': 'text/plain' },
  ]) {
    const blocked = await app.inject({ method: 'POST', url, headers, payload: '{}' });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.headers['access-control-allow-origin']).toBeUndefined();
  }
  const preflight = await app.inject({ method: 'OPTIONS', url, headers: foreign });
  expect(preflight.statusCode).toBe(403);
  expect(preflight.headers['access-control-allow-origin']).toBeUndefined();
  const callback = await app.inject({
    method: 'GET',
    url: '/auth/callback?state=unknown',
    headers: { host },
  });
  expect(callback.statusCode).toBe(400);
  expect(callback.headers['referrer-policy']).toBe('no-referrer');
  const invalid = await app.inject({
    method: 'POST',
    url,
    headers: local,
    payload: { projectId: 'other' },
  });
  expect(invalid.statusCode).toBe(400);
});
