import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import type { FastifyInstance } from 'fastify';
import { createRemoteJWKSet, customFetch, jwtVerify } from 'jose';
import { z } from 'zod';

const issuer = 'https://auth.openai.com';
const oauth = issuer + '/api/accounts';
const resource = 'https://api.openai.com/v1';
const dynamic = 'dynamic_agent_client';
const permission = 'chatgpt.tokens.use.direct';
const scopes = 'openid profile email offline_access resource.invoke ' + permission;
const opaque = () => randomBytes(32).toString('base64url');
const value = z.string().min(1).max(64_000);
const registration = z
  .string()
  .regex(/^[A-Za-z0-9._-]{1,256}$/)
  .refine((id) => id !== dynamic);
const tokenSet = z.object({
  access_token: value,
  refresh_token: value.optional(),
  id_token: value.optional(),
  token_type: z.string().regex(/^Bearer$/i),
  expires_in: z.number().int().positive(),
  scope: value.optional(),
});
type Tokens = z.infer<typeof tokenSet> & { scope: string; expiresAt: number };
type Account = { id: string; label: string; client: string; subject: string; tokens?: Tokens };
type Vault = { host: string; accounts: Account[]; current?: string; revision: number };
type Login = {
  state: string;
  verifier: string;
  nonce: string;
  expires: number;
  redirect: string;
  account?: string;
  client: string;
  revision: number;
  used: boolean;
  abort: AbortController;
};
const permitted = (tokens?: Tokens) => !!tokens?.scope.split(/\s+/).includes(permission);
const active = (vault: Vault) => vault.accounts.find((a) => a.id === vault.current);
const signIn = 'Войдите в ChatGPT и разрешите использовать тариф.';
const disabled =
  'ChatGPT не разрешил использование тарифа. Повторите вход с разрешением или выберите другого агента.';
const failed = 'Не удалось подтвердить вход в ChatGPT. Повторите попытку.';
const unavailable = 'Проверьте доступ к личному каталогу TRACE вне проекта.';

function outside(path: string, root: string) {
  const part = relative(root, path);
  return isAbsolute(part) || part === '..' || part.startsWith('..' + sep);
}

