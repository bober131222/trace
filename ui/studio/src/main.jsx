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
import { id, title, agents, demo, insert, restore, compare, additions, same, vacant } from './state';
import { buildRequest, ask, models } from './assistant';
import { fromReport, toExpected } from './trace';
import samples from './iterations.json';
import './style.css';

const showcase = import.meta.env.MODE === 'showcase';
const key = 'trace-studio.1';
function load() {
  try {
    const store = JSON.parse(localStorage.getItem(key));
    if (store?.plan && store?.profiles?.length) return store;
  } catch {}
  return { plan: demo, base: demo, profiles: agents };
}
const old = load();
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
function App() {
  const [plan, setPlan] = useState(old.plan),
    [base, setBase] = useState(old.base);
  const [profiles, setProfiles] = useState(old.profiles),
    [ai, setAi] = useState(0),
    [sel, setSel] = useState(plan.nodes.find((n) => n.id === 'signup')?.id ?? plan.nodes[0]?.id);
  const [tab, setTab] = useState(0),
    [panel, setPanel] = useState(''),
    [pop, setPop] = useState(),
    [toast, inform] = useState(''),
    [persist, setPersist] = useState(true);
  const [past, setPast] = useState([]),
    [future, setFuture] = useState([]),
    [fitKey, fit] = useState(0);
  const [proposal, setProposal] = useState(),
    [choice, setChoice] = useState(0),
    [edgeID, setEdge] = useState('');
  const [local, setLocal] = useState(false),
    [available, setAvailable] = useState([]),
    [model, setModel] = useState(''),
    [busy, setBusy] = useState(false),
    controller = useRef();
  const actor = profiles[ai],
    nodes = plan.nodes,
    selected = nodes.find((n) => n.id === sel);
  const scope = nodes
    .filter((n) => actor.ids.includes(n.id))
    .map((n) => ({ ...n, code: actor.include ? n.code : undefined }));
  const edges = plan.edges.filter((l) => actor.ids.includes(l.from) && actor.ids.includes(l.to));
  const edge =
    edges.find((e) => e.from + '>' + e.to === edgeID) ?? edges.find((e) => e.to === 'mail') ?? edges[0];
  const get = (k) => nodes.find((n) => n.id === k);
  const labels = (e) => title(get(e.from)) + ' → ' + title(get(e.to));
  const graph = proposal?.graph ?? plan;
  function site({ from, to, state }) {
    if (!base.files || !['matched', 'extra'].includes(state)) return null;
    const byName = (n) => base.nodes.find((o) => o.name === n.name && o.file === n.file);
    const line = base.callSites[byName(from)?.id + '>' + byName(to)?.id];
    return line ? { type: 'site', file: from.file, line, code: base.files[from.file] } : null;
  }
  const locked = !!proposal || busy;
  function close() {
    setPop(null);
  }
  function update(delta) {
    setProfiles((prev) => prev.map((a, i) => (i === ai ? { ...a, ...delta } : a)));
  }
  function resetView() {
    fit((v) => v + 1);
    setPanel('');
    setTab(0);
  }
  function switchAgent(i) {
    setAi(i);
    setEdge('');
    setPanel('right');
  }
  function save(next, center = false) {
    setPast([...past.slice(-39), plan]);
    setFuture([]);
    setPlan(next);
    if (center) resetView();
  }
  function undo() {
    if (past.length && !locked) {
      setFuture([...future, plan]);
      setPlan(past.at(-1));
      setPast(past.slice(0, -1));
      resetView();
    }
  }
  function redo() {
    if (future.length && !locked) {
      setPast([...past, plan]);
      setPlan(future.at(-1));
      setFuture(future.slice(0, -1));
      resetView();
    }
  }
  function preview(data) {
    setProposal({
      author: actor.name,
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
      if (added) setSel(added.id);
    }
    setProposal(null);
    resetView();
  }
  function importGraph(g) {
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
    setEdge('');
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
    const req = buildRequest({ role: actor.role, prompt: actor.prompt, model, nodes: scope, edges });
    setPop({ type: 'request', req });
  }
  function send(req) {
    close();
    run(async (signal) => {
      const data = await ask(req, signal);
      update({
        usage: [
          { model: req.model, input: data.input, output: data.output, at: new Date().toLocaleString('ru') },
          ...actor.usage,
        ],
      });
      preview({ graph: additions(plan, data), message: data.message });
    });
  }
  function safe(fn) {
    try {
      fn();
    } catch (err) {
      inform(err.message);
    }
  }
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify({ plan, base, profiles }));
      setPersist(true);
    } catch {
      setPersist(false);
    }
  }, [plan, base, profiles]);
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
  const total = (field) =>
    !usage.length || usage.some((u) => u[field] == null)
      ? '—'
      : usage.reduce((a, u) => a + u[field], 0).toLocaleString('ru');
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
  const togglePanel = (v) => setPanel(panel === v ? '' : v);
  return (
    <div className={'app ' + (panel ? 'open-' + panel : '')}>
      <header>
        <div className="brand">
          <a className="mark" aria-label="Вернуться в TRACE" href="./">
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
                disabled={!!proposal}
                className={tab === i ? 'on' : ''}
                onClick={() => {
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
          <span className="status">
            <i />
            {persist ? 'Локально' : 'Без сохранения'}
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
            key={i}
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
        {tab === 0 && (
          <Canvas
            {...{ graph, sel, setSel, proposal, answer, fitKey, inform }}
            modal={busy ? () => {} : setPop}
            save={busy ? () => {} : save}
            undo={undo}
            redo={redo}
            canUndo={past.length > 0 && !locked}
            canRedo={future.length > 0 && !locked}
          />
        )}
        {tab === 1 && (
          <article>
            <h1>Код узла</h1>
            <p>Фрагменты хранятся на холсте. Импорт отчёта добавляет пути и номера строк без исходников.</p>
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
                    disabled={locked}
                    onClick={() => setPop({ type: 'edit', n: selected })}
                  >
                    Изменить
                  </button>
                </div>
                <pre>{selected.code || 'Фрагмент не добавлен'}</pre>
                <h3>Прямые связи</h3>
                {plan.edges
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
            <p>
              Сравнение по имени и файлу с{' '}
              {base.sample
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
                    if (loc) setPop(loc);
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
        <button className="view" onClick={() => setPop({ type: 'context' })}>
          <Eye />
          Посмотреть контекст
          <ChevronRight />
        </button>
        <button className="usage" onClick={() => setPop({ type: 'usage' })}>
          <ChartNoAxesColumn />
          Токены <small>{usage.length ? total('input') + ' / ' + total('output') : 'Нет данных'}</small>
          <ChevronRight />
        </button>
        <div className="assistant">
          <div className="line">
            <h3>
              <Sparkles />
              Помощник
            </h3>
            <select
              aria-label="Режим помощника"
              value={+local}
              disabled={locked}
              onChange={(e) => setLocal(!!+e.target.value)}
            >
              <option value="0">Шаблон</option>
              {!showcase && <option value="1">Ollama</option>}
            </select>
          </div>
          {!local ? (
            <>
              <div className="combo">
                <select
                  aria-label="Действие"
                  value={choice}
                  disabled={locked}
                  onChange={(e) => setChoice(+e.target.value)}
                >
                  {['Добавить очередь', 'Добавить кэш', 'Добавить проверку'].map((s, i) => (
                    <option key={i} value={i}>
                      {s}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Связь"
                  disabled={locked || !edges.length}
                  value={edge ? edge.from + '>' + edge.to : ''}
                  onChange={(e) => setEdge(e.target.value)}
                >
                  {edges.length ? (
                    edges.map((l) => (
                      <option key={l.from + '>' + l.to} value={l.from + '>' + l.to}>
                        {labels(l)}
                      </option>
                    ))
                  ) : (
                    <option value="">Включите связанные узлы</option>
                  )}
                </select>
              </div>
              <button
                className="accent"
                disabled={locked || !edge}
                onClick={() => safe(() => preview({ ...insert(plan, edge, choice), author: 'Шаблон' }))}
              >
                Предложить схему
                <ArrowUpRight />
              </button>
            </>
          ) : (
            <>
              <button
                className="link"
                disabled={locked}
                onClick={() =>
                  run(async (signal) => {
                    const list = await models(signal);
                    setAvailable(list);
                    setModel(list[0] ?? '');
                    if (!list.length) inform('Установленных локальных моделей нет');
                  })
                }
              >
                Загрузить модели с 127.0.0.1
              </button>
              {!!available.length && (
                <select
                  aria-label="Модель"
                  disabled={locked}
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                >
                  {available.map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              )}
              <textarea
                placeholder="Что изменить в архитектуре?"
                disabled={locked}
                rows="2"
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
              {busy ? (
                <button className="soft" onClick={() => controller.current?.abort()}>
                  Остановить запрос
                </button>
              ) : (
                <button
                  className="accent"
                  disabled={locked || !actor.prompt?.trim() || !model}
                  onClick={() => safe(request)}
                >
                  Проверить запрос
                  <ArrowRight />
                </button>
              )}
            </>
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
              site: 'Место вызова',
              edit: pop.n ? 'Свойства узла' : 'Новый узел',
              edge: 'Связь',
              project: 'Проект',
              help: 'Trace Studio',
              context: 'Контекст · ' + actor.name,
              request: 'Запрос к Ollama',
              usage: 'Расход токенов',
              profile: pop.edit ? 'Настройки агента' : 'Новый агент',
              import: 'Импорт JSON',
              loaded: 'Отчёт получен',
              export: 'Экспорт',
            }[pop.type]
          }
        >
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
                Учебный снимок. Статический анализ показывает прямой вызов в коде. Выполнение не
                проверялось.
              </p>
            </>
          )}
          {pop.type === 'edit' && <Edit n={pop.n} submit={editNode} remove={removeNode} />}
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
                  <input name="source" maxLength="36" required defaultValue={plan.source} />
                </label>
                <label>
                  Холст
                  <input name="title" maxLength="64" required defaultValue={plan.title} />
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
                  if (confirm('Удалить все сохранённые данные прототипа в этом браузере?')) {
                    localStorage.removeItem(key);
                    location.reload();
                  }
                }}
              >
                Очистить локальные данные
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
                  setProfiles([...profiles, { ...data, ids: [], usage: [] }]);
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
                Профили используют разные наборы узлов. В запрос не попадает история. Все профили работают в
                одной вкладке без системной изоляции.
              </p>
              <div className="line">
                <button className="primary">Сохранить</button>
                {pop.edit && profiles.length > 1 && (
                  <button
                    type="button"
                    className="danger"
                    onClick={() => {
                      if (confirm('Удалить профиль и его статистику?')) {
                        setProfiles(profiles.filter((_, i) => i !== ai));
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
              <p>
                Только успешные, разобранные ответы локальной Ollama. Для шаблонов расход не рассчитывается.
                Прочерк означает отсутствие данных.
              </p>
              <div className="two">
                <b>Вход · {total('input')}</b>
                <b>Выход · {total('output')}</b>
              </div>
              {usage.map((u, i) => (
                <div className="row" key={i}>
                  <span>
                    {u.model}
                    <small>{u.at}</small>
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
                    <b>
                      {['input', 'output']
                        .map((k) =>
                          a.usage.length && !a.usage.some((u) => u[k] == null)
                            ? a.usage.reduce((t, u) => t + u[k], 0)
                            : '—',
                        )
                        .join(' / ')}
                    </b>
                  </div>
                ))}
              </div>
            </>
          )}
          {pop.type === 'help' && (
            <>
              <p>
                Отдельный прототип к TRACE v0.2.0. Схема и вставленный код сохраняются в этом браузере без
                шифрования. Не вставляйте секреты.
              </p>
              <p>
                1. Перемещайте узлы мышью. Двойной щелчок открывает свойства. Инструмент «Соединить узлы»
                связывает две карточки по порядку. Щёлкните по линии для удаления.
              </p>
              <p>
                2. Выберите агента и включите его контекст. Нажмите «Предложить схему» для предпросмотра
                шаблона. Для работы с моделью выберите Ollama вместо шаблона.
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
                Выбранные данные. Фрагменты кода могут содержать упоминания других узлов. Шаблон работает
                без отправки.
              </p>
              <pre>{JSON.stringify({ role: actor.role, nodes: scope, edges }, null, 2)}</pre>
              <button
                className="primary"
                onClick={() => download('context', { role: actor.role, nodes: scope, edges })}
              >
                Скачать JSON
              </button>
            </>
          )}
          {pop.type === 'request' && (
            <>
              <p>
                Будет отправлено на 127.0.0.1:11434. Проверьте код и упоминания других узлов. Доверяйте
                только своей установке и модели.
              </p>
              <pre>{JSON.stringify(pop.req, null, 2)}</pre>
              <button className="accent" onClick={() => send(pop.req)}>
                Отправить в Ollama
              </button>
            </>
          )}
          {pop.type === 'import' && (
            <>
              <p>Выберите сохранённую схему или отчёт TRACE. Файл откроется в браузере.</p>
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
                    download('expectedEdges', toExpected(nodes, plan.edges));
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
                Прототип не меняет репозиторий.
              </p>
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
createRoot(document.getElementById('root')).render(<App />);
