import { expect, test } from 'vitest';
import { buildGraph } from '../src/graph.ts';
import {
  focusPlan,
  projectIndex,
  projectMatches,
  sourceForPlan,
  vicinity,
} from '../ui/studio/src/project-graph.js';

test('Project overview separates incoming, outgoing, same-file, re-export and unresolved sites', () => {
  const raw = buildGraph({
    'app.ts': "import { signup } from './api';\nexport function register(){ return signup() }",
    'api.ts': "export { signup } from './signup'",
    'signup.ts':
      "import { send } from 'mailer';\nfunction validate(){}\nexport function signup(){ validate(); send(); unknown() }",
    'unused.ts': 'export const flag = true;',
  });
  const result = projectIndex(raw);
  expect(result.files.size).toBe(4);
  expect(result.files.get('unused.ts')!.nodes[0].kind).toBe('module');
  expect(result.imports).toBe(2);
  expect(result.external).toBe(2);
  expect(result.unknown).toBe(1);
  expect(result.partial).toBe(true);
  const file = result.files.get('signup.ts')!;
  expect(file.inside.map((e) => e.to?.name)).toEqual(['validate']);
  expect(file.incoming.map((e) => e.kind)).toEqual(['reexport', 'call']);
  const signup = file.nodes.find((n) => n.name === 'signup');
  const links = vicinity(file, signup, 'call');
  expect(links.incoming.map((e) => e.from.name)).toEqual(['register']);
  expect(links.outgoing.map((e) => e.to?.name || e.dependency)).toEqual(['validate', 'mailer', undefined]);
  const { graph } = focusPlan('test', file, signup, links);
  expect(graph.nodes.map((n) => n.name)).toEqual(['register', 'signup', 'validate']);
  expect(graph.edges).toHaveLength(2);
});

test('A selected call beyond both editor limits survives clipping and comparison', () => {
  const text = Array.from({ length: 128 }, (_, i) => 'function handle' + i + '(){ send(); send() }').join(
    '\n',
  );
  const raw = buildGraph({ 'main.ts': text + '\nfunction send(){}' });
  const index = projectIndex(raw);
  const file = index.files.get('main.ts')!;
  const selected = file.nodes.find((n) => n.name === 'send');
  const links = vicinity(file, selected, 'call');
  const last = links.incoming.at(-1)!;
  const { graph, clipped } = focusPlan('app', file, selected, links, last);
  expect(clipped).toBe(true);
  expect(graph.nodes).toHaveLength(60);
  expect(graph.edges).toHaveLength(59);
  expect(graph.nodes.some((n) => n.name === 'handle127')).toBe(true);
  const base = sourceForPlan({ rawGraph: raw }, graph);
  expect(base.partial).toBe(false);
  expect(base.edges).toHaveLength(59);
  expect(base.callSites[last.from.id + '>' + last.to!.id]).toBe(128);
  expect(base.nodes).toHaveLength(60);
  expect(new Set(graph.nodes.map((n) => JSON.stringify([n.x, n.y]))).size).toBe(60);
});

test('Keep homonymous declarations for uncertainty in comparison and code selection', () => {
  const raw = buildGraph({
    'one.ts': 'function open(){}\nfunction open(){}',
    'two.ts': 'function open(){}',
  });
  const node = { name: 'open', file: 'one.ts', kind: 'service' };
  expect(projectMatches(raw, node)).toHaveLength(2);
  const base = sourceForPlan({ rawGraph: raw }, { nodes: [node] });
  expect(base.nodes).toHaveLength(2);
  expect(base.nodes.every((n) => n.file === 'one.ts')).toBe(true);
});
