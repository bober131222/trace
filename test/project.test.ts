import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { resourceInputs } from '../src/resources.js';
import { inspectProject, snapshotProject } from '../src/project.js';

let temp: string;
let root: string;
const testFile = 'тесты/мой тест.test.ts';
const snapshot = () => snapshotProject(root, testFile);
const git = async (...args: string[]) =>
  (await promisify(execFile)('git', args, { cwd: root })).stdout.trim();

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
    root,
    name: 'Проект с пробелами; $HOME',
    vitest: join(root, 'node_modules/vitest/vitest.mjs'),
  });
});

test('captures working tree content including staged, modified, deleted and new files without altering Git', async () => {
  await put('src/оплата.ts', 'original');
  await put('old.ts');
  await git('add', '.');
  await git(
    '-c',
    'user.name=TRACE',
    '-c',
    'user.email=test@example.org',
    '-c',
    'commit.gpgSign=false',
    'commit',
    '-qm',
    'initial',
  );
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
    'src/оплата.ts': 'новая сумма',
    [testFile]: 'export {}',
    'adapter.mts': 'adapter',
    'tsconfig.json': '{}',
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
  for (const name of [
    'ignored/source.ts',
    '.trace/draft.json',
    'node_modules/pkg/index.ts',
    '.env.js',
    'credentials.json',
    'secrets/token.ts',
    'photo.png',
  ])
    await put(name, 'private');
  const hidden = await snapshot();
  expect(hidden.files).toEqual({ [testFile]: 'export {}', 'replaced/file.ts': 'export {}' });
  expect(hidden.paths).toContain('ignored/source.ts');
  expect(hidden.paths).toContain('tracked.ts');
  expect(JSON.stringify(hidden)).not.toContain('private');
  await expect(snapshotProject(root, 'ignored/source.ts')).rejects.toThrow(/testFile/);
  await put('../outside/file.ts', 'private');
  await rm(join(root, 'replaced'), { recursive: true });
  await symlink(join(temp, 'outside'), join(root, 'replaced'), 'dir');
  await symlink(join(temp, 'outside/file.ts'), join(root, 'linked.ts'));
  await expect(snapshot()).rejects.toThrow(/ссылку/);
  await expect(snapshotProject(root, 'linked.ts')).rejects.toThrow(/ссылку/);
  await rm(join(root, 'linked.ts'));
  await expect(snapshot()).rejects.toThrow(/ссылку/);
});

test('fails closed on binary or oversized source files instead of silently missing a change', async () => {
  await put('src/bad.ts', Buffer.from([0, 1, 2]));
  await expect(snapshot()).rejects.toThrow(/Binary/);
  await put('src/bad.ts', Buffer.alloc(2 * 1024 * 1024 + 1));
  await expect(snapshot()).rejects.toThrow(/size limit/);
});

test('private modules change the freshness key on creation, rename, edit and deletion', async () => {
  const initial = await snapshot();
  await put('tokens.ts', 'hidden');
  const created = await snapshot();
  await rename(join(root, 'tokens.ts'), join(root, 'credentials.ts'));
  const renamed = await snapshot();
  await put('credentials.ts', 'updated');
  const edited = await snapshot();
  await rm(join(root, 'credentials.ts'));
  expect(await snapshot()).toEqual(initial);
  const snapshots = [initial, created, renamed, edited];
  expect(new Set(snapshots.map((s) => s.fingerprint)).size).toBe(4);
  for (const s of snapshots) expect(s.files).toEqual(initial.files);
});

test('includes modules inside TRACE directories but excludes exchange data', async () => {
  await put('.trace/report.json', '{}');
  await put('src/.trace/rules.ts', 'original');
  await put('.trace/rules.ts', 'original');
  const first = await snapshot();
  await put('.trace/report.json', 'changed');
  expect((await snapshot()).fingerprint).toBe(first.fingerprint);
  for (const file of ['src/.trace/rules.ts', '.trace/rules.ts']) {
    await put(file, 'changed');
    const changed = await snapshot();
    expect(changed.fingerprint).not.toBe(first.fingerprint);
    expect(changed.files).toEqual(first.files);
    await put(file, 'original');
  }
});

test('literal resources affect freshness but stay out of public sources and persisted path lists', async () => {
  await put('src/pay.ts', "import value from '../data/rate.txt?raw'; export const pay = () => Number(value)");
  await put('src/notes.ts', "const value = 'data/unused.txt';");
  const original = await snapshot();
  await put('data/rate.txt', 'hidden-value-50');
  const first = await snapshot();
  expect(first.watched).toContain('data/rate.txt');
  expect(first.paths).not.toContain('data/rate.txt');
  expect(first.files).not.toHaveProperty('data/rate.txt');
  expect(JSON.stringify(first)).not.toContain('hidden-value-50');
  expect(first.fingerprint).not.toBe(original.fingerprint);
  await put('data/rate.txt', 'hidden-value-00');
  const updated = await snapshot();
  expect(updated.fingerprint).not.toBe(first.fingerprint);
  await put('data/unused.txt', 'unused');
  expect((await snapshot()).fingerprint).toBe(updated.fingerprint);
});

test('resource discovery distinguishes static data, Node aliases and dotted TS module names', () => {
  const inputs = resourceInputs({
    'src/pay.ts': `
      import { readFile as read } from 'node:fs/promises';
      import { price } from './price.service';
      import asset from './fixture?raw';
      read('data/rate.csv');
      new URL('./data.bin', import.meta.url);
    `,
    'src/price.service.ts': 'export const price = 1',
  });
  expect([...inputs].sort()).toEqual(['data/rate.csv', 'src/data.bin', 'src/fixture']);
});

test('ignored readers and URL queries still invalidate removed assets without storing source text', async () => {
  await put('.gitignore', 'pay.ts\n');
  await put('pay.ts', `import {existsSync} from 'node:fs'; existsSync('fixture.txt');`);
  await put('view.ts', "new URL('./image.bin?v=1#icon', import.meta.url)");
  const absent = await snapshot();
  expect(absent.referenced).toEqual(new Set(['fixture.txt', 'image.bin']));
  expect(absent.files['pay.ts']).toBeUndefined();
  await put('fixture.txt', 'input');
  const present = await snapshot();
  expect(present.fingerprint).not.toBe(absent.fingerprint);
  await put('image.bin', Buffer.from([0, 1, 2]));
  const both = await snapshot();
  expect(both.watched).toContain('image.bin');
  await rm(join(root, 'image.bin'));
  expect((await snapshot()).fingerprint).toBe(present.fingerprint);
});
