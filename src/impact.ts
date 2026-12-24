import type { Graph, GraphEdge, GraphNode } from './graph.js';

type State = 'added' | 'removed' | 'changed' | 'context';
type Revision<T> = T & { state: State; before: T | null; after: T | null };
type Relation = 'focus' | 'change' | 'endpoint' | 'dependent' | 'dependency';
type ImpactNode = Revision<GraphNode> & { distance: number; relations: Relation[]; hasMore: boolean };
type Options = { focus?: string; depth?: number; limit?: number; priority?: Set<string> };

// A parser ID can be reused by the next call after a deletion. Reserve exact
// matches first, then pair edited calls to the same target in source order.
function edgeMatches(before: GraphEdge[], after: GraphEdge[]) {
  const prior = [...before].sort((a, b) => a.line - b.line);
  const current = [...after].sort((a, b) => a.line - b.line);
  const matches = new Map<string, string>();
  const paired = new Set<string>();
  // Partition edits at each unchanged call. A deletion before a retained
  // call and an argument edit after it belong to different source regions.
  function groups(edges: GraphEdge[], anchor: (e: GraphEdge) => string | undefined, exact: boolean) {
    const buckets = new Map<string, GraphEdge[]>();
    const last = new Map<string, string>();
    for (const edge of edges) {
      const pair = JSON.stringify([
        edge.file,
        edge.from,
        edge.kind,
        edge.to,
        edge.resolution,
        edge.dependency,
      ]);
      const retained = anchor(edge);
      if (retained) {
        last.set(pair, retained);
        continue;
      }
      const key = JSON.stringify([pair, exact ? edge.digest : last.get(pair)]);
      const bucket = buckets.get(key) ?? [];
      bucket.push(edge);
      buckets.set(key, bucket);
    }
    return buckets;
  }
  for (const exact of [true, false]) {
    const a = groups(prior, (e) => matches.get(e.id), exact);
    const b = groups(current, (e) => (paired.has(e.id) ? e.id : undefined), exact);
    for (const [key, old] of a) {
      const next = b.get(key);
      if (!next) continue;
      for (let i = 0; i < Math.min(old.length, next.length); i++) {
        matches.set(old[i].id, next[i].id);
        paired.add(next[i].id);
      }
    }
  }
  // An unmatched old edge and a surviving new edge can share an ordinal.
  // Disambiguate only the display ID, preserving both original source records.
  const occupied = new Set(after.map((e) => e.id));
  for (const old of before) {
    if (!matches.has(old.id) && occupied.has(old.id)) matches.set(old.id, 'removed:' + old.id);
  }
  return matches;
}

