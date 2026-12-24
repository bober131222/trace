import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, onTestFinished, test, vi } from 'vitest';
import type { Evidence } from '../src/criteria.js';
import { inspectProject, snapshotProject } from '../src/project.js';
import { replay } from '../src/replay.js';
import { runNativeTests } from '../src/runner.js';

async function fixture() {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'trace-compare-')));
  const root = join(home, 'проект');
  await mkdir(root);
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  });
  const git = (...args: string[]) =>
    promisify(execFile)('git', args, {
      cwd: root,
      env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))),
    });
  await git('init', '-q', '--template=');
  await symlink(resolve('node_modules'), join(root, 'node_modules'), 'junction');
  const write = (file: string, text: string) => writeFile(join(root, file), text);
  await write('package.json', '{"type":"module","private":true}');
  await write('.gitignore', 'node_modules/\n');
  const project = await inspectProject(root);
  const snapshot = () => snapshotProject(root, null);
  async function check(scope: string | null = null): Promise<Evidence> {
    const { files, paths } = await snapshot();
    const result = await runNativeTests(project, scope);
    expect(result.issues).toEqual([]);
    expect(result.tests.map((t) => t.status)).toEqual(['passed']);
    return { files, paths, scope, tests: result.tests };
  }
  return { home, root, project, git, write, snapshot, check };
}

test('old 50 expectation fails on the same implementation where the new 0 passes; repair passes both', async () => {
  const { root, project, git, write, snapshot, check } = await fixture();
  const threshold = (n: number) =>
    write('pay.ts', 'export function pay(n:number){return n >= ' + n + ' ? 50 : 0}');
  const expected = (expression: string) =>
    write(
      'pay.test.ts',
      `
    import { test, expect } from 'vitest';
    import { pay } from './pay';
    test('boundary', () => expect(pay(1000)).toBe(${expression}));
  `,
    );
  await threshold(1000);
  await expected('50');
  await git('add', '--', '.');
  const base = await check();
  await threshold(1001);
  await expected('0');
  const current = await check();
  const index = await readFile(join(root, '.git/index'));
  const result = await replay(project, base, current);
  expect(result).toMatchObject({ status: 'failed', tests: [{ name: 'boundary', status: 'failed' }] });
  expect((await snapshot()).files).toEqual(current.files);
  expect(await readFile(join(root, '.git/index'))).toEqual(index);

  await threshold(1000);
  await expected('5 * 10');
  const fixed = await check();
  expect((await replay(project, base, fixed)).status).toBe('passed');
  await rm(join(root, 'node_modules'));
  expect((await replay(project, base, base)).status).toBe('unchanged');
  expect((await replay(project, base, current)).reason).toBe('dependencies_unavailable');
}, 30_000);

