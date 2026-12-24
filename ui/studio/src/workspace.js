import { symbolCode } from '../../../src/symbol-code';
import { useEffect, useRef, useState } from 'react';
import { exercise, reviewMap } from './exercise';
import { fromReport } from './trace';
import { projectIndex, projectMatches } from './project-graph';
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
  return {
    rawGraph: graph,
    sourceFiles: data.sourceFiles,
    plan,
    calls,
    imports,
    callSites: projectIndex(graph).callSites,
    fingerprint: data.fingerprint,
    projectId: data.projectId,
  };
}
export function lookup(live, node) {
  if (!live || !node) return;
  if (live.rawGraph) {
    const matches = projectMatches(live.rawGraph, node).filter((n) => n.name === node.name);
    return matches.length === 1 ? matches[0] : undefined;
  }
  const layer = node.kind === 'module' ? live.imports : live.calls;
  const matches = (layer ?? live.plan).nodes.filter(
    (n) =>
      n.name === node.name && n.file === node.file && (n.kind === 'module') === (node.kind === 'module'),
  );
  if (matches.length === 1) return matches[0];
}
export async function codeAt(live, n, end, signal) {
  if (live.folder) {
    signal?.throwIfAborted();
    const text = live.folder.files[n.file];
    if (typeof text !== 'string') throw Error('Файл недоступен в этом снимке.');
    return {
      code:
        end === undefined
          ? text
          : text
              .split(/\r\n|[\n\r\u2028\u2029]/)
              .slice(n.line - 1, end)
              .join('\n'),
    };
  }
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
  if (live.folder) {
    signal?.throwIfAborted();
    let size = 0;
    return nodes.map((n, i) => {
      if (positions[i] === -1) return n;
      const { id, file, line, end } = ranges[positions[i]];
      const span = live.folder.spans.get(id);
      const text = live.folder.files[file];
      const code =
        span?.node.file === file &&
        span.node.start === line &&
        span.node.end === end &&
        typeof text === 'string'
          ? symbolCode(text, span)
          : undefined;
      if (code === undefined) throw Error('Не удалось выделить код узла. Отключите фрагменты кода.');
      size += code.length;
      if (size > 128000) throw Error('Выберите меньше кода. Предел — 128 000 символов.');
      return { ...n, line, code };
    });
  }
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
// The URL contains only a UUID. The task and account stay out of the link.
const validBoardId = (value) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const boardPrefix = 'trace-studio.2.board-';
const boardKey = (boardId) => boardPrefix + boardId;
const boardLink = (boardId) => '?view=studio&board=' + boardId;

export function currentBoardLink() {
  if (!showcase) return null;
  const ids = new URLSearchParams(location.search).getAll('board');
  return ids.length === 1 && validBoardId(ids[0]) ? boardLink(ids[0]) : null;
}

function readBoard(boardId) {
  const snapshot = localStorage.getItem(boardKey(boardId));
  const saved = JSON.parse(snapshot);
  const graph = (g) => Array.isArray(g?.nodes) && Array.isArray(g?.edges);
  if (
    saved?.boardId === boardId &&
    graph(saved.plan) &&
    graph(saved.base) &&
    Array.isArray(saved.profiles) &&
    saved.profiles.length
  )
    return { saved, snapshot };
}

// Inspect only board records on demand. A corrupt record must not prevent
// opening the rest, and the menu never receives the profiles or code.
export function listBoards() {
  const boards = [];
  if (!showcase) return boards;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(boardPrefix)) continue;
      const boardId = key.slice(boardPrefix.length);
      if (!validBoardId(boardId)) continue;
      try {
        const record = readBoard(boardId);
        if (!record) continue;
        const { plan, updated } = record.saved;
        if (typeof plan.title !== 'string' || typeof plan.source !== 'string') continue;
        boards.push({
          link: boardLink(boardId),
          title: plan.title,
          source: plan.source,
          count: plan.nodes.length,
          updated: Number.isSafeInteger(updated) && updated > 0 ? updated : 0,
        });
      } catch {}
    }
  } catch {}
  return boards.sort((a, b) => b.updated - a.updated);
}

// A read + write in localStorage is not atomic across tabs. Serialize the
// comparison, board write and any fork under the same origin-wide Web Lock.
// Without Web Locks a reopened board is edited in a copy on its first edit.
function withBoardLock(operation) {
  return navigator.locks
    ? navigator.locks.request('trace-studio.2.boards', () => operation(true))
    : operation(false);
}

