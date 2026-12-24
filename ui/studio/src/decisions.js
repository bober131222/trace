import { additions, same, title } from './state.js';

// Variants always start from the same plan. Comparing one never changes
// the draft, consumes a request or writes an intermediate revision.
export function optionFor(plan, edit) {
  const graph = additions(plan, edit);
  const added = graph.edges.filter((edge) => !plan.edges.some((original) => same(original, edge)));
  const removedLinks = plan.edges.filter((edge) => !graph.edges.some((next) => same(next, edge)));
  const fresh = graph.nodes.filter((n) => !plan.nodes.some((old) => old.id === n.id)).map((n) => n.id);
  if (!added.length && !removedLinks.length && !fresh.length) return null;
  return { graph, added, fresh, removedLinks, removed: removedLinks.length };
}

export function linkName(graph, edge) {
  const byId = (id) => title(graph.nodes.find((n) => n.id === id));
  return edge.to ? byId(edge.from) + ' → ' + byId(edge.to) : byId(edge.from);
}

export function contextKey({ focus, nodes, include, role, fingerprint }) {
  // IDs and the local snapshot are sufficient inside a single immutable plan.
  return JSON.stringify([focus.from, focus.to, nodes.map((n) => n.id).sort(), include, role, fingerprint]);
}

export function previousTurns(turns, key) {
  return turns
    .filter((t) => t.key === key)
    .slice(-2)
    .map((t) => ({
      question: t.question.slice(0, 500),
      answer: [t.message, t.tradeoff].filter(Boolean).join(' ').slice(0, 700),
    }));
}

export function locationFor(base, { from, to, state }, sourceError) {
  if ((!base.files && !base.live) || (base.live && sourceError) || !['matched', 'extra'].includes(state))
    return null;
  const resolve = (n) => {
    if (state === 'extra') return n;
    const matches = base.nodes.filter(
      (o) =>
        o.file === n.file &&
        (n.kind === 'module' ? o.kind === 'module' : o.kind !== 'module' && o.name === n.name),
    );
    return matches.length === 1 ? matches[0] : null;
  };
  const a = resolve(from),
    b = resolve(to);
  if (!a || !b) return null;
  const line = base.callSites?.[a.id + '>' + b.id];
  if (!line || (!base.live && typeof base.files?.[a.file] !== 'string')) return null;
  return {
    type: 'site',
    file: a.file,
    line,
    live: base.live,
    code: base.files?.[a.file],
    connection: a.kind === 'module' && b.kind === 'module' ? 'импорт' : 'вызов',
  };
}
