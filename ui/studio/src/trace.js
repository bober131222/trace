// The studio projects the current snapshot of a TRACE v1 report onto a canvas.
// Keep symbol names verbatim, including <anonymous>, so exports match TRACE.
const label = (value) =>
  typeof value === 'string' && value.trim() === value && value.length > 0 && !/[\x00-\x1f]/.test(value);
const projectFile = (value) =>
  label(value) && !/[\\:]/.test(value) && value.split('/').every((part) => part && !/[. ]$/.test(part));
const current = (entry) => entry && entry.state !== 'removed' && entry.after !== null;

// Acyclic flows run left to right. When only cycles remain, place one
// participant in the next column and continue without discarding back edges.
function layout(nodes, edges) {
  // Keep unlinked files in a compact grid below the connected diagram.
  if (nodes.length > 4 && nodes.every((n) => n.kind === 'module')) {
    const linked = new Set(edges.flatMap((e) => [e.from, e.to]));
    const separate = nodes.filter((n) => !linked.has(n.id));
    if (separate.length) {
      const connected = nodes.filter((n) => linked.has(n.id));
      if (connected.length) layout(connected, edges);
      const top = connected.length ? Math.max(...connected.map((n) => n.y)) + 176 : 40;
      const width = Math.ceil(Math.sqrt(separate.length));
      separate.forEach((n, i) => {
        n.x = 40 + (i % width) * 260;
        n.y = top + Math.floor(i / width) * 142;
      });
      return;
    }
  }
  const waiting = new Map(nodes.map((node) => [node.id, node]));
  const columns = [];
  while (waiting.size) {
    const incoming = new Set(edges.filter((e) => waiting.has(e.from)).map((e) => e.to));
    const column = [...waiting.values()].filter((node) => !incoming.has(node.id));
    if (column.length === 0) column.push(waiting.values().next().value);
    for (const node of column) waiting.delete(node.id);
    columns.push(column);
  }
  const height = Math.max(...columns.map((column) => column.length));
  columns.forEach((column, i) =>
    column.forEach((node, j) => {
      node.x = 40 + i * 280;
      node.y = 40 + (j + (height - column.length) / 2) * 160;
    }),
  );
}

export function fromReport(raw, layer = 'auto') {
  const report = raw?.report ?? raw;
  const graph = report?.graph;
  if (
    !Array.isArray(graph?.nodes) ||
    !Array.isArray(graph?.edges) ||
    (graph.version !== undefined && graph.version !== 1)
  ) {
    throw Error('Выберите JSON отчёта TRACE, полученный командой report или read.');
  }
  let partial = Boolean(
    graph.incomplete || graph.truncated || graph.limitations?.length || report.run?.stale,
  );
  const tests = new Set(
    Array.isArray(report.testRun?.tests) ? report.testRun.tests.map((t) => t?.file) : [],
  );
  const inventory = new Map();
  for (const node of graph.nodes) {
    if (!current(node)) continue;
    const { id, file, name, start, kind } = node;
    if (
      !label(id) ||
      !/^[\w.-]+$/.test(id) ||
      inventory.has(id) ||
      !projectFile(file) ||
      !label(name) ||
      !['function', 'method', 'class', 'object', 'module'].includes(kind)
    ) {
      partial = true;
      continue;
    }
    const test = tests.has(file) || /\.(test|spec)\.[cm]?[jt]sx?$/i.test(file);
    const line = Number.isSafeInteger(start) && start > 0 ? start : 1;
    if (node.hasMore || line !== start) partial = true;
    inventory.set(id, {
      id,
      file,
      name,
      line,
      ...(Number.isInteger(node.end) && node.end >= line ? { end: node.end } : {}),
      kind: kind === 'module' ? 'module' : test ? 'test' : 'function',
    });
  }
  if (!inventory.size) throw Error('В текущем снимке нет доступных узлов для карты.');

  const calls = new Map();
  const imports = new Map();
  for (const edge of graph.edges) {
    if (!current(edge)) continue;
    const { from, to, kind, resolution } = edge;
    if (
      !inventory.has(from) ||
      !inventory.has(to) ||
      (resolution && resolution !== 'resolved') ||
      from === to ||
      (kind !== 'call' && kind !== 'import')
    ) {
      partial = true;
      continue;
    }
    const links = kind === 'call' ? calls : imports;
    links.set(from + '>' + to, { from, to });
  }
  // Prefer connected nodes when the report exceeds the canvas limit.
  const all = [...inventory.values()];
  const modules =
    layer === 'imports' ||
    (layer === 'auto' && !calls.size && (imports.size > 0 || !all.some((n) => n.kind !== 'module')));
  const links = [...(modules ? imports : calls).values()];
  const ids = new Set(links.flatMap((link) => [link.from, link.to]));
  for (const node of all) if ((node.kind === 'module') === modules) ids.add(node.id);
  if (ids.size > 60) partial = true;
  const visible = new Set([...ids].slice(0, 60));
  const nodes = [...visible].map((id) => inventory.get(id));
  const edges = links.filter((e) => visible.has(e.from) && visible.has(e.to));
  // Apply the export limit after deduplication and endpoint filtering.
  if (edges.length > 100) {
    partial = true;
    edges.length = 100;
  }
  layout(nodes, edges);
  return { nodes, edges, partial };
}

export function toExpected(nodes, edges) {
  const index = new Map(nodes.map((n) => [n.id, n]));
  if (index.size !== nodes.length) throw Error('На карте повторяются идентификаторы узлов.');
  function endpoint(id) {
    const node = index.get(id);
    if (!node) throw Error('Связь указывает на отсутствующий узел.');
    if (!projectFile(node.file)) throw Error('Задайте путь от корня проекта для узла «' + node.name + '».');
    if (node.kind === 'module') return { file: node.file };
    if (!label(node.name)) throw Error('Укажите имя символа в файле ' + node.file + '.');
    return { file: node.file, symbol: node.name };
  }
  const unique = new Map();
  for (const edge of edges) {
    const from = endpoint(edge.from);
    const to = endpoint(edge.to);
    const kind = !from.symbol && !to.symbol ? 'import' : 'call';
    const link = { kind, from, to };
    unique.set(JSON.stringify(link), link);
  }
  if (unique.size > 100) throw Error('Один план TRACE поддерживает до 100 связей.');
  return { expectedEdges: [...unique.values()] };
}

// An import stays comparable after the first call appears in the project.
// The reference is read-only and can span both layers of a mixed plan.
export function baselineFor(plan, live) {
  if (!plan.nodes.some((n) => n.kind === 'module')) return live.plan;
  if (plan.nodes.every((n) => n.kind === 'module')) return live.imports;
  const { imports, calls } = live;
  const union = (a, b, key) => [...new Map([...a, ...b].map((x) => [key(x), x])).values()];
  return {
    ...calls,
    nodes: union(imports.nodes, calls.nodes, (n) => n.id),
    edges: union(imports.edges, calls.edges, (e) => e.from + '>' + e.to),
    partial: imports.partial || calls.partial,
  };
}
