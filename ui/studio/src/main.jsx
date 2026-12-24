import { BrowserChat } from './BrowserChat';
import { ProjectPicker } from './ProjectPicker';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Upload,
  ChevronRight,
  ChevronDown,
  Plus,
  SlidersHorizontal,
  ArrowUpRight,
  Trash2,
  X,
  RotateCcw,
  GitCompareArrows,
  ArrowRight,
  Download,
} from 'lucide-react';
import { Canvas, Glyph, IconBtn, types } from './Canvas';
import { id, title, agents, demo, restore, compare, same, vacant } from './state';
import { packet, readReply, usageTotal } from './personal';
import { TraceBrand } from '../../TraceBrand';
import { AgentAvatar as Avatar } from './AgentAvatar';
import { Frame, Badge, Connector, ManageUsage, ModelSelect, Setup } from './Agent';
import { connectWindow, execute, providers, isProvider } from './connection';
import { attach, bindProfile, disconnect, restoreProfiles } from './profiles';
import { localReviewLink, reviewLink } from './exercise';
import { takeDiscussion } from '../../review-discuss';
import { RequestDetails } from './RequestDetails';
import { buildRequest } from './assistant';
import { Discussion, Receipt } from './Discussion';
import { optionFor, locationFor, previousTurns, contextKey, linkName } from './decisions';
import { ProjectMap } from './ProjectMap';
import { Overview } from './Overview';
import { ArchitectureExample } from './ArchitectureExample';
import { sourceForPlan } from './project-graph';
import { ReviewMap } from './ReviewMap';
import { fromReport, toExpected } from './trace';
import samples from './iterations.json';
import './style.css';

