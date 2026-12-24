import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, vi } from 'vitest';
import { compare } from '../src/compare.js';
import { parsePlan } from '../src/plan.js';
import { runTests } from '../src/runner.js';
import { watchSources } from '../src/watch.js';

const vitest = resolve('node_modules/vitest/vitest.mjs');
const plan = parsePlan({
  task: 'Порог', version: 1, testFile: 'проверка оплаты.test.ts', point: 'Payment.credit',
  scenarios: [{ id: 'порог', input: { n: 1 }, expected: { calls: [[1]], result: 2 } }],
});

async function fixture(body: string, run: (project: { root: string; vitest: string }) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'внешний проект '));
  try {
    await symlink(resolve('node_modules'), join(root, 'node_modules'), 'junction');
    await writeFile(join(root, plan.testFile), `
      import { test, expect } from 'vitest';
      import { writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      test('run', async () => {
        const dir = process.env.TRACE_RUN_DIR;
        writeFileSync('started', dir);
        const event = join(dir, 'event.json');
        ${body}
      });
    `);
    await run({ root, vitest });
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

test('runs the actual cashback observer and preserves zero calls', async () => {
  const root = resolve('examples/cashback');
  const example = parsePlan(JSON.parse(await readFile(join(root, 'plan.json'), 'utf8')));
  const rows = await runTests({ root, vitest }, example);
  expect(compare(example, rows).status).toBe('matched');
  expect(rows.find(row => row.id === 'below')).toMatchObject({ attached: true, calls: [] });
  const unavailable = await runTests({ root, vitest }, { ...example, testFile: 'unavailable.test.ts' });
  expect(unavailable).toMatchObject([{ id: 'unavailable', status: 'unverified', attached: false }]);
}, 15_000);

test('runs only the selected test, supplies inputs without expectations and isolates retries', async () => {
  await fixture(`
    expect(process.env.LOCAL_CONFIG).toBe('yes');
    const [item] = JSON.parse(process.env.TRACE_SCENARIOS_JSON);
    expect(item).toEqual({ id: 'порог', input: { n: 1 } });
    writeFileSync(event, JSON.stringify({
      ...item, point: 'Payment.credit', status: 'observed', attached: true,
      calls: [[item.input.n]], result: item.input.n + 1
    }));
  `, async project => {
    await writeFile(join(project.root, 'vitest.config.ts'),
      'export default { test: { env: { LOCAL_CONFIG: "yes" } } }');
    await writeFile(join(project.root, 'also ' + plan.testFile), 'throw Error("wrong test")');
    const dirs = new Set();
    const watcher = watchSources(project.root,[plan.testFile,'vitest.config.ts']);
    try {
      for (let i = 0; i < 2; i++) {
        expect(compare(plan, await runTests(project, plan)).status).toBe('matched');
        const dir = await readFile(join(project.root, 'started'), 'utf8');
        expect(existsSync(dir)).toBe(false);
        dirs.add(dir);
      }
      expect(watcher.changed()).toBe(false);
    } finally {
      watcher.close();
    }
    expect(dirs.size).toBe(2);
  });
}, 20_000);

test.each([
  ['writeFileSync(event, "{}")', /Invalid observation/],
  ['writeFileSync(event, "{}"); throw Error("check failed")', /^Vitest failed \(1\)$/],
] as const)('rejects invalid or incomplete runs (%s)', async (body, error) => {
  await fixture(body, async project => {
    await expect(runTests(project, plan)).rejects.toThrow(error);
    expect(existsSync(await readFile(join(project.root, 'started'), 'utf8'))).toBe(false);
  });
}, 15_000);

test('rejects flags and a cancelled signal, times out and stops an active worker', async () => {
  await fixture('await new Promise(() => {})', async project => {
    await expect(runTests(project, { ...plan, testFile: '--help' })).rejects.toThrow(/flag/);
    await expect(runTests(project, plan, { signal: AbortSignal.abort() })).rejects.toThrow(/cancelled/);
    await expect(runTests(project, plan, { timeoutMs: 5 })).rejects.toThrow(/timed out/);
    const controller = new AbortController();
    const result = runTests(project, plan, { signal: controller.signal });
    const started = join(project.root, 'started');
    await vi.waitFor(() => expect(existsSync(started)).toBe(true), { timeout: 10_000 });
    controller.abort();
    await expect(result).rejects.toThrow(/cancelled/);
    expect(existsSync(await readFile(started, 'utf8'))).toBe(false);
  });
}, 15_000);
