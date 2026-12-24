import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { registerChatGPTAuth } from '../src/studio-chatgpt-auth.js';

const issuer = 'https://auth.openai.com';
const api = '/api/studio/chatgpt/';
const host = '127.0.0.1:4333';
const scope = 'openid resource.invoke chatgpt.tokens.use.direct offline_access';
let pair: Awaited<ReturnType<typeof generateKeyPair>>;
beforeAll(async () => {
  pair = await generateKeyPair('RS256');
});

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'trace-oss-'));
  const directory = join(home, 'private');
  const root = join(home, 'git');
  await mkdir(root);
  const calls: Array<Record<string, string>> = [];
  const flags = {
    subject: 's1',
    nonce: '',
    scope,
    expires: 3600,
    failure: '',
    invalid: '',
    revocation: 200,
  };
  const http: typeof fetch = async (url, options) => {
    if (url === issuer + '/.well-known/jwks.json')
      return Response.json({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256' }] });
    if (url === issuer + '/.well-known/openid-configuration')
      return Response.json({ issuer, revocation_endpoint: issuer + '/revoke' });
    const form = Object.fromEntries(options!.body as URLSearchParams);
    calls.push(form);
    if (url === issuer + '/revoke') return new Response(null, { status: flags.revocation });
    if (url !== issuer + '/api/accounts/oauth/token' || options?.redirect !== 'error')
      throw Error('Unexpected provider request');
    if (form.grant_type === 'refresh_token') {
      if (flags.failure) return Response.json({ error: flags.failure }, { status: 400 });
      return Response.json({
        access_token: 'second-secret',
        refresh_token: 'new-refresh',
        expires_in: 3600,
        token_type: 'Bearer',
      });
    }
    const sign = await new SignJWT({
      nonce: flags.invalid === 'nonce' ? 'bad' : flags.nonce,
      email: 'example@example.test',
      email_verified: true,
    })
      .setIssuer(flags.invalid === 'issuer' ? 'https://not.example' : issuer)
      .setAudience(flags.invalid === 'client' ? 'different' : form.client_id)
      .setIssuedAt()
      .setExpirationTime(flags.invalid === 'exp' ? 10 : '1h')
      .setSubject(flags.subject)
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .sign(pair.privateKey);
    return Response.json({
      scope: flags.scope,
      expires_in: flags.expires,
      token_type: 'Bearer',
      access_token: 'access-secret',
      refresh_token: 'refresh-secret',
      id_token: flags.invalid === 'sig' ? sign.slice(0, -12) + 'changedToken' : sign,
    });
  };
  const servers: Array<ReturnType<typeof Fastify>> = [];
  function create(dir = directory) {
    const app = Fastify();
    servers.push(app);
    vi.spyOn(app.server, 'address').mockReturnValue({ address: '127.0.0.1', family: 'IPv4', port: 4333 });
    const auth = registerChatGPTAuth(app, root, { directory: dir, http });
    const post = (path: string, payload: object = {}) =>
      app.inject({ method: 'POST', url: api + path, payload });
    const begin = async (account?: string) => {
      const login = await post('login', { account });
      expect(login.statusCode).toBe(200);
      const url = new URL(login.json().url);
      expect(url.origin + url.pathname).toBe(issuer + '/api/accounts/authorize');
      const args = Object.fromEntries(url.searchParams);
      flags.nonce = args.nonce;
      return args;
    };
    const callback = (args: Record<string, string>) =>
      app.inject({ url: '/auth/callback?' + new URLSearchParams(args), headers: { host } });
    const finish = async (client_id = 'oaiapp_first', account?: string) => {
      const { state } = await begin(account);
      return callback({ client_id, state, code: 'auth-code' });
    };
    return { ...auth, post, begin, callback, finish };
  }
  onTestFinished(async () => {
    for (const app of servers) await app.close();
    await rm(home, { recursive: true, force: true });
  });
  return { create, directory, root, flags, calls };
}

it('registers via loopback, verifies OIDC, keeps secrets server-side and resumes the local session', async () => {
  const { create, calls, directory } = await fixture();
  const auth = create();
  expect(auth.status().ready).toBe(false);
  const params = await auth.begin();
  expect(params).toMatchObject({
    agent_name_hint: 'TRACE Studio',
    client_id: 'dynamic_agent_client',
    resource: 'https://api.openai.com/v1',
    redirect_uri: 'http://' + host + '/auth/callback',
    response_type: 'code',
    code_challenge_method: 'S256',
  });
  expect(params.scope).toContain('chatgpt.tokens.use.direct');
  expect(params.ext_agent_host_id).toMatch(/^urn:uuid:/);
  expect(params.nonce).not.toBe(params.state);
  expect((await auth.post('login')).statusCode).toBe(409);
  expect((await auth.callback({ state: 'invalid', code: 'auth-code' })).statusCode).toBe(400);
  expect(auth.status().pending).toBe(true);
  expect(calls).toHaveLength(0);
  const callback = { state: params.state, client_id: 'oaiapp_first', code: 'auth-code' };
  const res = await auth.callback(callback);
  expect(res.headers.location).toBe('/auth/result?ok=1');
  expect((await auth.callback(callback)).statusCode).toBe(400);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({
    client_id: callback.client_id,
    grant_type: 'authorization_code',
    code: callback.code,
    redirect_uri: params.redirect_uri,
    resource: params.resource,
  });
  expect(createHash('sha256').update(calls[0].code_verifier).digest('base64url')).toBe(
    params.code_challenge,
  );
  expect(await auth.access()).toBe('access-secret');
  expect(JSON.stringify(auth.status())).not.toMatch(/secret|auth-code|oaiapp_first|example@/);
  const second = create();
  expect(await second.access()).toBe('access-secret');
  const again = await second.begin();
  expect(again.client_id).toBe('oaiapp_first');
  expect(again.ext_agent_host_id).toBe(params.ext_agent_host_id);
  expect(again.agent_name_hint).toBeUndefined();
  expect(again.id_token_hint).toBeUndefined();
  expect(again.state).not.toBe(params.state);
  if (process.getuid) expect((await stat(join(directory, 'session.sqlite'))).mode & 0o777).toBe(0o600);
});

it.each(['nonce', 'issuer', 'client', 'exp', 'sig'])(
  'fails closed on invalid ID token %s',
  async (invalid) => {
    const { create, flags } = await fixture();
    const auth = create();
    flags.invalid = invalid;
    expect((await auth.finish()).headers.location).toBe('/auth/result');
    expect(auth.status()).toMatchObject({ ready: false, pending: false, accounts: [] });
    await expect(auth.access()).rejects.toThrow();
  },
);

it('refuses incomplete registration, cancelled, expired, and declined attempts before exchange', async () => {
  const { create, calls } = await fixture();
  const auth = create();
  await auth.callback({ state: (await auth.begin()).state, code: 'bad' });
  const cancelled = await auth.begin();
  await auth.post('cancel');
  expect(
    (await auth.callback({ state: cancelled.state, client_id: 'oaiapp_first', code: 'bad' })).statusCode,
  ).toBe(400);
  await auth.callback({ state: (await auth.begin()).state, error: 'access_denied', code: 'bad' });
  const attempt = await auth.begin();
  const timer = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 610000);
  try {
    expect(
      (await auth.callback({ state: attempt.state, code: 'bad', client_id: 'oaiapp_first' })).statusCode,
    ).toBe(400);
  } finally {
    timer.mockRestore();
  }
  expect(calls).toHaveLength(0);
  expect(auth.status()).toMatchObject({ ready: false, pending: false });
});

