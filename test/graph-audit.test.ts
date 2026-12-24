import { randomUUID } from 'node:crypto';
import ts from 'typescript';
import { expect, test, vi } from 'vitest';
import { buildGraph, type Graph } from '../src/graph.js';
import { impact } from '../src/impact.js';

function symbol(graph: Graph, file: string, name: string) {
  const found = graph.nodes.filter((node) => node.file === file && node.name === name);
  expect(found, file + ' / ' + name).toHaveLength(1);
  return found[0];
}

test('a shadowed import and runtime dispatch cannot manufacture a resolved call', () => {
  const graph = buildGraph({
    'bank.ts': 'export function save() { return 1; }',
    'queue.ts': 'export function save() { return 2; }',
    'route.ts': [
      "import {save as submit} from './bank';",
      "import {save as enqueue} from './queue';",
      'export function direct() { return submit(); }',
      'export function inject(submit: () => number) { return submit(); }',
      'export function dynamic(local: boolean) {',
      '  const run = local ? submit : enqueue;',
      '  return run();',
      '}',
    ].join('\n'),
  });
  const calls = graph.edges.filter((edge) => edge.kind === 'call' && edge.file === 'route.ts');
  expect(calls.find((edge) => edge.line === 3)).toMatchObject({
    from: symbol(graph, 'route.ts', 'direct').id,
    to: symbol(graph, 'bank.ts', 'save').id,
    resolution: 'resolved',
  });
  for (const [name, line] of [
    ['inject', 4],
    ['dynamic', 7],
  ] as const) {
    const from = symbol(graph, 'route.ts', name).id;
    expect(calls.filter((edge) => edge.from === from)).toEqual([
      expect.objectContaining({ line, resolution: 'unknown', to: null }),
    ]);
  }
  expect(graph.incomplete).toBe(true);
});

test.each([
  ['let choose = () => accept();', 'choose'],
  ['const port = { choose: () => accept() };', 'port.choose'],
])('a reassigned callback cannot resolve to its initializer (%s)', (declaration, callback) => {
  const graph = buildGraph({
    'route.ts': [
      'function accept() { return true; }',
      'function reject() { return false; }',
      declaration,
      'export function route(disabled: boolean) {',
      `  if (disabled) ${callback} = () => reject();`,
      `  return ${callback}();`,
      '}',
    ].join('\n'),
  });
  const from = symbol(graph, 'route.ts', 'route').id;
  expect(graph.edges.find((edge) => edge.from === from && edge.line === 6)).toMatchObject({
    kind: 'call',
    resolution: 'unknown',
    to: null,
  });
  expect(graph.incomplete).toBe(true);
});

test('a second re-export does not resolve an ambiguous name from a conflicting barrel', () => {
  const graph = buildGraph({
    'a.ts': 'export function save() { return 1; }',
    'b.ts': 'export function save() { return 2; }',
    'barrel.ts': "export * from './a'; export * from './b';",
    'api.ts': "export { save } from './barrel';",
    'route.ts': "import { save } from './api'; export function route() { return save(); }",
  });
  expect(graph.incomplete).toBe(true);
  expect(graph.edges.find((edge) => edge.kind === 'call' && edge.file === 'route.ts')).toMatchObject({
    to: null,
    resolution: 'unknown',
  });
});

test('analysis never executes the source, resolves from the host, or exposes excluded text', () => {
  const marker = randomUUID();
  const outside = 'outside-' + randomUUID();
  const execution = 'execution-' + randomUUID();
  const hostRead = vi.spyOn(ts.sys, 'readFile');
  try {
    const graph = buildGraph({
      'tsconfig.json': JSON.stringify({ extends: '../' + outside + '.json' }),
      'tokens.ts': `export const hidden = '${marker}';`,
      'route.ts': [
        "import { hidden } from './tokens';",
        "import { outside } from '../" + outside + "';",
        `globalThis['${execution}'] = true;`,
        'export function route() { return outside(hidden); }',
      ].join('\n'),
    });
    expect(Object.hasOwn(globalThis, execution)).toBe(false);
    expect(hostRead.mock.calls.some(([file]) => file.includes(outside))).toBe(false);
    expect(graph.nodes.some((node) => node.file === 'tokens.ts')).toBe(false);
    expect(graph.edges.some((edge) => edge.kind === 'call' && edge.resolution === 'resolved')).toBe(false);
    expect(graph.incomplete).toBe(true);
    const serialized = JSON.stringify(graph);
    expect(serialized).not.toContain(marker);
    expect(serialized).not.toContain(execution);
  } finally {
    hostRead.mockRestore();
    Reflect.deleteProperty(globalThis, execution);
  }
});

test.each([1, 2])('repeated calls retain the actual old line when removing send(%i)', (removedValue) => {
  const files = {
    'outbox.ts': 'export function send(value: number) { return value; }',
    'job.ts': [
      "import { send } from './outbox';",
      'export function run() {',
      '  send(1);',
      '  send(2);',
      '}',
    ].join('\n'),
  };
  const before = buildGraph(files);
  const shifted = buildGraph({ 'job.ts': '\n\n' + files['job.ts'], 'outbox.ts': files['outbox.ts'] });
  const from = symbol(before, 'job.ts', 'run').id;
  const to = symbol(before, 'outbox.ts', 'send').id;
  const calls = before.edges.filter((edge) => edge.kind === 'call' && edge.from === from && edge.to === to);
  expect(calls.map((call) => call.line).sort()).toEqual([3, 4]);
  expect(new Set(calls.map((call) => call.id)).size).toBe(2);
  expect(symbol(shifted, 'job.ts', 'run').id).toBe(from);
  expect(impact(before, shifted)).toMatchObject({ nodes: [], edges: [] });
  const after = buildGraph({ ...files, 'job.ts': files['job.ts'].replace(`  send(${removedValue});\n`, '') });
  const diff = impact(before, after);
  expect(diff).toMatchObject({ source: 'static', context: 'potential', execution: 'unknown' });
  const removed = diff.edges.filter((edge) => edge.kind === 'call' && edge.state === 'removed');
  expect(removed).toEqual([
    expect.objectContaining({
      from,
      to,
      after: null,
      before: expect.objectContaining({ file: 'job.ts', line: removedValue + 2 }),
    }),
  ]);
  expect(diff.edges.filter((edge) => edge.kind === 'call' && edge.state === 'changed')).toHaveLength(0);
  expect(new Set(diff.edges.map((edge) => edge.id)).size).toBe(diff.edges.length);
});

test('truncating a real fan-in graph keeps the focus and never leaves dangling targets', () => {
  const graph = buildGraph({
    'billing.ts': [
      'export function charge() { return 1; }',
      ...Array.from({ length: 12 }, (_, i) => `export function task${i}() { return charge(); }`),
    ].join('\n'),
  });
  const focus = symbol(graph, 'billing.ts', 'charge').id;
  const result = impact(graph, graph, { focus, depth: 2, limit: 3 });
  const ids = new Set(result.nodes.map((node) => node.id));
  expect(ids.has(focus)).toBe(true);
  expect(ids.size).toBeLessThanOrEqual(3);
  expect(result).toMatchObject({ truncated: true, incomplete: true, execution: 'unknown' });
  for (const edge of result.edges) {
    expect(ids.has(edge.from)).toBe(true);
    if (edge.to !== null) expect(ids.has(edge.to)).toBe(true);
  }
});
