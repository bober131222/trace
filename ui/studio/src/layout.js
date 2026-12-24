import { connect, id } from './state.js';

export const items = (g) => [...g.nodes, ...(g.notes ?? [])];

export function bounds(list) {
  if (!list.length) return { x: 0, y: 0, w: 0, h: 0 };
  const xs = list.map((n) => n.x);
  const ys = list.map((n) => n.y);
  const x = Math.min(...xs),
    y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) + 192 - x, h: Math.max(...ys) + 88 - y };
}

function transform(graph, fn) {
  return { ...graph, nodes: graph.nodes.map(fn), notes: (graph.notes ?? []).map(fn) };
}

export function moveGroup(graph, ids, dx, dy) {
  return transform(graph, (n) => (ids.has(n.id) ? { ...n, x: n.x + dx, y: n.y + dy } : n));
}

export function alignGroup(graph, ids, row) {
  const primary = row ? 'x' : 'y';
  const secondary = row ? 'y' : 'x';
  const group = items(graph)
    .filter((n) => ids.has(n.id))
    .sort((a, b) => a[primary] - b[primary] || a[secondary] - b[secondary]);
  const start = group[0][primary];
  const step = Math.max(row ? 254 : 140, (group.at(-1)[primary] - start) / (group.length - 1));
  const axis = Math.round(group.reduce((sum, n) => sum + n[secondary], 0) / group.length);
  return transform(graph, (n) =>
    ids.has(n.id)
      ? { ...n, [primary]: Math.round(start + group.indexOf(n) * step), [secondary]: axis }
      : n,
  );
}

// Copy only internal edges. The new IDs are deliberately absent from every agent's scope.
export function duplicateGroup(graph, ids) {
  const selected = items(graph).filter((n) => ids.has(n.id));
  const keys = new Map(selected.map((n) => [n.id, id()]));
  const edges = graph.edges
    .filter((e) => ids.has(e.from) && ids.has(e.to))
    .map((e) => connect(keys.get(e.from), keys.get(e.to)));
  const existing = items(graph);
  let offset = 140;
  while (
    selected.some((n) =>
      existing.some((other) => Math.abs(other.x - n.x) < 208 && Math.abs(other.y - n.y - offset) < 104),
    )
  )
    offset += 140;
  const copy = (list) => [
    ...list,
    ...list.filter((n) => ids.has(n.id)).map((n) => ({ ...n, id: keys.get(n.id), y: n.y + offset })),
  ];
  return {
    next: {
      ...graph,
      nodes: copy(graph.nodes),
      notes: copy(graph.notes ?? []),
      edges: [...graph.edges, ...edges],
    },
    ids: [...keys.values()],
  };
}

// Route vertical neighbours through their nearest unoccupied sides.
// Horizontal control points would draw through the cards after column alignment.
export function connector(a, b) {
  const vertical = Math.abs(a.x - b.x) < 192 && Math.abs(a.y - b.y) >= 88;
  const axis = vertical ? 'y' : 'x';
  const dir = b[axis] >= a[axis] ? 1 : -1;
  const radius = vertical ? 44 : 96;
  const u = a[axis] + radius * (1 + dir);
  const v = b[axis] + radius * (1 - dir);
  const start = vertical ? a.x + 96 : a.y + 44;
  const end = vertical ? b.x + 96 : b.y + 44;
  const bend = dir * Math.abs(v - u) * 0.49;
  const point = (x, y) => (vertical ? y + ' ' + x : x + ' ' + y);
  return {
    path:
      'M' +
      point(u, start) +
      ' C' +
      point(u + bend, start) +
      ',' +
      point(v - bend, end) +
      ',' +
      point(v, end),
    arrow:
      'M' +
      point(v - dir * 14, end - 4) +
      ' L' +
      point(v - dir * 8, end) +
      ' L' +
      point(v - dir * 14, end + 4),
  };
}
