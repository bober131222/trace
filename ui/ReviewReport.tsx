import { useState, useEffect, useRef, useMemo, useId, type ReactNode } from 'react';
import { ArrowUpRight, ChevronRight } from 'lucide-react';
import type { makeReport, fileDiff } from '../src/report.js';
import { changes, highlight } from './Source.js';
import { request } from './client.js';
import { ImpactMap } from './ImpactMap.js';

export type Report = Awaited<ReturnType<typeof makeReport>>;
type Diff = Awaited<ReturnType<typeof fileDiff>>;
type Location = { file: string; line: number; name?: string; before?: boolean };
type Props = {
  report: Report;
  query: string;
  files?: Record<string, Diff>;
  exercise?: ReactNode;
  probe?: (open: (file: string, line: number, name: string) => void) => ReactNode;
  locked: boolean;
  updating: boolean;
  feedback?: string;
  act: (name: string, body: object) => Promise<boolean>;
};
const tail = (path: string) => path.split('/').at(-1);
function Code({
  pos,
  query,
  files,
  noBaseline,
}: {
  pos: Location;
  query: string;
  files?: Record<string, Diff>;
  noBaseline: boolean;
}) {
  const [reply, set] = useState<Diff>();
  const [error, warn] = useState('');
  const code = useRef<HTMLDivElement>(null);
  const [offset, slide] = useState<number>();
  useEffect(() => {
    if (files) {
      if (Object.hasOwn(files, pos.file)) set(files[pos.file]);
      else warn('Файла нет в учебном снимке.');
      return;
    }
    let stale = false;
    request<Diff>('diff?' + query + '&file=' + encodeURIComponent(pos.file))
      .then((d) => {
        if (!stale) set(d);
      })
      .catch((e) => {
        if (!stale) warn(e.message);
      });
    return () => {
      stale = true;
    };
  }, [pos.file, query, files]);
  const diff = useMemo(() => reply && changes(reply.before ?? '', reply.after ?? ''), [reply]);
  const index =
    diff?.rows.findIndex((r) =>
      pos.line ? (pos.before ? r.old : r.current) === pos.line : !r.current || !r.old,
    ) ?? 0;
  const start = offset ?? Math.max(0, index - 65);
  useEffect(() => {
    const el = code.current;
    if (!el) return;
    el.scrollTop = Math.max(0, (index - start - 3) * 24);
  }, [diff, start, index]);
  return (
    <section className="rv-source">
      <div className="rv-source-head">
        <code>
          {pos.file}
          {pos.line ? ':' + pos.line : ''}
          {pos.name ? ' · ' + pos.name : ''}
        </code>
        {diff && !noBaseline && (
          <span>
            <b className="src-plus">+{diff.added}</b>　<b className="src-minus">−{diff.removed}</b>
          </span>
        )}
      </div>
      {error ? (
        <p role="alert">{error}</p>
      ) : diff ? (
        <>
          {diff.fallback && <p>Большой файл. Обе версии показаны последовательно.</p>}
          <div className="rv-code" tabIndex={0} role="region" aria-label="Изменения кода" ref={code}>
            {start > 0 && <button onClick={() => slide(Math.max(0, start - 120))}>Выше</button>}
            {diff.rows.slice(start, start + 160).map((r, i) => (
              <div
                key={i + start}
                data-current={i + start === index}
                className={r.old === undefined ? 'rv-plus' : r.current === undefined ? 'rv-minus' : ''}
              >
                <i>{r.old}</i>
                <i>{r.current}</i>
                <i>{!r.old ? '+' : !r.current ? '−' : ''}</i>
                <code>{highlight(r.text)}</code>
              </div>
            ))}
            {!diff.rows.length && <p>Файл пуст</p>}
            {start + 160 < diff.rows.length && <button onClick={() => slide(start + 120)}>Ниже</button>}
          </div>
        </>
      ) : (
        <p>Читаем снимок…</p>
      )}
    </section>
  );
}
function SnapshotNotice({ excludedEnv }: { excludedEnv?: 'accepted' | 'current' | 'both' }) {
  const where = excludedEnv === 'both' ? 'В обеих версиях' :
    excludedEnv === 'accepted' ? 'В принятой версии' : 'В текущей версии';
  return (
    <p className="rv-amber">
      <strong>Прежний тест не запускался.</strong>{' '}
      {excludedEnv ? (
        <>
          {where} есть файл <code>.env</code> или <code>.env.*</code>. TRACE исключает его содержимое
          из снимка даже для пустого файла. Воспроизвести окружение по такому снимку нельзя.
        </>
      ) : (
        <>Один из снимков неполный. Проверьте исключённые и игнорируемые файлы в обеих версиях.</>
      )}{' '}
      Результат Vitest относится только к текущей проверке.
    </p>
  );
}

