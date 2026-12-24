const service = 'https://trace-github-connect.danilashmachilin.chatgpt.site';
const callback = 'https://bober131222.github.io/trace/?view=studio&github=1';
const key = 'trace.github.pkce.v1';
const fail = 'Не удалось завершить вход. Попробуйте ещё раз в этой вкладке.';
const encode = (bytes) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
const random = () => encode(crypto.getRandomValues(new Uint8Array(32)));

async function call(path, signal, data) {
  const result = await fetch(service + path, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    ...(data && {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    }),
  });
  if (!result.ok) throw Error(fail);
  return result.json();
}

export async function configuration(signal) {
  const { clientId, slug } = await call('/config', signal);
  if (!clientId) return null;
  if (!/^[a-zA-Z0-9._-]{5,100}$/.test(clientId) || !/^[a-zA-Z0-9_-]+$/.test(slug)) throw Error(fail);
  return { clientId, slug };
}

export async function authorize(clientId) {
  const state = random(),
    verifier = random();
  const code_challenge = encode(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))),
  );
  sessionStorage.setItem(key, JSON.stringify({ state, verifier, expires: Date.now() + 600000 }));
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: callback,
    state,
    code_challenge,
    code_challenge_method: 'S256',
  });
  location.assign('https://github.com/login/oauth/authorize?' + params);
}

// Consume the redirect exactly once. Only the PKCE verifier lives across navigation.
// The user token belongs to the mounted repository chooser, never to the workspace.
export async function finishLogin(signal) {
  const params = new URLSearchParams(location.search);
  if (!['code', 'error', 'installation_id', 'setup_action', 'state'].some((k) => params.has(k)))
    return null;
  history.replaceState(null, '', '?view=studio&github=1');
  if (!params.has('code') && !params.has('error')) return null;
  const stored = sessionStorage.getItem(key);
  sessionStorage.removeItem(key);
  const pending = stored && JSON.parse(stored);
  if (!pending || pending.expires < Date.now() || pending.state !== params.get('state')) throw Error(fail);
  if (params.has('error')) throw Error('Вход в GitHub отменён. Можно открыть публичный проект по ссылке.');
  const { token } = await call('/exchange', signal, {
    code: params.get('code'),
    verifier: pending.verifier,
  });
  if (typeof token !== 'string' || !token.startsWith('ghu_')) throw Error(fail);
  return token;
}