import {
  start,
  persistDraft,
  clearDraft,
  api,
  codeAt,
  lookup,
  useBoard,
  useSource,
  contextOf,
  showcase,
} from './workspace';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import './workspace.css';
import './discussion.css';
function download(name, data) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  a.download = name + '.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2500);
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
  // A verified connection at startup is not consent to transfer a saved task.
  // Offer it only to the original profile, until the connection changes.
  const [draftTarget, setDraftTarget] = useState(
    old.boardId && old.profiles[0].prompt && !old.accounts[old.profiles[0].id] ? initial : null,
  );
  function invalidateSession() {
    setDraftTarget(null);
    storeAccounts((prev) => disconnect(prev, account));
    setProfiles((prev) => prev.map((a) => ({ ...a, include: false })));
  }
  function connected(session) {
    setDraftTarget(null);
    storeAccounts((prev) => attach(prev, actor.id, session));
    setProfiles((prev) =>
      prev.map((a) => (a.id === actor.id ? bindProfile(a, session) : { ...a, include: false })),
    );
    close();
  }
  const { key, ws } = old;
  const draft = useRef({ key, boardId: old.boardId, snapshot: old.snapshot, owned: !old.snapshot });
  const firstRender = useRef(true);
  const [copy, showCopy] = useState(null);
  const [pendingSave, setPendingSave] = useState(false);
  const [generating, setGenerating] = useState(false);
  const { live, error: sourceError, refresh } = useSource(old);
  const github = live?.folder?.github === true;
  const [following, follow] = useState(!showcase || !!old.transient);
  const [actual, see] = useState(false);
  const [editingCanvas, setEditingCanvas] = useState(false);
  const [ledger, setLedger] = useState(() => {
    try {
      if (Array.isArray(old.ledger)) return old.ledger;
      return showcase ? JSON.parse(localStorage.getItem(key + '.usage') || '[]') : [];
    } catch {
      return [];
    }
  });
  useEffect(() => {
    if (showcase && !old.boardId && !old.transient)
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
  const baseline = useMemo(() => live && sourceForPlan(live, plan), [live, plan]);
  const base =
    following && live ? { ...baseline, live: true, partial: !!sourceError || baseline.partial } : reference;
  function setBase(next) {
    follow(false);
    changeBase(next);
  }

  const [ai, setAi] = useState(0),
    [sel, setSel] = useState(
      old.review?.target ?? plan.nodes.find((n) => n.id === 'signup' || n.name === 'charge')?.id ?? plan.nodes[0]?.id,
    );
  const [tab, setTab] = useState(old.transient ? 3 : 0),
    [panel, setPanel] = useState(old.boardId && !plan.nodes.length ? 'right' : ''),
    [pop, setPop] = useState(),
    [toast, inform] = useState(''),
    [persist, setPersist] = useState(true);
  const [past, setPast] = useState([]),
    [future, setFuture] = useState([]),
    [fitKey, fit] = useState(0);
  const [suggestion, suggest] = useState(null);
  const [proposal, setProposal] = useState();
  const [original, flip] = useState(false);
  const [thread, setThread] = useState(null);
  const [decision, setDecision] = useState(null);
  const [busy, setBusy] = useState(false),
    controller = useRef();
  const actor = profiles[ai],
    session = accounts[actor.id],
    mode = isProvider(actor.binding?.provider) ? actor.binding.provider : initial?.provider,
    manual = !mode,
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
  const graph = proposal ? (original ? plan : proposal.graph) : actual && live ? fact : plan;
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

  function site(row) {
    return locationFor(base, row, sourceError);
  }
  const checks = useMemo(() => (tab === 2 && !base.empty ? compare(plan, base) : []), [tab, plan, base]);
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
  // Private to the current editor, recipient and exact plan. A changed
  // account, source snapshot or plan cannot inherit another conversation.
  const snapshot = following ? live?.fingerprint : reference;
  const chat =
    thread &&
    thread.plan === plan &&
    thread.session === session &&
    thread.model === model &&
    thread.profile === actor.id &&
    thread.role === actor.role &&
    thread.snapshot === snapshot
      ? thread
      : null;
  const receipt =
    decision &&
    decision.graph === plan &&
    decision.profile === actor.id &&
    decision.session === session &&
    decision.role === actor.role &&
    decision.model === model;
  useEffect(() => {
    if (thread && !chat) setThread(null);
    if (decision && !receipt) setDecision(null);
  }, [thread, chat, decision, receipt]);
  const inDiscussion = chat?.open && !actual && tab === 0;
  const targetIds = chat ? [chat.focus.from, chat.focus.to].filter(Boolean) : [];
  const missing = plan.nodes.filter((n) => targetIds.includes(n.id) && !actor.ids.includes(n.id));
  const context = chat
    ? plan.nodes
        .filter((n) => actor.ids.includes(n.id) && (chat.wider || targetIds.includes(n.id)))
        .map((n) => ({ ...n, code: chat.include ? n.code : undefined }))
    : [];
  const scopeKey =
    chat &&
    contextKey({
      focus: chat.focus,
      nodes: context,
      include: chat.include,
      role: actor.role,
      fingerprint: live?.fingerprint,
    });
  const history = chat ? previousTurns(chat.turns, scopeKey) : [];
  function changeThread(delta) {
    setThread((t) => t && { ...t, ...delta });
  }
  useEffect(() => {
    if (old.review?.warning) inform(old.review.warning);
    if (old.review?.target) discuss({ from: old.review.target, review: true });
  }, []);
  function discuss({ from, to, review = false }) {
    if (locked || actual) return;
    if (!manual && !mode) return setPop({ type: 'provider' });
    if (!manual && (!session || !model)) {
      setPanel('right');
      close();
      inform('Подключите модель в панели агента.');
      return;
    }
    const focus = to ? { from, to } : { from };
    if (chat && same(chat.focus, focus)) changeThread({ open: true });
    else {
      if (
        chat?.turns.length &&
        !confirm('Заменить текущее обсуждение? Его ответы и неприменённые варианты будут удалены.')
      )
        return;
      setThread({
        focus,
        plan,
        snapshot,
        profile: actor.id,
        session,
        model,
        role: actor.role,
        open: true,
        include: false,
        wider: false,
        question: review
          ? 'Какие сценарии стоит проверить после изменения «' + title(get(from)) + '»? Что нельзя определить по схеме?'
          : '',
        turns: [],
        history: false,
      });
    }
    setSel(from);
    setTab(0);
    setPanel('right');
    close();
  }
  function preview(item) {
    setProposal({
      ...item.option,
      author: actor.name,
      message: item.message,
      tradeoff: item.tradeoff,
      number: item.number,
      turn: item,
      plan,
      snapshot,
      session,
    });
    flip(false);
    resetView();
    close();
  }
  function returnToDiscussion() {
    setProposal(null);
    resetView();
    changeThread({ open: true });
    setPanel('right');
  }
  const outdated =
    proposal &&
    (proposal.plan !== plan ||
      proposal.snapshot !== snapshot ||
      proposal.session !== session ||
      (following && !!sourceError) ||
      !!board.conflict);
  function answer(yes) {
    if (yes) {
      if (original || outdated) return;
      save(proposal.graph);
      setDecision({
        ...proposal.turn,
        graph: proposal.graph,
        profile: actor.id,
        role: actor.role,
        session,
        model,
      });
      const added = proposal.graph.nodes.find((n) => !get(n.id));
      if (added) {
        setSel(added.id);
        suggest({ agentId: actor.id, ids: proposal.fresh });
      }
    } else if (chat && proposal.number) {
      changeThread({ turns: chat.turns.map((t) => (t === proposal.turn ? { ...t, option: null } : t)) });
    }
    setProposal(null);
    resetView();
    if (yes) setPanel('right');
  }
  function pinDecision() {
    if (locked || !receipt) return;
    const notes = plan.notes ?? [];
    if (notes.length >= 60) return inform('На холсте уже 60 заметок.');
    const anchor = selected ?? plan.nodes[0];
    const point = vacant([...plan.nodes, ...notes], anchor?.x ?? 0, (anchor?.y ?? 0) + 138);
    if (Math.abs(point.y) >= 100000) return inform('Переместите узел ближе к центру холста.');
    const text = [decision.topic, decision.message, decision.tradeoff]
      .filter(Boolean)
      .join(' · ')
      .slice(0, 500);
    save({ ...plan, notes: [...notes, { id: id(), text, ...point }] }, true);
  }
  function confirmReplacement(question) {
    return confirm(
      question +
        ' Текущие задачи и выбранный контекст всех профилей, а также история правок будут удалены. Скопируйте нужные задачи отдельно.',
    );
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
        if (confirmReplacement('Заменить холст сохранённым планом?'))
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
  function request(discussing = false) {
    if (locked || (!manual && (!session || !model))) return;
    if (discussing && (!chat || missing.length || !chat.question.trim())) return;
    const question = discussing ? chat.question.trim() : actor.prompt;
    run(async (signal) => {
      if ((discussing ? chat.include : actor.include) && following && sourceError)
        throw Error('Обновите снимок перед отправкой кода');
      const input = {
        role: actor.role,
        prompt: question,
        model,
        nodes: discussing
          ? chat.include && following && live
            ? await contextOf(live, context, signal)
            : context
          : await agentScope(signal),
        edges,
        ...(discussing
          ? { discussion: { focus: chat.focus, ...(chat.history && history.length ? { history } : {}) } }
          : {}),
      };
      if (signal.aborted) return;
      const data = cloud ? packet(input) : buildRequest(input);
      const turn = discussing ? { question, key: scopeKey, thread: chat } : null;
      if (manual) {
        setPop({ type: 'browserChat', data, turn, plan, snapshot });
        return;
      }
      setPop({ type: 'request', data, turn, count: input.nodes.length });
    });
  }
  function previewReply(data, turn) {
    let option, problem;
    try {
      option = optionFor(plan, data);
    } catch (e) {
      if (!turn) throw e;
      problem = 'Вариант нельзя применить. ' + e.message;
    }
    const item = { message: data.message, tradeoff: data.tradeoff, option, problem };
    if (turn) {
      const current = turn.thread;
      Object.assign(item, {
        question: turn.question,
        key: turn.key,
        topic: linkName(plan, current.focus),
        number: option ? current.turns.reduce((n, t) => Math.max(n, t.number || 0), 0) + 1 : null,
      });
      setThread({ ...current, turns: [...current.turns.slice(-7), item], question: '', history: false });
      if (!option) {
        setPanel('right');
        return;
      }
    }
    if (!option) {
      if (manual) setPop({ type: 'explanation', text: data.message });
      else inform(data.message || 'Агент не предложил изменений.');
      return;
    }
    preview(item);
  }
  const full = plan.nodes.length >= 60 || plan.edges.length >= 100;
  const atCapacity = full && !pop?.turn;
  const staleQuestion = pop?.turn && pop.turn.thread !== chat;
  function send(req) {
    if (atCapacity || staleQuestion || over || (cloud && used >= allowed)) return;
    const turn = pop.turn;
    close();
    run(async (signal) => {
      setGenerating(true);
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
        previewReply(cloud ? readReply(result.content, req) : result, turn);
      } catch (e) {
        if (e.status === 409 && mode === 'chatgpt') invalidateSession();
        throw e;
      } finally {
        setGenerating(false);
        void reloadUsage().catch((e) => inform(e.message));
      }
    });
  }
  function safeAsync(fn) {
    Promise.resolve()
      .then(fn)
      .catch((e) => inform(e.message));
  }
  // Viewing a saved board must not write sanitized profiles or replace a
  // newer version. From the first edit, save the graph and ledger together.
  const boardLedger = old.boardId ? ledger : undefined;
  useEffect(() => {
    if (old.transient) return;
    if (firstRender.current) {
      firstRender.current = false;
      if (old.snapshot) return;
    }
    let latest = true;
    if (old.boardId) setPendingSave(true);
    persistDraft(draft.current, {
      ...(showcase ? { plan, base } : {}),
      profiles: profileList.map(({ usage, ...a }) => a),
      ledger: boardLedger,
    })
      .then((notice) => {
        if (notice) showCopy(notice);
        if (latest) setPersist(true);
      })
      .catch(() => {
        if (latest) setPersist(false);
      })
      .finally(() => {
        if (latest) setPendingSave(false);
      });
    return () => {
      latest = false;
    };
  }, [plan, reference, profileList, boardLedger]);
  useEffect(() => {
    if (!old.boardId || (persist && !pendingSave)) return;
    function warn(e) {
      e.preventDefault();
      e.returnValue = true;
    }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [persist, pendingSave]);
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
  if (pop?.type === 'provider')
    return <Setup done={connected} close={close} github={github} previous={mode ? account : undefined} />;
  const togglePanel = (v) => setPanel(panel === v ? '' : v);
  const projectButton = (
    <button
      className="project"
      title={plan.source}
      disabled={locked}
      onClick={() => setPop({ type: 'project' })}
    >
      <span>{plan.source}</span>
      <ChevronDown size={14} />
    </button>
  );
  return (
    <div className={'app ' + (tab === 3 ? 'mapping ' : '') + (panel ? 'open-' + panel : '')}>
      <header>
        <div className="brand">
          <a
            className="mark"
            aria-label="Вернуться в TRACE"
            href={old.boardId || old.transient ? './' : reviewLink}
          >
            <TraceBrand />
          </a>
          <span className="separator" aria-hidden>
            /
          </span>
          {projectButton}
        </div>
        <div className="tabs" role="group" aria-label="Режим работы">
          {['Холст', 'Код', 'Сверка', 'Обзор'].map((name, i) => {
            return (
              <button
                key={i}
                disabled={!!proposal || busy}
                className={tab === i ? 'on' : ''}
                aria-pressed={tab === i}
                onClick={() => {
                  if (i >= 2) see(false);
                  setTab(i);
                  setPanel('');
                }}
              >
                {name}
              </button>
            );
          })}
        </div>
        <div className="actions">
          <span
            className="status"
            role="status"
            data-warning={!persist || !!board.error || !!board.conflict}
            title={ws.project}
          >
            <i />
            {old.transient
              ? 'До перезагрузки'
              : !persist
                ? 'Без сохранения'
                : showcase
                  ? old.boardId
                    ? pendingSave
                      ? 'Сохранение…'
                      : 'В браузере'
                    : 'Демо'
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
        <button
          aria-controls="studio-agents"
          aria-expanded={panel === 'left'}
          onClick={() => togglePanel('left')}
        >
          Агенты
        </button>
        {projectButton}
        <button
          aria-controls="studio-context"
          aria-expanded={panel === 'right'}
          onClick={() => togglePanel('right')}
        >
          <Avatar i={ai} />
          <span>{actor.name}</span> · {active}/{all}
        </button>
      </div>
      {panel && <div className="shade" onClick={() => setPanel('')} />}
      <aside className="left" id="studio-agents" aria-label="Агенты и компоненты">
        {(!showcase || old.transient) && (
          <div className="origin">
            <div className="line">
              <strong title={ws.project}>{ws.project}</strong>
              {!old.transient && <IconBtn label="Обновить код" icon={RefreshCw} onClick={refresh} />}
            </div>
            <div className="switcher">
              <button
                className={!actual ? 'here' : ''}
                aria-pressed={!actual}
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
                aria-pressed={actual}
                disabled={locked || !live || !!sourceError}
                onClick={() => {
                  setTab(0);
                  setPanel('');
                  follow(true);
                  see(true);
                  fit((k) => k + 1);
                }}
              >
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
                    if (confirmReplacement('Заменить план текущей схемой кода?')) {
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
            aria-pressed={i === ai}
            disabled={locked}
            onClick={() => switchAgent(i)}
          >
            <Avatar i={i} />
            <b>{a.name}</b>
            <small aria-hidden={i === ai}>{nodes.filter((n) => a.ids.includes(n.id)).length}</small>
          </button>
        ))}
        <div className="line section split">
          <h3>Компоненты</h3>
          <small>{all}</small>
        </div>
        <div className="components">
          {nodes.map((n) => (
            <button
              disabled={locked}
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
              Версии холста
            </button>
          )}
          <a
            className="back"
            href={showcase ? reviewLink : localReviewLink}
          >
            <ArrowLeft />
            Ревью TRACE
          </a>
          <button onClick={() => setPop({ type: 'help' })}>Как это работает</button>
          <button disabled={locked} onClick={() => setPop({ type: 'project' })}>
            Проект
          </button>
        </div>
      </aside>
      {copy && (
        <div className="boardCopy" role="alert">
          <span>{copy.message} Ваши правки сохранены в отдельной копии.</span>
          {copy.original && (
            <a href={copy.original} target="_blank" rel="noopener">
              Открыть исходную схему
            </a>
          )}
          <IconBtn label="Закрыть уведомление" icon={X} onClick={() => showCopy(null)} />
        </div>
      )}
      <main>
        {old.boardId && !persist && (
          <div role="alert" className="studioAlert">
            Не удалось сохранить схему в браузере. Экспортируйте схему и скопируйте задачи отдельно. Они не
            входят в экспорт.
          </div>
        )}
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
            discussion={inDiscussion ? chat.focus : null}
            discuss={!actual ? discuss : undefined}
            comparison={
              proposal
                ? {
                    plan,
                    original,
                    onFlip: flip,
                    conflict: outdated,
                    options: proposal.number ? chat?.turns.filter((t) => t.option) : undefined,
                    onPreview: preview,
                    more: proposal.number && chat ? returnToDiscussion : undefined,
                  }
                : null
            }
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

        {tab === 3 && (
          <ProjectMap
            overview={(props) => <Overview key={live?.fingerprint} {...props} />}
            live={live}
            sourceError={sourceError}
            fallback={base.empty ? plan : base}
            onPlan={
              locked
                ? undefined
                : (g) => {
                    if (!confirmReplacement('Заменить текущий план этим участком проекта?')) return;
                    importGraph(g);
                    follow(true);
                  }
            }
          />
        )}
        {generating && (
          <div className="generating" role="status">
            Ждём ответ агента
          </div>
        )}
        {old.boardId && tab === 0 && !graph.nodes.length && !graph.notes?.length && (
          <div className="emptyBoard">
            <h2>Здесь появится схема</h2>
            <p>
              {actor.prompt && session
                ? 'Проверьте запрос в панели агента и подтвердите отправку. Вы сможете принять или отклонить предложение.'
                : 'Добавьте узел вручную или опишите задачу в панели агента.'}
            </p>
          </div>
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
            {(!showcase || (old.transient && !base.live)) && (
              <button
                className="link"
                disabled={locked || !live}
                onClick={() => {
                  follow(true);
                  refresh();
                }}
              >
                {base.live ? 'Следим за кодом' : 'Сверять с проектом'}
              </button>
            )}
            {base.empty ? (
              <p>Импортируйте отчёт TRACE, чтобы сравнить схему с кодом проекта.</p>
            ) : (
              <p>
                Сравнение по имени и файлу с{' '}
                {base.live
                  ? old.transient
                    ? github
                      ? 'коммитом ' + live.folder.commit.slice(0, 7)
                      : 'выбранным снимком папки'
                    : 'текущим кодом проекта'
                  : base.sample
                    ? 'исходной учебной схемой'
                    : base.reference
                      ? 'загруженной схемой'
                      : base.files
                        ? 'версией №' + (base.exampleIndex + 1)
                        : 'импортированным отчётом TRACE'}
                . Это статические связи.{' '}
                {base.live &&
                  'Здесь показаны только связи между узлами плана. Остальные доступны в «Обзоре». '}
                {base.partial && 'Снимок неполный.'}
              </p>
            )}
            <button className="soft" disabled={locked} onClick={() => setPop({ type: 'import' })}>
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
            <ReviewMap rows={checks} site={site} onOpen={(loc) => safeAsync(() => openLocation(loc))} />
            <div className="checks">
              {!base.empty &&
                checks.map(({ from, to, state }, i) => (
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
      <aside
        className={'right' + (inDiscussion ? ' talking' : '')}
        id="studio-context"
        aria-label="Контекст и запрос"
      >
        {inDiscussion ? (
          <Discussion
            thread={chat}
            change={changeThread}
            plan={plan}
            index={ai}
            actor={actor}
            model={manual ? 'ChatGPT в браузере · перенос вручную' : model}
            {...{ missing, context, history, busy, locked }}
            conflict={!!board.conflict}
            includeMissing={() => update({ ids: [...new Set([...actor.ids, ...targetIds])] })}
            stop={() => controller.current?.abort()}
            ask={() => request(true)}
            onFocus={discuss}
            showOption={preview}
            current={proposal?.turn}
            onClose={() => {
              changeThread({ open: false });
              setPanel('');
            }}
          />
        ) : (
          <>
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
            {receipt && !actual && tab === 0 && !locked && (
              <Receipt
                item={decision}
                pin={pinDecision}
                close={() => setDecision(null)}
                review={() => {
                  setTab(2);
                  setPanel('');
                }}
              />
            )}
            {!actual && tab === 0 && selected && !proposal && (
              <button
                className="startDiscussion"
                disabled={locked}
                onClick={() => discuss({ from: selected.id })}
              >
                Обсудить узел · {title(selected)}
              </button>
            )}
            {chat && !actual && tab === 0 && !proposal && (
              <button className="link" onClick={() => discuss(chat.focus)}>
                Вернуться к обсуждению
              </button>
            )}
            <div className="line section">
              <h3>
                Контекст{' '}
                <span className="pill">
                  {active}/{all}
                </span>
              </h3>
              {!!all && (
                <button
                  className="link"
                  disabled={locked}
                  onClick={() => update({ ids: active === all ? [] : nodes.map((n) => n.id) })}
                >
                  {active === all ? 'Снять все' : 'Выбрать все'}
                </button>
              )}
            </div>
            {offer}
            <div className="contexts">
              {!all && (
                <small>Здесь появятся узлы схемы. Вы сможете выбрать, какие из них увидит агент.</small>
              )}
              {nodes.map((n) => {
                const checked = actor.ids.includes(n.id);
                return (
                  <button
                    role="switch"
                    aria-checked={checked}
                    className="scope"
                    title={title(n) + (n.file ? ' · ' + n.file : '')}
                    key={n.id}
                    disabled={locked}
                    onClick={() =>
                      update({ ids: checked ? actor.ids.filter((k) => k !== n.id) : [...actor.ids, n.id] })
                    }
                  >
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
              Токены <small>{usage.length ? total('input') + ' / ' + total('output') : 'Нет данных'}</small>
              <ChevronRight />
            </button>
            {manual ? (
              <div className="assistant">
                <h3>ChatGPT в браузере</h3>
                <small>Без установки. Вы сами переносите запрос и ответ между вкладками.</small>
                {actual ? (
                  <button className="link" onClick={useProject}>
                    Перейти к плану для правок
                  </button>
                ) : (
                  <>
                    <textarea
                      aria-label="Задача для ChatGPT"
                      placeholder="Что изменить в архитектуре?"
                      rows={2}
                      maxLength={8192}
                      disabled={locked}
                      value={actor.prompt ?? ''}
                      onChange={(e) => update({ prompt: e.target.value })}
                    />
                    <label className="check">
                      <input
                        type="checkbox"
                        disabled={locked}
                        checked={!!actor.include}
                        onChange={(e) => update({ include: e.target.checked })}
                      />
                      Включить фрагменты кода
                    </label>
                    <button
                      className="accent"
                      disabled={locked || !actor.prompt?.trim()}
                      onClick={() => request()}
                    >
                      Подготовить запрос <ArrowRight />
                    </button>
                  </>
                )}
                <button className="link" disabled={locked} onClick={() => setPop({ type: 'provider' })}>
                  Подключить локальный TRACE
                </button>
              </div>
            ) : (
              <div className="assistant">
                {actual && (
                  <button className="link" onClick={useProject}>
                    Перейти к плану для правок
                  </button>
                )}
                <div className="line">
                  <div className="providerTitle">
                    <Badge id={mode} />
                    <h3>{providers[mode].name}</h3>
                  </div>
                  <button disabled={locked} className="link" onClick={() => setPop({ type: 'provider' })}>
                    Сменить агента
                  </button>
                </div>
                {!session &&
                  (draftTarget && actor.id === old.profiles[0].id && actor.prompt ? (
                    <>
                      <small>Черновик сохранён. Можно перенести только текст, без узлов и кода.</small>
                      <button
                        className="soft"
                        disabled={locked}
                        onClick={() => {
                          connected(draftTarget);
                          update({
                            prompt: actor.prompt,
                            privateDraft: actor.privateDraft,
                            ids: [],
                            include: false,
                          });
                        }}
                      >
                        Использовать с {providers[draftTarget.provider].name} ·{' '}
                        {draftTarget.models.find((m) => m.id === draftTarget.model)?.name ??
                          draftTarget.model}
                      </button>
                    </>
                  ) : (
                    <small role="alert">
                      Профиль отключён. Нажмите «Сменить агента» и выберите модель. Черновик останется в
                      браузере.
                    </small>
                  ))}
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
                    {old.boardId && session && !actor.prompt && (
                      <button
                        className="link"
                        disabled={locked}
                        onClick={() =>
                          update({ prompt: actor.privateDraft, privateDraft: '', ids: [], include: false })
                        }
                      >
                        Использовать черновик
                      </button>
                    )}
                    <button className="link" disabled={locked} onClick={() => update({ privateDraft: '' })}>
                      Удалить черновик
                    </button>
                  </details>
                )}
                <textarea
                  aria-label="Что изменить в архитектуре?"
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
                      {old.transient ? 'Запросы этого сеанса за 24 ч' : 'Запросы за 24 ч'}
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
                    onClick={() => request()}
                  >
                    Проверить запрос <ArrowRight />
                  </button>
                )}
              </div>
            )}
          </>
        )}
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
              browserChat: 'ChatGPT в браузере',
              explanation: 'Ответ ChatGPT',
              request: mode && 'Запрос · ' + providers[mode].name,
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
                {pop.connection || 'вызов'} в коде. Выполнение не проверялось.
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
              <button className="accent" onClick={() => discuss(pop.l)}>
                Обсудить связь <ArrowRight />
              </button>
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
                Замена холста удалит историю правок, текущие задачи и выбранный контекст всех профилей.
                Статистика сохранится.
              </p>
              {!old.boardId && !old.transient && (
                <button
                  className="row"
                  onClick={() => {
                    if (confirmReplacement('Заменить холст учебным примером?')) importGraph(demo);
                  }}
                >
                  <RotateCcw />
                  Открыть пример регистрации
                </button>
              )}
              <button
                className="row"
                onClick={() => {
                  if (confirmReplacement('Заменить текущий холст пустым?'))
                    importGraph({ title: 'Новая схема', source: 'Проект', nodes: [], edges: [] });
                }}
              >
                <Plus />
                Начать с пустого холста
              </button>
              {old.transient ? (
                <>
                  <p>
                    Карта и изменения хранятся до перезагрузки страницы. Для сохранения плана используйте
                    экспорт.
                  </p>
                  <button
                    className="row"
                    onClick={() => {
                      if (confirm('Закрыть проект? Изменения на холсте не сохранятся.')) {
                        if (github) location.assign('?view=studio&github=1');
                        else if (session) root.render(<ChooseAnother session={{ ...session, model }} />);
                        else location.assign('./');
                      }
                    }}
                  >
                    Закрыть проект
                  </button>
                </>
              ) : (
                <button
                  className="row danger"
                  disabled={pendingSave}
                  onClick={async () => {
                    if (
                      confirm(
                        old.boardId
                          ? 'Удалить эту схему, её черновики и статистику из браузера?'
                          : 'Очистить локальные настройки браузера? Версии и статистика останутся в базе TRACE.',
                      )
                    ) {
                      try {
                        await clearDraft(draft.current);
                        if (old.boardId) location.replace('?view=studio');
                        else location.reload();
                      } catch (e) {
                        alert(e.message);
                      }
                    }
                  }}
                >
                  {old.boardId ? 'Удалить эту схему' : 'Сбросить данные браузера'}
                </button>
              )}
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
                У каждого профиля свой набор узлов. В обсуждении можно добавить до двух последних
                вопросов и ответов с тем же контекстом. Проверьте текст перед отправкой.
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
                {github
                  ? 'Карта строится по выбранному коммиту GitHub и хранится до перезагрузки вкладки. Запросы к ИИ требуют отдельного подключения и подтверждения.'
                  : showcase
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
          {pop.type === 'browserChat' && (
            <BrowserChat
              data={pop.data}
              stale={staleQuestion || pop.plan !== plan || pop.snapshot !== snapshot || !manual}
              onReply={(reply) => {
                previewReply(reply, pop.turn);
                if (pop.turn) close();
              }}
            />
          )}
          {pop.type === 'explanation' && <p>{pop.text}</p>}
          {pop.type === 'request' && (
            <>
              <p>
                {actor.name} · {model} · {pop.count} узл.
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
              {staleQuestion && <p role="alert">Основа обсуждения изменилась. Соберите запрос заново.</p>}
              {!pop.turn && offer}
              {atCapacity && (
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
                disabled={atCapacity || staleQuestion || over || (cloud && used >= allowed)}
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
                  if (confirmReplacement('Заменить холст данными отчёта?')) importGraph(pop.g);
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
              <p>Задачи профилей не входят в экспорт. Скопируйте их отдельно.</p>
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
const root = createRoot(document.getElementById('root'));
function ChooseAnother({ session }) {
  return (
    <Frame backHome={() => location.assign('./')}>
      <ProjectPicker
        session={session}
        open={launch}
        back={() => location.assign('?view=studio&project=1')}
      />
    </Frame>
  );
}
function launch(initial, task, folder) {
  const prompt = showcase && typeof task === 'string' ? task.trim() : undefined;
  root.render(<p className="loader">Открываем TRACE Studio…</p>);
  start(prompt, folder)
    .then((old) => {
      // Neither a GitHub snapshot nor a saved canvas authorizes an agent.
      // Keep drafts local and require fresh consent to include source code.
      if (!initial || old.live?.folder?.github) {
        old.accounts = {};
        old.profiles = old.profiles.map((profile) => ({ ...profile, include: false }));
      } else Object.assign(old, restoreProfiles(old.profiles, initial));
      // Only a freshly typed task belongs to the account just connected.
      // Saved drafts still go through the normal profile isolation checks.
      if (prompt) old.profiles[0].prompt = prompt;
      old.review = takeDiscussion(
        old.reviewSnapshot ?? old.live,
        old.live?.rawGraph?.nodes ?? old.base.nodes,
        old.plan.nodes,
      );
      root.render(<App old={old} initial={initial} />);
    })
    .catch((e) =>
      root.render(
        <section className="loader">
          <h2>Не удалось открыть Studio</h2>
          <p>{e.message}</p>
          {showcase && (
            <a className="chatLink" href="?view=studio">
              К началу Studio
            </a>
          )}
          <button className="primary" onClick={() => location.reload()}>
            Повторить
          </button>
        </section>,
      ),
    );
}
root.render(
  showcase && new URLSearchParams(location.search).get('example') === 'architecture' ? (
    <ArchitectureExample />
  ) : !showcase && new URLSearchParams(location.search).get('view') === 'connect' ? (
    <Connector />
  ) : (
    <Setup done={launch} />
  ),
);
