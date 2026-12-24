import { readFileSync } from 'node:fs';
import { test, expect } from 'vitest';
import { compare } from '../src/compare.js';
import { parsePlan } from '../src/plan.js';

const plan = parsePlan(JSON.parse(readFileSync('examples/cashback/plan.json', 'utf8')));
const records = plan.scenarios.map(({ id, input, expected }) => ({
  id, input, point: plan.point, status: 'observed', attached: true, ...expected,
}));
const [first, ...others] = records;
const run = (change: object) => compare(plan, [{ ...first, ...change }, ...others]);

test('missing invocation and wrong return value are independent findings', () => {
  expect(run({ calls: [], result: 0 }).scenarios[0]).toEqual({
    id: 'threshold', status: 'mismatch',
    differences: [
      { path: 'calls.length', expected: 1, actual: 0 },
      { path: 'result', expected: 50, actual: 0 },
    ],
  });
});

test('one incorrect argument is located even with the right result and call count', () => {
  expect(run({ calls: [[900]] }).scenarios[0]).toMatchObject({
    differences: [{ path: 'calls[0]', expected: [1000], actual: [900] }],
  });
});

test.each([{ calls: [] }, { calls: [[1000], [1000]] }])('detects an incorrect call count (%#)', ({ calls }) => {
  expect(run({ calls }).scenarios[0]).toMatchObject({
    status: 'mismatch', differences: [{ path: 'calls.length', expected: 1, actual: calls.length }],
  });
});

test('missing or broken evidence takes priority over an otherwise valid report', () => {
  for (const invalid of [{ attached: false }, { result: undefined }, { result: NaN }, { calls: null }]) {
    expect(run(invalid).status).toBe('unverified');
  }
  expect(compare(plan, null).status).toBe('unverified');
  expect(compare(plan, [
    { ...first, result: 0 },
    ...others.slice(1),
  ])).toMatchObject({
    status: 'unverified',
    scenarios: [{ status: 'mismatch' }, { status: 'unverified' }, { status: 'matched' }, { status: 'matched' }],
  });
});

test('a failed observer is not a successful no-call scenario', () => {
  const { id, input, point } = records[3];
  const failed = { id, input, point, status: 'unverified', attached: false, error: 'Frozen' };
  const report = compare(plan, [...records.slice(0, 3), failed]);
  expect(report.status).toBe('unverified');
  expect(report.scenarios[3]).toMatchObject({ status: 'unverified', reason: 'Frozen' });
});