// Keep OAuth grants out of the selected project, its snapshots and the TRACE checkout.
// The private parent protects the rollback journal as well as the database.
function openVault(directory: string, root: string) {
  const parent = dirname(directory);
  let ancestor = parent;
  while (!existsSync(ancestor)) {
    if (dirname(ancestor) === ancestor) throw Error(unavailable);
    ancestor = dirname(ancestor);
  }
  const real = resolve(realpathSync(ancestor), relative(ancestor, parent));
  for (const tree of [root, process.cwd()]) {
    const current = realpathSync(tree);
    if (!outside(real, current) || !outside(directory, current)) throw Error(unavailable);
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  function inspect(path: string, folder: boolean) {
    const stat = lstatSync(path);
    if (folder ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) throw Error(unavailable);
    if (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))
      throw Error(unavailable);
  }
  inspect(directory, true);
  const file = join(directory, 'session.sqlite');
  if (!existsSync(file)) {
    try {
      closeSync(openSync(file, 'wx', 0o600));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  inspect(file, false);
  const db = new DatabaseSync(file);
  try {
    db.exec(
      'PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS vault (id INTEGER PRIMARY KEY, data TEXT NOT NULL)',
    );
    const initial: Vault = { host: 'urn:uuid:' + randomUUID(), revision: 0, accounts: [] };
    if (!db.prepare('SELECT id FROM vault WHERE id=1').get()) {
      db.prepare('INSERT OR IGNORE INTO vault VALUES (1,?)').run(JSON.stringify(initial));
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function registerChatGPTAuth(
  app: FastifyInstance,
  root: string,
  {
    directory = resolve(process.env.TRACE_HOME || join(homedir(), '.trace-review'), 'chatgpt'),
    http = fetch,
  } = {},
) {
  const jwks = createRemoteJWKSet(new URL(issuer + '/.well-known/jwks.json'), {
    [customFetch]: (url, init) => http(url, init),
  });
  let db: DatabaseSync | undefined;
  let attempt: Login | undefined;
  let notice = '';
  let closing = false;
  let changing = false;
  // Opening a project does not create credentials or contact the provider.
  function read(create = false): Vault {
    if (!db && !create && !existsSync(join(directory, 'session.sqlite')))
      return { host: '', revision: 0, accounts: [] };
    db ??= openVault(directory, root);
    return JSON.parse(String(db.prepare('SELECT data FROM vault WHERE id=1').get()?.data));
  }
  // Serialize refreshes even if two local TRACE servers share this installation.
  // Never reuse a rotating refresh token after acquiring the lock: read again.
  async function change<T>(fn: (vault: Vault) => Promise<T>) {
    const deadline = Date.now() + 18_000;
    while (true) {
      if (closing || Date.now() > deadline) throw Error(unavailable);
      if (!changing) {
        read(true);
        try {
          db!.exec('BEGIN IMMEDIATE');
          changing = true;
          break;
        } catch (error) {
          if ((error as { errcode?: number }).errcode !== 5) throw error;
        }
      }
      await delay(80);
    }
    try {
      const data = read();
      const before = JSON.stringify(data);
      const result = await fn(data);
      const after = JSON.stringify(data);
      if (before !== after) db!.prepare('UPDATE vault SET data=? WHERE id=1').run(after);
      db!.exec('COMMIT');
      return result;
    } catch (error) {
      db!.exec('ROLLBACK');
      throw error;
    } finally {
      changing = false;
    }
  }
  function cancel() {
    attempt?.abort.abort();
    attempt = undefined;
  }
  app.addHook('onClose', async () => {
    closing = true;
    cancel();
    while (changing) await delay(20);
    db?.close();
  });
  function pending() {
    if (attempt && Date.now() > attempt.expires) {
      cancel();
      notice = 'Время входа истекло. Попробуйте ещё раз.';
    }
    return attempt;
  }
  function status() {
    try {
      const waiting = !!pending();
      const vault = read();
      const account = active(vault);
      const tokens = account?.tokens;
      const ready =
        !!tokens && permitted(tokens) && (!!tokens.refresh_token || tokens.expiresAt > Date.now());
      const message = waiting
        ? 'Ожидаем вход в ChatGPT…'
        : notice || (ready ? 'Тариф ChatGPT подключён.' : tokens && !permitted(tokens) ? disabled : signIn);
      return {
        ready,
        pending: waiting,
        message,
        revision: vault.revision,
        accounts: vault.accounts.map(({ id, label }) => ({ id, label })),
        active: tokens ? account?.id : undefined,
      };
    } catch {
      return {
        ready: false,
        pending: false,
        message: unavailable,
        accounts: [],
        active: undefined,
        revision: 0,
      };
    }
  }
  async function exchange(fields: Record<string, string>, signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(12_000);
    const response = await http(oauth + '/oauth/token', {
      method: 'POST',
      redirect: 'error',
      body: new URLSearchParams({ ...fields, resource }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    const data = await response.json();
    if (response.ok) return tokenSet.parse(data);
    if (
      fields.grant_type === 'refresh_token' &&
      [
        'invalid_grant',
        'invalid_refresh_token',
        'token_expired',
        'refresh_token_expired',
        'refresh_token_invalidated',
        'refresh_token_reused',
      ].includes(data?.error)
    )
      return null;
    throw Error(failed);
  }
  async function verify(idToken: string, client: string, nonce?: string) {
    const { payload, protectedHeader } = await jwtVerify(idToken, jwks, {
      issuer,
      audience: client,
      algorithms: ['RS256'],
      requiredClaims: ['sub', 'exp', 'iat'],
      clockTolerance: 5,
    });
    if (
      !protectedHeader.kid ||
      typeof payload.sub !== 'string' ||
      !payload.sub.trim() ||
      (nonce !== undefined && payload.nonce !== nonce) ||
      (payload.azp !== undefined && payload.azp !== client)
    )
      throw Error(failed);
    return {
      subject: payload.sub,
      email: typeof payload.email === 'string' && payload.email_verified === true ? payload.email : '',
    };
  }
  function session(tokens: z.infer<typeof tokenSet>, previous?: Tokens): Tokens {
    return {
      ...tokens,
      id_token: tokens.id_token ?? previous?.id_token,
      scope: tokens.scope ?? previous?.scope ?? '',
      expiresAt: Date.now() + tokens.expires_in * 1000,
    };
  }
  app.post('/api/studio/chatgpt/login', async (req, reply) => {
    const input = z
      .strictObject({ account: z.union([z.literal('new'), z.string().uuid()]).optional() })
      .safeParse(req.body);
    if (!input.success) return reply.code(400).send({ error: 'Выберите аккаунт ChatGPT.' });
    const address = app.server.address();
    if (!address || typeof address === 'string' || address.address !== '127.0.0.1')
      return reply.code(403).send({ error: 'Запустите TRACE на 127.0.0.1.' });
    if (pending() || changing)
      return reply.code(409).send({ error: 'Дождитесь завершения операции или отмените вход.' });
    try {
      const vault = read(true);
      const id = input.data.account ?? vault.current;
      const account = vault.accounts.find((item) => item.id === id);
      if (id && id !== 'new' && !account)
        return reply.code(400).send({ error: 'Аккаунт ChatGPT не найден.' });
      const tx: Login = {
        state: opaque(),
        nonce: opaque(),
        verifier: opaque(),
        abort: new AbortController(),
        expires: Date.now() + 600_000,
        redirect: 'http://127.0.0.1:' + address.port + '/auth/callback',
        account: account?.id,
        client: account?.client ?? dynamic,
        revision: vault.revision,
        used: false,
      };
      const params = new URLSearchParams({
        client_id: tx.client,
        ext_agent_host_id: vault.host,
        response_type: 'code',
        redirect_uri: tx.redirect,
        scope: scopes,
        resource,
        state: tx.state,
        nonce: tx.nonce,
        code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(tx.verifier).digest('base64url'),
      });
      if (!account) params.set('agent_name_hint', 'TRACE Studio');
      else if (account.tokens && !permitted(account.tokens)) params.set('prompt', 'consent');
      // Deliberately omit optional id_token_hint. Never return credentials to the browser.
      attempt = tx;
      notice = '';
      return { url: oauth + '/authorize?' + params };
    } catch {
      return reply.code(503).send({ error: unavailable });
    }
  });
  app.post('/api/studio/chatgpt/cancel', async () => {
    cancel();
    notice = '';
    return { ok: true };
  });
  const callback = z.object({
    state: value,
    code: value.optional(),
    client_id: value.optional(),
    error: value.optional(),
  });
  app.get('/auth/callback', { exposeHeadRoute: false }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer');
    const tx = pending();
    const result = callback.safeParse(req.query);
    if (
      !tx ||
      tx.used ||
      !result.success ||
      result.data.state !== tx.state ||
      req.headers.host !== new URL(tx.redirect).host
    )
      return reply.code(400).type('text/plain').send('Ссылка входа недействительна или устарела.');
    tx.used = true;
    const { error, code, client_id } = result.data;
    let success = false;
    try {
      if (error || !code) throw Error(failed);
      const client = registration.parse(client_id ?? tx.client);
      if (tx.account && client !== tx.client) throw Error(failed);
      const result = await exchange(
        {
          grant_type: 'authorization_code',
          code,
          code_verifier: tx.verifier,
          redirect_uri: tx.redirect,
          client_id: client,
        },
        tx.abort.signal,
      );
      if (!result?.id_token) throw Error(failed);
      const identity = await verify(result.id_token, client, tx.nonce);
      const tokens = session(result);
      await change(async (vault) => {
        if (tx !== pending() || tx.revision !== vault.revision) throw Error(failed);
        let account = vault.accounts.find((item) => item.client === client);
        if (tx.account) {
          if (!account || account.id !== tx.account || account.subject !== identity.subject)
            throw Error(failed);
        } else {
          if (account) throw Error(failed);
          const hint = identity.email.match(/^([\w.-])[\w.+-]*@([\w.-]+)$/);
          const label =
            'Аккаунт ' + (vault.accounts.length + 1) + (hint ? ' · ' + hint[1] + '…@' + hint[2] : '');
          account = { id: randomUUID(), label, client, subject: identity.subject };
          vault.accounts.push(account);
        }
        account.tokens = tokens;
        vault.current = account.id;
        vault.revision++;
      });
      success = permitted(tokens);
      notice = success ? '' : disabled;
    } catch {
      if (attempt === tx) notice = error === 'access_denied' ? 'Вход в ChatGPT отменён.' : failed;
    } finally {
      if (attempt === tx) cancel();
    }
    return reply.redirect(success ? '/auth/result?ok=1' : '/auth/result', 303);
  });
  app.get('/auth/result', async (req, reply) => {
    const ok = (req.query as { ok?: string }).ok === '1' && status().ready;
    const title = ok ? 'ChatGPT подключён' : 'Проверьте подключение';
    const copy = ok
      ? 'Закройте эту вкладку и вернитесь в TRACE Studio, чтобы выбрать модель.'
      : 'Вернитесь в TRACE Studio, чтобы увидеть причину и повторить вход.';
    // This landing page has no query data from the authorization response.
    return reply.header('Referrer-Policy', 'no-referrer').type('text/html; charset=utf-8')
      .send(`<!doctype html>
<html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>TRACE Studio · ${title}</title>
<style>
 body { margin:0; min-height:100dvh; display:grid; place-items:center; background:#161618; color:#f6f5f8; font:16px/1.6 system-ui,sans-serif }
 main { max-width:27rem; margin:1em; padding:2em; background:#202024; border:1px solid #39393e; border-radius:1em }
 strong { color:#d5b9ff; letter-spacing:.03em } h1 { font-size:1.55em; margin:1em 0 .4em } p { margin:0; color:#bebcc6 }
</style>
<main><strong>TRACE Studio</strong><h1>${title}</h1><p>${copy}</p></main></html>`);
  });
  async function revoke(account: Account) {
    if (!account.tokens?.refresh_token) return true;
    for (let i = 0; i < 2; i++) {
      if (i) await delay(350);
      try {
        const init = { redirect: 'error' as const, signal: AbortSignal.timeout(3000) };
        const metadata = await http(issuer + '/.well-known/openid-configuration', init);
        if (!metadata.ok) continue;
        const config = await metadata.json();
        if (config.issuer !== issuer || new URL(config.revocation_endpoint).origin !== issuer) return false;
        const body = new URLSearchParams({
          token: account.tokens.refresh_token,
          token_type_hint: 'refresh_token',
          client_id: account.client,
        });
        const response = await http(config.revocation_endpoint, { ...init, method: 'POST', body });
        if (response.status < 500) return response.status === 200;
      } catch {
        /* Always remove local credentials, even when the network is down. */
      }
    }
    return false;
  }
  app.post('/api/studio/chatgpt/logout', async (_req, reply) => {
    cancel();
    try {
      const revoked = await change(async (vault) => {
        const account = active(vault);
        if (!account?.tokens) return true;
        const revoked = await revoke(account);
        delete account.tokens;
        vault.revision++;
        return revoked;
      });
      notice = revoked
        ? ''
        : 'Локальный выход выполнен. Отзыв доступа не подтверждён. Отключите TRACE в настройках ChatGPT.';
      return { ok: true, revoked, message: notice || 'Вы вышли из ChatGPT.' };
    } catch {
      return reply.code(503).send({ error: unavailable });
    }
  });
  async function access() {
    const initial = status();
    if (!initial.ready || initial.pending) throw Error(initial.message);
    let accessToken: string | undefined;
    try {
      accessToken = await change(async (vault) => {
        const account = active(vault);
        const tokens = account?.tokens;
        if (!account || initial.revision !== vault.revision || !tokens || !permitted(tokens)) return;
        if (
          tokens.expiresAt > Date.now() + 60_000 ||
          (!tokens.refresh_token && tokens.expiresAt > Date.now())
        )
          return tokens.access_token;
        if (!tokens.refresh_token) return;
        const replacement = await exchange({
          grant_type: 'refresh_token',
          client_id: account.client,
          refresh_token: tokens.refresh_token,
        });
        if (!replacement) {
          delete account.tokens;
          vault.revision++;
          notice = signIn;
          return;
        }
        if (
          replacement.id_token &&
          (await verify(replacement.id_token, account.client)).subject !== account.subject
        )
          throw Error(failed);
        account.tokens = session(replacement, tokens);
        if (!permitted(account.tokens)) {
          vault.revision++;
          notice = disabled;
          return;
        }
        return account.tokens.access_token;
      });
    } catch {
      throw Error('Не удалось обновить доступ к ChatGPT. Попробуйте позже.');
    }
    if (!accessToken) throw Error(status().message);
    return accessToken;
  }
  return { status, access };
}
