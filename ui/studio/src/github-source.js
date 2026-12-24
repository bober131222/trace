import { selectFolder } from './folder-files';
import { scanFolder } from './folder';

const api = 'https://api.github.com';
const raw = 'https://raw.githubusercontent.com';
const ownerPattern = /^[a-z0-9][a-z0-9_-]{0,38}$/i;
const namePattern = /^(?!\.{1,2}$)[a-z0-9._-]{1,100}$/i;
const hash = /^[0-9a-f]{40}$/i;
const invalid = 'Не удалось прочитать ответ GitHub. Повторите попытку.';
const noAccess = 'Проверьте название и доступ к репозиторию или профилю на GitHub.';

function isRepo(name) {
  if (typeof name !== 'string') return false;
  const [user, project, ...rest] = name.split('/');
  return !!project && ownerPattern.test(user) && namePattern.test(project) && !rest.length;
}

export function parseGitHub(input) {
  const name = input
    .trim()
    .replace(/^(?:https:\/\/)?github\.com\//i, '')
    .replace(/^@/, '')
    .replace(/[?#].*$/, '')
    .replace(/\/$/, '')
    .replace(/\/([^/]+)\.git$/i, '/$1');
  if (ownerPattern.test(name) || isRepo(name)) return name;
  throw Error('Введите имя пользователя GitHub или ссылку вида https://github.com/owner/repo.');
}

// Do not follow redirects, forward credentials to a CDN or expose an upstream
// error body. Bound decoded bytes as well as file sizes from the Git tree.
async function request(path, { token, signal, size, limit = 2 * 1024 * 1024 }) {
  const blob = size !== undefined;
  const publicFile = blob && !token;
  const headers = publicFile
    ? {}
    : {
        Accept: blob ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
        ...(token && { Authorization: 'Bearer ' + token }),
      };
  signal?.throwIfAborted();
  const timeout = AbortSignal.timeout(45000);
  const controller = new AbortController();
  const signals = [timeout, controller.signal];
  if (signal) signals.push(signal);
  try {
    const active = AbortSignal.any(signals);
    const get = () => fetch((publicFile ? raw : api) + path, {
      signal: active,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      cache: 'no-store',
      headers,
    });
    let response = await get();
    // A single transient gateway failure should not discard all downloaded
    // files. Keep the same deadline, URL and credentials across both GETs.
    if ([502, 503, 504].includes(response.status) && !response.headers.has('retry-after')) {
      await response.body?.cancel();
      active.throwIfAborted();
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          active.removeEventListener('abort', abort);
          resolve();
        }, 350);
        function abort() {
          clearTimeout(timer);
          reject(active.reason);
        }
        active.addEventListener('abort', abort, { once: true });
      });
      active.throwIfAborted();
      response = await get();
    }
    if (!response.ok) {
      if (response.status === 401) throw Error('Сеанс GitHub недействителен. Подключитесь заново.');
      if (
        response.status === 429 ||
        (response.status === 403 &&
          (response.headers.get('x-ratelimit-remaining') === '0' || response.headers.has('retry-after')))
      )
        throw Error('GitHub ограничил число запросов. Повторите попытку позже.');
      if (response.status === 409) throw Error('В репозитории пока нет коммитов.');
      if ([403, 404].includes(response.status)) throw Error(noAccess);
      throw Error('GitHub не смог обработать запрос. Повторите попытку позже.');
    }
    const reader = response.body?.getReader();
    const parts = [];
    let length = 0;
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > (size ?? limit)) throw Error('Размер данных GitHub превышает допустимый предел.');
      parts.push(value);
    }
    if (blob) {
      if (size !== length) throw Error('Получен неполный файл GitHub. Повторите попытку.');
      return parts;
    }
    return JSON.parse(await new Blob(parts).text());
  } catch (error) {
    signal?.throwIfAborted();
    if (timeout.aborted) throw Error('GitHub не ответил вовремя. Повторите попытку.');
    if (error instanceof SyntaxError) throw Error(invalid);
    if (error instanceof TypeError)
      throw Error('Не удалось подключиться к GitHub. Проверьте сеть и повторите попытку.');
    throw error;
  } finally {
    controller.abort();
  }
}

function repository(item, token) {
  if (
    !isRepo(item?.full_name) ||
    typeof item.private !== 'boolean' ||
    typeof item.default_branch !== 'string' ||
    !item.default_branch ||
    item.default_branch.length > 1024
  )
    throw Error(invalid);
  if (
    item.disabled ||
    item.permissions?.pull === false ||
    (!token && (item.private || (item.visibility && item.visibility !== 'public')))
  )
    throw Error(noAccess);
  return { full_name: item.full_name, private: item.private, default_branch: item.default_branch };
}

