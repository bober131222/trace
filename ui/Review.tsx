import { useState, useEffect, useRef, type ReactNode } from 'react';
import { Square, ChevronDown } from 'lucide-react';
import { TraceBrand } from './TraceBrand.js';
import type { Workspace } from '../src/api.js';
import { request } from './client.js';
import { ReviewReport, type Report } from './ReviewReport.js';
import './review.css';

const params = new URLSearchParams(location.search);
const adapter = params.get('adapter');
const mode = adapter ? 'adapter' : 'native';
const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Сервер недоступен');
const labels: Record<string, string> = {
  idle: 'Наблюдение включено',
  waiting: 'Файлы меняются',
  running: 'Идёт проверка',
  starting: 'Подключение',
};
export function Review({ fallback, explicit }: { fallback: ReactNode; explicit: boolean }) {
  const [ws, show] = useState<Workspace>();
  const [offline, fail] = useState(false);
  const [pick, choose] = useState(params.get('task') || '');
  const [pinned, pin] = useState(adapter ? params.get('run') || '' : '');
  const [base, compare] = useState(params.get('base') === 'previous' ? 'previous' : 'accepted');
  const [error, warn] = useState('');
  const [result, display] = useState<{ key: string; query: string; report: Report }>();
  const [busy, wait] = useState(false);
  const [tick, refresh] = useState(0);
  const [force, reload] = useState(0);
  const [pending, confirm] = useState(false);
  const prevProject = useRef<string>(undefined);
  const trust = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    let closed = false;
    let timer: number;
    let retry = 1100;
    async function load() {
      if (!document.hidden || !prevProject.current)
        try {
          const data = await request<Workspace>('workspace');
          if (closed) return;
          // The standalone connector can also serve /index.html directly.
          if (data?.projectId === 'connector' && !Array.isArray(data.tasks)) {
            location.replace('/?view=connect');
            return;
          }
          if (!data?.projectId || !Array.isArray(data.tasks)) throw Error('Проект недоступен');
          if (prevProject.current && prevProject.current !== data.projectId) {
            location.reload();
            return;
          }
          prevProject.current = data.projectId;
          show(data);
          fail(false);
          retry = 1100;
        } catch {
          if (!closed) fail(true);
          retry = 5000;
        }
      if (!closed) timer = window.setTimeout(load, retry);
    }
    void load();
    const focus = () => {
      refresh((n) => n + 1);
      reload((n) => n + 1);
    };
    window.addEventListener('focus', focus);
    return () => {
      closed = true;
      window.clearTimeout(timer);
      window.removeEventListener('focus', focus);
    };
  }, [tick]);
  const task = adapter ? undefined : (ws?.tasks.find((t) => t.taskId === pick) ?? ws?.tasks[0]);
  const taskId = adapter ?? task?.taskId ?? 'default';
  useEffect(() => {
    if (!pick && task?.taskId) choose(task.taskId);
  }, [task?.taskId, pick]);
  const runId = pinned || task?.runId;
  const row = task?.history.find((r) => r.id === runId);
  const changing = !!task?.active && task.state !== 'idle';
  const fetching = !!row?.running && (changing || ws?.busy);
  const query = new URLSearchParams({ taskId, runId: runId ?? '', base, mode }).toString();
  const key = JSON.stringify([
    query,
    ws?.projectId,
    task?.revision,
    row?.accepted,
    row?.criteriaApproved,
    row?.running,
    row?.status,
    task?.publication,
    offline,
    fetching,
    force,
    ws?.generation,
  ]);
  const report = query === result?.query ? result.report : undefined;
  const criteriaBase = report?.run.criteriaBase ?? report?.baseline.kind;
  useEffect(() => {
    if (!ws || !runId || fetching || offline) return;
    let finished = false;
    request<Report>('report?' + query)
      .then((r) => {
        if (r.run.id !== runId || r.taskId !== taskId || r.projectId !== ws.projectId)
          throw Error('Этот отчёт относится к другой задаче');
        if (!finished) display({ key, query, report: r });
      })
      .catch((e) => {
        if (!finished) warn(errorText(e));
      });
    return () => {
      finished = true;
    };
  }, [key]);
  async function act(name: string, body: object) {
    wait(true);
    warn('');
    try {
      if (name === 'check' && !ws?.trusted) await request('trust', {});
      await request(name, body);
      if (name === 'check') pin('');
      return true;
    } catch (e) {
      warn(errorText(e));
      return false;
    } finally {
      wait(false);
      refresh((n) => n + 1);
      if (name !== 'feedback') reload((n) => n + 1);
    }
  }
  useEffect(() => {
    if (pending) trust.current?.showModal();
  }, [pending]);
  if (!ws && offline)
    return (
      <main className="rv-reconnect rv-panel">
        <TraceBrand />
        <h1 role="alert">Локальный TRACE не отвечает</h1>
        <p>Если вы подключали агента, закройте это окно и вернитесь к настройкам подключения в Studio.</p>
        <p>
          Для локального ревью снова запустите TRACE из терминала и откройте указанный там адрес.
          Мы проверяем соединение каждые 5 секунд.
        </p>
        <button className="primary" onClick={() => refresh((n) => n + 1)}>
          Повторить подключение
        </button>
        <a href="https://bober131222.github.io/trace/?view=studio&github=1" rel="noreferrer">
          Посмотреть карту GitHub без установки
        </a>
      </main>
    );
  if (!ws) return <p className="rv-loading">Загружаем проект…</p>;
  if (!explicit && !ws.tasks.length) return fallback;
  const locked = !!(
    key !== result?.key ||
    busy ||
    offline ||
    ws.busy ||
    changing ||
    row?.running ||
    ws.conflicts ||
    adapter ||
    !runId ||
    runId !== task?.runId
  );
  const start = () => (ws.trusted ? void act('check', { taskId }) : confirm(true));
  return (
    <div className="rv">
      <header className="top">
        <div className="wrap">
          <div className="brand"><TraceBrand /></div>
          <div className="project">
            <strong>{ws.project}</strong>
          </div>
          <div className="live">
            <i className={offline || !task?.active ? 'off' : ''} />
            {offline
              ? 'Нет связи'
              : task?.active
                ? (labels[task.state] ?? task.state)
                : adapter
                  ? 'Запуск с адаптером'
                  : 'Ручной режим'}
          </div>
          {task?.active && (
            <button
              className="rv-stop"
              aria-label="Остановить наблюдение"
              title="Остановить наблюдение"
              disabled={busy || offline}
              onClick={() => act('stop', { taskId })}
            >
              <Square />
            </button>
          )}
          <a className="rv-switch" href={'?view=studio&task=' + encodeURIComponent(taskId)}>
            Studio
          </a>
          <a className="rv-switch" href={'?view=plans' + (adapter ? '#' + adapter : '')}>
            Планы и наблюдения
          </a>
        </div>
      </header>
      <main className="wrap">
        {offline && (
          <div role="alert" className="notice">
            Связь потеряна. Проверяем подключение…
          </div>
        )}
        {ws.conflicts > 0 && (
          <div className="notice" role="alert">
            Конфликт черновика. <a href={'?view=plans#' + (ws.conflictTask || '')}>Сравнить варианты</a>
          </div>
        )}
        {(error || task?.error || task?.publication === 'failed') && (
          <div className="notice" role="alert">
            {error || task?.error || 'Агент не получил отчёт. Локальная история сохранена.'}
            <button
              onClick={() => {
                warn('');
                reload((n) => n + 1);
              }}
            >
              Обновить
            </button>
          </div>
        )}
        {ws.generationAvailable === false && (
          <div className="notice">
            Не удалось подключить наблюдение за файлами.{' '}
            <button onClick={() => reload((n) => n + 1)}>Обновить отчёт</button>
          </div>
        )}
        <div className="rv-head">
          <div>
            <div className="rv-context">
              {adapter ? (
                'План и факт'
              ) : (
                <label className="rv-pick">
                  Задача · {taskId}
                  {ws.tasks.length > 1 && (
                    <>
                      <ChevronDown />
                      <select
                        aria-label="Задача"
                        value={taskId}
                        onChange={(e) => {
                          choose(e.target.value);
                          pin('');
                          compare('accepted');
                          warn('');
                        }}
                      >
                        {ws.tasks.map((t) => (
                          <option key={t.taskId} value={t.taskId}>
                            {t.taskId} · {t.title ?? t.taskId}
                          </option>
                        ))}
                      </select>
                    </>
                  )}
                </label>
              )}
              {report && (
                <span>
                  №{report.run.revision} · {new Date(report.run.created).toLocaleTimeString('ru')} ·{' '}
                  {report.run.duration} мс
                </span>
              )}
            </div>
            <h1>{runId ? task?.title || report?.title || 'Изменения в проекте' : 'Пока нет проверок'}</h1>
          </div>
          <div className="rv-tools">
            {task && task.history.length > 1 && (
              <select
                aria-label="Попытка"
                value={pinned}
                onChange={(e) => {
                  pin(e.target.value);
                  warn('');
                }}
              >
                <option value="">Последняя попытка</option>
                {task.history.map((r) => (
                  <option value={r.id} key={r.id}>
                    №{r.revision} ·{' '}
                    {r.accepted
                      ? 'принято'
                      : r.running
                        ? 'в работе'
                        : r.status === 'passed'
                          ? 'тесты прошли'
                          : r.status === 'failed'
                            ? 'ошибка'
                            : 'нет данных'}
                  </option>
                ))}
              </select>
            )}
            {runId && (
              <select aria-label="С чем сравнить" value={base} onChange={(e) => compare(e.target.value)}>
                <option value="accepted">
                  {criteriaBase === 'head'
                    ? 'С Git HEAD'
                    : criteriaBase === 'initial'
                      ? 'С первым снимком'
                      : criteriaBase
                        ? 'С последней приёмкой'
                        : 'Загружаем версию…'}
                </option>
                <option value="previous" disabled={!!task && task.history.at(-1)?.id === runId}>
                  С прошлой попыткой
                </option>
              </select>
            )}
            {!adapter && !task?.active && (
              <button className="primary" onClick={start} disabled={busy || offline || ws.busy}>
                {runId ? 'Проверить снова' : 'Запустить Vitest'}
              </button>
            )}
          </div>
        </div>
        {pinned && task && task.runId !== pinned && (
          <div className="notice">
            Открыта история. <button onClick={() => pin('')}>К последней попытке</button>
          </div>
        )}
        {!runId ? (
          <section className="rv-panel rv-empty">
            <h2>{task?.active ? 'Ждём изменения файлов' : 'Начните со штатных тестов'}</h2>
            <p>
              {task?.active
                ? 'Сохраните правку в проекте. Здесь появятся карта изменений и результаты Vitest.'
                : 'Запустите Vitest один раз или включите автопроверку в терминале из папки TRACE. Для запуска нужно доверять проекту.'}
            </p>
            {!task?.active && <code>npm run trace -- watch "/путь/к/проекту" --task {taskId} --trust</code>}
          </section>
        ) : report ? (
          <ReviewReport
            key={query}
            report={report}
            query={query}
            locked={locked}
            updating={changing}
            feedback={task?.runId === runId ? task?.feedback : undefined}
            act={act}
          />
        ) : (
          !error && <p role="status">{fetching ? 'Выполняем тесты…' : 'Готовим отчёт…'}</p>
        )}
      </main>
      {pending && (
        <dialog className="rv-dialog" ref={trust} onClose={() => confirm(false)}>
          <h2>Доверяете проекту «{ws.project}»?</h2>
          <p>
            Vitest, конфигурация проекта и прежние тесты выполняются с вашими правами. Доверие действует до
            остановки сервера.
          </p>
          <p>
            Даже пустой <code>.env</code> или <code>.env.*</code> в принятой либо текущей версии
            исключает повтор прежнего теста. TRACE не сохраняет содержимое таких файлов в снимке.
            Текущие тесты запустятся в рабочей папке.
          </p>
          <div className="actions">
            <button onClick={() => trust.current?.close()}>Отмена</button>
            <button
              className="primary"
              onClick={() => {
                trust.current?.close();
                void act('check', { taskId });
              }}
            >
              Доверяю и запускаю
            </button>
          </div>
        </dialog>
      )}
    </div>
  );
}
