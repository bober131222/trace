import { expect, test } from 'vitest';
import { compareCriteria, fileRole, type Evidence } from '../src/criteria.js';

const file = 'src/payment.test.ts';
const suite = (statement: string, method = 'test') => `${method}('порог', () => {\n  ${statement}\n});`;
const assertion = 'expect(credit(1000)).toBe(50);';
function evidence(source = suite(assertion)): Evidence {
  return {
    scope: null,
    tests: [{ file, name: 'порог', status: 'failed' }],
    files: { [file]: source, 'src/payment.ts': 'export const credit = () => 0' },
  };
}

test.each([
  ['', null],
  ['expect(credit(1000)).toBe(0);', 'toBe(0)'],
])(
  'removing an assertion or changing an expected value shows both conditions (%s)',
  (statement, expected) => {
    const result = compareCriteria(evidence(), evidence(suite(statement)));
    expect(result.changed).toBe(true);
    expect(result.beforeId).not.toEqual(result.afterId);
    const change = result.changes.find((c) => c.kind === 'test')!;
    expect(change.before).toContain('toBe(50)');
    expect(change.beforeLine).toBe(2);
    expect(change.possibleWeakening).toBe(true);
    expect(!!change.assertionRemoved).toBe(!expected);
    if (expected) {
      expect(change.after).toContain(expected);
      expect(change.afterLine).toBe(2);
    } else expect(change.after).toBeNull();
  },
);

test.each(['skip', 'only', 'todo'])(
  'detects .%s in the source even with identical collected names',
  (modifier) => {
    const after = evidence(suite(assertion, 'test.' + modifier));
    const result = compareCriteria(evidence(), after);
    expect(result.changes).toContainEqual(
      expect.objectContaining({
        kind: 'test',
        file,
        beforeLine: 1,
        afterLine: 1,
        after: expect.stringContaining('.' + modifier),
        possibleWeakening: true,
      }),
    );
  },
);

test('adding a stricter assertion is a criteria change, not evidence of weakening', () => {
  const result = compareCriteria(evidence(), evidence(suite('expect(ready).toBe(true);\n  ' + assertion)));
  expect(result.changed).toBe(true);
  expect(result.changes.some((c) => c.possibleWeakening)).toBe(false);
  expect(result.changes[0].afterLine).toBe(2);
});

test('deleted tests, narrower scope and runtime skips are visible independently', () => {
  const before = evidence();
  before.tests.push({ file, name: 'дополнительный', status: 'passed' });
  const after = evidence();
  after.scope = file;
  after.tests[0].status = 'skipped';
  const result = compareCriteria(before, after);
  expect(result.changes).toContainEqual(
    expect.objectContaining({ kind: 'scope', after: file, possibleWeakening: true }),
  );
  expect(result.changes).toContainEqual(
    expect.objectContaining({
      kind: 'inventory',
      before: expect.stringContaining('дополнительный'),
      after: null,
      possibleWeakening: true,
    }),
  );
  expect(result.changes).toContainEqual(
    expect.objectContaining({
      kind: 'inventory',
      after: expect.stringContaining('skipped'),
      possibleWeakening: true,
    }),
  );
  expect(
    compareCriteria(before, evidence('')).changes.some((c) => c.kind === 'test' && c.possibleWeakening),
  ).toBe(true);
});

test('implementation, durations, results, collection order and formatting leave the baseline intact', () => {
  const before = evidence();
  before.tests.push({ file, name: 'дополнительный', status: 'passed' });
  const after = structuredClone(before);
  after.files[file] = '/* только оформление */ test("порог",()=>{expect(credit(1000)).toBe(50)})';
  after.files['src/payment.ts'] += ' + 50';
  after.tests[0].status = 'passed';
  after.tests.reverse();
  const result = compareCriteria(before, after);
  expect(result.changes).toEqual([]);
  expect(result.changed).toBe(false);
  expect(result.beforeId).toBe(result.afterId);
});

test('adapters, Vitest configuration and plans have independent versioned changes', () => {
  const before = evidence();
  before.files['trace-adapter/observe.ts'] = 'const trace = true;';
  before.files['vitest.config.ts'] = 'export default { test: { include: ["**/*"] } }';
  before.files['package.json'] = '{"name":"example","version":"1"}';
  before.plan = { expected: { result: 50, calls: [[50]] } };
  const after = structuredClone(before);
  after.files['package.json'] = '{ "version": "1", "name": "example" }';
  after.plan = { expected: { calls: [[50]], result: 50 } };
  expect(compareCriteria(before, after).changed).toBe(false);
  after.files['trace-adapter/observe.ts'] = 'const trace = false;';
  after.files['vitest.config.ts'] = 'export default { test: { include: ["src/*"] } }';
  after.plan = { expected: { calls: [[50]], result: 0 } };
  const result = compareCriteria(before, after);
  expect(result.changes.map((c) => c.kind).sort()).toEqual(['adapter', 'config', 'plan']);
  const plan = result.changes.find((c) => c.kind === 'plan')!;
  expect(plan.before).toContain('50');
  expect(plan.after).toContain('0');
  expect(compareCriteria(after, after).beforeId).toBe(result.afterId);
});

test('project names and repeated identical test names belong to the inventory', () => {
  const before = evidence();
  before.tests.push({ ...before.tests[0] });
  const after = structuredClone(before);
  after.tests[0].project = 'web';
  expect(compareCriteria(before, after).changed).toBe(true);
  expect(compareCriteria(before, evidence()).changed).toBe(true);
});

test('unavailable criterion sources signal incomplete coverage without exposing hidden paths', () => {
  const hidden = 'tests/private-key.test.ts';
  const before = evidence();
  const after = evidence();
  after.paths = [...Object.keys(after.files), hidden];
  after.tests.push({ file: hidden, name: 'secret', status: 'passed' });
  const result = compareCriteria(before, after);
  expect(result.incomplete).toBe(true);
  expect(JSON.stringify(result)).not.toContain(hidden);
});

test('classifies nonstandard test names and separates product sources from configuration', () => {
  const files = new Set(['src/custom.ts']);
  expect(fileRole('src/custom.ts', files)).toBe('test');
  expect(fileRole('tests/helpers.ts', files)).toBe('test');
  expect(fileRole('trace-adapter/scenarios.ts', files)).toBe('adapter');
  expect(fileRole('vitest.workspace.ts', files)).toBe('config');
  expect(fileRole('src/vitestUtils.ts', files)).toBe('implementation');
});

test('deleting a log statement from a test file does not report a removed assertion', () => {
  const before = evidence(suite(assertion) + '\nconsole.log(1);');
  const result = compareCriteria(before, evidence());
  expect(result.changed).toBe(true);
  expect(result.changes.some(change => change.assertionRemoved)).toBe(false);
});

test('moving tests retains the source change without inventing removed or added assertions', () => {
  const x = "test('x',()=>expect(value).toBe(1));";
  const y = "test('y',()=>expect(value).toBe(2));";
  const moved = compareCriteria(evidence(x + y), evidence(y + x));
  expect(moved.changed).toBe(true);
  expect(moved.changes.every(change => change.before && change.after && !change.assertionRemoved)).toBe(true);
  const duplicate = compareCriteria(evidence(x + y + x), evidence(y + x));
  expect(duplicate.changes.filter(change => change.assertionRemoved)).toHaveLength(1);
});
