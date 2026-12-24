import '@fontsource-variable/manrope';
import '@fontsource-variable/jetbrains-mono';
import './style.css';
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Activity,
  AppWindow,
  Braces,
  Check,
  ChevronDown,
  Clipboard,
  ClipboardCheck,
  FileCode2,
  FolderGit2,
  History as Clock,
  ListChecks,
  Pencil,
  Play,
  Plus,
  RotateCw,
  ShieldCheck,
  Square,
  X,
} from 'lucide-react';
import type { State, Sources } from '../src/api.js';
import type { Run } from '../src/history.js';
import type { Plan } from '../src/plan.js';
import { request } from './client.js';
import { History, Changes } from './History.js';
import { Flow, names } from './Flow.js';
import { Source } from './Source.js';
import { Editor } from './Editor.js';
import { Review } from './Review.js';

const online = import.meta.env.MODE === 'showcase';
const tabs = [
  ['План', ListChecks],
  ['Проверка', Activity],
  ['История', Clock],
] as const;
const variants = [
  ['boundary', 'Ошибка на границе'],
  ['double', 'Двойной вызов'],
  ['correct', 'Исправление'],
] as const;
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
function App() {
  const [state, set] = useState<State>();
  const [tab, go] = useState(0);
  const [view, setView] = useState<string>();
  const [error, fail] = useState('');
  const [offline, disconnect] = useState(false);
  const [busy, wait] = useState(false);
  const [edit, editor] = useState<{ id?: string; plan?: Plan; revision?: number }>();
  const [feedback, note] = useState('');
  const [copied, copy] = useState(false);
  const [trust, ask] = useState(false);
  const [files, code] = useState<Sources>();
  const [choice, choose] = useState<string>();
  const selected = useRef(location.hash.slice(1));
  const seq = useRef(0);
  const task = state?.task,
    version = task?.versions[0],
    latest = task?.runs[0];
  const run = task?.runs.find((r) => r.id === view) ?? latest;
  const draft = task?.draft;
  const changed = JSON.stringify(draft) !== JSON.stringify(version?.plan);
  const working = busy || state?.busy || offline;
  const current = run && version && latest === run && run.version === version.number && !state?.stale;
  const risk = !!(run && !current);
  const shown =
    tab === 1 && run
      ? task?.versions.find((v) => v.number === run.version)?.plan
      : tab === 1
        ? version?.plan
        : draft;
  const scope = { id: task?.id, version: version?.number };
  async function refresh(id = selected.current) {
    const ticket = ++seq.current;
    try {
      const next = await request<State>('state?id=' + encodeURIComponent(id));
      if (ticket !== seq.current) return;
      if (next.task) {
        selected.current = next.task.id;
        window.history.replaceState(null, '', '#' + next.task.id);
      }
      set(next);
      disconnect(false);
    } catch (e) {
      if (ticket !== seq.current) return;
      if (id && errorText(e).includes('Задача не найдена')) return void refresh('');
      disconnect(true);
    }
  }
  useEffect(() => {
    void refresh();
    const poll = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 3000);
    const focus = () => {
      void refresh();
    };
    window.addEventListener('focus', focus);
    return () => {
      clearInterval(poll);
      window.removeEventListener('focus', focus);
    };
  }, []);
  useEffect(() => {
    code(undefined);
    // A reserved attempt keeps the same ID when the snapshot becomes available.
    if (tab !== 1 || !run?.fingerprint || !task) return;
    let ignore = false;
    request<Sources>('files?id=' + task.id + '&runId=' + run.id)
      .then((result) => {
        if (!ignore) code(result);
      })
      .catch((e) => {
        if (!ignore) fail(errorText(e));
      });
    return () => {
      ignore = true;
    };
  }, [tab, run?.id, run?.fingerprint]);
  async function act(action: string, body: object = scope, done?: () => void | Promise<void>) {
    fail('');
    wait(true);
    try {
      await request(action, body);
      await refresh();
      await done?.();
    } catch (e) {
      fail(errorText(e));
      await refresh();
    } finally {
      wait(false);
    }
  }
  async function start() {
    if (!state?.trusted) {
      ask(true);
      return;
    }
    await act('run', scope, () => {
      setView(undefined);
      go(1);
    });
  }
  function open(r: Run) {
    setView(r.id);
    go(1);
  }
  const matches = run?.report.scenarios.filter((s) => s.status === 'matched').length;
  const accepted = !!(current && run.accepted);
  const needsPlan = !!(task && (!version || changed));
  return (
    <>
      <header className="top">
        <div className="wrap">
          <div className="brand">
            <svg viewBox="0 0 34 34" fill="none" aria-hidden="true">
              <rect width="34" height="34" rx="9" fill="#7465ff" />
              <path d="M7 23h7V11h13M20 19h7" stroke="white" strokeWidth="3.3" />
            </svg>
            TRACE
          </div>
          <div className="project" title={state?.root}>
            <FolderGit2 />
            {state?.project ?? 'Проект'}
          </div>
          <div className="live">
            <i className={offline ? 'off' : ''} />
            {offline ? 'Нет связи' : online ? 'В браузере' : 'Локально'}
          </div>
          {state && !online && (
            <label className="pick">
              <AppWindow />
              Задачи <ChevronDown />
              <select
                aria-label="Недавние задачи"
                value={task?.id || ''}
                onChange={(e) => {
                  setView(undefined);
                  go(0);
                  void refresh(e.target.value);
                }}
              >
                {state.tasks.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
              </select>
            </label>
          )}
          <a className="rv-switch" href="?view=studio">Studio</a>
          {online && <a className="rv-switch" href="./">Карта изменений</a>}
          {!online && <a className="rv-switch" href="?view=map">Карта изменений</a>}
          {online ? (
            <a
              className="download"
              href="https://github.com/bober131222/trace#установка"
              target="_blank"
              rel="noopener"
            >
              Установить TRACE ↗
            </a>
          ) : (
            <button
              className="add"
              title="Новая задача"
              aria-label="Новая задача"
              disabled={working}
              onClick={() => editor({})}
            >
              <Plus />
            </button>
          )}
        </div>
      </header>
      <main className="wrap">
        {offline && (
          <div className="notice" role="alert">
            Нет связи с TRACE. Проверьте локальный сервер.{' '}
            <button onClick={() => void refresh()}>Подключиться</button>
          </div>
        )}
        {(error || state?.warning) && (
          <div className="notice" role="alert">
            {error || state?.warning}{' '}
            {error && (
              <button aria-label="Закрыть" onClick={() => fail('')}>
                <X />
              </button>
            )}
          </div>
        )}
        {!state && !offline && <p>Загружаем проект…</p>}
        {state && !task && (
          <section className="empty">
            <Braces />
            <h1>Что нужно проверить?</h1>
            <p>Есть обычные тесты Vitest? <a href="?view=map">Откройте карту проекта без плана</a></p>
            <p>
              Подключите адаптер и попросите Codex прочитать <code>.trace/CODEX.md</code>. Черновик появится
              здесь автоматически.
            </p>
            <code>npm run trace -- init "{state.root}"</code>
            <p>Если тест уже подключён, задайте ожидания вручную.</p>
            <button className="primary" onClick={() => editor({})}>
              <Plus />
              Создать план
            </button>
          </section>
        )}
        {task && draft && state && (
          <>
            {online && (
              <p className="online">
                Браузерный режим · Три готовые реализации. История сбросится при обновлении страницы. Для Git
                и Vitest установите TRACE.
              </p>
            )}
            <div className="kicker">
              {state.demo ? 'Учебный проект' : 'Ревью задачи'} <span> / </span>{' '}
              {needsPlan ? 'Черновик' : 'План v' + version?.number}
            </div>
            <h1>{shown?.task ?? draft.task}</h1>
            <div className="meta">
              <span>
                <FileCode2 />
                {shown?.testFile ?? draft.testFile}
              </span>
              <span>
                <Braces />
                {shown?.point ?? draft.point}
              </span>
            </div>
            <nav>
              {tabs.map(([title, Icon], i) => (
                <button
                  key={title}
                  aria-current={tab === i ? 'page' : undefined}
                  onClick={() => {
                    go(i);
                    setView(undefined);
                  }}
                  disabled={i === 1 && !version}
                >
                  <Icon />
                  {title}
                  {i === 2 && <b>{task.runs.length}</b>}
                </button>
              ))}
            </nav>
            {task.proposals.map(p => <section key={p.id} className="rv-panel rv-conflict">
              <h2>Конфликт черновика</h2>
              <p>Ваш вариант и предложение агента сохранены отдельно. Утверждённая версия останется прежней.</p>
              <Changes before={draft} after={p.plan}/>
              <details><summary>Предложение агента</summary><pre>{JSON.stringify(p.plan,null,2)}</pre></details>
              <div className="actions">{(['keep','apply'] as const).map(decision =>
                <button key={decision} disabled={working} onClick={()=>act('resolve',{id:task.id,proposalId:p.id,baseRevision:task.revision,decision})}>
                  {decision==='keep'?'Оставить мой вариант':'Применить предложение'}</button>)}</div>
            </section>)}
            {tab === 0 && version && changed && <Changes before={version.plan} after={draft} />}
            {tab !== 2 && (
              <div className="toolbar">
                {tab === 0 ? (
                  <>
                    <div>
                      <h2>{needsPlan ? 'План проверки' : 'Утверждённый план · v' + version?.number}</h2>
                      <p>
                        {needsPlan
                          ? 'При утверждении TRACE сохранит ожидания и снимок файлов.'
                          : 'Утверждённые ожидания сохраняются вместе с результатами.'}
                      </p>
                    </div>
                    <div className="actions">
                      {!online && (
                        <button disabled={working} onClick={() => editor({ id: task.id, plan: draft, revision: task.revision })}>
                          <Pencil />
                          Изменить
                        </button>
                      )}
                      {needsPlan ? (
                        <button
                          className="primary"
                          disabled={working||!!task.proposals.length}
                          onClick={() =>
                            act('approve', { id: task.id, plan: draft, baseRevision: task.revision }, () => {
                              go(1);
                              setView(undefined);
                            })
                          }
                        >
                          <Check />
                          Утвердить план
                        </button>
                      ) : (
                        <button className="primary" onClick={() => go(1)}>
                          К проверке
                        </button>
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    <div aria-live="polite">
                      {run ? (
                        <>
                          <h2 className={'summary ' + run.report.status}>
                            {matches} из {run.report.scenarios.length} <span>{names[run.report.status]}</span>
                          </h2>
                          <p>
                            Запуск №{task.runs.length - task.runs.indexOf(run)} · План v{run.version} ·{' '}
                            {run.duration} мс {run.accepted ? ' · Принято в истории' : ''}
                          </p>
                        </>
                      ) : (
                        <>
                          <h2>План v{version?.number} утверждён</h2>
                          <p>
                            {state.demo
                              ? 'Выберите вариант реализации для проверки.'
                              : 'Внесите изменения в проект и запустите тест.'}
                          </p>
                        </>
                      )}
                    </div>
                    <div className="actions">
                      {accepted ? (
                        <span className="accepted">
                          <ClipboardCheck />
                          Принято
                        </span>
                      ) : (
                        current &&
                        run.report.status === 'matched' && (
                          <button
                            disabled={working||!!task.proposals.length}
                            onClick={() => act('accept', { ...scope, runId: run.id })}
                          >
                            <Check />
                            Принять результат
                          </button>
                        )
                      )}
                      {busy || state.busy ? (
                        <button onClick={() => request('cancel', {runId:latest?.id}).catch((e) => fail(errorText(e)))}>
                          <Square />
                          Отменить
                        </button>
                      ) : (
                        <button className="primary" disabled={offline} onClick={start}>
                          {run ? <RotateCw /> : <Play />}
                          {run ? 'Повторить проверку' : 'Запустить проверку'}
                        </button>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}
            {tab === 1 && (
              <>
                {state.demo && (
                  <section className="variants">
                    <label>
                      <FileCode2 />
                      payment.ts
                    </label>
                    {variants.map(([id, label]) => (
                      <button
                        key={id}
                        disabled={working}
                        aria-pressed={choice === id}
                        onClick={() => act('example', { variant: id }, () => choose(id))}
                      >
                        {label}
                      </button>
                    ))}
                  </section>
                )}
                {risk && (
                  <div className="notice">
                    {run !== latest
                      ? 'Открыт предыдущий запуск.'
                      : run?.version !== version?.number
                        ? 'План изменился.'
                        : 'Код изменился. Отчёт устарел.'}{' '}
                    Для приёмки нужна проверка версии v{version?.number} на текущем коде.
                  </div>
                )}
                {changed && (
                  <p className="notice">
                    Есть новый черновик. Проверка использует утверждённый план v{version?.number}.
                  </p>
                )}
                {run?.report.issues.length ? (
                  <pre className="notice">{run.report.issues.join('\n')}</pre>
                ) : null}
              </>
            )}
            {tab === 2 ? (
              <History task={task} stale={state.stale} onOpen={open} />
            ) : (
              shown && (
                <Flow
                  key={(tab === 1 ? run?.id : 'draft') + task.id}
                  plan={shown}
                  run={tab === 1 ? run : undefined}
                  onFeedback={(text) => {
                    note(text);
                    copy(false);
                  }}
                />
              )
            )}
            {tab === 1 && run && !online && <a className="rv-adapter" href={'?view=map&adapter='+task.id+'&run='+run.id}>Открыть карту этого запуска →</a>}
            {tab === 1 && files && run && shown && <Source key={run.id} files={files} plan={shown} />}
          </>
        )}
      </main>
      {edit && (
        <Editor
          initial={edit.plan}
          onClose={() => editor(undefined)}
          onSave={async (plan) => {
            const { id } = await request<{ id: string }>('save', {
              plan, id: edit.id, baseDraft: edit.plan, baseRevision: edit.revision,
            });
            await refresh(id);
            go(0);
            setView(undefined);
          }}
        />
      )}
      {trust && (
        <dialog
          className="popup"
          ref={(el) => {
            if (el && !el.open) el.showModal();
          }}
          onCancel={() => ask(false)}
        >
          <ShieldCheck />
          <h2>Доверяете проекту?</h2>
          <p>Vitest выполнит тест и конфигурацию проекта с правами вашего пользователя.</p>
          <code>{state?.root}</code>
          <div className="actions">
            <button onClick={() => ask(false)}>Назад</button>
            <button
              className="primary"
              onClick={async () => {
                ask(false);
                await act('trust', {}, () => act('run', scope, () => setView(undefined)));
              }}
            >
              Доверяю и запускаю
            </button>
          </div>
        </dialog>
      )}
      {feedback && (
        <dialog
          className="popup"
          ref={(el) => {
            if (el && !el.open) el.showModal();
          }}
          onCancel={() => note('')}
        >
          <h2>Замечание агенту</h2>
          <p>Проверьте текст перед отправкой в Codex.</p>
          <textarea
            aria-label="Текст замечания"
            value={feedback}
            onChange={(e) => {
              note(e.target.value);
              copy(false);
            }}
          />
          <div className="actions">
            <button onClick={() => note('')}>Закрыть</button>
            <button
              className="primary"
              onClick={() =>
                navigator.clipboard
                  .writeText(feedback)
                  .then(() => copy(true))
                  .catch(() => fail('Скопируйте выделенный текст вручную'))
              }
            >
              <Clipboard />
              {copied ? 'Скопировано' : 'Скопировать'}
            </button>
          </div>
        </dialog>
      )}
    </>
  );
}
const view = new URLSearchParams(location.search).get('view');
const root = createRoot(document.getElementById('root')!);
if (online && view !== 'plans') {
  void import('./Exercise.js').then(({Exercise})=>root.render(<Exercise/>)).catch(()=>root.render(<p role="alert">Не удалось открыть учебный проект. Обновите страницу или <a href="?view=plans">откройте план</a>.</p>));
}
else if (online || view === 'plans' || (!view && location.hash)) root.render(<App/>);
else root.render(<Review fallback={<App/>} explicit={view==='map'}/>);