it('requires explicit plan scope and can request consent again for the same registration', async () => {
  const { create, flags } = await fixture();
  flags.scope = 'openid resource.invoke';
  const auth = create();
  await auth.finish();
  expect(auth.status().ready).toBe(false);
  await expect(auth.access()).rejects.toThrow();
  const params = await auth.begin();
  expect(params).toMatchObject({ client_id: 'oaiapp_first', prompt: 'consent' });
  flags.scope = scope;
  await auth.callback({ state: params.state, code: 'confirmed' });
  expect(auth.status().ready).toBe(true);
});

it('binds account changes to issued IDs and verified identities', async () => {
  const { create, calls, flags } = await fixture();
  const auth = create();
  await auth.finish();
  const initial = auth.status();
  await auth.finish('oaiapp_wrong');
  expect(calls).toHaveLength(1);
  expect(auth.status().active).toBe(initial.active);
  flags.subject = 's2';
  await auth.finish();
  expect(auth.status().revision).toBe(initial.revision);
  await auth.finish('oaiapp_second', 'new');
  expect(auth.status().active).not.toBe(initial.active);
  expect(auth.status().accounts).toHaveLength(2);
  flags.subject = 's1';
  await auth.finish('oaiapp_first', initial.active);
  expect(auth.status().active).toBe(initial.active);
});

it('serializes refresh across servers, rotates tokens and revokes before local sign-out', async () => {
  const { create, flags, calls } = await fixture();
  flags.expires = 1;
  const auth = create();
  await auth.finish();
  const other = create();
  expect(await Promise.all([auth.access(), other.access(), auth.access()])).toEqual([
    'second-secret',
    'second-secret',
    'second-secret',
  ]);
  expect(calls).toHaveLength(2);
  expect(calls[1]).toEqual({
    grant_type: 'refresh_token',
    client_id: 'oaiapp_first',
    refresh_token: 'refresh-secret',
    resource: 'https://api.openai.com/v1',
  });
  const res = await auth.post('logout');
  expect(res.json().revoked).toBe(true);
  expect(calls[2]).toMatchObject({
    token: 'new-refresh',
    token_type_hint: 'refresh_token',
    client_id: 'oaiapp_first',
  });
  expect(other.status().active).toBeUndefined();
  await expect(other.access()).rejects.toThrow();
  expect((await auth.begin()).client_id).toBe('oaiapp_first');
});

it('requires reauthorization after terminal refresh errors only', async () => {
  const { create, flags } = await fixture();
  flags.expires = 1;
  const auth = create();
  await auth.finish();
  flags.failure = 'temporary';
  await expect(auth.access()).rejects.toThrow();
  expect(auth.status().ready).toBe(true);
  flags.failure = 'invalid_grant';
  await expect(auth.access()).rejects.toThrow();
  expect(auth.status().ready).toBe(false);
});

it('removes credentials and warns when remote logout cannot be confirmed', async () => {
  const { create, flags } = await fixture();
  const auth = create();
  await auth.finish();
  flags.revocation = 503;
  const res = await auth.post('logout');
  expect(res.json().revoked).toBe(false);
  expect(auth.status().ready).toBe(false);
});

it('rejects project storage and links to the project', async () => {
  const { create, root, directory } = await fixture();
  await symlink(root, directory, 'junction');
  expect((await create(directory).post('login')).statusCode).toBe(503);
  expect((await create(join(root, 'auth')).post('login')).statusCode).toBe(503);
});
