// The exchange service never requests repositories, keeps user tokens or accepts a redirect URL.
const site = 'https://bober131222.github.io';
const home = site + '/trace/';
const callback = home + '?view=studio&github=1';
const owner = 'bober131222';
const service = 'https://trace-github-connect.danilashmachilin.chatgpt.site';
const configName = 'github-app-v1';
const cookie = '__Host-trace-manifest';
const headers = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy':
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action https://github.com; base-uri 'none'",
  'Access-Control-Allow-Origin': site,
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  Vary: 'Origin',
};
const json = (data, status = 200) => Response.json(data, { headers, status });
function page(title, body, extra = {}) {
  return new Response(
    `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>TRACE · GitHub</title><style>body{background:#100e0e;color:#fffbf6;font:18px/1.5 system-ui;max-width:560px;margin:12vh auto;padding:24px}b,a{color:#ff8956}h1{font-size:clamp(34px,6vw,58px);letter-spacing:-.05em;line-height:1.04}button{background:#ff8956;color:#241007;padding:14px 22px;font:inherit;font-weight:650;border:0;border-radius:32px;cursor:pointer}p{color:#ccc6c3}</style><b>TRACE / GitHub</b><h1>${title}</h1>${body}<p><a href="${callback}">Открыть TRACE</a></p></html>`,
    { headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8', ...extra } },
  );
}
async function key(env) {
  const raw = Uint8Array.from(atob(env.APP_SEAL_KEY), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function read(env) {
  const entry = await env.BUCKET.get(configName);
  if (!entry) return;
  const data = new Uint8Array(await entry.arrayBuffer());
  const decoded = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: data.slice(0, 12) },
    await key(env),
    data.slice(12),
  );
  return JSON.parse(new TextDecoder().decode(decoded));
}
async function save(env, app) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(JSON.stringify(app));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(env), data);
  const buf = new Uint8Array(12 + encrypted.byteLength);
  buf.set(iv);
  buf.set(new Uint8Array(encrypted), 12);
  return env.BUCKET.put(configName, buf, { onlyIf: { etagDoesNotMatch: '*' } });
}
function register() {
  const state = crypto.randomUUID();
  const manifest = {
    name: 'TRACE Studio Maps',
    url: home,
    public: true,
    redirect_url: service + '/register',
    description: 'Карта файлов, импортов и вызовов JS/TS в браузере. Только чтение.',
    callback_urls: [callback],
    setup_url: callback,
    hook_attributes: { url: service + '/inactive', active: false },
    default_permissions: { contents: 'read' },
    default_events: [],
    request_oauth_on_install: false,
  };
  return page(
    'Подключить GitHub к TRACE',
    `<p>Однократная настройка для владельца @${owner}. Для просмотра репозиториев откройте TRACE по ссылке ниже.</p><p>Войдите на GitHub как @${owner}. Проверьте права на чтение кода и метаданных. GitHub создаст публичное приложение. Название можно изменить.</p><p>Служба сохранит идентификатор и зашифрованный секрет приложения для обмена кода входа. Приватный ключ приложения и токены пользователей не сохраняются.</p><form method="post" action="https://github.com/settings/apps/new?state=${state}"><input type="hidden" name="manifest" value='${JSON.stringify(manifest)}'><button>Продолжить на GitHub</button></form>`,
    { 'Set-Cookie': cookie + '=' + state + '; Path=/; Max-Age=1800; Secure; HttpOnly; SameSite=Lax' },
  );
}
async function post(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'User-Agent': 'TRACE-Studio',
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    redirect: 'error',
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw Error('GitHub');
  return res.json();
}
async function run(request, env) {
  const { pathname, searchParams } = new URL(request.url);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (!['/config', '/exchange', '/setup', '/register', '/'].includes(pathname)) return json({}, 404);
  const app = await read(env);
  if (request.method === 'GET') {
    if (pathname === '/config') return json(app ? { clientId: app.clientId, slug: app.slug } : {});
    if (app || pathname === '/')
      return page(
        'TRACE Studio',
        '<p>Карта проекта строится в вашем браузере. Для выбора репозитория откройте TRACE.</p>',
      );
    if (pathname === '/setup') return register();
    if (pathname === '/register') {
      const state = searchParams.get('state'),
        code = searchParams.get('code');
      if (
        !/^[a-f0-9-]{36}$/.test(state || '') ||
        !request.headers
          .get('Cookie')
          ?.split(/;\s*/)
          .includes(cookie + '=' + state) ||
        !/^[a-zA-Z0-9_-]{8,256}$/.test(code || '')
      )
        return page('Подтвердите настройку', '<a href="/setup">Начать заново</a>');
      const result = await post('https://api.github.com/app-manifests/' + code + '/conversions', {});
      if (
        result.owner?.login !== owner ||
        result.owner.id !== 171092008 ||
        ![home, home.slice(0, -1)].includes(result.external_url) ||
        !result.client_secret ||
        !/^[\w-]+$/.test(result.slug || '') ||
        !/^[\w.-]{5,100}$/.test(result.client_id || '') ||
        result.permissions?.contents !== 'read' ||
        Object.entries(result.permissions).some(
          ([p, v]) => !['metadata', 'contents'].includes(p) || v !== 'read',
        )
      )
        return page(
          'Проверьте владельца и разрешения',
          '<p>Подключение отклонено. Удалите лишнее приложение в настройках GitHub.</p>',
        );
      if (
        !(await save(env, { clientId: result.client_id, secret: result.client_secret, slug: result.slug }))
      )
        return json({}, 409);
      return page('GitHub подключён', '<p>Теперь в TRACE можно выбрать репозитории через GitHub.</p>', {
        'Set-Cookie': cookie + '=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax',
      });
    }
  }
  if (
    request.method !== 'POST' ||
    pathname !== '/exchange' ||
    request.headers.get('Origin') !== site ||
    request.headers.get('Content-Type') !== 'application/json'
  )
    return json({}, 403);
  if (!app) return json({}, 503);
  if (Number(request.headers.get('Content-Length')) > 1024) return json({}, 413);
  const { code, verifier } = await request.json();
  if (
    typeof code !== 'string' ||
    typeof verifier !== 'string' ||
    !/^[a-zA-Z0-9_-]{8,256}$/.test(code) ||
    !/^[a-zA-Z0-9_-]{43,128}$/.test(verifier)
  )
    return json({}, 400);
  const result = await post('https://github.com/login/oauth/access_token', {
    client_id: app.clientId,
    client_secret: app.secret,
    code,
    redirect_uri: callback,
    code_verifier: verifier,
  });
  if (!result.access_token?.startsWith('ghu_')) return json({}, 401);
  return json({ token: result.access_token, slug: app.slug });
}
export default {
  async fetch(request, env) {
    try {
      return await run(request, env);
    } catch {
      return json({ error: 'github_unavailable' }, 502);
    }
  },
};
