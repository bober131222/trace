import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';

type Report = {
  id: string;
  status: 'passed' | 'failed' | 'unverified';
  tests: { file: string; name: string; status: string; duration: number }[];
  issues: string[];
  scope: string | null;
};

function execute(command: string, args: string[], env = process.env, cwd?: string) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    execFile(command, args, { cwd, env, timeout: 20_000 }, (error, stdout, stderr) => {
      if (error && (error.killed || typeof error.code !== 'number')) return reject(error);
      resolve({ code: Number(error?.code ?? 0), stdout, stderr });
    });
  });
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'trace-native-audit-'));
  const project = join(root, 'проект оплаты');
  const home = join(root, 'data');
  await mkdir(project);
  await mkdir(home);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const init = await execute('git', ['init', '-q', '--template=', project], env);
  expect(init.code).toBe(0);
  await symlink(resolve('node_modules'), join(project, 'node_modules'), 'junction');
  const write = (file: string, text: string) => writeFile(join(project, file), text);
  await write('package.json', '{"name":"example","private":true,"type":"module"}');
  const check = (...args: string[]) =>
    execute(
      process.execPath,
      ['node_modules/tsx/dist/cli.mjs', 'scripts/trace.ts', 'check', project, '--trust', ...args],
      { ...env, TRACE_HOME: home },
    );
  const close = () => rm(root, { force: true, recursive: true });
  return { check, close, home, project, write };
}

const success = "import { test } from 'vitest'; test('pays', () => {});";

test('scope selects an exact path, never a basename substring', async () => {
  const { write, check, close } = await fixture();
  try {
    await write('cart.test.ts', success);
    await write('old-cart.test.ts', "throw Error('outside the selected scope');");
    const selected = await check('--scope', 'cart.test.ts');
    expect(selected.code, selected.stderr).toBe(0);
    const result = JSON.parse(selected.stdout) as Report;
    expect(result.scope).toBe('cart.test.ts');
    expect(result.status).toBe('passed');
    expect(result.tests.map((row) => row.file)).toEqual(['cart.test.ts']);
    await write('old-cart.test.ts', success);
    const missing = await check('--scope', 'art.test.ts');
    expect(missing.code).not.toBe(0);
  } finally {
    await close();
  }
}, 45_000);

test('trusted check never accepts a shell command or an update flag as scope', async () => {
  const { write, check, close } = await fixture();
  try {
    await write('cart.test.ts', success);
    for (const value of ['vitest run', '--update', '../cart.test.ts']) {
      const response = await check('--scope', value);
      expect(response.code, value).not.toBe(0);
      expect(response.stdout).not.toMatch(/"status"\s*:\s*"passed"/);
    }
  } finally {
    await close();
  }
}, 65_000);

test('a focused passing test cannot mask a skipped failure', async () => {
  const { write, check, close } = await fixture();
  try {
    await write('vitest.config.ts', 'export default { test: { allowOnly: true } };');
    await write(
      'cart.test.ts',
      `
      import { test } from 'vitest';
      test.only('focused', () => {});
      test('not executed', () => { throw Error('uncovered'); });
    `,
    );
    const response = await check();
    const result = JSON.parse(response.stdout) as Report;
    expect(response.code).not.toBe(0);
    expect(result.status).not.toBe('passed');
    expect(result.tests).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: expect.stringContaining('not executed'), status: 'skipped' }),
      ]),
    );
  } finally {
    await close();
  }
}, 25_000);

test('project snapshot update settings cannot turn a mismatch into a pass or rewrite the test', async () => {
  const { write, check, project, close } = await fixture();
  try {
    await write('vitest.config.ts', 'export default { test: { update: true } };');
    const file = 'cart.test.ts';
    const source = `import { test, expect } from 'vitest';
test('balance', () => expect(101).toMatchInlineSnapshot(\`100\`));
`;
    await write(file, source);
    const response = await check();
    expect.soft(await readFile(join(project, file), 'utf8')).toBe(source);
    expect.soft(response.code).not.toBe(0);
    expect((JSON.parse(response.stdout) as Report).status).not.toBe('passed');
  } finally {
    await close();
  }
}, 25_000);

test('a configured coverage check cannot be silently disabled to return a passing result', async () => {
  const { write, check, project, close } = await fixture();
  try {
    await write('cart.test.ts', success);
    await write('coverage.ts', "throw Error('Coverage provider failed');");
    await write(
      'vitest.config.ts',
      `
      export default { test: { coverage: {
        enabled: true, provider: 'custom', customProviderModule: './coverage.ts'
      } } };
    `,
    );
    const native = await execute(
      process.execPath,
      ['node_modules/vitest/vitest.mjs', 'run'],
      { ...process.env, CI: '1' },
      project,
    );
    expect(native.code).not.toBe(0);
    expect(native.stderr).toContain('CoverageProviderModule');
    const response = await check();
    expect.soft(response.code).not.toBe(0);
    expect(JSON.parse(response.stdout)).toMatchObject({
      status: 'unverified',
      issues: ['coverage_unsupported'],
    });
  } finally {
    await close();
  }
}, 45_000);

test('Vitest error text and code frames stay out of CLI output and durable reports', async () => {
  const { write, check, home, close } = await fixture();
  try {
    const marker = randomUUID();
    await write('tokens.ts', `export function pay() { throw Error('${marker}'); } // ${marker}`);
    await write(
      'cart.test.ts',
      `
      import { test } from 'vitest';
      import { pay } from './tokens.js';
      test('pays', () => pay());
    `,
    );
    const response = await check();
    expect(response.code).not.toBe(0);
    expect((response.stdout + response.stderr).includes(marker)).toBe(false);
    const result = JSON.parse(response.stdout) as Report;
    expect(result.status).toBe('failed');
    expect(result.tests.some((row) => row.status === 'failed')).toBe(true);
    for (const file of await readdir(home, { recursive: true, withFileTypes: true })) {
      if (!file.isFile()) continue;
      const bytes = await readFile(join(file.parentPath, file.name));
      expect(bytes.includes(marker), file.name).toBe(false);
    }
  } finally {
    await close();
  }
}, 25_000);
