// The server already returns all the declarations and references in its snapshot.
// Keep this index separate from the editable 60-node plan and from model context.
import type { Graph, GraphEdge, GraphNode } from '../../../src/graph.js';

type Key = Pick<GraphNode, 'file' | 'name' | 'kind'>;
type Entry = Key & { id: string; line?: number; end?: number };
type Reference = Pick<GraphEdge, 'kind' | 'dependency'> & { line?: number; from: Entry; to?: Entry };
type Neighbors = { incoming: Reference[]; outgoing: Reference[]; inside: Reference[] };
type FileEntry = Neighbors & { path: string; nodes: Entry[] };
type Source = {
  nodes: (GraphNode | Entry)[];
  edges: (Pick<GraphEdge, 'from' | 'to'> & Partial<GraphEdge>)[];
  version?: number;
  callSites?: Record<string, number>;
  incomplete?: boolean;
  partial?: boolean;
  limitations?: string[];
};
type Index = {
  files: Map<string, FileEntry>;
  symbols: Map<string, Entry>;
  names: Map<string, Entry[]>;
  edges: Reference[];
  callSites: Record<string, number>;
  unknown: number;
  external: number;
  imports: number;
  calls: number;
  partial: boolean;
};
const indexes = new WeakMap<Source, Index>();
const identity = (n: Key) => JSON.stringify([n.file, n.kind === 'module' ? null : n.name]);
const asNode = (raw: GraphNode): Entry => ({
  id: raw.id,
  name: raw.name,
  file: raw.file,
  kind:
    raw.kind === 'module' ? 'module' : /\.(test|spec)\.[cm]?[jt]sx?$/i.test(raw.file) ? 'test' : 'function',
  line: raw.start,
  end: raw.end,
});

export function projectIndex(graph: Source): Index {
  const cached = indexes.get(graph);
  if (cached) return cached;
  const raw = graph.version === 1;
  const symbols = new Map<string, Entry>(),
    names = new Map<string, Entry[]>(),
    files = new Map<string, FileEntry>();
  for (const data of graph.nodes) {
    const n = 'start' in data ? asNode(data) : data;
    const path = n.file || '';
    if (!files.has(path)) files.set(path, { path, nodes: [], incoming: [], outgoing: [], inside: [] });
    files.get(path)!.nodes.push(n);
    const key = identity(n);
    if (!names.has(key)) names.set(key, []);
    names.get(key)!.push(n);
    symbols.set(n.id, n);
  }
  let unknown = 0,
    external = 0,
    imports = 0,
    calls = 0;
  const edges: Reference[] = [],
    callSites: Record<string, number> = {};
  for (const edge of graph.edges) {
    const from = symbols.get(edge.from);
    if (!from) continue;
    const to = edge.to && (!raw || edge.resolution === 'resolved') ? symbols.get(edge.to) : undefined;
    const origin = files.get(from.file || '')!;
    const key = edge.from + '>' + edge.to;
    const kind = edge.kind ?? (from.kind === 'module' && to?.kind === 'module' ? 'import' : 'call');
    const line = edge.line ?? graph.callSites?.[key];
    const link: Reference = { from, to, kind, line, dependency: edge.dependency };
    if (!to) {
      if (edge.resolution === 'external') external++;
      else unknown++;
    } else {
      if (kind === 'call') calls++;
      else imports++;
      if (line) callSites[key] ??= line;
    }
    const target = to && files.get(to.file || '');
    if (origin === target) origin.inside.push(link);
    else {
      origin.outgoing.push(link);
      if (target) target.incoming.push(link);
    }
    edges.push(link);
  }
  const partial = !!(graph.incomplete || graph.partial || graph.limitations?.length || unknown);
  const index = { files, symbols, names, edges, callSites, unknown, external, imports, calls, partial };
  indexes.set(graph, index);
  return index;
}

export function projectMatches(raw: Graph, node: Key) {
  return projectIndex(raw).names.get(identity(node)) ?? [];
}