function Outcome({ title, status, extra }: { title: string; status?: string; extra?: string }) {
  return (
    <div className={'rv-outcome rv-' + status}>
      <div>
        <span>{title}</span>
        <b>
          {status === 'passed'
            ? 'Прошла'
            : status === 'failed'
              ? 'Не прошла'
              : status === 'unchanged'
                ? 'Условия те же'
                : status === 'unavailable'
                  ? 'Сравнить не удалось'
                  : 'Нет данных'}
          {extra}
        </b>
      </div>
    </div>
  );
}

export function ReviewReport({
  report: r,
  query,
  locked,
  updating,
  feedback,
  act,
  files,
  exercise,
  probe,
}: Props) {
  const { run, criteria, replay, testRun, requirement, changedFiles } = r;
  const fileMeta = useId();
  const noBaseline = r.limitations.includes('no_baseline');
  const gitUnavailable = r.limitations.includes('git_unavailable');
  const [loc, go] = useState<Location>();
  const [text, note] = useState('');
  const [confirm, ask] = useState(false);
  const [sent, mark] = useState(false);
  const source = useRef<HTMLDivElement>(null);
  const reviewable = !locked && !run.stale && !run.accepted && !updating;
  const allowed =
    reviewable &&
    testRun.status === 'passed' &&
    !!testRun.tests.length &&
    !testRun.issues.length &&
    !!criteria &&
    !criteria.incomplete;
  const needs = criteria?.changed && !run.criteriaApproved;
  const conflict = replay?.status === 'failed' && testRun.status === 'passed';
  const identity = { taskId: r.taskId, runId: run.id, revision: run.revision };
  const issue = criteria?.changes.find((x) => x.file);
  const first =
    ((r.baseline.kind !== 'previous' && issue?.file) || undefined) ??
    changedFiles[0]?.file ??
    testRun.tests[0]?.file ??
    r.graph.nodes[0]?.file;
  const position =
    loc ??
    (first
      ? {
          file: first,
          line: first === issue?.file ? (issue?.afterLine ?? issue?.beforeLine ?? 0) : 0,
          before: first === issue?.file && !issue?.afterLine,
        }
      : undefined);
  function open(file: string, line: number, name?: string, before?: boolean) {
    go({ file, line, name, before });
    requestAnimationFrame(() => {
      const el = source.current;
      if (el && (el.getBoundingClientRect().top > window.innerHeight - 180 || el.getBoundingClientRect().top < 0))
        el.scrollIntoView({ block: 'center' });
    });
  }
  const tests = testRun.tests;
  const risk =
    run.stale ||
    updating ||
    criteria?.incomplete ||
    criteria?.changed ||
    testRun.status !== 'passed' ||
    (r.comparison && r.comparison.status !== 'matched');
  const info = updating
    ? 'Файлы меняются. Ждём новый отчёт.'
    : run.stale
      ? 'Отчёт устарел'
      : criteria?.incomplete
        ? 'Сравнение неполное'
        : conflict
          ? 'Прежнее условие нарушено'
          : criteria?.changed
            ? 'Проверьте новые условия'
            : run.accepted
              ? 'Результат принят'
              : testRun.status === 'failed'
                ? 'Проверка не прошла'
                : testRun.status !== 'passed'
                  ? 'Не удалось проверить'
                  : r.comparison?.status === 'mismatch'
                    ? 'Расхождение с планом'
                    : 'Тесты прошли';
  return (
    <>
      <section className={'rv-panel rv-verdict ' + (risk ? 'rv-risk' : '')} aria-live="polite">
        <div className="rv-summary">
          <div>
            <h2>{info}</h2>
            <p>
              {r.baseline.kind === 'head'
                ? 'Git HEAD ' +
                  ('head' in r.baseline ? r.baseline.head?.slice(0, 8) : '') +
                  ' · без приёмки'
                : noBaseline
                  ? gitUnavailable
                    ? 'Git HEAD недоступен · первый снимок'
                    : 'Первый снимок · без базы сравнения'
                  : r.baseline.kind === 'initial'
                    ? 'Сравнение с первым снимком'
                    : r.baseline.kind === 'previous'
                      ? 'Карта относительно прошлой попытки'
                      : 'Сравнение с принятой версией'}
              {run.scope ? ' · ' + run.scope : ''}
            </p>
          </div>
        </div>
        <Outcome
          title="Текущая проверка"
          status={testRun.status}
          extra={
            tests.length
              ? ' · ' + tests.filter((t) => t.status === 'passed').length + '/' + tests.length
              : ''
          }
        />
        {r.mode === 'native' && <Outcome title="Прежняя проверка" status={replay?.status} />}
      </section>
      {probe?.(open)}
      <div className="rv-grid">
        <div className="rv-left">
          <section className="rv-panel">
            <ImpactMap report={r} open={open} selected={position?.file} />
          </section>
          <div ref={source}>
            {position && (
              <Code
                key={JSON.stringify(position)}
                pos={position}
                query={query}
                files={files}
                noBaseline={noBaseline}
              />
            )}
          </div>
          <section className="rv-panel rv-box">
            <h2>
              Изменённые файлы{' '}
              <small>
                {noBaseline || r.limitations.includes('missing_snapshot') ? '—' : changedFiles.length}
              </small>
            </h2>
            {changedFiles.map((f, index) => (
              <button
                className="rv-file"
                key={f.file}
                aria-describedby={fileMeta + index}
                onClick={() => open(f.file, 0)}
              >
                <code><span className="rv-open">Открыть </span>{f.file}</code>
                <span id={fileMeta + index} aria-hidden="true">
                  {f.kind === 'test' && 'Тест · '}
                  {f.state === 'removed' ? 'Удалён' : f.state === 'added' ? 'Добавлен' : 'Изменён'}
                </span>
                <ChevronRight aria-hidden="true" />
              </button>
            ))}
            {!changedFiles.length && (
              <p>
                {r.limitations.includes('missing_snapshot')
                  ? 'Недостаточно данных снимка.'
                  : noBaseline
                    ? 'Сравнение будет доступно после следующей проверки. Изменения до первого снимка неизвестны.'
                    : 'Изменений в доступных файлах нет.'}
              </p>
            )}
          </section>
        </div>
        <aside className="rv-side">
          <section className="rv-panel rv-box">
            <h2>Условия проверки</h2>
            {criteria?.changed ? (
              <>
                <strong className="rv-amber">Условия изменены</strong>
                {criteria.changes.map((c, i) => (
                  <div className="rv-criterion" key={i}>
                    {c.file ? (
                      <button
                        title={c.file}
                        onClick={() =>
                          open(c.file!, c.afterLine ?? c.beforeLine ?? 0, undefined, !c.afterLine)
                        }
                      >
                        <code>
                          {tail(c.file)}
                          {c.afterLine || c.beforeLine ? ':' + (c.afterLine ?? c.beforeLine) : ''}
                        </code>
                        <ArrowUpRight />
                      </button>
                    ) : null}
                    <p>{c.reason}</p>
                    <span>Было</span>
                    <code>{c.before ?? 'Нет условия'}</code>
                    <span>Стало</span>
                    <code>{c.after ?? 'Условие удалено'}</code>
                  </div>
                ))}
                {run.criteriaApproved && <p>Изменение согласовано для этой попытки.</p>}
              </>
            ) : (
              <p>{r.explanation.message}</p>
            )}
            {criteria?.incomplete && <p role="alert">Часть данных недоступна. Приёмка закрыта.</p>}
            {replay?.status === 'unchanged' && <p>Повторный запуск прежнего теста не требовался.</p>}
            {replay?.status === 'unavailable' && replay.reason === 'incomplete_snapshot' && (
              <SnapshotNotice excludedEnv={replay.excludedEnv} />
            )}
            {replay?.status === 'unavailable' && replay.reason !== 'incomplete_snapshot' && (
              <p>
                {replay.reason === 'no_accepted_baseline'
                  ? 'Ещё нет принятой версии для повтора.'
                  : replay.reason === 'expected_dependency_conflict'
                    ? 'Безопасно отделить данные ожидания от реализации не удалось. Вынесите ожидаемые значения в отдельный файл с константами.'
                    : replay.reason === 'incomplete_criteria'
                      ? 'Для повтора нужны все источники ожидаемых значений.'
                      : replay.reason === 'in_source_test'
                        ? 'Тест находится в изменённом файле реализации. Для независимого повтора вынесите тест в отдельный файл.'
                        : 'Повтор недоступен. ' + replay.reason}
              </p>
            )}
            {run.criteriaBase === 'head' && (
              <p>
                Условия сравниваются с исходниками Git HEAD на момент первого запуска. Код из Git не
                запускался.
              </p>
            )}
            {r.baseline.kind === 'previous' && run.criteriaBase !== 'head' && (
              <p>
                Проверки сравниваются{' '}
                {run.criteriaBase === 'accepted' ? 'с принятой версией' : 'с первым снимком'}, даже если
                карта показывает последнюю правку.
              </p>
            )}
            {!!tests.length && (
              <details>
                <summary>Результаты Vitest · {tests.length}</summary>
                {tests.map((t, i) => (
                  <button className="rv-test" data-status={t.status} key={i} onClick={() => open(t.file, 0)}>
                    {t.name} · {t.status}
                  </button>
                ))}
                {!!replay?.tests.length && (
                  <>
                    <b>Повтор прежних тестов</b>
                    {replay.tests.map((t, i) => (
                      <p key={i}>
                        {t.name} · {t.status}
                      </p>
                    ))}
                  </>
                )}
              </details>
            )}
            {testRun.issues.map((s, i) => (
              <p key={i}>{s}</p>
            ))}
          </section>
          {exercise}
          {!exercise && r.mode === 'native' && (
            <section className="rv-panel rv-box">
              <h2>Решение</h2>
              {run.accepted ? (
                <strong>{run.stale ? 'Принято в истории' : 'Результат принят'}</strong>
              ) : (
                <>
                  {feedback && <p>Передано в локальный канал · {feedback}</p>}
                  <textarea
                    aria-label="Замечание для Codex"
                    value={text}
                    onChange={(e) => {
                      note(e.target.value);
                      mark(false);
                    }}
                    placeholder="Что нужно исправить в коде?"
                    rows={2}
                  />
                  <button
                    disabled={!text.trim() || locked || run.stale}
                    onClick={async () => {
                      if (
                        await act('feedback', { ...identity, projectId: r.projectId, text: text.trim() })
                      ) {
                        note('');
                        mark(true);
                      }
                    }}
                  >
                    Передать замечание
                  </button>
                  {sent && <p role="status">Замечание сохранено. Попросите Codex прочитать его в TRACE.</p>}
                  {needs && (
                    <>
                      <p>
                        Чтобы принять результат, верните исходный тест или отдельно согласуйте новые
                        условия.
                      </p>
                      {!confirm ? (
                        <button disabled={!allowed} onClick={() => ask(true)}>
                          Согласовать критерии
                        </button>
                      ) : (
                        <div role="group" aria-label="Изменение условий">
                          <p>Считать показанные изменения допустимыми в этой попытке?</p>
                          <button
                            disabled={!allowed}
                            onClick={() =>
                              act('approve-criteria', { ...identity, afterId: criteria?.afterId })
                            }
                          >
                            Подтвердить изменение
                          </button>
                          <button onClick={() => ask(false)}>Отмена</button>
                        </div>
                      )}
                    </>
                  )}
                  <button
                    className="primary"
                    disabled={!allowed || needs}
                    onClick={() => act('accept-check', identity)}
                  >
                    Принять результат
                  </button>
                </>
              )}
            </section>
          )}
          {requirement && (
            <section className="rv-panel rv-box">
              <h2>План и факт</h2>
              <p>{requirement.task}</p>
              {requirement.connections.map((item, i) => (
                <p key={i}>
                  План · {item.expected.from.symbol ?? item.expected.from.file} →{' '}
                  {item.expected.to.symbol ?? item.expected.to.file}. {item.explanation}
                </p>
              ))}
              {requirement.scenarios.map((s) => {
                const obs = r.observations.find((o) => o.scenario === s.id);
                return (
                  <div key={s.id}>
                    <b>{s.id}</b>
                    <p>
                      План · {requirement.point} × {s.expected.calls.length}, результат{' '}
                      {JSON.stringify(s.expected.result)}
                    </p>
                    <p>
                      Наблюдение ·{' '}
                      {obs?.call.status === 'observed'
                        ? obs.call.count + ' выз., результат ' + JSON.stringify(obs.returned.value)
                        : 'нет записи'}
                    </p>
                  </div>
                );
              })}
            </section>
          )}
          <div className="rv-note">
            <b>Границы проверки</b>
            <p>
              {r.observations.length
                ? 'Наблюдение относится только к входам теста.'
                : 'Вызовы при выполнении не записывались.'}{' '}
              Стрелки показывают связи в коде. Влияние на соседей — гипотеза.
            </p>
            {(r.graph.incomplete || r.graph.truncated) && (
              <p>Карта неполная. Часть узлов или связей не показана.</p>
            )}
          </div>
        </aside>
      </div>
    </>
  );
}
