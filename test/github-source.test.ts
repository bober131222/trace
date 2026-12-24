import { afterEach, expect, test, vi } from 'vitest';
import { readFolder, selectFolder } from '../ui/studio/src/folder-files.js';
// @ts-expect-error Studio uses plain JS for its browser-only GitHub source.
import * as github from '../ui/studio/src/github-source.js';
const { githubSnapshot, githubUser, listRepositories, parseGitHub } = github;

vi.mock('../ui/studio/src/folder.js', () => ({
  async scanFolder(files: File[]) {
    const selection = selectFolder(files);
    return {
      graph: { limitations: [...selection.limits], incomplete: !!selection.limits.size },
      files: await readFolder(selection),
    };
  },
}));

const repo = 'User/Project';
const info = { full_name: repo, private: false, default_branch: 'release/v1' };
const token = 'sample-private-credential';
const commit = 'a'.repeat(40);
const tree = 'b'.repeat(40);
const sha = 'c'.repeat(40);
const base = 'https://api.github.com/repos/' + repo;
const contents = 'export const start = "заметка";';
const file = {
  type: 'blob',
  mode: '100644',
  path: 'src/Entry #1.ts',
  sha,
  size: Buffer.byteLength(contents),
};

function mock(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls = vi.fn(handler);
  vi.stubGlobal('fetch', calls);
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

function metadata(url: string, rows = [file], options = { private: false, truncated: false }) {
  if (url === base) return Response.json({ ...info, private: options.private });
  if (url === base + '/commits?sha=release%2Fv1&per_page=1')
    return Response.json([{ sha: commit, commit: { tree: { sha: tree } } }]);
  if (url === base + '/git/trees/' + tree + '?recursive=1')
    return Response.json({ sha: tree, truncated: options.truncated, tree: rows });
}

test('only accepts owner names and GitHub repositories, never an arbitrary remote or path', async () => {
  expect(parseGitHub(' @User ')).toBe('User');
  expect(parseGitHub('https://github.com/' + repo + '.git')).toBe(repo);
  expect(parseGitHub('github.com/' + repo + '/#readme')).toBe(repo);
  expect(parseGitHub(repo)).toBe(repo);
  const calls = mock(() => Response.json(info));
  for (const value of [
    'https://evil.com/' + repo,
    'a/b/c',
    'a/..',
    '../p',
    'a/../b',
    'a/%2e%2e',
    'foo/start\\end',
    'a/\\evil.com',
    '//host/b',
    'a/user name',
  ]) {
    expect(() => parseGitHub(value)).toThrow(/GitHub/);
    await expect(githubSnapshot({ repo: value, token })).rejects.toThrow();
  }
  expect(calls).not.toHaveBeenCalled();
});

test('public and signed-in lists are paginated, expose only required fields and never cache credentials', async () => {
  const calls = mock((url) =>
    url.endsWith('/user')
      ? Response.json({ login: 'User', email: 'private' })
      : Response.json([
          { ...info, description: 'private' },
          { ...info, disabled: true },
        ]),
  );
  expect(await githubUser(token)).toBe('User');
  expect(await listRepositories({ user: 'User', page: 2 })).toEqual({ repos: [info], more: false });
  expect(await listRepositories({ token })).toEqual({ repos: [info], more: false });
  expect(calls.mock.calls.map(([url]) => url)).toEqual([
    'https://api.github.com/user',
    'https://api.github.com/users/User/repos?per_page=50&page=2&sort=updated',
    'https://api.github.com/user/repos?per_page=50&page=1&sort=updated',
  ]);
  for (const [url, init] of calls.mock.calls) {
    expect(init).toMatchObject({
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
    expect(new Headers(init.headers).get('authorization')).toBe(
      url.includes('/users/') ? null : 'Bearer ' + token,
    );
  }
  await expect(listRepositories({ user: '../bad' })).rejects.toThrow();
  await expect(listRepositories({ user: 'User', page: -1 })).rejects.toThrow();
  expect(calls).toHaveBeenCalledTimes(3);
});

test('only fetches permitted files, at a pinned commit, and marks excluded and truncated sources', async () => {
  const excluded = [
    '.git/secret.ts',
    'tokens.ts',
    'dist/index.js',
    'node_modules/item.js',
    'README.md',
    'src/../../../path.ts',
    'dir/credentials.ts',
    'x\\y.js',
    'lib.min.js',
  ];
  const files = [
    file,
    ...excluded.map((path) => ({ ...file, path })),
    { ...file, mode: '120000', path: 'linked.ts' },
    { ...file, size: 3 * 1024 * 1024, path: 'big.ts' },
  ];
  const calls = mock(
    (url) => metadata(url, files, { private: false, truncated: true }) ?? new Response(contents),
  );
  const progress = vi.fn();
  const result = await githubSnapshot({ repo, onProgress: progress });
  expect(result).toMatchObject({
    github: true,
    project: repo,
    branch: info.default_branch,
    commit,
    truncated: true,
    files: { [file.path]: contents },
    graph: { incomplete: true, limitations: ['excluded_files', 'file_limit', 'github_tree'] },
  });
  expect(result.sourceFiles).toBeUndefined();
  expect(calls).toHaveBeenCalledTimes(4);
  expect(calls.mock.calls[3][0]).toBe(
    'https://raw.githubusercontent.com/' + repo + '/' + commit + '/src/Entry%20%231.ts',
  );
  expect(calls.mock.calls[3][1].headers).toEqual({});
  expect(progress.mock.calls).toEqual([
    [0, 1],
    [1, 1],
  ]);
});

test('private Git tree blobs only use authenticated api.github.com, never exposing the token to the snapshot', async () => {
  const calls = mock(
    (url) => metadata(url, [file], { private: true, truncated: false }) ?? new Response(contents),
  );
  await expect(githubSnapshot({ repo })).rejects.toThrow(/доступ/);
  expect(calls).toHaveBeenCalledTimes(1);
  calls.mockClear();
  const result = await githubSnapshot({ repo, token });
  expect(result.files).toEqual({ [file.path]: contents });
  expect(result.sourceFiles).toBe(1);
  expect(JSON.stringify(result)).not.toContain(token);
  for (const [url, init] of calls.mock.calls) {
    expect(new URL(url).origin).toBe('https://api.github.com');
    expect(url).not.toContain(token);
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer ' + token);
  }
  expect(calls.mock.calls[3][0]).toBe(base + '/git/blobs/' + sha);
  expect(new Headers(calls.mock.calls[3][1].headers).get('accept')).toBe('application/vnd.github.raw+json');
});

test('aborting cancels all in-flight requests and never starts the rest of the queue', async () => {
  const controller = new AbortController();
  const files = Array.from({ length: 12 }, (_, i) => ({ ...file, path: i + '.ts' }));
  const signals: AbortSignal[] = [];
  mock(
    (url, init) =>
      metadata(url, files) ??
      new Promise((resolve, reject) => {
        const active = init.signal!;
        active.addEventListener('abort', () => reject(active.reason));
        signals.push(active);
        if (signals.length === 6) controller.abort();
      }),
  );
  await expect(githubSnapshot({ repo, signal: controller.signal })).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(signals).toHaveLength(6);
  expect(signals.every((s) => s.aborted)).toBe(true);
});

test('fails closed on incorrect metadata, changed blob sizes, authorization errors and API limits', async () => {
  mock(() => Response.json({ ...info, full_name: 'another/repository' }));
  await expect(githubSnapshot({ repo, token })).rejects.toThrow(/доступ/);
  mock((url) => metadata(url) ?? new Response(contents + 'more'));
  await expect(githubSnapshot({ repo })).rejects.toThrow(/предел/);
  mock((url) => metadata(url) ?? new Response('short'));
  await expect(githubSnapshot({ repo })).rejects.toThrow(/неполный/);
  for (const [status, message] of [
    [401, /заново/],
    [403, /число запросов/],
    [404, /доступ/],
    [429, /число запросов/],
  ] as const) {
    mock(() => new Response(token, { status, headers: { 'x-ratelimit-remaining': '0' } }));
    await expect(githubSnapshot({ repo, token })).rejects.toThrow(message);
    await expect(githubSnapshot({ repo, token })).rejects.not.toThrow(token);
  }
});

test('reports missing supported sources before any file downloads', async () => {
  const calls = mock((url) => metadata(url, [{ ...file, path: 'README.md' }]) ?? new Response(contents));
  await expect(githubSnapshot({ repo })).rejects.toThrow(/В репозитории нет/);
  expect(calls).toHaveBeenCalledTimes(3);
});

test('a disabled project on a full page does not hide the next page', async () => {
  mock(() => Response.json([...Array.from({ length: 49 }, () => info), { ...info, disabled: true }]));
  const { repos, more } = await listRepositories({ user: 'User' });
  expect(repos).toHaveLength(49);
  expect(more).toBe(true);
});

test('the GitHub tree reports skipped nested configs without downloading them', async () => {
  const calls = mock(url =>
    metadata(url, [file, { ...file, path: 'package/jsconfig.json' }]) ?? new Response(contents));
  const result = await githubSnapshot({ repo });
  expect(result.graph).toMatchObject({ incomplete: true, limitations: ['partial_config'] });
  expect(calls).toHaveBeenCalledTimes(4);
});

test('retries one transient gateway failure at the same pinned URL without retrying rate limits', async () => {
  let downloads = 0;
  const calls = mock(url => metadata(url) ??
    (++downloads === 1 ? new Response(null, {status: 502}) : new Response(contents)));
  const result = await githubSnapshot({ repo });
  expect(result.files).toEqual({ [file.path]: contents });
  expect(calls).toHaveBeenCalledTimes(5);
  expect(calls.mock.calls[3][0]).toEqual(calls.mock.calls[4][0]);
  const unavailable = mock(() => new Response(null, {status: 503}));
  await expect(githubSnapshot({ repo })).rejects.toThrow(/позже/);
  expect(unavailable).toHaveBeenCalledTimes(2);
  for (const status of [429,503]) {
    const limited = mock(() => new Response(null, {status, headers: {'retry-after': '5'}}));
    await expect(githubSnapshot({ repo })).rejects.toThrow(/позже/);
    expect(limited).toHaveBeenCalledTimes(1);
  }
});
