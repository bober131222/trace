import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { installAdapter, readDraft, readIncoming, writeExchange } from '../src/integration.js';
import { runTests } from '../src/runner.js';
import { compare } from '../src/compare.js';

let temp: string;
let root: string;
const path = (file: string) => join(root, file);
const plan = {
  version: 1, task: 'Порог', testFile: 'payment.test.ts', point: 'CashbackService.credit',
  scenarios: [{ id: 'threshold', input: 1000, expected: { calls: [[1000]], result: 50 } }],
};

beforeEach(async () => {
  temp = await realpath(await mkdtemp(join(tmpdir(), 'trace-codex-')));
  root = join(temp, 'Проект с пробелами');
  await mkdir(root);
});
afterEach(async () => { await rm(temp, { recursive: true, force: true }); });

test('installs only missing files and preserves local instructions and edits', async () => {
  await writeFile(path('AGENTS.md'), 'User rules');
  const added = await installAdapter(root);
  expect(added.sort()).toEqual([
    '.trace/.gitignore', '.trace/CODEX.md', 'trace-adapter/observation.ts',
    'trace-adapter/observe.ts', 'trace-adapter/record.ts', 'trace-adapter/scenarios.ts',
  ]);
  expect(await readFile(path('.trace/CODEX.md'), 'utf8')).toContain('.trace/approved.json');
  expect(await readFile(path('.trace/.gitignore'), 'utf8')).toContain('*');
  expect(await installAdapter(root)).toEqual([]);
  await writeFile(path('trace-adapter/record.ts'), 'User edits');
  await rm(path('trace-adapter/observe.ts'));
  await expect(installAdapter(root)).rejects.toThrow(/record.ts/);
  expect(await readFile(path('AGENTS.md'), 'utf8')).toBe('User rules');
  expect(await readFile(path('trace-adapter/record.ts'), 'utf8')).toBe('User edits');
  expect(await readdir(path('trace-adapter'))).not.toContain('observe.ts');
});

test('accepts a missing draft, validates an existing one and keeps the approved plan separate', async () => {
  expect(await readDraft(root)).toBeNull();
  await installAdapter(root);
  expect(await readDraft(root)).toBeNull();
  const draft = path('.trace/plan.json');
  await writeFile(draft, JSON.stringify(plan));
  expect(await readDraft(root)).toEqual(plan);
  await writeExchange(root, 'approved', plan);
  await writeFile(draft, JSON.stringify({ ...plan, version: 2 }));
  await expect(readDraft(root)).rejects.toThrow(/version/);
  await writeFile(draft, 'invalid');
  await expect(readDraft(root)).rejects.toThrow(/plan.json/);
  expect(JSON.parse(await readFile(path('.trace/approved.json'), 'utf8'))).toEqual(plan);
});

test('replaces reports atomically and preserves the previous file on serialization failure', async () => {
  await writeExchange(root, 'report', { id: 1 });
  await writeExchange(root, 'report', { id: 2 });
  await expect(writeExchange(root, 'report', { id: 3n })).rejects.toThrow();
  expect(JSON.parse(await readFile(path('.trace/report.json'), 'utf8'))).toEqual({ id: 2 });
  expect((await readdir(path('.trace'))).sort()).toEqual(['.gitignore', 'report.json']);
});

test('rejects links for directories and files including dangling links', async () => {
  const outside = join(temp, 'outside');
  await mkdir(outside);
  await symlink(outside, path('.trace'), 'dir');
  await expect(readDraft(root)).rejects.toThrow();
  await expect(writeExchange(root, 'report', {})).rejects.toThrow();
  await expect(installAdapter(root)).rejects.toThrow();
  await rm(path('.trace'));
  await symlink(outside, path('trace-adapter'), 'dir');
  await expect(installAdapter(root)).rejects.toThrow();
  await rm(path('trace-adapter'));
  await installAdapter(root);
  for (const name of ['plan', 'approved', 'report']) {
    await symlink(join(outside, 'missing'), path('.trace/' + name + '.json'));
  }
  await expect(readDraft(root)).rejects.toThrow();
  await expect(writeExchange(root, 'approved', plan)).rejects.toThrow();
  await expect(writeExchange(root, 'report', {})).rejects.toThrow();
  expect(await readdir(outside)).toEqual([]);
});

test('installed scenario helper uses approved inputs and fails on a broken payload', async () => {
  await installAdapter(root);
  await writeFile(path('package.json'), '{"type":"module"}');
  await writeFile(path('scenario-check.ts'), `
    import { scenarios } from './trace-adapter/scenarios.js';
    import assert from 'node:assert/strict';
    delete process.env.TRACE_RUN_DIR;
    delete process.env.TRACE_SCENARIOS_JSON;
    const fallback = [{ id: 'fallback', input: 1 }];
    assert.deepEqual(scenarios(fallback), fallback);
    process.env.TRACE_RUN_DIR = 'run';
    assert.throws(() => scenarios(fallback));
    const actual = [{ id: 'approved', input: { n: 2 } }];
    process.env.TRACE_SCENARIOS_JSON = JSON.stringify(actual);
    assert.deepEqual(scenarios(fallback), actual);
    for (const bad of ['{', '[]', '[{}]', '[{"id":"x"}]', JSON.stringify([...actual, ...actual])]) {
      process.env.TRACE_SCENARIOS_JSON = bad;
      assert.throws(() => scenarios(fallback));
    }
  `);
  await promisify(execFile)(process.execPath, ['--import', 'tsx', path('scenario-check.ts')]);
});

test('the installed Codex instructions produce a working Vitest test with a user-added case', async () => {
  await installAdapter(root);
  const instructions = await readFile(path('.trace/CODEX.md'), 'utf8');
  const example = (lang: string) => instructions.split('```' + lang + '\n')[1].split('```')[0];
  await writeFile(path('.trace/plan.json'), example('json'));
  await writeFile(path('payment.test.ts'), example('ts'));
  await copyFile(new URL('../examples/cashback/payment.ts', import.meta.url), path('payment.ts'));
  await symlink(fileURLToPath(new URL('../node_modules', import.meta.url)), path('node_modules'), 'junction');
  const approved = await readDraft(root);
  if (!approved) throw new Error('Missing plan');
  approved.scenarios.push({
    id: 'user-added', input: { amount: 1400, approved: true }, expected: { calls: [[1400]], result: 70 },
  });
  await writeExchange(root, 'approved', approved);
  const rows = await runTests({ root, vitest: path('node_modules/vitest/vitest.mjs') }, approved);
  expect(rows).toHaveLength(4);
  expect(compare(approved, rows).status).toBe('matched');
}, 15_000);

test('accepts addressed drafts and rejects partial or malformed envelopes', async () => {
  await mkdir(path('.trace'));
  const write = (value: unknown) => writeFile(path('.trace/plan.json'), JSON.stringify(value));
  const taskId = 'c01354af-f3e0-4b6c-a5c5-c3755834fe0a';
  await write(plan);
  expect(await readIncoming(root)).toEqual({ plan });
  const envelope = { taskId, baseRevision: 2, plan };
  await write(envelope);
  expect(await readIncoming(root)).toEqual(envelope);
  for (const invalid of [{ plan, taskId }, { plan, baseRevision: 1 }, { ...envelope, taskId: '../' },
    { ...envelope, baseRevision: 0 }, { ...envelope, plan: {} }, { ...envelope, approve: true }]) {
    await write(invalid);
    await expect(readIncoming(root)).rejects.toThrow();
  }
});
