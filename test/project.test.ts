import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { inspectProject, snapshotProject } from '../src/project.js';

let temp: string;
let root: string;
const testFile = 'тесты/мой тест.test.ts';
const snapshot = () => snapshotProject(root, testFile);
const git = async (...args: string[]) => (await promisify(execFile)('git', args, { cwd: root })).stdout.trim();

async function put(path: string, value: string | Buffer = 'export {}') {
  const full = join(root, path);
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, value);
}

beforeEach(async () => {
  temp = await realpath(await mkdtemp(join(tmpdir(), 'trace-')));
  root = join(temp, 'Проект с пробелами; $HOME');
  await put(testFile);
  await git('init', '-q');
});

afterEach(async () => {
  await rm(temp, { recursive: true, force: true });
});

test('accepts only a Git root with installed local TypeScript and Vitest 4', async () => {
  await expect(inspectProject(temp)).rejects.toThrow(/Git/);
  await expect(inspectProject(join(root, 'тесты'))).rejects.toThrow(/root/);
  await expect(inspectProject(root)).rejects.toThrow(/typescript/);
  await put('node_modules/typescript/package.json', '{"name":"typescript","version":"5.9.3"}');
  await put('node_modules/typescript/lib/typescript.js');
  await expect(inspectProject(root)).rejects.toThrow(/vitest/);
  await put('node_modules/vitest/package.json', '{"name":"vitest","version":"3.1.0"}');
  await put('node_modules/vitest/vitest.mjs', 'throw new Error("never execute")');
  await expect(inspectProject(root)).rejects.toThrow(/4.x/);
  await put('node_modules/vitest/package.json', '{"name":"vitest","version":"4.1.0"}');
  const alias = join(temp, 'alias');
  await symlink(root, alias, 'dir');
  expect(await inspectProject(alias)).toEqual({
    root, name: 'Проект с пробелами; $HOME', vitest: join(root, 'node_modules/vitest/vitest.mjs'),
  });
});

test('captures working tree content including staged, modified, deleted and new files without altering Git', async () => {
  await put('src/оплата.ts', 'original');
  await put('old.ts');
  await git('add', '.');
  await git('-c', 'user.name=TRACE', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false',
    'commit', '-qm', 'initial');
  const head = await git('rev-parse', 'HEAD');
  await put('src/оплата.ts', 'staged');
  await git('add', 'src');
  await put('src/оплата.ts', 'новая сумма');
  await rm(join(root, 'old.ts'));
  await put('adapter.mts', 'adapter');
  await put('tsconfig.json', '{}');
  const index = await readFile(join(root, '.git/index'));
  const first = await snapshot();
  expect(first.head).toBe(head);
  expect(first.files).toEqual({
    'src/оплата.ts': 'новая сумма', [testFile]: 'export {}', 'adapter.mts': 'adapter', 'tsconfig.json': '{}',
  });
  expect(await snapshot()).toEqual(first);
  expect(await readFile(join(root, '.git/index'))).toEqual(index);
  expect(await git('rev-parse', 'HEAD')).toBe(head);
  for (const [file, original] of Object.entries(first.files)) {
    await put(file, original + ' ');
    expect((await snapshot()).fingerprint).not.toBe(first.fingerprint);
    await put(file, original);
  }
  await rm(join(root, 'adapter.mts'));
  expect((await snapshot()).fingerprint).not.toBe(first.fingerprint);
});

test('works before first commit and excludes private, ignored and linked files', async () => {
  const first = await snapshot();
  expect(first.head).toBe('unborn');
  await put('tracked.ts');
  await put('replaced/file.ts');
  await git('add', '.');
  await put('.gitignore', 'tracked.ts\nignored/\n');
  for (const name of ['ignored/source.ts', '.trace/draft.json', 'node_modules/pkg/index.ts',
    '.env.js', 'credentials.json', 'secrets/token.ts', 'photo.png']) await put(name, 'private');
  await put('../outside/file.ts', 'private');
  await rm(join(root, 'replaced'), { recursive: true });
  await symlink(join(temp, 'outside'), join(root, 'replaced'), 'dir');
  await symlink(join(temp, 'outside/file.ts'), join(root, 'linked.ts'));
  expect(await snapshot()).toEqual(first);
  await expect(snapshotProject(root, 'linked.ts')).rejects.toThrow(/testFile/);
  await expect(snapshotProject(root, 'ignored/source.ts')).rejects.toThrow(/testFile/);
});

test('fails closed on binary or oversized source files instead of silently missing a change', async () => {
  await put('src/bad.ts', Buffer.from([0, 1, 2]));
  await expect(snapshot()).rejects.toThrow(/Binary/);
  await put('src/bad.ts', Buffer.alloc(2 * 1024 * 1024 + 1));
  await expect(snapshot()).rejects.toThrow(/size limit/);
});
