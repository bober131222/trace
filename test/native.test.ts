import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { History } from '../src/history.js';
import { expect, test } from 'vitest';

const execute = promisify(execFile);
const cli = [resolve('node_modules/tsx/dist/cli.mjs'), resolve('scripts/trace.ts'), 'check'];
type Result = {
  id: string;
  status: 'passed' | 'failed' | 'unverified';
  scope: string | null;
  tests: { file: string; name: string; status: string; duration: number }[];
  issues: string[];
};

async function repository() {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'TRACE без адаптера ')));
  const root = join(home, 'project');
  await mkdir(root);
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
    TRACE_HOME: home,
  };
  await execute('git', ['init', '-q', '--template='], { cwd: root, env });
  await symlink(resolve('node_modules'), join(root, 'node_modules'), 'junction');
  const write = (file: string, text: string) => writeFile(join(root, file), text);
  await write('package.json', '{"name":"trace-fixture","type":"module"}');
  await write('.gitignore', 'node_modules\n');
  await write(
    'vitest.config.ts',
    `
    import { writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    writeFileSync(join(process.env.TRACE_HOME, 'configured'), 'yes');
    export default { test: { env: { LOCAL_SETTING: 'loaded' }, passWithNoTests: true } };
  `,
  );

  async function invoke(...args: string[]) {
    return new Promise<{ code: number; stdout: string; stderr: string }>((done, reject) => {
      execFile(process.execPath, [...cli, root, ...args], { env, timeout: 20_000 }, (err, stdout, stderr) => {
        if (err && typeof err.code !== 'number') return reject(err);
        done({ code: Number(err?.code ?? 0), stdout, stderr });
      });
    });
  }
  async function check(scope?: string) {
    const { code, stdout, stderr } = await invoke('--trust', ...(scope ? ['--scope', scope] : []));
    expect(stdout.trim(), stderr).not.toBe('');
    const report: Result = JSON.parse(stdout);
    expect(report.id).toMatch(/\S/);
    expect(report.scope).toBe(scope ?? null);
    expect(['passed', 'failed', 'unverified']).toContain(report.status);
    expect(code === 0).toBe(report.status === 'passed');
    expect(Array.isArray(report.issues)).toBe(true);
    for (const row of report.tests) {
      expect(row.duration).toBeGreaterThanOrEqual(0);
      expect(['passed', 'failed', 'skipped', 'todo']).toContain(row.status);
    }
    return report;
  }
  return { root, home, env, write, invoke, check };
}

test('trusted check matches native Vitest and leaves sources, tests and Git index intact', async () => {
  const { root, home, env, write, invoke, check } = await repository();
  try {
    await mkdir(join(root, 'src'));
    await write('src/price.ts', 'export const price = (n: number) => n * 2;');
    await write(
      'src/price.test.ts',
      `
      import { describe, test, expect } from 'vitest';
      import { price } from './price';
      describe('Цена', () => test('два', () => expect(price(2)).toBe(4)));
    `,
    );
    await write(
      'config.test.ts',
      `
      import { test, expect } from 'vitest';
      test('env', () => expect(process.env.LOCAL_SETTING).toBe('loaded'));
    `,
    );
    await execute('git', ['add', '--', '.'], { cwd: root, env });
    async function contents() {
      const paths = [
        '.git/index',
        '.gitignore',
        'package.json',
        'vitest.config.ts',
        'config.test.ts',
        'src/price.ts',
        'src/price.test.ts',
      ];
      return {
        names: (await readdir(root)).sort(),
        src: (await readdir(join(root, 'src'))).sort(),
        files: await Promise.all(paths.map((file) => readFile(join(root, file)))),
      };
    }
    const before = await contents();
    expect((await invoke()).code).not.toBe(0);
    expect(existsSync(join(home, 'configured'))).toBe(false);
    const report = await check();
    expect(report.status, report.issues.join('\n')).toBe('passed');
    expect(existsSync(join(home, 'configured'))).toBe(true);
    expect(await contents()).toEqual(before);

    const { stdout } = await execute(
      process.execPath,
      ['node_modules/vitest/vitest.mjs', 'run', '--reporter=json'],
      { cwd: root, env },
    );
    type File = { name: string; assertionResults: { fullName: string; status: string }[] };
    const native: { testResults: File[] } = JSON.parse(stdout);
    const expected = native.testResults.flatMap((file) =>
      file.assertionResults.map((test) => [relative(root, file.name), test.fullName, test.status]),
    );
    expect(expected).toHaveLength(2);
    expect(report.tests.map((t) => [t.file, t.name.replaceAll(' > ', ' '), t.status]).sort()).toEqual(
      expected.sort(),
    );
    const scoped = await check('src/price.test.ts');
    expect(scoped.status).toBe('passed');
    expect(scoped.tests).toMatchObject([{ file: 'src/price.test.ts', status: 'passed' }]);
    const repeated = await invoke('--trust');
    const stored = JSON.parse(repeated.stdout) as Result;
    expect(stored.scope).toBe('src/price.test.ts');
    expect(stored.tests).toHaveLength(1);
    expect(stored.id).not.toBe(scoped.id);
    const db = new History(join(home, 'history.sqlite'), root);
    try {
      expect(db.latestNative()).toEqual(stored);
      expect(db.nativeScope()).toBe('src/price.test.ts');
      const source = await readFile(join(root, 'src/price.test.ts'));
      await rm(join(root, 'src/price.test.ts'));
      const missing = await invoke('--trust');
      expect(missing.code).toBe(2);
      expect(db.latestNative()).toMatchObject({ status: 'unverified', issues: ['scope_unavailable'] });
      await write('src/price.test.ts', source.toString());
      const directory = await check('src');
      expect(directory.tests).toHaveLength(1);
      const reset = await invoke('--trust', '--scope', '.');
      expect(reset.code).toBe(0);
      expect(db.latestNative()?.tests).toHaveLength(2);
      expect(db.nativeScope()).toBeNull();
    } finally {
      db.close();
    }
    expect(await contents()).toEqual(before);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}, 60_000);

test('empty discovery, skips, failed assertions, failed hooks and collection errors cannot pass', async () => {
  const { home, write, check } = await repository();
  try {
    const empty = await check();
    expect(empty.status).toBe('unverified');
    expect(empty.tests).toEqual([]);
    const file = 'ordinary.test.ts';
    const run = async (suite: string) => {
      await write(file, "import { test, expect, afterAll } from 'vitest';\n" + suite);
      return check();
    };
    const failed = await run("test('wrong', () => expect(1).toBe(2));");
    expect(failed.status).toBe('failed');
    expect(failed.tests).toMatchObject([{ file, name: 'wrong', status: 'failed' }]);
    const skipped = await run("test('ok', () => {}); test.skip('later', () => {}); test.todo('pending');");
    expect(skipped.status).toBe('unverified');
    expect(skipped.tests.map((t) => t.status).sort()).toEqual(['passed', 'skipped', 'todo']);
    const hook = await run("test('ok', () => {}); afterAll(() => { throw Error('afterAll'); });");
    expect(hook.status).not.toBe('passed');
    expect(hook.tests).toMatchObject([{ file, name: 'ok', status: 'passed' }]);
    expect(hook.issues.length).toBeGreaterThan(0);
    await write('healthy.test.ts', "import { test } from 'vitest'; test('healthy', () => {});");
    const broken = await run("throw Error('collection failed');");
    expect(broken.status).not.toBe('passed');
    expect(broken.issues.length).toBeGreaterThan(0);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}, 90_000);
