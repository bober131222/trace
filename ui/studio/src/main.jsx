import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Shapes,
  SquareCode,
  Upload,
  ChevronRight,
  ChevronDown,
  Plus,
  SlidersHorizontal,
  Sparkles,
  ChartNoAxesColumn,
  Eye,
  ArrowUpRight,
  Trash2,
  X,
  RotateCcw,
  FileJson,
  GitCompareArrows,
  PanelLeft,
  PanelRight,
  ArrowRight,
  CircleHelp,
  Download,
} from 'lucide-react';
import { Canvas, Glyph, IconBtn, types } from './Canvas';
import { id, title, agents, demo, restore, compare, additions, same, vacant } from './state';
import { packet, readReply, usageTotal } from './personal';
import { Connector, ManageUsage, ModelSelect, Setup } from './Agent';
import { connectWindow, execute, providers, isProvider } from './connection';
import { attach, bindProfile, disconnect, restoreProfiles } from './profiles';
import { reviewLink } from './exercise';
import { RequestDetails } from './RequestDetails';
import { buildRequest } from './assistant';
import { baselineFor, fromReport, toExpected } from './trace';
import samples from './iterations.json';
import './style.css';

import { start, api, codeAt, lookup, useBoard, useSource, contextOf, showcase } from './workspace';
import { History, Radio, GitBranch, ArrowLeft, RefreshCw, Waypoints } from 'lucide-react';
import './workspace.css';
function download(name, data) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  a.download = name + '.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2500);
}
function Avatar({ i }) {
  return (
    <span aria-hidden className={'avatar bot' + (i % 4)}>
      <svg viewBox="0 0 24 24" fill="currentColor">
        {i % 3 === 0 ? (
          <path d="M5 5h14v2h2v3h2v7h-3v3H4v-3H1v-7h2V7h2zM11 2h2v4h-2z" />
        ) : i % 3 === 1 ? (
          <path d="M2 4h3v3h14V4h3v15H2zM5 19h4v2H5zm10 0h4v2h-4z" />
        ) : (
          <path d="M8 3h8v3h4v4h2v10h-4v-2h-3v2H9v-2H6v2H2V10h2V6h4z" />
        )}
        <path d="M6 10h3v5H6zm9 0h3v5h-3z" fill="var(--avatar)" />
      </svg>
    </span>
  );
}
function Navigator({ graph, labels, focus, openEdge }) {
  const [query, search] = useState('');
  const input = useRef();
  useEffect(() => {
    input.current.focus();
  }, []);
  const matches = (s) => s.toLowerCase().includes(query.trim().toLowerCase());
  const nodes = graph.nodes.filter((n) => matches(title(n) + ' ' + n.file));
  const links = graph.edges.filter((e) => matches(labels(e)));
  return (
    <>
      <input
        ref={input}
        type="search"
        aria-label="Поиск по схеме"
        placeholder="Имя узла или файл"
        value={query}
        onChange={(e) => search(e.target.value)}
      />
      <div className="findResults">
        <h3>Узлы · {nodes.length}</h3>
        {nodes.map((n) => (
          <button key={n.id} onClick={() => focus(n.id)}>
            <span>{title(n)}</span>
            <small>{n.file}</small>
          </button>
        ))}
        <h3>Связи · {links.length}</h3>
        {links.map((l) => (
          <button key={l.from + '>' + l.to} onClick={() => (openEdge ? openEdge(l) : focus(l.from))}>
            {labels(l)}
          </button>
        ))}
      </div>
    </>
  );
}
function Modal({ name, close, children }) {
  const ref = useRef();
  useEffect(() => {
    ref.current.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <section>
        <div className="line">
          <h2>{name}</h2>
          <IconBtn label="Закрыть" icon={X} onClick={close} />
        </div>
        {children}
      </section>
    </dialog>
  );
}
function Edit({ n, submit, remove }) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const data = Object.fromEntries(new FormData(e.target));
        submit({
          ...data,
          name: data.name.trim(),
          file: data.file.trim(),
          line: data.line ? Number(data.line) : undefined,
        });
      }}
    >
      <label>
        Имя узла
        <input
          autoFocus
          name="name"
          pattern={'.*\\S.*'}
          required
          maxLength={100}
          defaultValue={n?.name}
          placeholder="enqueue"
        />
      </label>
      <div className="two">
        <label>
          Тип
          <select name="kind" defaultValue={n?.kind ?? 'function'}>
            {types.map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        </label>
        <label>
          Строка
          <input name="line" type="number" min="1" defaultValue={n?.line} />
        </label>
      </div>
      <label>
        Файл в проекте
        <input name="file" maxLength={300} defaultValue={n?.file} placeholder="queue/jobs.ts" />
      </label>
      <label>
        Фрагмент кода
        <textarea
          className="mono"
          rows="6"
          name="code"
          defaultValue={n?.code}
          placeholder="Вставьте код для обсуждения с агентом"
        />
      </label>
      <p>Изменения сохраняются только на холсте. Файлы проекта остаются прежними.</p>
      <div className="line">
        {n ? (
          <button type="button" className="danger" onClick={remove}>
            <Trash2 />
            Удалить
          </button>
        ) : (
          <span />
        )}
        <button className="primary">{n ? 'Сохранить' : 'Добавить'}</button>
      </div>
    </form>
  );
}
function App({ old, initial }) {
  const [accounts, storeAccounts] = useState(old.accounts);
  function invalidateSession() {
    storeAccounts((prev) => disconnect(prev, account));
    setProfiles((prev) => prev.map((a) => ({ ...a, include: false })));
  }
  function connected(session) {
    storeAccounts((prev) => attach(prev, actor.id, session));
    setProfiles((prev) =>
      prev.map((a) => (a.id === actor.id ? bindProfile(a, session) : { ...a, include: false })),
    );
    close();
  }
  const { key, ws } = old;
  const { live, error: sourceError, refresh } = useSource(old);
  const [following, follow] = useState(!showcase);
  const [actual, see] = useState(false);
  const [editingCanvas, setEditingCanvas] = useState(false);
  const [ledger, setLedger] = useState(() => {
    try {
      return showcase ? JSON.parse(localStorage.getItem(key + '.usage') || '[]') : [];
    } catch {
      return [];
    }
  });
  useEffect(() => {
    if (showcase)
      try {
        localStorage.setItem(key + '.usage', JSON.stringify(ledger.slice(0, 1000)));
      } catch {}
  }, [ledger]);
  const [profileList, setProfiles] = useState(old.profiles);
  async function reloadUsage() {
    if (showcase) return;
    const response = await api('studio/usage');
    if (response.projectId !== ws.projectId) throw Error('Открыт другой проект');
    setLedger(response.usage);
  }
  useEffect(() => {
    void reloadUsage().catch((e) => inform(e.message));
  }, []);
  const profiles = profileList.map((a) => ({ ...a, usage: ledger.filter((u) => u.agentId === a.id) }));

  const [plan, setPlan] = useState(old.plan),
    [reference, changeBase] = useState(old.base);
  const [layer, chooseLayer] = useState(null);
  const fact = live?.[layer] ?? live?.plan;
  const baseline = live && baselineFor(plan, live);
  const base =
    following && live
      ? { ...baseline, callSites: live.callSites, live: true, partial: !!sourceError || baseline.partial }
      : reference;
  function setBase(next) {
    follow(false);
    changeBase(next);
  }

  const [ai, setAi] = useState(0),
    [sel, setSel] = useState(
      plan.nodes.find((n) => n.id === 'signup' || n.name === 'charge')?.id ?? plan.nodes[0]?.id,
    );
  const [tab, setTab] = useState(0),
    [panel, setPanel] = useState(''),
    [pop, setPop] = useState(),
    [toast, inform] = useState(''),
    [persist, setPersist] = useState(true);
  const [past, setPast] = useState([]),
    [future, setFuture] = useState([]),
    [fitKey, fit] = useState(0);
  const [suggestion, suggest] = useState(null);
  const [proposal, setProposal] = useState();
  const [busy, setBusy] = useState(false),
    controller = useRef();
  const actor = profiles[ai],
    session = accounts[actor.id],
    mode = isProvider(actor.binding?.provider) ? actor.binding.provider : initial.provider,
    account = session ?? { provider: mode, port: actor.binding?.port, models: [], model: '' },
    localModel = actor.models?.[mode],
    model = account.models.some((m) => m.id === localModel) ? localModel : account.model,
    cloud = mode !== 'ollama',
    nodes = actual && live ? fact.nodes : plan.nodes,
    selected = nodes.find((n) => n.id === sel);
  const scope = nodes
    .filter((n) => actor.ids.includes(n.id))
    .map((n) => ({ ...n, code: actor.include ? n.code : undefined }));
  const edges = (actual ? fact : plan).edges.filter(
    (l) => actor.ids.includes(l.from) && actor.ids.includes(l.to),
  );
  const get = (k) => nodes.find((n) => n.id === k);
  const labels = (e) => title(get(e.from)) + ' → ' + title(get(e.to));
  const graph = proposal?.graph ?? (actual && live ? fact : plan);
  const board = useBoard(old, plan, !!(pop || busy || proposal || editingCanvas), (next) => {
    setPlan(next);
    setPast([]);
    setFuture([]);
    setSel(next.nodes[0]?.id);
    fit((x) => x + 1);
  });
  const liveNode = following && !sourceError ? lookup(live, selected) : undefined;
  const [snippet, display] = useState();
  useEffect(() => {
    display(undefined);
    if (tab !== 1 || !liveNode) return;
    const ctrl = new AbortController();
    codeAt(live, liveNode, liveNode.end, ctrl.signal)
      .then((result) => {
        if (!ctrl.signal.aborted) display({ ...result, node: liveNode });
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) inform(e.message);
      });
    return () => ctrl.abort();
  }, [tab, liveNode, live]);
  async function openLocation(loc) {
    if (!loc.live) return setPop(loc);
    const result = await codeAt(live, loc);
    setPop({ ...loc, code: result.code });
  }

  function site({ from, to, state }) {
    if ((!base.files && !base.live) || (base.live && sourceError) || !['matched', 'extra'].includes(state))
      return null;
    const byName = (n) => base.nodes.find((o) => o.name === n.name && o.file === n.file);
    const line = base.callSites[byName(from)?.id + '>' + byName(to)?.id];
    return line
      ? { type: 'site', file: from.file, line, live: base.live, code: base.files?.[from.file] }
      : null;
  }
  const locked = !!proposal || busy || !!board.conflict;
  const agentScope = async (signal) =>
    actor.include && following && live ? contextOf(live, scope, signal) : scope;
  function useProject() {
    follow(true);
    see(false);
    changeBase(plan);
    resetView();
  }
  async function versions() {
    const data = await api('studio/history');
    if (data.projectId !== ws.projectId) throw Error('Проект сменился');
    setPop({ type: 'history', rows: data.history });
  }
  async function restoreVersion(version) {
    const data = await api('studio/board?version=' + version);
    if (data.projectId !== ws.projectId) throw Error('Проект сменился');
    if (confirm('Восстановить версию №' + version + ' как новый план?')) {
      save(data.plan, true);
      close();
    }
  }

  function close() {
    setPop(null);
  }
  function update(delta) {
    setProfiles((prev) => prev.map((a, i) => (i === ai ? { ...a, ...delta } : a)));
  }
  function resetView() {
    see(false);
    fit((v) => v + 1);
    setPanel('');
    setTab(0);
  }
  function switchAgent(i) {
    if (i !== ai) setProfiles((prev) => prev.map((a) => ({ ...a, include: false })));
    setAi(i);
    setPanel('right');
  }
  function save(next, center = false) {
    setPast([...past.slice(-39), plan]);
    setFuture([]);
    setPlan(next);
    if (center) resetView();
  }
  function undo() {
    if (past.length && !locked && !actual) {
      setFuture([...future, plan]);
      setPlan(past.at(-1));
      setPast(past.slice(0, -1));
      resetView();
    }
  }
  function redo() {
    if (future.length && !locked && !actual) {
      setPast([...past, plan]);
      setPlan(future.at(-1));
      setFuture(future.slice(0, -1));
      resetView();
    }
  }
  function preview(data) {
    setProposal({
      author: actor.name,
      removed: plan.edges.filter((l) => !data.graph.edges.some((e) => same(l, e))).length,
      ...data,
      added: data.graph.edges.filter((e) => !plan.edges.some((l) => same(e, l))),
      fresh: data.graph.nodes.filter((n) => !get(n.id)).map((n) => n.id),
    });
    resetView();
    close();
  }
  function answer(yes) {
    if (yes) {
      save(proposal.graph);
      const added = proposal.graph.nodes.find((n) => !get(n.id));
      if (added) {
        setSel(added.id);
        suggest({ agentId: actor.id, ids: proposal.fresh });
      }
    }
    setProposal(null);
    resetView();
  }
  function importGraph(g) {
    suggest(null);
    setPlan(g);
    setBase(g);
    setPast([]);
    setFuture([]);
    setProfiles(
      profiles.map((a, i) => ({
        ...a,
        ids: g.sample ? (agents[i]?.ids ?? []) : [],
        prompt: '',
        include: false,
      })),
    );
    setSel(g.nodes[0]?.id);
    close();
    resetView();
  }
  async function file(e) {
    const f = e.target.files[0];
    if (!f) return;
    try {
      if (f.size > 8000000) throw Error('Максимальный размер — 8 МБ');
      const raw = JSON.parse(await f.text());
      if (raw?.format === 'trace-studio-v1') {
        if (confirm('Заменить холст сохранённым планом? Наборы контекста и история правок очистятся.'))
          importGraph({ ...restore(raw), reference: true });
        return;
      }
      const g = fromReport(raw);
      const source = raw.report ?? raw;
      setPop({
        type: 'loaded',
        g: {
          ...g,
          title: typeof source.title === 'string' ? source.title.slice(0, 60) : 'Карта проекта',
          source: typeof source.taskId === 'string' ? source.taskId : 'Задача TRACE',
        },
      });
    } catch (err) {
      alert(err.message);
    }
    e.target.value = '';
  }
  async function run(fn) {
    const ctrl = new AbortController();
    controller.current = ctrl;
    setBusy(true);
    try {
      await fn(ctrl.signal);
    } catch (err) {
      inform(ctrl.signal.aborted ? 'Запрос остановлен' : err.message);
    } finally {
      setBusy(false);
    }
  }
  function request() {
    if (!session || !model) return;
    run(async (signal) => {
      if (actor.include && following && sourceError) throw Error('Обновите снимок перед отправкой кода');
      const input = {
        role: actor.role,
        prompt: actor.prompt,
        model,
        nodes: await agentScope(signal),
        edges,
      };
      const data = cloud ? packet(input) : buildRequest(input);
      setPop({ type: 'request', data });
    });
  }
  function previewReply(data) {
    if (!data.nodes.length && !data.edges.length && !data.removeEdges?.length)
      throw Error('Агент не предложил изменений. Уточните задачу или выберите другие узлы.');
    const removed = (data.removeEdges ?? []).map(labels);
    preview({
      graph: additions(plan, data),
      message: data.message + (removed.length ? ' Удалить связи — ' + removed.join(', ') : ''),
    });
  }
  function send(req) {
    if (full || over || (cloud && used >= allowed)) return;
    close();
    run(async (signal) => {
      const job = {
        type: 'ask',
        revision: account.revision,
        agentId: actor.id,
        model,
        provider: mode,
        requestLimit: actor.requestLimit ?? 3,
        ...(cloud ? { prompt: req.text } : { request: req }),
      };
      try {
        let counted = false;
        function register({ at, status, input, output }) {
          if (!showcase || counted) return;
          counted = true;
          setLedger((prev) =>
            [
              {
                model: cloud ? mode + '/' + model : model,
                agentId: actor.id,
                at,
                status,
                input: input ?? null,
                output: output ?? null,
              },
              ...prev,
            ].slice(0, 1000),
          );
        }
        const result = showcase
          ? (await connectWindow(job, account.port, signal, register)).result
          : await execute(job, ws.projectId, signal);
        if (signal.aborted) return;
        if (!result) throw Error('Агент не вернул ответ.');
        register({
          at: new Date().toISOString(),
          status: 'ok',
          input: result.input,
          output: result.output,
        });
        previewReply(cloud ? readReply(result.content, req) : result);
      } catch (e) {
        if (e.status === 409 && mode === 'chatgpt') invalidateSession();
        throw e;
      } finally {
        void reloadUsage().catch((e) => inform(e.message));
      }
    });
  }
  function safeAsync(fn) {
    Promise.resolve()
      .then(fn)
      .catch((e) => inform(e.message));
  }
  useEffect(() => {
    try {
      localStorage.setItem(
        key,
        JSON.stringify({
          ...(showcase ? { plan, base } : {}),
          profiles: profileList.map(({ usage, ...a }) => a),
        }),
      );
      setPersist(true);
    } catch {
      setPersist(false);
    }
  }, [plan, reference, profileList]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => inform(''), 6000);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    function handle(e) {
      if (pop || e.target.matches('input,textarea,select')) return;
      if (e.key === 'Escape') {
        setPanel('');
        if (proposal) answer(false);
        else fit((v) => v + 1);
      }
      if (e.key.toLowerCase() === 'z' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        e.shiftKey ? redo() : undo();
      }
    }
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  });
  const active = scope.length,
    all = nodes.length;
  const usage = actor.usage;
  const used = usage.filter(
    (u) => u.model.startsWith(mode + '/') && Date.parse(u.at) > Date.now() - 86400000,
  ).length;
  const full = plan.nodes.length >= 60 || plan.edges.length >= 100;
  const fresh =
    !actual && suggestion?.agentId === actor.id
      ? nodes.filter((n) => suggestion.ids.includes(n.id) && !actor.ids.includes(n.id))
      : [];
  function includeFresh() {
    update({ ids: [...new Set([...actor.ids, ...fresh.map((n) => n.id)])] });
    suggest(null);
    close();
  }
  const offer = !!fresh.length && (
    <button className="offerContext" disabled={locked} onClick={includeFresh}>
      Включить в контекст · {fresh.length === 1 ? title(fresh[0]) : fresh.length + ' узл.'}
    </button>
  );
  const allowed = actor.requestLimit ?? 3;
  const over = pop?.type === 'request' && cloud && pop.data.text.length > (actor.limit || 4000);
  const changeModel = (model) => update({ include: false, models: { ...actor.models, [mode]: model } });

  const total = (field) => usageTotal(usage, field);
  function editNode(data) {
    if (!data.name) return alert('Укажите имя');
    if (pop.n) save({ ...plan, nodes: nodes.map((n) => (n.id === pop.n.id ? { ...n, ...data } : n)) });
    else {
      if (all >= 60) return alert('На холсте уже 60 узлов');
      const n = { ...data, id: id(), ...vacant(nodes, pop.point.x, pop.point.y) };
      save({ ...plan, nodes: [...nodes, n] }, true);
      setSel(n.id);
    }
    close();
  }
  function removeNode() {
    const key = pop.n.id;
    save({
      ...plan,
      nodes: nodes.filter((n) => n.id !== key),
      edges: plan.edges.filter((e) => e.from !== key && e.to !== key),
    });
    close();
  }
  function showNode(n) {
    setSel(n.id);
    setPanel('');
    setTab(1);
  }
  if (pop?.type === 'provider') return <Setup done={connected} close={close} previous={account} />;
  const togglePanel = (v) => setPanel(panel === v ? '' : v);
  return (
    <div className={'app ' + (panel ? 'open-' + panel : '')}>
      <header>
        <div className="brand">
          <a className="mark" aria-label="Вернуться в TRACE" href={reviewLink}>
            <WorkflowIcon />
          </a>
          <b>TRACE</b>
          <span>/</span>
          <button className="project" disabled={locked} onClick={() => setPop({ type: 'project' })}>
            {plan.source}
            <ChevronDown size={14} />
          </button>
        </div>
        <div className="tabs">
          {['Холст', 'Код', 'Сверка'].map((name, i) => {
            const I = [Shapes, SquareCode, GitCompareArrows][i];
            return (
              <button
                key={i}
                disabled={!!proposal || busy}
                className={tab === i ? 'on' : ''}
                onClick={() => {
                  if (i === 2) see(false);
                  setTab(i);
                  setPanel('');
                }}
              >
                <I />
                {name}
              </button>
            );
          })}
        </div>
        <div className="actions">
          <span className="status" title={ws.project}>
            <i />
            {!persist
              ? 'Без сохранения'
              : showcase
                ? 'Демо'
                : board.conflict
                  ? 'Конфликт'
                  : board.error
                    ? 'Не сохранено'
                    : board.pending
                      ? 'Сохранение…'
                      : 'Локально · ' + board.revision}
          </span>
          <button
            aria-label="Импорт"
            disabled={locked}
            className="soft"
            onClick={() => setPop({ type: 'import' })}
          >
            <Upload />
            <span>Импорт</span>
          </button>
          <button
            aria-label="Экспорт"
            className="primary"
            disabled={locked}
            onClick={() => setPop({ type: 'export' })}
          >
            <Download />
            <span>Экспорт</span>
          </button>
        </div>
      </header>
      <div className="mobile">
        <IconBtn icon={PanelLeft} label="Агенты" onClick={() => togglePanel('left')} />
        <button onClick={() => togglePanel('right')}>
          <Avatar i={ai} />
          {actor.name} · {active}/{all}
          <PanelRight />
        </button>
      </div>
      {panel && <div className="shade" onClick={() => setPanel('')} />}
      <aside className="left">
        {!showcase && (
          <div className="origin">
            <div className="line">
              <strong title={ws.project}>
                <GitBranch size={15} />
                {ws.project}
              </strong>
              <IconBtn label="Обновить код" icon={RefreshCw} onClick={refresh} />
            </div>
            <div className="switcher">
              <button
                className={!actual ? 'here' : ''}
                disabled={locked}
                onClick={() => {
                  see(false);
                  resetView();
                }}
              >
                План
              </button>
              <button
                className={actual ? 'here' : ''}
                disabled={locked || !live || !!sourceError}
                onClick={() => {
                  setTab(0);
                  setPanel('');
                  follow(true);
                  see(true);
                  fit((k) => k + 1);
                }}
              >
                <Radio />
                Факт
              </button>
            </div>
            {actual && (
              <>
                <div className="switcher">
                  {['calls', 'imports'].map((k) => (
                    <button
                      key={k}
                      className={fact === live[k] ? 'here' : ''}
                      aria-pressed={fact === live[k]}
                      onClick={() => {
                        chooseLayer(k);
                        setTab(0);
                        setPanel('');
                        setSel(live[k].nodes[0]?.id);
                        fit((v) => v + 1);
                      }}
                    >
                      {k === 'calls' ? 'Вызовы' : 'Импорты'}
                    </button>
                  ))}
                </div>
                <button
                  disabled={!fact.nodes.length || !!sourceError}
                  className="link"
                  onClick={() => {
                    if (confirm('Заменить план текущей схемой кода?')) {
                      importGraph(fact);
                      follow(true);
                    }
                  }}
                >
                  Взять за основу
                </button>
              </>
            )}
          </div>
        )}

        <div className="line section">
          <h3>Агенты</h3>
          <IconBtn
            icon={Plus}
            label="Новый агент"
            disabled={locked}
            onClick={() => setPop({ type: 'profile' })}
          />
        </div>
        {profiles.map((a, i) => (
          <button
            key={a.id}
            className={'agent ' + (i === ai ? 'picked' : '')}
            disabled={locked}
            onClick={() => switchAgent(i)}
          >
            <Avatar i={i} />
            <b>{a.name}</b>
            {i === ai ? (
              <ChevronRight />
            ) : (
              <small>{nodes.filter((n) => a.ids.includes(n.id)).length}</small>
            )}
          </button>
        ))}
        <div className="line section split">
          <h3>Компоненты</h3>
          <small>{all}</small>
        </div>
        <div className="components">
          {nodes.map((n) => (
            <button
              disabled={!!proposal}
              key={n.id}
              aria-label={'Открыть код ' + title(n)}
              className={sel === n.id ? 'highlight' : ''}
              title={n.file}
              onClick={() => showNode(n)}
            >
              <Glyph kind={n.kind} />
              <span>{title(n)}</span>
            </button>
          ))}
        </div>
        <div className="bottom">
          {!showcase && (
            <button disabled={locked} onClick={() => safeAsync(versions)}>
              <History />
              Версии холста
            </button>
          )}
          <a
            className="back"
            href={
              showcase
                ? reviewLink
                : '?view=map&task=' +
                  encodeURIComponent(new URLSearchParams(location.search).get('task') || 'default')
            }
          >
            <ArrowLeft />
            Ревью TRACE
          </a>
          <button onClick={() => setPop({ type: 'help' })}>
            <CircleHelp />
            Как это работает
          </button>
          <button disabled={locked} onClick={() => setPop({ type: 'project' })}>
            <SlidersHorizontal />
            Проект
          </button>
        </div>
      </aside>
      <main>
        {!showcase && (board.conflict || board.error || sourceError) && (
          <div role="alert" className="studioAlert">
            {board.conflict ? (
              <>
                <span>
                  Есть параллельная правка · версия {board.conflict.revision}. Скачайте свою копию перед
                  заменой.
                </span>
                <button
                  className="soft"
                  onClick={() => download('canvas', { ...plan, format: 'trace-studio-v1' })}
                >
                  Скачать
                </button>
                <button
                  className="soft"
                  onClick={() => {
                    if (confirm('Заменить этот черновик общей версией?')) board.resolve(false);
                  }}
                >
                  Загрузить общую
                </button>
                <button
                  className="soft"
                  onClick={() => {
                    if (confirm('Сохранить вашу копию поверх последней версии?')) board.resolve(true);
                  }}
                >
                  Сохранить мою
                </button>
              </>
            ) : board.error ? (
              'Не сохранено · ' + board.error
            ) : (
              'Снимок не обновлён · ' + sourceError
            )}
          </div>
        )}

        {tab === 0 && (
          <Canvas
            {...{ graph, sel, setSel, proposal, answer, fitKey, inform }}
            onEditing={setEditingCanvas}
            navigate={() => setPop({ type: 'navigator' })}
            readOnly={locked || !!pop || actual}
            inspect={actual ? showNode : undefined}
            onContext={(ids) => {
              update({ ids: [...new Set([...actor.ids, ...ids])] });
              inform('Добавлено в контекст · ' + actor.name);
            }}
            modal={locked || actual ? () => {} : setPop}
            save={locked || actual ? () => {} : save}
            undo={undo}
            redo={redo}
            canUndo={past.length > 0 && !locked && !actual}
            canRedo={future.length > 0 && !locked && !actual}
          />
        )}
        {tab === 1 && (
          <article>
            <h1>Код узла</h1>
            <p>
              {liveNode
                ? 'Код прочитан из актуального снимка проекта. Редактирование изменяет только план.'
                : 'Здесь можно сохранить фрагмент на холсте. Файлы проекта остаются прежними.'}
            </p>
            <select
              aria-label="Выбор компонента"
              value={selected?.id ?? ''}
              onChange={(e) => setSel(e.target.value)}
            >
              <option disabled value="">
                Выберите узел
              </option>
              {nodes.map((n) => (
                <option key={n.id} value={n.id}>
                  {title(n)}
                </option>
              ))}
            </select>
            {selected && (
              <>
                <div className="line section">
                  <b className="mono">
                    {selected.file || 'Без файла'} {selected.line ? '· ' + selected.line : ''}
                  </b>
                  <button
                    className="soft"
                    disabled={locked || actual}
                    onClick={() => setPop({ type: 'edit', n: selected })}
                  >
                    Изменить
                  </button>
                </div>
                {liveNode && snippet?.node === liveNode && (
                  <>
                    <small>
                      Проект · {liveNode.file} · {liveNode.line}–{liveNode.end}
                    </small>
                    <pre className="live-source">{snippet.code}</pre>
                  </>
                )}
                {!actual && (!liveNode || selected.code) && (
                  <>
                    <small>План</small>
                    <pre>{selected.code || 'Фрагмент не добавлен'}</pre>
                  </>
                )}
                <h3>Прямые связи</h3>
                {graph.edges
                  .filter((l) => l.from === sel || l.to === sel)
                  .map((e, i) => (
                    <button
                      className="row"
                      key={i}
                      onClick={() => showNode(get(e.from === sel ? e.to : e.from))}
                    >
                      {labels(e)}
                      <ChevronRight />
                    </button>
                  ))}
              </>
            )}
          </article>
        )}
        {tab === 2 && (
          <article>
            <h1>План и снимок</h1>
            {!showcase && (
              <button
                className="link"
                disabled={locked || !live}
                onClick={() => {
                  follow(true);
                  refresh();
                }}
              >
                <Radio />
                {base.live ? 'Следим за кодом' : 'Сверять с проектом'}
              </button>
            )}
            <p>
              Сравнение по имени и файлу с{' '}
              {base.live
                ? 'текущим кодом проекта'
                : base.sample
                  ? 'исходной учебной схемой'
                  : base.reference
                    ? 'загруженной схемой'
                    : base.files
                      ? 'учебной попыткой №' + (base.exampleIndex + 1)
                      : 'импортированным отчётом TRACE'}
              . Это статические связи. {base.partial && 'Снимок неполный.'}
            </p>
            <button className="soft" disabled={locked} onClick={() => setPop({ type: 'import' })}>
              <FileJson />
              Сверить с новым отчётом
            </button>
            {plan.sample && (
              <div className="lesson">
                <h3>Снимки учебного кода</h3>
                <p>Проверьте, как реализован план. Нажмите на связь, чтобы увидеть место вызова.</p>
                <div className="two">
                  {samples.map((s, i) => (
                    <button
                      key={i}
                      className={base.exampleIndex === i ? 'accent' : 'soft'}
                      onClick={() => setBase(s)}
                    >
                      Попытка {i + 1}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="checks">
              {compare(plan, base).map(({ from, to, state }, i) => (
                <button
                  className="line"
                  key={i}
                  aria-disabled={!site({ from, to, state })}
                  onClick={() => {
                    const loc = site({ from, to, state });
                    if (loc) safeAsync(() => openLocation(loc));
                  }}
                >
                  <span>
                    {title(from)} → {title(to)}
                    <small>
                      {from.file} → {to.file}
                    </small>
                  </span>
                  <b className={state}>
                    {
                      {
                        matched: 'Совпадает',
                        missing: 'Нет в снимке',
                        extra: 'Вне плана',
                        unknown: 'Мало данных',
                      }[state]
                    }{' '}
                    {site({ from, to, state }) ? '↗' : ''}
                  </b>
                </button>
              ))}
            </div>
          </article>
        )}
      </main>
      <aside className="right">
        <div className="line author">
          <Avatar i={ai} />
          <h2>{actor.name}</h2>
          <IconBtn
            label="Настроить агента"
            icon={SlidersHorizontal}
            disabled={locked}
            onClick={() => setPop({ type: 'profile', edit: true })}
          />
        </div>
        <div className="line section">
          <h3>
            Контекст{' '}
            <span className="pill">
              {active}/{all}
            </span>
          </h3>
          <button
            className="link"
            disabled={locked}
            onClick={() => update({ ids: active === all ? [] : nodes.map((n) => n.id) })}
          >
            {active === all ? 'Снять все' : 'Выбрать все'}
          </button>
        </div>
        {offer}
        <div className="contexts">
          {nodes.map((n) => {
            const checked = actor.ids.includes(n.id);
            return (
              <button
                role="switch"
                aria-checked={checked}
                className="scope"
                key={n.id}
                disabled={locked}
                onClick={() =>
                  update({ ids: checked ? actor.ids.filter((k) => k !== n.id) : [...actor.ids, n.id] })
                }
              >
                <Glyph kind={n.kind} />
                <span>
                  {title(n)}
                  <small>{n.file || 'Без файла'}</small>
                </span>
                <i />
              </button>
            );
          })}
        </div>
        <button
          className="view"
          disabled={busy}
          onClick={() =>
            run(async (signal) => {
              const nodes = await agentScope(signal);
              setPop({
                type: 'context',
                data: {
                  role: actor.role,
                  nodes: nodes.map(({ id, name, file, line, kind, code }) => ({
                    id,
                    name,
                    file,
                    line,
                    kind,
                    code,
                  })),
                  edges,
                },
              });
            })
          }
        >
          <Eye />
          Посмотреть контекст
          <ChevronRight />
        </button>
        <button
          className="usage"
          onClick={() => {
            safeAsync(reloadUsage);
            setPop({ type: 'usage' });
          }}
        >
          <ChartNoAxesColumn />
          Токены <small>{usage.length ? total('input') + ' / ' + total('output') : 'Нет данных'}</small>
          <ChevronRight />
        </button>
        <div className="assistant">
          {actual && (
            <button className="link" onClick={useProject}>
              Перейти к плану для правок
            </button>
          )}
          <div className="line">
            <h3>
              <Sparkles />
              {providers[mode].name}
            </h3>
            <button disabled={locked} className="link" onClick={() => setPop({ type: 'provider' })}>
              Сменить агента
            </button>
          </div>
          {!session && (
            <small role="alert">
              Профиль отключён. Нажмите «Сменить агента» и выберите модель. Черновик останется в браузере.
            </small>
          )}
          {account.accountLabel && <small>{account.accountLabel}</small>}
          <ModelSelect
            models={account.models}
            value={model}
            change={changeModel}
            disabled={locked || !session}
          />
          {mode === 'chatgpt' && (
            <small>
              План ChatGPT · <ManageUsage />
            </small>
          )}
          {mode === 'claude' && <small>Платный API Anthropic</small>}
          {actor.privateDraft && (
            <details>
              <summary>Прежний черновик · не отправляется</summary>
              <textarea aria-label="Прежний черновик" readOnly value={actor.privateDraft} />
              <button className="link" disabled={locked} onClick={() => update({ privateDraft: '' })}>
                Удалить черновик
              </button>
            </details>
          )}
          <textarea
            placeholder="Что изменить в архитектуре?"
            disabled={locked || !session}
            rows="2"
            maxLength={8192}
            value={actor.prompt ?? ''}
            onChange={(e) => update({ prompt: e.target.value })}
          />
          <label className="check">
            <input
              type="checkbox"
              disabled={locked || !session}
              checked={!!actor.include}
              onChange={(e) => update({ include: e.target.checked })}
            />
            Включить фрагменты кода
          </label>
          {cloud && (
            <details>
              <summary>
                Ограничения запроса · {used} из {allowed}
              </summary>
              <label className="budget">
                Предел запроса
                <select
                  aria-label="Предел запроса"
                  disabled={locked}
                  value={actor.limit || 4000}
                  onChange={(e) => update({ limit: Number(e.target.value) })}
                >
                  {[4000, 8000, 12000].map((n) => (
                    <option key={n} value={n}>
                      {n.toLocaleString('ru')} знаков
                    </option>
                  ))}
                </select>
              </label>
              <label className="budget">
                Запросы за 24 ч
                <select
                  aria-label="Запросы за 24 ч"
                  disabled={locked}
                  value={allowed}
                  onChange={(e) => update({ requestLimit: Number(e.target.value) })}
                >
                  {[1, 3, 5, 10, 20, 50, 100].map((n) => (
                    <option key={n} value={n}>
                      До {n}
                    </option>
                  ))}
                </select>
              </label>
            </details>
          )}
          {busy ? (
            <button className="soft" onClick={() => controller.current?.abort()}>
              Остановить запрос
            </button>
          ) : (
            <button
              className="accent"
              disabled={locked || actual || !actor.prompt?.trim() || !model}
              onClick={request}
            >
              Проверить запрос <ArrowRight />
            </button>
          )}
        </div>
      </aside>
      {toast && (
        <button className="toast" role="status" onClick={() => inform('')}>
          {toast}
          <X />
        </button>
      )}

      {pop && (
        <Modal
          close={close}
          name={
            {
              history: 'Версии холста',
              site: 'Место вызова',
              edit: pop.n ? 'Свойства узла' : 'Новый узел',
              edge: 'Связь',
              navigator: 'Найти узел или связь',
              project: 'Проект',
              help: 'Trace Studio',
              context: 'Контекст · ' + actor.name,
              request: 'Запрос · ' + providers[mode].name,
              usage: 'Расход токенов',
              profile: pop.edit ? 'Настройки агента' : 'Новый агент',
              import: 'Импорт JSON',
              loaded: 'Отчёт получен',
              export: 'Экспорт',
            }[pop.type]
          }
        >
          {pop.type === 'history' && (
            <>
              <p>До 50 версий в локальной базе проекта. Восстановление создаёт новую версию.</p>
              {!pop.rows.length && <p>Пока нет сохранённых правок.</p>}
              {pop.rows.map((r) => (
                <button
                  key={r.revision}
                  className="row"
                  disabled={board.pending || locked || r.revision === board.revision}
                  onClick={() => safeAsync(() => restoreVersion(r.revision))}
                >
                  №{r.revision} · {new Date(r.at).toLocaleString('ru')}
                  <span>{r.revision === board.revision ? 'Текущая' : 'Восстановить'}</span>
                </button>
              ))}
            </>
          )}
          {pop.type === 'site' && (
            <>
              <h3>
                {pop.file} · {pop.line}
              </h3>
              <pre>
                {pop.code.split('\n').map((line, i) => (
                  <span key={i} className={i + 1 === pop.line ? 'hot' : ''}>
                    {String(i + 1).padStart(2, ' ')} {line}
                    {'\n'}
                  </span>
                ))}
              </pre>
              <p>
                {pop.live ? 'Снимок проекта.' : 'Учебный снимок.'} Статический анализ показывает прямой
                вызов в коде. Выполнение не проверялось.
              </p>
            </>
          )}
          {pop.type === 'edit' && <Edit n={pop.n} submit={editNode} remove={removeNode} />}
          {pop.type === 'navigator' && (
            <Navigator
              graph={graph}
              labels={labels}
              focus={(key) => {
                setSel(key);
                fit((v) => v + 1);
                setPanel('');
                close();
              }}
              openEdge={actual ? undefined : (l) => setPop({ type: 'edge', l })}
            />
          )}
          {pop.type === 'edge' && (
            <>
              <h3>{labels(pop.l)}</h3>
              <button
                className="danger"
                onClick={() => {
                  save({ ...plan, edges: plan.edges.filter((l) => !same(l, pop.l)) });
                  close();
                }}
              >
                Удалить связь
              </button>
            </>
          )}
          {pop.type === 'project' && (
            <>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const d = Object.fromEntries(new FormData(e.target));
                  save({ ...plan, ...d });
                  close();
                }}
              >
                <label>
                  Проект
                  <input
                    name="source"
                    pattern={'.*\\S.*'}
                    maxLength="36"
                    required
                    defaultValue={plan.source}
                  />
                </label>
                <label>
                  Холст
                  <input
                    name="title"
                    pattern={'.*\\S.*'}
                    maxLength="64"
                    required
                    defaultValue={plan.title}
                  />
                </label>
                <button className="primary">Сохранить</button>
              </form>
              <p>
                Замена холста очищает историю правок, ввод и подборки контекста. Статистика профилей
                останется.
              </p>
              <button
                className="row"
                onClick={() => {
                  if (confirm('Заменить холст учебным примером?')) importGraph(demo);
                }}
              >
                <RotateCcw />
                Открыть пример регистрации
              </button>
              <button
                className="row"
                onClick={() => {
                  if (confirm('Заменить текущий холст пустым?'))
                    importGraph({ title: 'Новая схема', source: 'Проект', nodes: [], edges: [] });
                }}
              >
                <Plus />
                Начать с пустого холста
              </button>
              <button
                className="row danger"
                onClick={() => {
                  if (
                    confirm(
                      'Очистить локальные настройки браузера? Версии и статистика останутся в базе TRACE.',
                    )
                  ) {
                    localStorage.removeItem(key);
                    location.reload();
                  }
                }}
              >
                Сбросить данные браузера
              </button>
            </>
          )}
          {pop.type === 'profile' && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const data = Object.fromEntries(new FormData(e.target));
                if (!data.name.trim() || !data.role.trim()) return;
                if (pop.edit) update(data);
                else {
                  const profile = { ...data, id: id(), ids: [] };
                  if (session) storeAccounts((prev) => attach(prev, profile.id, session));
                  setProfiles([
                    ...profileList,
                    session ? bindProfile(profile, { ...session, model }) : profile,
                  ]);
                  switchAgent(profiles.length);
                }
                close();
              }}
            >
              <label>
                Имя
                <input name="name" required maxLength={24} defaultValue={pop.edit ? actor.name : ''} />
              </label>
              <label>
                Инструкция
                <textarea
                  name="role"
                  rows={4}
                  maxLength={1024}
                  required
                  defaultValue={pop.edit ? actor.role : 'Предложи архитектуру модуля.'}
                />
              </label>
              <p>
                Профили используют разные наборы узлов. В запрос не попадает история. Перед отправкой можно
                проверить весь текст запроса.
              </p>
              <div className="line">
                <button className="primary">Сохранить</button>
                {pop.edit && profiles.length > 1 && (
                  <button
                    type="button"
                    className="danger"
                    onClick={() => {
                      if (confirm('Удалить профиль? Записи расхода останутся в базе.')) {
                        storeAccounts(({ [actor.id]: removed, ...rest }) => rest);
                        setProfiles(profileList.filter((_, i) => i !== ai));
                        setAi(0);
                        close();
                      }
                    }}
                  >
                    Удалить
                  </button>
                )}
              </div>
            </form>
          )}
          {pop.type === 'usage' && (
            <>
              <h3>{actor.name}</h3>
              {(mode === 'chatgpt' || mode === 'codex') && <ManageUsage />}
              <p>
                Счётчики входа и выхода из ответов агентов.{' '}
                {showcase
                  ? 'Здесь видны полученные в этом браузере данные, включая ошибки. При закрытии окна до ответа расход может остаться только в локальном журнале. '
                  : ''}
                Прочерк означает отсутствие данных, «+ ?» — неполную сумму.
              </p>
              <div className="two">
                <b>Вход · {total('input')}</b>
                <b>Выход · {total('output')}</b>
              </div>
              {usage.map((u, i) => (
                <div className="row" key={i}>
                  <span>
                    {u.model}
                    <small>
                      {new Date(u.at).toLocaleString('ru')} · {u.status}
                    </small>
                  </span>
                  <b>
                    {u.input ?? '—'} / {u.output ?? '—'}
                  </b>
                </div>
              ))}
              <div className="split">
                <h3>Вход / выход по профилям</h3>
                {profiles.map((a, i) => (
                  <div className="row" key={i}>
                    {a.name}
                    <b>{['input', 'output'].map((k) => usageTotal(a.usage, k)).join(' / ')}</b>
                  </div>
                ))}
              </div>
            </>
          )}
          {pop.type === 'help' && (
            <>
              <p>
                {showcase
                  ? 'На сайте схема хранится в браузере. Отмеченные данные отправляются на ваш компьютер после подтверждения.'
                  : 'План и заметки общие для окон этого проекта. Профили хранятся в браузере. В режиме «Факт» показан код на диске.'}{' '}
                Не вставляйте секреты.
              </p>
              <p>
                1. Перемещайте узлы мышью. Двойной щелчок открывает свойства. Инструмент «Соединить узлы»
                связывает две карточки по порядку. Щёлкните по линии для удаления.
              </p>
              <p>
                2. Выберите профиль и включите его контекст. Сформулируйте задачу, проверьте запрос и
                отправьте его агенту. Изменения можно применить или отклонить.
              </p>
              <p>
                3. После применения откройте «Сверку». Там видны расхождения с исходным снимком. При импорте
                нового отчёта можно сохранить свой план.
              </p>
              <button className="primary" onClick={close}>
                На холст
              </button>
            </>
          )}
          {pop.type === 'context' && (
            <>
              <p>
                Выбранные данные. Фрагменты кода могут содержать упоминания других узлов. Проверьте текст
                перед отправкой.
              </p>
              <pre>{JSON.stringify(pop.data, null, 2)}</pre>
              <button className="primary" onClick={() => download('context', pop.data)}>
                Скачать JSON
              </button>
            </>
          )}
          {pop.type === 'request' && (
            <>
              <p>
                {actor.name} · {model} · {active} узл.
              </p>
              <p>{providers[mode].cost} Проверьте текст на секреты.</p>
              {(mode === 'chatgpt' || mode === 'codex') && <ManageUsage />}
              {cloud && (
                <small>
                  {pop.data.text.length} из {actor.limit || 4000} знаков · {used} из {allowed} запусков за
                  24 ч
                </small>
              )}
              {account.accountLabel && <b>{account.accountLabel}</b>}
              <RequestDetails
                request={cloud ? undefined : pop.data}
                prompt={cloud ? pop.data.text : undefined}
              />
              {offer}
              {full && (
                <>
                  <p role="alert">
                    Холст заполнен · {plan.nodes.length}/60 узлов, {plan.edges.length}/100 связей.
                    Освободите место перед отправкой или оставьте в плане только узлы контекста.
                  </p>
                  {active > 0 && active < all && (
                    <button
                      className="soft"
                      onClick={() => {
                        if (
                          !confirm(
                            'Оставить в плане только выбранные узлы (' +
                              active +
                              ') и связи между ними? Действие можно отменить. Исходные файлы останутся прежними.',
                          )
                        )
                          return;
                        const filtered = plan.nodes.filter((n) => actor.ids.includes(n.id));
                        save({ ...plan, nodes: filtered, edges, partial: true }, true);
                        setSel(filtered[0]?.id);
                        close();
                      }}
                    >
                      Оставить в плане выбранные узлы · {active}
                    </button>
                  )}
                </>
              )}
              {!full && (all > 52 || plan.edges.length > 84) && (
                <small>
                  Осталось места для {60 - all} узл. и {100 - plan.edges.length} связ. Более крупное
                  предложение будет отклонено.
                </small>
              )}
              {over && (
                <p role="alert">
                  Превышен предел. Уберите часть узлов, выключите код или измените предел запроса.
                </p>
              )}
              {cloud && used >= allowed && (
                <p role="alert">
                  Достигнут предел запросов для этого агента. Его можно изменить в настройках запроса.
                </p>
              )}
              <button
                className="accent"
                disabled={full || over || (cloud && used >= allowed)}
                onClick={() => send(pop.data)}
              >
                {showcase ? 'Подтвердить в TRACE' : 'Отправить агенту'}
              </button>
            </>
          )}
          {pop.type === 'import' && (
            <>
              <p>
                Выберите сохранённую схему или отчёт TRACE.{' '}
                {showcase
                  ? 'Файл останется в браузере.'
                  : 'После замены план сохранится в локальной базе проекта.'}
              </p>
              <pre>npm run --silent trace -- report "$PROJECT" --task "$TASK" &gt; report.json</pre>
              <input type="file" accept=".json,application/json" onChange={file} />
            </>
          )}
          {pop.type === 'loaded' && (
            <>
              <p>
                {pop.g.title} · {pop.g.nodes.length} узл. · {pop.g.edges.length} связ.{' '}
                {pop.g.partial ? 'Снимок неполный.' : ''}
              </p>
              <button
                className="row"
                onClick={() => {
                  setBase(pop.g);
                  setTab(2);
                  close();
                  setPanel('');
                }}
              >
                Сверить с планом, оставив холст
                <GitCompareArrows />
              </button>
              <button
                className="row"
                onClick={() => {
                  if (confirm('Заменить текущий план, подборки и историю правок?')) importGraph(pop.g);
                }}
              >
                Заменить холст данными отчёта
                <Upload />
              </button>
            </>
          )}
          {pop.type === 'export' && (
            <>
              <button
                className="row"
                onClick={() => download('canvas', { ...plan, format: 'trace-studio-v1' })}
              >
                Схема и фрагменты кода
                <Download />
              </button>
              <button
                className="row"
                onClick={() => {
                  try {
                    download('expectedEdges', toExpected(plan.nodes, plan.edges));
                  } catch (err) {
                    alert(err.message);
                  }
                }}
              >
                Связи для плана TRACE
                <Download />
              </button>
              <p>
                Второй файл содержит фрагмент expectedEdges. Добавьте его к существующему плану с тестами.
                Холст не меняет файлы проекта.
              </p>
              {!showcase && (
                <>
                  <p>
                    В редакторе плана нажмите «Взять из Studio», чтобы перенести сохранённые связи прямо в
                    черновик.
                  </p>
                  <a className="chatLink" href="?view=plans" target="_blank" rel="noopener">
                    Открыть планы TRACE <ArrowUpRight size={16} />
                  </a>
                </>
              )}
            </>
          )}
        </Modal>
      )}
    </div>
  );
}
function WorkflowIcon() {
  return (
    <svg viewBox="0 0 34 34">
      <path d="M7 25V12Q7 7 12 7H26M16 25V17H26" fill="none" stroke="currentColor" strokeWidth="3.7" />
      <path d="M4 22h6v6H4zm9 0h6v6h-6zM23 4h6v6h-6zm0 10h6v6h-6z" fill="currentColor" />
    </svg>
  );
}
const root = createRoot(document.getElementById('root'));
function launch(initial) {
  root.render(<p className="loader">Открываем TRACE Studio…</p>);
  start()
    .then((old) => {
      Object.assign(old, restoreProfiles(old.profiles, initial));
      root.render(<App old={old} initial={initial} />);
    })
    .catch((e) =>
      root.render(
        <section className="loader">
          <h2>Не удалось открыть Studio</h2>
          <p>{e.message}</p>
          <button className="primary" onClick={() => location.reload()}>
            Повторить
          </button>
        </section>,
      ),
    );
}
root.render(
  !showcase && new URLSearchParams(location.search).get('view') === 'connect' ? (
    <Connector />
  ) : (
    <Setup done={launch} />
  ),
);