test('different project restores old scope and config, refuses incompatible API, hooks and partial sets', async () => {
  const { project, write, check, snapshot } = await fixture();
  await write('format.ts', "export const format = (n: number) => 'ID-' + n");
  await write('vitest.config.ts', "export default {test:{env:{PREFIX:'ID-'}}}");
  await write(
    'old.test.ts',
    `
    import { test, expect, afterAll } from 'vitest';
    import { format } from './format';
    afterAll(() => { if (typeof format === 'function' && format(0) === 'bad') throw Error('private-hook-detail') });
    test('id', () => expect(format(4)).toBe(process.env.PREFIX + '4'));
  `,
  );
  const base = await check('old.test.ts');
  await rm(join(project.root, 'old.test.ts'));
  await write('vitest.config.ts', 'export default {}');
  await write('new.test.ts', "import { test } from 'vitest'; test('new',()=>{})");
  const current = await check('new.test.ts');
  expect((await replay(project, base, current)).status).toBe('passed');
  const run = async (code: string) => {
    await write('format.ts', code);
    return replay(project, base, { ...current, files: (await snapshot()).files });
  };
  const hook = await run("export const format = n => n ? 'ID-' + n : 'bad'");
  expect(hook).toMatchObject({ status: 'unavailable', reason: 'suite_failed' });
  expect(JSON.stringify(hook)).not.toContain('private-hook-detail');
  expect(await run("export const format = () => 'bad'")).toMatchObject({ status: 'unavailable' });
  expect(await run("export const format = 'no longer callable'")).toMatchObject({
    status: 'unavailable',
    reason: 'runtime_error',
  });
  expect(await run("import './gone'; export const format = () => ''")).toMatchObject({
    status: 'unavailable',
    reason: 'collection_failed',
  });
  const extra = { ...base.tests[0], name: 'not collected' };
  expect((await replay(project, { ...base, tests: [...base.tests, extra] }, current)).reason).toBe(
    'test_set_changed',
  );
  expect((await replay(project, { ...base, paths: undefined }, current)).reason).toBe('incomplete_snapshot');
  expect((await replay(project, { ...base, paths: [...base.paths!, 'tokens.ts'] }, current)).reason).toBe(
    'incomplete_snapshot',
  );
  const files = { ...base.files, 'package.json': '{"dependencies":{"other":"1.0.0"}}' };
  expect((await replay(project, { ...base, files }, current)).reason).toBe('dependencies_changed');
}, 30_000);

test('cancellation and timeout close the worker and clean the temporary copy', async () => {
  const { project, home, write, check } = await fixture();
  const marker = join(home, 'running');
  await write(
    'case.test.ts',
    `
    import { writeFileSync } from 'node:fs';
    import { test } from 'vitest';
    test('wait', async () => {
      if (process.cwd() !== ${JSON.stringify(project.root)}) {
        writeFileSync(${JSON.stringify(marker)}, process.cwd());
        await new Promise(resolve => setTimeout(resolve, 20000));
      }
    });
  `,
  );
  const base = await check();
  await write('case.test.ts', "import { test } from 'vitest'; test('wait',()=>{})");
  const current = await check();
  const temp = join(home, 'tmp');
  await mkdir(temp);
  for (const key of ['TMPDIR', 'TMP', 'TEMP']) vi.stubEnv(key, temp);
  const controller = new AbortController();
  const pending = replay(project, base, current, { signal: controller.signal });
  await expect.poll(() => existsSync(marker), { timeout: 10000 }).toBe(true);
  controller.abort();
  expect(await pending).toMatchObject({ status: 'unavailable', reason: 'cancelled' });
  expect(existsSync(await readFile(marker, 'utf8'))).toBe(false);
  expect(await replay(project, base, current, { timeoutMs: 10 })).toMatchObject({
    status: 'unavailable',
    reason: 'timeout',
  });
  expect((await readdir(temp)).filter((name) => name.startsWith('trace-'))).toEqual([]);
}, 30_000);

test('replay refuses to restore the old implementation together with an in-source Vitest test', async () => {
  const { project, write, check } = await fixture();
  await write('vitest.config.ts', "export default { test: { includeSource: ['price.ts'] } }");
  const scenario = async (value: number) => {
    await write('price.ts', `
      export function price() { return ${value}; }
      if (import.meta.vitest) {
        const { test, expect } = import.meta.vitest;
        test('price', () => expect(price()).toBe(${value}));
      }
    `);
    return check();
  };
  const old = await scenario(50);
  const next = await scenario(0);
  expect(await replay(project, old, next)).toMatchObject({ status: 'unavailable', reason: 'in_source_test' });
}, 30000);

