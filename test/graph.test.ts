import { expect, test } from 'vitest';
import { buildGraph, type Graph } from '../src/graph.js';

function connections(graph: Graph) {
  const names = new Map(graph.nodes.map((node) => [node.id, node.name]));
  return graph.edges.map((e) => [names.get(e.from), e.kind, e.to ? names.get(e.to) : null, e.line]);
}

test('controller calls service through an alias and a barrel; the extra direct call has its own location', () => {
  const files = {
    'tsconfig.json': '{"compilerOptions":{"baseUrl":".","paths":{"@/*":["src/*"]}}}',
    'src/db.ts': 'export function save() { return 1 }',
    'src/index.ts': "export { submit as pay } from './service.js';",
    'src/service.ts': "import {save} from '@/db';\nexport const submit = () => save();",
    'src/route.ts': [
      "import {pay} from '@/index';",
      "import {save} from './db.js';",
      'export function route() {',
      '  pay();',
      '  return save();',
      '}',
    ].join('\n'),
  };
  const graph = buildGraph(files);
  expect(graph).toMatchObject({ version: 1, incomplete: false, limitations: [] });
  expect(JSON.parse(JSON.stringify(graph))).toEqual(graph);
  expect(connections(graph)).toEqual([
    ['src/index.ts', 'reexport', 'src/service.ts', 1],
    ['src/route.ts', 'import', 'src/index.ts', 1],
    ['src/route.ts', 'import', 'src/db.ts', 2],
    ['src/service.ts', 'import', 'src/db.ts', 1],
    ['route', 'call', 'submit', 4],
    ['route', 'call', 'save', 5],
    ['submit', 'call', 'save', 2],
  ]);
  const route = graph.nodes.find((n) => n.name === 'route')!;
  expect(route).toMatchObject({ kind: 'function', file: 'src/route.ts', start: 3, end: 6 });
  const shifted = buildGraph({ ...files, 'src/route.ts': '\n\n' + files['src/route.ts'] });
  expect(shifted.nodes.find((n) => n.id === route.id)).toEqual({ ...route, start: 5, end: 8 });
  expect(shifted.edges.map((e) => e.id)).toEqual(graph.edges.map((e) => e.id));
});

test('same-named methods use their receiver; union and dynamic dispatch remain unknown', () => {
  const source = [
    'class Feed { render() { return 1 } }',
    'class Banner { render() { return 2 } }',
    'function display(feed: Feed, ad: Banner, either: Feed | Banner, action: string) {',
    '  feed.render();',
    '  ad.render();',
    '  either.render();',
    '  feed[action]();',
    '}',
  ].join('\n');
  const graph = buildGraph({ 'display.ts': source });
  expect(connections(graph)).toEqual([
    ['display', 'call', 'Feed.render', 4],
    ['display', 'call', 'Banner.render', 5],
    ['display', 'call', null, 6],
    ['display', 'call', null, 7],
  ]);
  expect(graph.incomplete).toBe(true);
  expect(graph.edges.slice(2).every((e) => e.resolution === 'unknown')).toBe(true);
  const shifted = buildGraph({ 'display.ts': source.replace('class Feed {', 'class Feed {\n') });
  const method = graph.nodes.find((n) => n.name === 'Feed.render')!;
  expect(shifted.nodes.find((n) => n.id === method.id)).toEqual({ ...method, start: 2, end: 2 });
});

test('external packages stop at the dependency boundary; library source never enters the graph', () => {
  const graph = buildGraph({
    'job.ts': "import {send} from '@team/mail/client'; export function notify() { send() }",
    'node_modules/@team/mail/client.ts': "export function send() { throw Error('private-detail') }",
  });
  expect(graph.nodes.every((n) => n.file === 'job.ts')).toBe(true);
  expect(graph.edges).toHaveLength(2);
  for (const edge of graph.edges)
    expect(edge).toMatchObject({ to: null, resolution: 'external', dependency: '@team/mail' });
  expect(JSON.stringify(graph)).not.toContain('private-detail');
});

test('conflicting star exports cannot select a destination based on statement order', () => {
  const graph = buildGraph({
    'one.ts': 'export function move(){}',
    'two.ts': 'export function move(){}',
    'barrel.ts': "export * from './one'; export * from './two';",
    'job.ts': "import {move} from './barrel'; export function start(){ move() }",
  });
  expect(graph.edges.find((e) => e.kind === 'call')).toMatchObject({ resolution: 'unknown', to: null });
  expect(graph.limitations).toContain('conflicting_exports');
});

test('an import cycle of 1,000 modules stays bounded and truncation is explicit', () => {
  const files = Object.fromEntries(
    Array.from({ length: 1000 }, (_, i) => [
      'part' + i + '.ts',
      "import { next as go } from './part" + ((i + 1) % 1000) + "'; export function next() { go() }",
    ]),
  );
  const graph = buildGraph(files);
  expect(graph.nodes).toHaveLength(2000);
  expect(graph.edges).toHaveLength(2000);
  expect(graph.incomplete).toBe(false);
  const clipped = buildGraph({ ...files, 'z.ts': 'export const limit = true' });
  expect(clipped.incomplete).toBe(true);
  expect(clipped.limitations).toContain('file_limit');
}, 15_000);
