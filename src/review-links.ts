import type { Graph } from './graph.js';
import type { ReviewTopic } from './review-topics.js';

// Trace calls from known test files before trimming the map. This measures
// paths in the code, never runtime coverage. Keep the first call for navigation.
export function testLinks(topics: ReviewTopic[], origin: Graph, current: Graph, tests: Set<string>) {
  const prior = new Map(origin.nodes.map(n => [n.id, n.digest]));
  const paths = new Map<string, { file: string; line: number; depth: number }>();
  const calls = new Map<string, string[]>();
  for (const edge of current.edges) {
    if (!edge.to || edge.kind !== 'call' || edge.resolution !== 'resolved') continue;
    if (tests.has(edge.file)) paths.set(edge.to, {file:edge.file,line:edge.line,depth:1});
    if (!calls.has(edge.from)) calls.set(edge.from, []);
    calls.get(edge.from)!.push(edge.to);
  }
  // Map iteration visits new entries in insertion order, breadth first.
  for (const [from, path] of paths) {
    if (path.depth >= 8) continue;
    for (const to of calls.get(from) ?? []) {
      if (!paths.has(to)) paths.set(to, {...path,depth:path.depth+1});
    }
  }
  const edited = current.nodes.filter(n => !tests.has(n.file) && !n.name.includes('<') &&
    (n.kind === 'function' || n.kind === 'method') && prior.get(n.id) !== n.digest);
  return topics.map(topic => {
    if (topic.kind !== 'module') return null;
    const files = new Set(topic.files);
    const group = edited.filter(n => files.has(n.file));
    if (!group.length) return null;
    const linked = group.filter(n => paths.has(n.id));
    const example = linked.find(n => paths.get(n.id)?.depth === 1) ?? linked[0];
    return { total: group.length, linked: linked.length,
      example: example ? { ...paths.get(example.id)!, name: example.name } : null };
  });
}