test('replay distinguishes excluded env files from other incomplete snapshots without exposing paths or values', async () => {
  const { project, write, snapshot, root } = await fixture();
  await write('pay.test.ts', "import { test, expect } from 'vitest'; test('x', () => expect(1).toBe(1));");
  const evidence = async (): Promise<Evidence> => {
    const { files, paths } = await snapshot();
    return { files, paths, scope: null, tests: [{ file: 'pay.test.ts', name: 'x', status: 'passed' }] };
  };
  const clean = await evidence();
  await write('.gitignore', 'node_modules/\n.env*\n');
  await mkdir(join(root, 'config'));
  await write('config/.env.hidden', 'DEMO_VALUE=PRIVATE_EXAMPLE');
  const excluded = await evidence();
  expect(excluded.paths).toContain('config/.env.hidden');
  expect(excluded.files).toEqual(clean.files);
  const old = await replay(project, excluded, clean);
  expect(old).toMatchObject({ reason: 'incomplete_snapshot', excludedEnv: 'accepted' });
  expect(JSON.stringify(old)).not.toMatch(/\.env\.hidden|PRIVATE_EXAMPLE/);
  expect(await replay(project, clean, excluded)).toMatchObject({ excludedEnv: 'current' });
  await rm(join(root, 'config/.env.hidden'));
  await write('tokens.ts', 'export const limit = 10;');
  const other = await replay(project, clean, await evidence());
  expect(other.reason).toBe('incomplete_snapshot');
  expect(other.excludedEnv).toBeUndefined();
}, 15_000);

test('a manifest used for the result cannot be restored as test configuration', async () => {
  const { project, write, check } = await fixture();
  await write('pay.ts', "import manifest from './package.json'; export function pay(){ return manifest.config.cashback }");
  async function version(value: number) {
    await write('package.json', JSON.stringify({ type: 'module', config: { cashback: value } }));
    await write('pay.test.ts', `import {it,expect} from 'vitest'; import {pay} from './pay';
      it('cashback',()=>expect(pay()).toBe(${value}))`);
    return check();
  }
  expect(await replay(project, await version(50), await version(0))).toMatchObject({
    status: 'unavailable', reason: 'config_dependency_conflict', tests: [],
  });
}, 30_000);

test('restores a changed constant compared in the assertion argument, keeping the new implementation', async () => {
  const { project, write, check } = await fixture();
  await write('pay.test.ts', `import {it,expect} from 'vitest'; import {pay} from './pay';
    import {limit} from './limits'; it('cashback',()=>expect(pay()===limit).toBe(true))`);
  async function version(value: number) {
    await write('pay.ts', `export function pay(){ return ${value} }`);
    await write('limits.ts', `export const limit = ${value}`);
    return check();
  }
  expect(await replay(project, await version(50), await version(0))).toMatchObject({
    status: 'failed', tests: [{ name: 'cashback', status: 'failed' }],
  });
}, 30_000);

test('missing assets in the reconstructed tree must not produce either a false pass or false failure', async () => {
  const { project, root, write, snapshot } = await fixture();
  await write('fixture.txt', 'sensitive fixture');
  async function version(value: number, fallback: number, expected: string): Promise<Evidence> {
    await write('pay.ts', `import {existsSync} from 'node:fs';
      export function pay(){ return existsSync('fixture.txt') ? ${value} : ${fallback} }`);
    await write('pay.test.ts', `import {it,expect} from 'vitest'; import {pay} from './pay';
      it('cashback',()=>expect(pay()).toBe(${expected}))`);
    const { files, paths } = await snapshot();
    return { files, paths, scope: null, tests: [{ file: 'pay.test.ts', name: 'cashback', status: 'passed' }] };
  }
  const base = await version(50, 0, '50');
  for (const next of [await version(50, 0, '5*10'), await version(0, 50, '0')]) {
    const result = await replay(project, base, next);
    expect(result).toMatchObject({ status: 'unavailable', reason: 'resource_outside_snapshot' });
    expect(JSON.stringify(result)).not.toContain('fixture.txt');
  }
  const current = await snapshot();
  await rm(join(root, 'fixture.txt'));
  expect((await snapshot()).fingerprint).not.toBe(current.fingerprint);
}, 15_000);