// Compare the induced subgraph, retaining duplicate declarations for ambiguity
// detection. Do not treat unrelated files in a large snapshot as extra plan edges.
export function sourceForPlan(live: { rawGraph: Graph }, plan: { nodes: Key[] }) {
  const index = projectIndex(live.rawGraph);
  const nodes = new Map<string, Entry>();
  for (const node of plan.nodes) {
    for (const match of projectMatches(live.rawGraph, node)) nodes.set(match.id, match);
  }
  const unique = new Map<string, { from: string; to: string }>();
  for (const { from, to } of index.edges) {
    if (to && nodes.has(from.id) && nodes.has(to.id)) {
      unique.set(from.id + '>' + to.id, { from: from.id, to: to.id });
    }
  }
  return {
    nodes: [...nodes.values()],
    edges: [...unique.values()],
    partial: index.partial,
    callSites: index.callSites,
  };
}

// A file may contain thousands of same-file calls. Narrow to the exact selected
// declaration before limiting the set, so even the last declaration is reachable.
export function vicinity(file: FileEntry, symbol: Entry | undefined, layer: string) {
  const include = (e: Reference) => layer === 'all' || (layer === 'call') === (e.kind === 'call');
  let incoming = file.incoming,
    outgoing = file.outgoing,
    inside = file.inside;
  if (symbol) {
    const left = (e: Reference) => e.to === symbol;
    const right = (e: Reference) => e.from === symbol;
    incoming = [...incoming.filter(left), ...inside.filter((e) => left(e) && !right(e))];
    outgoing = [...outgoing.filter(right), ...inside.filter((e) => right(e) && !left(e))];
    inside = inside.filter((e) => left(e) && right(e));
  }
  // Keep navigable declarations ahead of unresolved/external calls, even when
  // a local symbol and an imported symbol appear on the same line.
  const resolvedFirst = (a: Reference, b: Reference) => Number(!a.to) - Number(!b.to);
  return {
    incoming: incoming.filter(include),
    outgoing: outgoing.filter(include).sort(resolvedFirst),
    inside: inside.filter(include),
  };
}

export function focusPlan(
  source: string,
  file: FileEntry,
  symbol: Entry | undefined,
  links: Neighbors,
  first?: Reference,
) {
  const selected = new Set<string>(),
    edges = new Map<string, { from: string; to: string }>(),
    columns: Entry[][] = [[], [], []];
  const add = (node: Entry, column: number) => {
    if (selected.has(node.id)) return;
    selected.add(node.id);
    columns[column].push(node);
  };
  if (symbol) add(symbol, 1);
  let clipped = false;
  const connect = (link: Reference, left: number, right: number) => {
    const { from, to } = link;
    if (!to || from.id === to.id) return;
    const key = from.id + '>' + to.id;
    if (edges.has(key)) return;
    if (
      edges.size >= 100 ||
      selected.size + Number(!selected.has(from.id)) + Number(!selected.has(to.id)) > 60
    ) {
      clipped = true;
      return;
    }
    add(from, left);
    add(to, right);
    edges.set(key, { from: from.id, to: to.id });
  };
  if (first) {
    const incoming = first.to === symbol || first.from.file !== file.path;
    connect(first, incoming ? 0 : 1, incoming ? 1 : 2);
  }
  for (const edge of links.incoming) connect(edge, 0, 1);
  for (const edge of [...links.outgoing, ...links.inside]) connect(edge, 1, 2);
  if (!selected.size) add(file.nodes[0], 1);
  const height = Math.max(...columns.map((c) => c.length));
  const nodes = columns.flatMap((column, i) =>
    column.map((node, j) => ({
      ...node,
      x: 40 + 280 * i,
      y: 40 + 160 * (j + (height - column.length) / 2),
    })),
  );
  const graph = { source, title: 'Фрагмент проекта', nodes, edges: [...edges.values()], partial: true };
  // Match the board API limits before asking the user to replace their draft.
  const editable = nodes.every(
    (n) => n.file.length <= 4096 && n.name.length <= 1024 && n.name.trim() && !/[\x00-\x1f]/.test(n.name),
  );
  return { graph, clipped, editable };
}