// Separate renderer processes can briefly read the same cached localStorage value.
// Keep a per-board writer while the editing tab is open. The next editor forks
// immediately instead of waiting for a storage event to reveal the conflict.
function claimWriter(target) {
  if (target.release) return true;
  return new Promise((resolve, reject) => {
    navigator.locks
      .request(target.key + '.writer', { ifAvailable: true }, (lock) => {
        if (!lock) {
          resolve(false);
          return;
        }
        return new Promise((release) => {
          target.release = () => {
            window.removeEventListener('pagehide', target.release);
            target.release = null;
            release();
          };
          window.addEventListener('pagehide', target.release, { once: true });
          resolve(true);
        });
      })
      .catch(reject);
  });
}

export async function persistDraft(target, data) {
  if (!target.boardId) {
    localStorage.setItem(target.key, JSON.stringify(data));
    return;
  }
  return withBoardLock(async (exclusive) => {
    const current = localStorage.getItem(target.key);
    const changed = current !== target.snapshot;
    const fork = changed || (exclusive ? current !== null && !(await claimWriter(target)) : !target.owned);
    const boardId = fork ? id() : target.boardId;
    const key = boardKey(boardId);
    const snapshot = JSON.stringify({ ...data, boardId, updated: Date.now() });
    const notice = fork
      ? {
          original: current ? boardLink(target.boardId) : null,
          message: !current
            ? 'Исходная схема удалена в другой вкладке.'
            : changed
              ? 'В другой вкладке изменили схему.'
              : exclusive
                ? 'Другая вкладка уже редактирует эту схему.'
                : 'Браузер не поддерживает блокировку между вкладками.',
        }
      : null;
    localStorage.setItem(key, snapshot);
    if (fork) target.release?.();
    Object.assign(target, { boardId, key, snapshot, owned: true });
    if (fork) history.replaceState(null, '', boardLink(boardId));
    return notice;
  });
}

export async function clearDraft(target) {
  if (!target.boardId) return localStorage.removeItem(target.key);
  return withBoardLock(async (exclusive) => {
    if (localStorage.getItem(target.key) !== target.snapshot)
      throw Error('В другой вкладке изменили схему. Обновите страницу перед удалением.');
    if (exclusive && !(await claimWriter(target)))
      throw Error('Закройте другую вкладку с этой схемой перед удалением.');
    localStorage.removeItem(target.key);
    target.release?.();
    localStorage.removeItem(target.key + '.usage');
  });
}

function newProfiles(plan) {
  return agents.map((a) => ({ ...a, id: id(), ids: plan.sample ? a.ids : [] }));
}

function personalBoard(fresh) {
  const boardId = fresh ? id() : new URLSearchParams(location.search).get('board');
  let record;
  if (!fresh) {
    if (!currentBoardLink()) throw Error('Некорректная ссылка на схему.');
    try {
      record = readBoard(boardId);
    } catch {}
    if (!record)
      throw Error('Схема не найдена в этом браузере. Откройте её на устройстве, где она создана.');
  }
  const saved = record?.saved;
  const plan = saved?.plan ?? { source: 'Мой проект', title: 'Новая схема', nodes: [], edges: [] };
  history.replaceState(null, '', boardLink(boardId));
  return {
    boardId,
    snapshot: record?.snapshot ?? null,
    ledger: saved?.ledger,
    key: boardKey(boardId),
    ws: { projectId: 'board-' + boardId, project: plan.source },
    plan,
    base: saved?.base ?? { ...plan, partial: true, empty: true },
    revision: 0,
    profiles: saved?.profiles ?? newProfiles(plan),
  };
}

export async function start(task, folder) {
  if (showcase && folder) {
    // An explicit directory selection is scoped to this page. Never restore
    // profile context from an unrelated board or persist a folder to storage.
    const projectId = 'folder-' + id();
    const ws = { projectId, project: folder.project };
    const live = { ...mapOf({ ...folder, projectId }, ws), folder };
    const plan = live.plan;
    return {
      transient: true,
      plan,
      base: plan,
      profiles: newProfiles(plan),
      live,
      ws,
      key: projectId,
      revision: 0,
      ledger: [],
    };
  }
  if (showcase && typeof task === 'string') return personalBoard(true);
  if (showcase && new URLSearchParams(location.search).has('board')) return personalBoard(false);
  const lesson = showcase && exercise !== null ? await reviewMap() : null;
  const ws = showcase ? { projectId: lesson?.projectId ?? 'demo' } : await api('workspace');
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
  const profiles = saved?.profiles?.length ? saved.profiles : newProfiles(plan);
  return {
    plan,
    reviewSnapshot: lesson?.reviewSnapshot,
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
