import { useEffect, useRef, useState } from 'react';
import { exercise, paymentMap } from './exercise';
import { fromReport } from './trace';
import { agents, demo, id } from './state';

export const showcase = import.meta.env.MODE === 'showcase';
export async function api(path, body, signal, onReceipt) {
  if (showcase) throw Error('Для этой операции нужен локальный TRACE.');
  const r = await fetch('/api/' + path, {
    signal,
    ...(body === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'X-Trace': 'review', 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
  });
  const v = await r.json();
  if (onReceipt) {
    try {
      const receipt = r.headers.get('X-Trace-Usage');
      if (receipt) onReceipt(JSON.parse(receipt));
    } catch {
      // A malformed usage header must not hide the agent's response.
    }
  }
  if (!r.ok) throw Object.assign(Error(v.error || 'Ошибка сервера'), { status: r.status });
  return v;
}
function belongs(project, v) {
  if (v.projectId !== project) throw Error('Сервер открыл другой проект. Обновите страницу.');
  return v;
}
function mapOf(data, ws) {
  belongs(ws.projectId, data);
  const graph = data.graph;
  const view = (layer) => ({
    ...(graph.nodes.length ? fromReport(data, layer) : { nodes: [], edges: [], partial: true }),
    title: 'Архитектура',
    source: ws.project,
  });
  const plan = view('auto');
  const imports = plan.nodes.some((n) => n.kind !== 'module') ? view('imports') : plan;
  const calls = plan === imports ? view('calls') : plan;
  const callSites = {};
  const chosen = new Set([...calls.edges, ...imports.edges].map((e) => e.from + '>' + e.to));
  for (const e of graph.edges) {
    const k = e.from + '>' + e.to;
    if (chosen.has(k) && e.resolution === 'resolved') callSites[k] ??= e.line;
  }
  return {
    plan,
    calls,
    imports,
    callSites,
    fingerprint: data.fingerprint,
    projectId: data.projectId,
  };
}
export function lookup(live, node) {
  if (!live || !node) return;
  const layer = node.kind === 'module' ? live.imports : live.calls;
  const matches = (layer ?? live.plan).nodes.filter(
    (n) =>
      n.name === node.name && n.file === node.file && (n.kind === 'module') === (node.kind === 'module'),
  );
  if (matches.length === 1) return matches[0];
}
export async function codeAt(live, n, end, signal) {
  const query = new URLSearchParams({ file: n.file, line: n.line, fingerprint: live.fingerprint });
  if (end) query.set('end', end);
  return belongs(live.projectId, await api('studio/code?' + query, undefined, signal));
}
export async function contextOf(live, nodes, signal) {
  const ranges = [];
  const positions = nodes.map((n) => {
    const item = lookup(live, n);
    if (n.code || !item) return -1;
    return ranges.push({ id: item.id, file: item.file, line: item.line, end: item.end ?? item.line }) - 1;
  });
  if (!ranges.length) return nodes;
  const { codes } = belongs(
    live.projectId,
    await api(
      'studio/context',
      { projectId: live.projectId, fingerprint: live.fingerprint, ranges },
      signal,
    ),
  );
  return nodes.map((n, i) =>
    positions[i] === -1 ? n : { ...n, line: ranges[positions[i]].line, code: codes[positions[i]] },
  );
}
export async function start() {
  const lesson = showcase && exercise !== null ? await paymentMap() : null;
  const ws = showcase ? { projectId: lesson ? 'payment-' + exercise : 'demo' } : await api('workspace');
  const key = 'trace-studio.2.' + ws.projectId;
  let saved;
  try {
    saved = JSON.parse(localStorage.getItem(key));
  } catch {}
  const board = showcase
    ? { revision: 0, plan: saved?.plan ?? lesson?.plan ?? demo }
    : belongs(ws.projectId, await api('studio/board'));
  let live, warning;
  if (!showcase) {
    try {
      live = mapOf(await api('studio/graph'), ws);
    } catch (e) {
      warning = e.message;
    }
  }
  const plan = board.plan ??
    live?.plan ?? { source: ws.project, title: 'Архитектура', nodes: [], edges: [] };
  const profiles = saved?.profiles?.length
    ? saved.profiles
    : agents.map((a) => ({ ...a, id: id(), ids: plan.sample ? a.ids : [] }));
  return {
    plan,
    base: showcase ? (saved?.base ?? lesson?.base ?? demo) : plan,
    profiles,
    ws,
    key,
    revision: board.revision,
    live,
    warning,
  };
}

// The watcher is a refresh hint. Periodic rescans also catch missed file events.
export function useSource(startup) {
  const [live, set] = useState(startup.live),
    [error, warn] = useState(startup.warning);
  const [version, refresh] = useState(0);
  useEffect(() => {
    if (showcase) return;
    let done = false,
      timer,
      gen,
      at = 0,
      fingerprint = live?.fingerprint;
    const ctrl = new AbortController();
    async function poll() {
      try {
        if (!document.hidden) {
          const ws = belongs(startup.ws.projectId, await api('workspace', undefined, ctrl.signal));
          if (ws.generation !== gen || Date.now() - at > 15000 || !ws.generationAvailable) {
            const data = belongs(
              ws.projectId,
              await api('studio/graph?fingerprint=' + (fingerprint || ''), undefined, ctrl.signal),
            );
            if (done) return;
            if (data.graph) set(mapOf(data, ws));
            fingerprint = data.fingerprint;
            gen = ws.generation;
            at = Date.now();
            warn(null);
          }
        }
      } catch (e) {
        if (!done) {
          warn(e.message);
          gen = undefined;
        }
      }
      if (!done) timer = setTimeout(poll, 1200);
    }
    poll();
    return () => {
      done = true;
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [version]);
  return { live, error, refresh: () => refresh((n) => n + 1) };
}

// Keep one ordered writer per tab. Concurrent edits are retained locally until
// the reviewer chooses a version. No remote response overwrites an open draft.
export function useBoard(startup, plan, paused, onRemote) {
  const [revision, show] = useState(startup.revision);
  const [conflict, ask] = useState(null),
    [error, warn] = useState(''),
    [pending, mark] = useState(false);
  const state = useRef({ sent: startup.plan, revision: startup.revision });
  const ref = state.current;
  ref.current = plan;
  ref.paused = paused;
  ref.onRemote = onRemote;
  ref.conflict = conflict;
  function adopt(row) {
    ref.revision = row.revision;
    ref.sent = row.plan;
    ref.current = row.plan;
    show(row.revision);
    ref.onRemote(row.plan);
  }
  function resolve(keep) {
    if (keep) {
      ref.revision = conflict.revision;
      show(ref.revision);
    } else adopt(conflict);
    ref.conflict = null;
    ask(null);
    warn('');
  }
  useEffect(() => {
    if (showcase) return;
    let done = false,
      timer;
    const projectId = startup.ws.projectId;
    async function cycle() {
      const target = ref.current;
      const writing = target !== ref.sent;
      try {
        if (!ref.conflict) {
          if (writing) {
            mark(true);
            const row = belongs(
              projectId,
              await api('studio/board', { projectId, revision: ref.revision, plan: target }),
            );
            if (done) return;
            ref.sent = target;
            ref.revision = row.revision;
            show(row.revision);
            warn('');
          } else if (!ref.paused && !document.hidden) {
            const row = belongs(projectId, await api('studio/board?revision=' + ref.revision));
            if (done) return;
            if (row.plan && !ref.paused && ref.current === ref.sent) adopt(row);
            warn('');
          }
        }
      } catch (e) {
        if (done) return;
        if (e.status === 409) {
          try {
            const latest = belongs(projectId, await api('studio/board'));
            if (latest.plan) ask(latest);
            else warn(e.message);
          } catch (failure) {
            warn(failure.message);
          }
        } else warn(e.message);
      } finally {
        if (!done) {
          mark(false);
          timer = setTimeout(cycle, writing ? 550 : 800);
        }
      }
    }
    cycle();
    function prevent(e) {
      if (ref.current !== ref.sent) {
        e.preventDefault();
        e.returnValue = true;
      }
    }
    window.addEventListener('beforeunload', prevent);
    return () => {
      done = true;
      clearTimeout(timer);
      window.removeEventListener('beforeunload', prevent);
    };
  }, []);
  return { revision, error, conflict, resolve, pending: pending || ref.sent !== plan };
}
