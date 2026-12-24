import { expect, test } from 'vitest';
import { orders } from '../scripts/orders.js';
import { buildGraph } from '../src/graph.js';
import { moduleTopics, reviewTopics } from '../src/review-topics.js';

type Sources = Record<string, string>;
function summary(before: Sources, after: Sources, file = 'app.test.ts', name = 'boundary') {
  const files = Object.keys(after).sort().filter(file => before[file] !== after[file])
    .map(file => ({ file, state: 'changed', kind: 'implementation' }));
  return reviewTopics({
    before, after, files, origin: buildGraph(before), current: buildGraph(after),
    tests: [{ name, file, status: 'failed' }], changes: [], conflict: false,
  });
}

test('the first review topic follows the failing callback through an unchanged helper past twenty unrelated edits', () => {
  const before = orders.initial;
  const after = { ...before, ...orders.updates[0].files };
  const { topics, stats } = summary(before, after, 'shipping/total.test.ts', 'Доставка при заказе на 2 000 ₽');
  expect(stats).toEqual({ added: 41, removed: 21 });
  expect(topics[0]).toMatchObject({
    kind: 'failed',
    headline: 'Условие в freeShipping() изменилось с ≥ 2000 на > 2000',
    focus: { file: 'shipping/rules.ts', line: 2, name: 'freeShipping' },
    files: ['shipping/total.test.ts', 'shipping/rules.ts'],
  });
  expect(topics[0].steps.map(s => s.value)).toEqual(['Доставка при заказе на 2 000 ₽', 'total()', 'freeShipping()']);
  expect(topics.slice(1).flatMap(t => t.files).sort()).toEqual(
    Object.keys(orders.updates[0].files).filter(f => !f.startsWith('shipping/')).sort(),
  );
});

test('static ties keep the test in focus instead of naming a cause', () => {
  const before = {
    'app.test.ts': "import {a} from './a';import {b} from './b';\ntest('boundary',()=>expect(a()+b()).toBe(0));",
    'a.ts': 'export function a(){return 0}', 'b.ts': 'export function b(){return 0}',
  };
  const after = { ...before, 'a.ts': 'export function a(){return 1}', 'b.ts': 'export function b(){return 1}' };
  const { topics } = summary(before, after);
  expect(topics[0].focus).toEqual({ file: 'app.test.ts', line: 2 });
  expect(topics[0].files.sort()).toEqual(['a.ts', 'app.test.ts', 'b.ts']);
  expect(topics[0].detail).toContain('несколько');
});

test('no arbitrary values in topic detail, no inferred callback for a dynamic test', () => {
  const before = {
    'app.test.ts': "import {a} from './a';\ntest('boundary',()=>expect(a()).toBe(0));",
    'a.ts': "export function a(){return secret > 'PRIVATE_MARKER'}",
  };
  const after = { ...before, 'a.ts': "export function a(){return secret >= 'PRIVATE_MARKER'}" };
  expect(JSON.stringify(summary(before, after))).not.toContain('PRIVATE_MARKER');
  expect(summary(before, after, 'app.test.ts', 'unknown').topics[0].focus?.file).toBe('app.test.ts');
});

test('deleted lines are anchored on the old side of the diff', () => {
  const before = {
    'app.test.ts': "import {a} from './a';\ntest('boundary',()=>expect(a()).toBe(0));",
    'a.ts': 'export function a(){\n  return 0;\n}',
  };
  const after = { ...before, 'a.ts': 'export function a(){\n}' };
  expect(summary(before, after).topics[0].focus).toMatchObject({ file: 'a.ts', line: 2, before: true });
});

test('file grouping retains every change once, including docs and deep package trees', () => {
  const files = ['foo.test.ts', 'README.md', 'test/a.ts', 'ui/app.css', 'package.json',
    ...Array.from({ length: 64 }, (_, i) => 'packages/' + i + '/app.ts')];
  const topics = moduleTopics(files);
  expect(topics.length).toBeLessThan(16);
  expect(topics.flatMap(t => t.files).sort()).toEqual(files.sort());
});

test('a changed numeric guard belongs to its own declaration even on shared lines', () => {
  const before = {
    'app.test.ts': "import {a,b} from './a';\ntest('boundary',()=>expect(a()).toBe(1));",
    'a.ts': 'export function a(){return 1}; export function b(x){return x >= 18}',
  };
  const after = { ...before, 'a.ts': 'export function a(){return 2}; export function b(x){return x > 18}' };
  expect(summary(before, after).topics[0].headline).toBe('Проверьте изменение в a()');
});

test('generated suite names cannot borrow callbacks from a top-level test with the same suffix', () => {
  const before = {
    'app.test.ts': "import {a,b} from './a';\ntest('boundary',()=>a());\n" +
      "describe('suite',()=>{test.each(['boundary'])('%s',()=>b())})",
    'a.ts': 'export function a(){return 1}; export function b(){return 1}',
  };
  const next = 'export function a(){return 2}; export function b(){return 2}';
  const review = () => summary(before, { ...before, 'a.ts': next }, 'app.test.ts', 'suite > boundary').topics[0];
  expect(review().focus).toEqual({ file: 'app.test.ts', line: 0 });
  expect(review().testLine).toBeUndefined();
  before['app.test.ts'] = before['app.test.ts'].replace("test.each(['boundary'])('%s'", "\ntest('boundary'");
  expect(review().focus?.name).toBe('b');
  expect(review().testLine).toBe(4);
});