function revisions<T extends GraphNode | GraphEdge>(
  before: T[],
  after: T[],
  matches?: Map<string, string>,
): Revision<T>[] {
  const prior = new Map(before.map((value) => [matches?.get(value.id) ?? value.id, value]));
  const current = new Map(after.map((value) => [value.id, value]));
  const result: Revision<T>[] = [];
  for (const id of new Set([...prior.keys(), ...current.keys()])) {
    const old = prior.get(id) ?? null;
    const next = current.get(id) ?? null;
    let state: State;
    if (!old) state = 'added';
    else if (!next) state = 'removed';
    else if (
      old.digest !== next.digest ||
      old.kind !== next.kind ||
      old.file !== next.file ||
      ('name' in old && 'name' in next && old.name !== next.name) ||
      ('from' in old &&
        'from' in next &&
        (old.from !== next.from ||
          old.to !== next.to ||
          old.resolution !== next.resolution ||
          old.dependency !== next.dependency))
    )
      state = 'changed';
    else state = 'context';
    const revision: Revision<T> = { ...(next ?? old)!, before: old, after: next, state };
    revision.id = id;
    result.push(revision);
  }
  // Prefer changes when a budget is tight. Stable IDs break ties even when
  // a different filesystem traversal produced the same graph.
  return result.sort(
    (a, b) =>
      Number(a.state === 'context') - Number(b.state === 'context') ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

function endpoints(edge: Revision<GraphEdge>) {
  const ids = new Set<string>();
  for (const side of [edge.before, edge.after]) {
    if (!side) continue;
    ids.add(side.from);
    if (side.to !== null) ids.add(side.to);
  }
  return ids;
}

export function impact(
  before: Graph,
  after: Graph,
  { focus, depth = 1, limit = 80, priority }: Options = {},
) {
  if (
    !Number.isInteger(depth) ||
    depth < 0 ||
    depth > 8 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 500
  )
    throw Error('Глубина должна быть от 0 до 8, число узлов от 1 до 500.');
  const nodes = revisions(before.nodes, after.nodes);
  const edges = revisions(before.edges, after.edges, edgeMatches(before.edges, after.edges));
  const index = new Map(nodes.map((node) => [node.id, node]));
  if (focus !== undefined && !index.has(focus)) throw Error('Узел отсутствует в обоих снимках.');

  const limitations = new Set([...before.limitations, ...after.limitations]);
  const adjacent = new Map<string, Revision<GraphEdge>[]>();
  let dangling = false;
  for (const edge of edges) {
    for (const id of endpoints(edge)) {
      if (!index.has(id)) dangling = true;
      const list = adjacent.get(id) ?? [];
      list.push(edge);
      adjacent.set(id, list);
    }
  }
  if (dangling) limitations.add('missing_endpoint');

  const visible = new Map<string, ImpactNode>();
  const queue: ImpactNode[] = [];
  let truncated = false;
  function include(id: string, distance: number, relation: Relation) {
    const node = index.get(id);
    if (!node) return;
    const found = visible.get(id);
    if (found) {
      if (found.distance === distance && !found.relations.includes(relation))
        found.relations.push(relation);
      return;
    }
    if (visible.size >= limit) {
      truncated = true;
      limitations.add('node_limit');
      return;
    }
    const selected = { ...node, distance, relations: [relation], hasMore: false };
    visible.set(id, selected);
    queue.push(selected);
  }

  if (focus !== undefined) include(focus, 0, 'focus');
  else {
    // Preserve the changed criterion, its tests and their dependencies when
    // many unrelated additions would otherwise consume the entire node limit.
    if (priority?.size) {
      const connected = new Set(priority);
      for (const edge of edges) {
        if (edge.to && priority.has(index.get(edge.to)?.file ?? '')) connected.add(edge.file);
      }
      const relevant = new Set(connected);
      for (const edge of edges) {
        if (edge.to && connected.has(edge.file)) {
          const target = index.get(edge.to);
          if (target) relevant.add(target.file);
        }
      }
      const rank = (file: string) =>
        priority.has(file) ? 0 : connected.has(file) ? 1 : relevant.has(file) ? 2 : 3;
      nodes.sort((a, b) => rank(a.file) - rank(b.file));
    }
    for (const node of nodes) if (node.state !== 'context') include(node.id, 0, 'change');
    for (const edge of edges)
      if (edge.state !== 'context') for (const id of endpoints(edge)) include(id, 0, 'endpoint');
  }

  // Multi-source BFS. Both snapshots contribute context. These are potential
  // dependencies, not execution traces or evidence of a policy violation.
  for (const current of queue) {
    if (current.distance >= depth) break;
    for (const edge of adjacent.get(current.id) ?? []) {
      for (const side of [edge.before, edge.after]) {
        if (!side || side.to === null) continue;
        if (side.from === current.id) include(side.to, current.distance + 1, 'dependency');
        if (side.to === current.id) include(side.from, current.distance + 1, 'dependent');
      }
    }
  }

  const links: Revision<GraphEdge>[] = [];
  // Bound parallel calls and external imports independently from node count.
  const edgeLimit = 4 * limit;
  for (const edge of edges) {
    const ids = [...endpoints(edge)];
    const included = ids.filter((id) => visible.has(id));
    if (!included.length) continue;
    if (ids.length === included.length && links.length < edgeLimit) {
      links.push(edge);
      continue;
    }
    truncated = true;
    if (ids.length === included.length) limitations.add('edge_limit');
    else if (!limitations.has('node_limit') && ids.every((id) => index.has(id)))
      limitations.add('depth_limit');
    for (const id of included) visible.get(id)!.hasMore = true;
  }
  return {
    version: 1 as const,
    source: 'static' as const,
    context: 'potential' as const,
    execution: 'unknown' as const,
    focus: focus ?? null,
    depth,
    limit,
    edgeLimit,
    nodes: queue,
    edges: links,
    truncated,
    incomplete: before.incomplete || after.incomplete || truncated || dangling,
    limitations: [...limitations].sort(),
  };
}
