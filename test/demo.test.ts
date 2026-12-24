import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { compare } from '../src/compare.js';
import { createDemo, setExample } from '../src/demo.js';
import { parsePlan } from '../src/plan.js';
import { inspectProject, snapshotProject } from '../src/project.js';
import { runTests } from '../src/runner.js';

let home: string;

beforeEach(async () => { home = await mkdtemp(join(tmpdir(), 'TRACE обучение ')); });
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

test('runs the same approved plan in real Vitest for all three working tree states', async () => {
  const root = await createDemo(home);
  const project = await inspectProject(root);
  const plan = parsePlan(JSON.parse(await readFile(join(root, '.trace/plan.json'), 'utf8')));
  await promisify(execFile)(process.execPath, [
    'node_modules/typescript/bin/tsc', '--target', 'es2023', '--module', 'NodeNext',
    '--strict', '--skipLibCheck', '--noEmit', plan.testFile,
  ], { cwd: root });
  const snapshot = () => snapshotProject(root, plan.testFile);
  const initial = await snapshot();
  expect(initial.files['trace-adapter/observe.ts']).toBeTruthy();
  expect(compare(plan, await runTests(project, plan)).status).toBe('matched');

  await setExample(root, 'boundary');
  expect(await createDemo(home)).toBe(root);
  const boundary = await snapshot();
  expect(boundary.fingerprint).not.toBe(initial.fingerprint);
  const report = compare(plan, await runTests(project, plan));
  expect(report.scenarios.filter(row => row.status !== 'matched').map(row => row.id)).toEqual(['threshold']);

  await setExample(root, 'double');
  const double = await snapshot();
  expect(double.fingerprint).not.toBe(boundary.fingerprint);
  const repeated = compare(plan, await runTests(project, plan));
  expect(repeated.scenarios.find(row => row.id === 'threshold')).toEqual({
    id: 'threshold', status: 'mismatch', differences: [{ path: 'calls.length', expected: 1, actual: 2 }],
  });

  await setExample(root, 'correct');
  expect(await snapshot()).toEqual(initial);
}, 45_000);

test('reset preserves custom edits and only replaces an owned demo', async () => {
  const root = await createDemo(home);
  const file = join(root, 'payment.ts');
  const original = await readFile(file, 'utf8');
  await writeFile(file, 'my edits');
  await expect(setExample(root, 'double')).rejects.toThrow(/local edits/);
  expect(await createDemo(home, true)).toBe(root);
  expect(await readFile(file, 'utf8')).toBe(original);
  const backup = (await readdir(home)).find(name => name.startsWith('cashback-demo.backup-'));
  expect(await readFile(join(home, backup!, 'payment.ts'), 'utf8')).toBe('my edits');
});

test('refuses to take over unrelated folders and symlinks', async () => {
  const root = join(home, 'cashback-demo');
  await mkdir(root);
  await writeFile(join(root, 'payment.ts'), 'leave alone');
  await expect(createDemo(home, true)).rejects.toThrow(/Refusing/);
  await expect(setExample(root, 'boundary')).rejects.toThrow(/Refusing/);
  expect(await readFile(join(root, 'payment.ts'), 'utf8')).toBe('leave alone');
  const elsewhere = join(home, 'other');
  await mkdir(elsewhere);
  await symlink(root, join(elsewhere, 'cashback-demo'), 'dir');
  await expect(createDemo(elsewhere, true)).rejects.toThrow(/Refusing/);
});