export async function githubUser(token, signal) {
  if (!token) throw Error('Сначала подключитесь к GitHub.');
  const result = await request('/user', { token, signal });
  if (typeof result?.login !== 'string' || !ownerPattern.test(result.login)) throw Error(invalid);
  return result.login;
}

export async function listRepositories({ user, token, page = 1, signal }) {
  if (!token && (!user || !ownerPattern.test(user))) throw Error('Проверьте имя пользователя GitHub.');
  if (!Number.isSafeInteger(page) || page < 1) throw Error('Некорректный номер страницы.');
  const scope = token ? '/user' : '/users/' + user;
  const result = await request(scope + '/repos?per_page=50&page=' + page + '&sort=updated', {
    token,
    signal,
  });
  if (!Array.isArray(result)) throw Error(invalid);
  const repos = result
    .filter((item) => !item?.disabled && item?.permissions?.pull !== false)
    .map((item) => repository(item, token));
  return { repos, more: result.length === 50 };
}

export async function githubSnapshot({ repo, token, signal, onProgress }) {
  if (!isRepo(repo)) throw Error('Укажите репозиторий в формате owner/repo.');
  const base = '/repos/' + repo;
  const info = repository(await request(base, { token, signal }), token);
  if (info.full_name.toLowerCase() !== repo.toLowerCase()) throw Error(noAccess);
  const branch = info.default_branch;
  const commits = await request(base + '/commits?sha=' + encodeURIComponent(branch) + '&per_page=1', {
    token,
    signal,
  });
  const commit = commits?.[0]?.sha;
  const tree = commits?.[0]?.commit?.tree?.sha;
  if (!hash.test(commit) || !hash.test(tree)) throw Error(invalid);
  const data = await request(base + '/git/trees/' + tree + '?recursive=1', {
    token,
    signal,
    limit: 16 * 1024 * 1024,
  });
  if (!Array.isArray(data?.tree) || (data.sha && data.sha !== tree)) throw Error(invalid);

  // The synthetic root is constant. A repository may itself be named "build"
  // or "tokens", but the normal path exclusions still apply inside it.
  const entries = [];
  let excluded = false;
  for (const item of data.tree) {
    if (item.type === 'tree') continue;
    if (item.type !== 'blob' || !['100644', '100755'].includes(item.mode)) {
      excluded = true; // submodules and symlinks are never followed
      continue;
    }
    if (
      typeof item.path !== 'string' ||
      !hash.test(item.sha) ||
      !Number.isSafeInteger(item.size) ||
      item.size < 0
    )
      throw Error(invalid);
    entries.push({ webkitRelativePath: 'repo/' + item.path, size: item.size, sha: item.sha });
  }
  let selected;
  try {
    selected = selectFolder(entries);
  } catch (error) {
    if (error.message.startsWith('В папке нет'))
      throw Error(
        data.truncated
          ? 'GitHub вернул только часть дерева. В этой части нет доступных исходников.'
          : 'В репозитории нет доступных текстовых исходников. Проверьте основную ветку проекта.',
      );
    if (error.message.startsWith('Слишком много'))
      throw Error('В репозитории больше 10 000 исходных файлов. Попробуйте проект меньшего размера.');
    if (error.message.startsWith('Файлы слишком большие'))
      throw Error('Исходные файлы превышают лимит в 2 МБ на файл.');
    throw error;
  }
  if (data.truncated) selected.limits.add('github_tree');
  if (excluded) selected.limits.add('excluded_files');
  const files = [];
  const total = selected.entries.length;
  onProgress?.(0, total);
  const stop = new AbortController();
  const active = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  const queue = selected.entries.values();
  async function download() {
    for (const [path, { sha, size }] of queue) {
      active.throwIfAborted();
      const url = token
        ? base + '/git/blobs/' + sha
        : '/' + repo + '/' + commit + '/' + path.split('/').map(encodeURIComponent).join('/');
      const bytes = await request(url, { token, signal: active, size });
      active.throwIfAborted();
      const file = new File(bytes, path.split('/').at(-1));
      Object.defineProperty(file, 'webkitRelativePath', { value: 'repo/' + path });
      files.push(file);
      onProgress?.(files.length, total);
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.min(total, 6) }, download));
  } finally {
    stop.abort();
  }
  const snapshot = await scanFolder(files, signal);
  const graph = snapshot.graph;
  graph.limitations = [...new Set([...graph.limitations, ...selected.limits])].sort();
  graph.incomplete ||= graph.limitations.length > 0;
  return {
    ...snapshot,
    project: info.full_name,
    github: true,
    branch,
    commit,
    truncated: !!data.truncated,
    sourceFiles: data.truncated ? undefined : selected.sourceFiles,
  };
}
