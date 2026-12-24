import { afterEach, expect, test, vi } from 'vitest';
// @ts-expect-error The Worker entry point is deployed as a standalone ES module.
import worker from '../github/worker.mjs';

const origin = 'https://bober131222.github.io';
const home = origin + '/trace/';
const callback = home + '?view=studio&github=1';
const host = 'https://trace-github-connect.danilashmachilin.chatgpt.site';
const conversion = 'https://api.github.com/app-manifests/setup-code/conversions';
const application = {
  owner: { login: 'bober131222', id: 171092008 },
  external_url: home,
  permissions: { contents: 'read', metadata: 'read' },
  slug: 'trace-test-app',
  client_id: 'Iv1.example',
  client_secret: 'test-client-secret',
  pem: 'test-private-key',
  webhook_secret: 'test-webhook-secret',
};
const login = { code: 'test-auth-code', verifier: 'aB0_-'.repeat(12) };
const session = {
  access_token: 'ghu_test-user-session',
  refresh_token: 'test-refresh',
  scope: 'test-scope',
};
const publicConfig = { clientId: application.client_id, slug: application.slug };

afterEach(() => vi.unstubAllGlobals());

function fixture() {
  // R2 returns null when another registration wins the conditional write.
  let saved: Uint8Array<ArrayBuffer> | undefined;
  const bucket = {
    get: vi.fn(async (name: string) => {
      const current = saved;
      if (name !== 'github-app-v1' || !current) return null;
      return { arrayBuffer: async () => current.slice().buffer };
    }),
    put: vi.fn(
      async (_name: string, bytes: Uint8Array, options?: { onlyIf?: { etagDoesNotMatch?: string } }) => {
        if (saved && options?.onlyIf?.etagDoesNotMatch === '*') return null;
        saved = new Uint8Array(bytes);
        return { size: saved.byteLength };
      },
    ),
  };
  const env = { BUCKET: bucket, APP_SEAL_KEY: btoa('K'.repeat(32)) };
  const http = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  vi.stubGlobal('fetch', http);
  const request = (path: string, init?: RequestInit): Promise<Response> =>
    worker.fetch(new Request(host + path, init), env);
  async function setup() {
    const response = await request('/setup');
    const cookie = response.headers.get('Set-Cookie')!;
    const html = await response.text();
    const state = html.match(/apps\/new\?state=([a-f0-9-]+)/)![1];
    const path = '/register?code=setup-code&state=' + state;
    const init = { headers: { Cookie: 'other=value; ' + cookie.split(';')[0] } };
    return { cookie, html, state, path, init };
  }
  async function register(data: object = application) {
    const { path, init } = await setup();
    http.mockResolvedValueOnce(Response.json(data));
    return request(path, init);
  }
  function exchange(data: object = login, extra: Record<string, string> = {}) {
    return request('/exchange', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', ...extra },
      body: JSON.stringify(data),
    });
  }
  return { request, setup, register, exchange, http, bucket, env, stored: () => saved! };
}

test('setup proposes a read-only public app and binds the registration callback to that browser', async () => {
  const { request, setup, http, bucket, exchange } = fixture();
  expect(await (await request('/config')).json()).toEqual({});
  expect((await exchange()).status).toBe(503);
  const { cookie, html, state, path, init } = await setup();
  expect(cookie).toBe(
    '__Host-trace-manifest=' + state + '; Path=/; Max-Age=1800; Secure; HttpOnly; SameSite=Lax',
  );
  expect(html).toContain('https://github.com/settings/apps/new?state=' + state);
  const manifest = JSON.parse(html.match(/name="manifest" value='([^']+)'/)![1]);
  expect(manifest).toMatchObject({
    url: home,
    public: true,
    redirect_url: host + '/register',
    callback_urls: [callback],
    setup_url: callback,
    hook_attributes: { active: false },
    default_events: [],
    request_oauth_on_install: false,
  });
  expect(manifest.default_permissions).toEqual({ contents: 'read' });
  for (const response of [
    await request(path),
    await request(path.replace(state, crypto.randomUUID()), init),
    await request(path.replace('setup-code', 'bad'), init),
  ])
    expect(await response.text()).toContain('Подтвердите настройку');
  expect(http).not.toHaveBeenCalled();
  expect(bucket.put).not.toHaveBeenCalled();
});

test.each([
  { owner: { ...application.owner, login: 'different-user' } },
  { owner: { ...application.owner, id: 1234 } },
  { external_url: 'https://example.org/' },
  { permissions: { metadata: 'read' } },
  { permissions: { contents: 'write' } },
  { permissions: { contents: 'read', metadata: 'write' } },
  { permissions: { contents: 'read', issues: 'read' } },
])('rejects a manifest with a different owner, site or permissions %j', async (changes) => {
  const { register, bucket, request } = fixture();
  const response = await register({ ...application, ...changes });
  expect(await response.text()).toContain('Подключение отклонено');
  expect(bucket.put).not.toHaveBeenCalled();
  expect(await (await request('/config')).json()).toEqual({});
});

