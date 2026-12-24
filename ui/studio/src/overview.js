// Collapse siblings before laying out a large snapshot. A directory can have
// hundreds of files at one level, so split wide levels into named ranges too.
// Every file belongs to exactly one visible group at each depth.
const limit = 9;
function partition(paths) {
  if (paths.length <= limit)
    return paths.map((path) => ({ label: path.split('/').pop() || 'Без файла', paths: [path] }));
  const parts = paths.map((path) => path.split('/'));
  let depth = 0;
  while (parts.every((p) => p.length > depth + 1 && p[depth] === parts[0][depth])) depth++;
  const groups = new Map();
  for (const [i, partsOfFile] of parts.entries()) {
    const name = partsOfFile[depth] + (partsOfFile.length > depth + 1 ? '/' : '');
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(paths[i]);
  }
  const entries = [...groups].map(([label, paths]) => ({ label, paths }));
  if (entries.length <= limit) return entries;
  const stride = Math.ceil(entries.length / limit);
  const ranges = [];
  for (let i = 0; i < entries.length; i += stride) {
    const chunk = entries.slice(i, i + stride);
    ranges.push({
      label: chunk.length === 1 ? chunk[0].label : chunk[0].label + ' … ' + chunk.at(-1).label,
      paths: chunk.flatMap((group) => group.paths),
    });
  }
  return ranges;
}

export function overview(paths, edges, layer = 'all') {
  const groups = partition([...paths].sort((a, b) => a.localeCompare(b)));
  const byPath = new Map(groups.flatMap((group, i) => group.paths.map((p) => [p, i])));
  const links = new Map();
  for (const edge of edges) {
    if (!edge.to || (layer !== 'all' && (layer === 'call') !== (edge.kind === 'call'))) continue;
    const from = byPath.get(edge.from.file),
      to = byPath.get(edge.to.file);
    if (from === undefined || to === undefined || from === to) continue;
    const key = from + '>' + to;
    if (!links.has(key)) links.set(key, { from, to, count: 0 });
    links.get(key).count++;
  }
  const routes = [...links.values()];
  // Prefer entry points at the left. Break cycles for layout only. Never
  // drop a dependency or reverse a call to manufacture an acyclic diagram.
  const remaining = new Set(groups.keys());
  const levels = [];
  while (remaining.size) {
    const next = [...remaining].filter((id) => !routes.some((e) => e.to === id && remaining.has(e.from)));
    if (!next.length) next.push(remaining.values().next().value);
    for (const id of next) remaining.delete(id);
    for (let i = 0; i < next.length; i += 3) levels.push(next.slice(i, i + 3));
  }
  const rows = Math.max(1, ...levels.map((ids) => ids.length));
  levels.forEach((ids, column) =>
    ids.forEach((id, j) => {
      groups[id].x = 16 + column * 215;
      groups[id].y = 30 + (j + (rows - ids.length) / 2) * 86;
    }),
  );
  return { groups, routes, width: Math.max(1, levels.length) * 215 - 23, height: rows * 86 + 35 };
}

// Layout in the direction with the most room. On narrow screens columns
// become rows, so a phone can show the complete route without panning.
export function position(diagram, available) {
  const { groups, routes, width, height } = diagram;
  const portrait = available > 0 && available < width;
  const rows = (height - 35) / 86;
  const columns = (width + 23) / 215;
  const cell = portrait ? Math.min(178, (available - 32) / rows) : 215;
  const box = portrait ? Math.max(1, cell - 6) : 160;
  const w = portrait ? cell * rows + 32 : width;
  const h = portrait ? columns * 94 - 7 : height;
  const placed = groups.map((g) => ({
    ...g,
    x: portrait ? 19 + ((g.y - 30) / 86) * cell : g.x,
    y: portrait ? 16 + ((g.x - 16) / 215) * 94 : g.y,
  }));
  function path({ from, to }, i) {
    const a = placed[from],
      b = placed[to];
    const side = 9 + (i % 3) * 3;
    if (portrait) {
      if (b.y - a.y !== 94) {
        const offset = b.y > a.y ? 0 : box;
        const rail = offset ? w - side : side;
        // Approach the side of each card through the free row gap.
        return (
          'M' +
          (a.x + box * 0.65) +
          ' ' +
          (a.y + 55) +
          ' v' +
          side +
          ' H' +
          rail +
          ' V' +
          (b.y - side) +
          ' H' +
          (b.x + box * 0.35) +
          ' V' +
          b.y
        );
      }
      const start = a.x + box / 2,
        end = b.x + box / 2,
        mid = a.y + 74.5;
      return (
        'M' +
        start +
        ' ' +
        (a.y + 55) +
        ' C' +
        start +
        ' ' +
        mid +
        ' ' +
        end +
        ' ' +
        mid +
        ' ' +
        end +
        ' ' +
        b.y
      );
    }
    const sx = a.x + box,
      sy = a.y + 27,
      ty = b.y + 27;
    if (b.x - a.x !== 215) {
      const rail = b.x > a.x ? side : h - side;
      return (
        'M' +
        sx +
        ' ' +
        (sy + 7) +
        ' h' +
        side +
        ' V' +
        rail +
        ' H' +
        (b.x - side) +
        ' V' +
        (ty - 7) +
        ' H' +
        b.x
      );
    }
    const mid = (sx + b.x) / 2;
    return 'M' + sx + ' ' + sy + ' C' + mid + ' ' + sy + ' ' + mid + ' ' + ty + ' ' + b.x + ' ' + ty;
  }
  return {
    groups: placed,
    routes: routes.map((r, i) => ({ ...r, d: path(r, i) })),
    width: w,
    height: h,
    box,
  };
}
