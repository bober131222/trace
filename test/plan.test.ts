import { mkdtemp, mkdir, writeFile, rm, symlink, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test } from 'vitest';
import { parsePlan } from '../src/plan.js';
import { resolveTestFile } from '../src/test-file.js';

const one = { id: 'zero', input: { n: 1 }, expected: { calls: [], result: null } };
const plan = {
  version: 1, task: 'Порог', testFile: 'проверки/one test.ts',
  point: 'Payment.credit', scenarios: [one],
};

test('takes a detached snapshot of an approved plan and preserves explicit null', () => {
  const source = structuredClone(plan);
  const copy = parsePlan(source);
  source.scenarios[0].input.n = 2;
  expect(copy).toEqual(plan);
});

test.each(['../other', 'x/../../file.ts', '/tmp/t.ts', 'D:/x', 'D:\\x', '..\\x', '//host/x', 'a//b', './x', 'dir/.. /a', 'x\0y'])(
  'rejects ambiguous or outside paths: %s', testFile => {
    expect(() => parsePlan({ ...plan, testFile })).toThrow(/testFile/);
  },
);

test('rejects a symlink outside the project, even in a similarly named directory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trace-plan-'));
  const root = join(dir, 'project');
  try {
    await mkdir(join(root, 'проверки'), { recursive: true });
    const good = join(root, plan.testFile);
    await writeFile(good, '');
    await expect(resolveTestFile(root, parsePlan(plan))).resolves.toBe(await realpath(good));
    const other = join(dir, 'project-copy');
    await mkdir(other);
    await writeFile(join(other, 'test.ts'), '');
    await symlink(other, join(root, 'escape'), 'junction');
    await expect(resolveTestFile(root, parsePlan({ ...plan, testFile: 'escape/test.ts' })))
      .rejects.toThrow(/outside/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('rejects missing fields, unknown versions and duplicate IDs at the relevant field', () => {
  expect(() => parsePlan({ ...plan, version: 2 })).toThrow(/version/);
  expect(() => parsePlan({ ...plan, scenarios: [] })).toThrow(/scenarios/);
  expect(() => parsePlan({ ...plan, scenarios: [one, one] })).toThrow(/Duplicate scenario ID/);
  expect(() => parsePlan({ ...plan, scenarios: [{ ...one, expected: { calls: [] } }] })).toThrow(/result/);
  expect(() => parsePlan({ ...plan, scenarios: [{ id: 'x', expected: one.expected }] })).toThrow(/input/);
  expect(() => parsePlan({ ...plan, command: 'no' })).toThrow(/command/);
});

test('rejects data that would silently disappear or change in JSON', () => {
  const cyclic: unknown[] = [];
  cyclic.push(cyclic);
  for (const bad of [NaN, Infinity, undefined, BigInt(1), () => null, new Date(), new Array(1), cyclic]) {
    expect(() => parsePlan({ ...plan, scenarios: [{ ...one, input: { bad } }] }))
      .toThrow(/scenarios.0.input.bad/);
  }
});