test('registration seals only the client credentials, exposes public fields and cannot replace an app', async () => {
  const { request, register, env, bucket, http, stored } = fixture();
  const response = await register();
  expect(response.headers.get('Set-Cookie')).toContain('Max-Age=0');
  expect(await response.text()).not.toMatch(/test-client-secret|test-private-key|test-webhook-secret/);
  expect(http).toHaveBeenCalledWith(
    conversion,
    expect.objectContaining({ method: 'POST', redirect: 'error' }),
  );
  expect(bucket.put).toHaveBeenCalledWith('github-app-v1', expect.any(Uint8Array), {
    onlyIf: { etagDoesNotMatch: '*' },
  });
  const data = stored();
  expect(new TextDecoder().decode(data)).not.toContain(application.client_secret);
  const key = await crypto.subtle.importKey(
    'raw',
    Buffer.from(env.APP_SEAL_KEY, 'base64'),
    'AES-GCM',
    false,
    ['decrypt'],
  );
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: data.slice(0, 12) },
    key,
    data.slice(12),
  );
  expect(JSON.parse(new TextDecoder().decode(plain))).toEqual({
    ...publicConfig,
    secret: application.client_secret,
  });
  expect(await (await request('/setup')).text()).not.toContain('name="manifest"');
  await request('/register?code=duplicate');
  expect(http).toHaveBeenCalledTimes(1);
  // A concurrent setup could have read the bucket before the first write completed.
  bucket.get.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
  const second = await register({
    ...application,
    external_url: home.slice(0, -1),
    slug: 'second-app',
    client_id: 'Iv1.second',
  });
  expect(second.status).toBe(409);
  expect(bucket.put).toHaveBeenCalledTimes(2);
  expect(stored()).toBe(data);
  const config = await request('/config');
  expect(config.headers.get('Cache-Control')).toBe('no-store');
  expect(await config.json()).toEqual(publicConfig);
});

test('exchange checks origin, content type, size, code and PKCE before contacting GitHub', async () => {
  const { request, register, exchange, http } = fixture();
  await register();
  http.mockClear();
  const options = await request('/exchange', { method: 'OPTIONS' });
  expect(options.status).toBe(204);
  expect(options.headers.get('Access-Control-Allow-Origin')).toBe(origin);
  expect((await exchange(login, { Origin: 'https://example.org' })).status).toBe(403);
  expect((await exchange(login, { Origin: '' })).status).toBe(403);
  expect((await exchange(login, { 'Content-Type': 'text/plain' })).status).toBe(403);
  expect((await exchange(login, { 'Content-Length': '1025' })).status).toBe(413);
  for (const changes of [
    { code: '' },
    { verifier: null },
    { verifier: 'x'.repeat(42) },
    { verifier: 'x'.repeat(129) },
    { verifier: ' '.repeat(64) },
  ]) {
    expect((await exchange({ ...login, ...changes })).status).toBe(400);
  }
  expect(http).not.toHaveBeenCalled();
});

test('pins the OAuth callback, forwards PKCE and returns only a GitHub App access token and slug', async () => {
  const { register, exchange, http, bucket } = fixture();
  await register();
  http.mockClear();
  http.mockResolvedValueOnce(Response.json(session));
  const result = await exchange({
    ...login,
    redirect_uri: 'https://example.org/',
    client_id: 'another-app',
  });
  expect(http).toHaveBeenCalledTimes(1);
  const [url, options] = http.mock.calls[0];
  expect(url).toBe('https://github.com/login/oauth/access_token');
  expect(options).toMatchObject({ method: 'POST', redirect: 'error' });
  expect(JSON.parse(String(options.body))).toEqual({
    client_id: application.client_id,
    client_secret: application.client_secret,
    code: login.code,
    code_verifier: login.verifier,
    redirect_uri: callback,
  });
  expect(result.headers.get('Cache-Control')).toBe('no-store');
  expect(result.headers.has('Set-Cookie')).toBe(false);
  expect(await result.json()).toEqual({ token: session.access_token, slug: application.slug });
  http.mockResolvedValueOnce(Response.json({ ...session, access_token: 'wrong-token-type' }));
  const rejected = await exchange();
  expect(rejected.status).toBe(401);
  expect(await rejected.json()).toEqual({});
  http.mockResolvedValueOnce(Response.json(session, { status: 500 }));
  const failed = await exchange();
  expect(failed.status).toBe(502);
  expect(await failed.json()).toEqual({ error: 'github_unavailable' });
  expect(bucket.put).toHaveBeenCalledTimes(1);
});
