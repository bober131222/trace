import { expect, test } from 'vitest';
import { compare } from '../src/compare.js';
import type { Observation } from '../src/observation.js';

const point = 'Mailer.send';
const plan = {
  version: 1,
  task: 'Notify a new team member',
  testFile: 'src/notify.test.ts',
  point,
  scenarios: [
    {
      id: 'joined',
      input: { user: 7, subscribed: true },
      expected: {
        calls: [['welcome', { locale: 'ru', user: 7 }], ['tips', { user: 7 }]],
        result: { queued: 2, failed: [] },
      },
    },
    {
      id: 'muted',
      input: { user: 7, subscribed: false },
      expected: { calls: [], result: null },
    },
  ],
};

const joined = {
  id: 'joined', point, input: { subscribed: true, user: 7 },
  status: 'observed', attached: true,
  calls: [['welcome', { user: 7, locale: 'ru' }], ['tips', { user: 7 }]],
  result: { failed: [], queued: 2 },
} satisfies Observation;

const muted = {
  id: 'muted', point, input: { subscribed: false, user: 7 },
  status: 'observed', attached: true, calls: [], result: null,
} satisfies Observation;

test('joins by ID, preserves plan order and ignores JSON object key order', () => {
  expect(compare(plan, [muted, joined])).toMatchObject({
    status: 'matched',
    scenarios: [{ id: 'joined', status: 'matched' }, { id: 'muted', status: 'matched' }],
  });
});

test.each([
  ['missing calls with a correct result', { calls: [] }],
  ['one extra call', { calls: [...joined.calls, joined.calls[1]] }],
  ['calls in the opposite order', { calls: [...joined.calls].reverse() }],
  ['arguments in the opposite order', { calls: [[...joined.calls[0]].reverse(), joined.calls[1]] }],
  ['wrong return value despite correct calls', { result: { queued: 1, failed: [] } }],
] as const)('reports a mismatch for %s', (_, change) => {
  expect(compare(plan, [{ ...joined, ...change }, muted])).toMatchObject({
    status: 'mismatch',
    scenarios: [{ id: 'joined', status: 'mismatch' }, { id: 'muted', status: 'matched' }],
  });
});

test('an absent observation cannot establish that no mail was sent', () => {
  expect(compare(plan, [joined])).toMatchObject({
    status: 'unverified',
    scenarios: [{ id: 'joined', status: 'matched' }, { id: 'muted', status: 'unverified' }],
  });
});

test.each([
  ['a duplicate scenario', [joined, muted, muted]],
  ['an unexpected scenario', [joined, muted, { ...joined, id: 'other' }]],
  ['a different observation point', [joined, { ...muted, point: 'Logger.log' }]],
  ['a different input', [joined, { ...muted, input: { user: 8, subscribed: false } }]],
  ['a malformed call', [{ ...joined, calls: [null] }, muted]],
] as const)('refuses to certify a report with %s', (_, records) => {
  expect(compare(plan, records).status).toBe('unverified');
});

test('a malformed duplicate invalidates the affected scenario as well as the run', () => {
  expect(compare(plan, [joined, muted, { ...joined, attached: false }])).toMatchObject({
    status: 'unverified',
    scenarios: [{ id: 'joined', status: 'unverified' }, { id: 'muted', status: 'matched' }],
  });
});
