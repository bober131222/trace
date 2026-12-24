import { ChangeExcerpt } from './ChangeExcerpt.js';
import { ReviewTopics } from './ReviewTopics.js';
import { discussReview } from './review-discuss.js';
import { useState, useEffect, useRef, useMemo, useId, type ReactNode } from 'react';
import { ArrowUpRight, FileCode2, FlaskConical, CircleCheck, CircleX, CircleAlert, Files, ListChecks } from 'lucide-react';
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
  sample?: {before:number; after:number};
  examples?: ReactNode;
  probe?: (open: (file: string, line: number, name: string) => void) => ReactNode;
  locked: boolean;
  updating: boolean;
  feedback?: string;
  act: (name: string, body: object) => Promise<boolean>;
};
const tail = (path: string) => path.split('/').at(-1);
function Code({
  pos,
  onPick,
  query,
  files,
  noBaseline,
}: {
  pos: Location;
  onPick: (pos: Location) => void;
  query: string;
  files?: Record<string, Diff>;
  noBaseline: boolean;
}) {
  const [reply, set] = useState<Diff | undefined>(() => files && Object.hasOwn(files, pos.file) ? files[pos.file] : undefined);
  const [error, warn] = useState('');
  const code = useRef<HTMLDivElement>(null);
  const [offset, slide] = useState<{ page: number; pos: Location }>();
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
  const target = diff?.rows.findIndex(r =>
    pos.line ? (pos.before ? r.old : r.current) === pos.line : !r.current || !r.old) ?? -1;
  const index = Math.max(0, target);
  const start = offset?.pos === pos ? offset.page : Math.max(0, index - 65);
  useEffect(() => {
    const el = code.current;
    if (!el) return;
    const row = el.querySelector<HTMLElement>('[data-current=true]');
    if (!row) { el.scrollTop = 0; return; }
    const y = row.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
    if (y < el.scrollTop || y + row.offsetHeight > el.scrollTop + el.clientHeight)
      el.scrollTop = Math.max(0, y - 70);
  }, [diff, start, index]);
  function pick(at: number) {
    const row = diff?.rows[at];
    if (!row) return;
    onPick({ file: pos.file, line: row.current ?? row.old!, before: !row.current });
  }
  return (
    <section className="rv-source">
      <div className="rv-source-head">
        <FileCode2 aria-hidden="true" />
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
          <div className="rv-code" tabIndex={0} role="region" aria-label="Изменения кода" ref={code}
            onKeyDown={event => {
              if (event.target !== event.currentTarget || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
              event.preventDefault();
              const active = index >= start && index < start + 160;
              pick(active ? index + (event.key === 'ArrowUp' ? -1 : 1) : start);
            }}>
            {start > 0 && <button onClick={() => slide({ page: Math.max(0, start - 120), pos })}>Выше</button>}
            {diff.rows.slice(start, start + 160).map((r, i) => (
              <div
                key={i + start}
                data-current={i + start === target}
                onClick={() => {
                  if (window.getSelection()?.isCollapsed === false) return;
                  code.current?.focus({ preventScroll: true });
                  pick(i + start);
                }}
                className={r.old === undefined ? 'rv-plus' : r.current === undefined ? 'rv-minus' : ''}
              >
                <i>{r.old}</i>
                <i>{r.current}</i>
                <i>{!r.old ? '+' : !r.current ? '−' : ''}</i>
                <code>{highlight(r.text)}</code>
              </div>
            ))}
            {!diff.rows.length && <p>Файл пуст</p>}
            {start + 160 < diff.rows.length && <button onClick={() => slide({ page: start + 120, pos })}>Ниже</button>}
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
                ? 'Без повтора'
                : status === 'unavailable'
                  ? 'Сравнить не удалось'
                  : status === 'first' ? 'Нет предыдущей базы' : 'Нет данных'}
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
  sample,
  examples,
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
  const topics = r.topics ?? [];
  const large = (changedFiles.length >= 5 || sample != null) && topics.length > 0;
  const [overview, toggle] = useState(large);
  const tree = useRef<HTMLElement>(null);
  const overviewStart = useRef<HTMLDivElement>(null);
  const failed = topics.find(topic => topic.kind === 'failed');
  const first = changedFiles[0]?.file ?? testRun.tests[0]?.file ?? r.graph.nodes[0]?.file;
  // Only prefer an implementation if this specific test calls a changed function.
  // A static link is a navigation hint, never a claim about runtime execution.
  const link = issue?.file && issue.afterLine && r.baseline.kind !== 'previous' && r.graph.edges.find(edge =>
    edge.kind === 'call' && edge.file === issue.file && edge.after?.line === issue.afterLine &&
    edge.after?.to && r.graph.nodes.some(n => n.id === edge.to && n.state === 'changed'
      && changedFiles.some(f => f.file === n.file && f.kind === 'implementation')));
  const target = link && r.graph.nodes.find(n => n.id === link.to);
  const branch = target && r.graph.edges.find(e => e.from === target.id && e.kind === 'call'
    && e.state === 'added' && e.after);
  const primary = (target && target.file) || (r.baseline.kind !== 'previous' && issue?.file) || first;
  const position: Location | undefined = loc ?? failed?.focus ?? (large ? topics[0]?.focus : undefined) ?? (primary ? {
    file: primary,
    line: (branch && branch.line) || (target && target.start) ||
      (primary === issue?.file && r.baseline.kind !== 'previous' ? issue?.afterLine ?? issue?.beforeLine : 0) || 0,
    before: primary === issue?.file && !issue?.afterLine && r.baseline.kind !== 'previous',
    name: target ? target.name : undefined,
  } : undefined);
  useEffect(() => {
    const list = tree.current;
    const item = list?.querySelector<HTMLElement>('[aria-current=true]');
    if (!list || !item) return;
    const offset = item.getBoundingClientRect().top - list.getBoundingClientRect().top;
    if (offset < 0 || offset + item.offsetHeight > list.clientHeight)
      list.scrollTop += offset - list.clientHeight / 2;
  }, [position?.file, overview]);
  function open(file: string, line: number, name?: string, before?: boolean) {
    go({ file, line, name, before });
    requestAnimationFrame(() => {
      const el = source.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      el.scrollIntoView({ block: 'nearest' });
    });
  }
  function decision() {
    const panel = document.getElementById('rv-decision');
    if (!panel) return;
    (panel.querySelector('textarea') ?? panel).focus({preventScroll:true});
    panel.scrollIntoView({block:'center'});
  }
  function openTest(file: string, selected?: typeof testRun.tests[number]) {
    const firstFailed = tests.find(t => t.file === file && t.status === 'failed');
    if (selected && selected !== firstFailed && tests.filter(t=>t.file===file).length > 1) {
      // Only jump when the fixture contains a single literal matching the selected case.
      const lines = files?.[file]?.after?.split('\n') ?? [];
      const hits = lines.flatMap((line,i) =>
        /^\s*(?:test|it)\(\s*['"]([^'"]+)['"]/.exec(line)?.[1] === selected.name ? [i+1] : []);
      return open(file, hits.length === 1 ? hits[0] : 0);
    }
    if (failed?.focus?.file === file) return open(file, failed.focus.line);
    if (firstFailed && failed?.files[0] === file && failed.testLine) return open(file, failed.testLine);
    const testsInFile = testRun.tests.filter(t => t.file === file);
    const candidates = r.graph.nodes.filter(n => n.file === file && n.after && n.kind !== 'module'
      && n.name === '<anonymous>');
    open(file, testsInFile.length === 1 && candidates.length === 1 ? candidates[0].start : 0);
  }
  const tests = testRun.tests;
  const removed = criteria?.changes.some(c => c.assertionRemoved);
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
          ? 'Новый тест прошёл, прежний упал'
          : criteria?.changed
            ? removed ? 'Из теста удалили проверку' : 'Проверьте новые условия'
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
      {topics.length > 0 && (
        <div ref={overviewStart} className="rt-start">
          {overview ? <>
            <ReviewTopics sample={sample} topics={topics} count={changedFiles.length} stats={r.stats}
              status={<span role="status" data-risk={!!risk}>{tests.length > 0 && !run.stale && !updating
                ? 'Сейчас ' + tests.filter(t=>t.status==='passed').length + '/' + tests.length + ' · ' : ''}{info}</span>}
              decision={exercise || r.mode === 'native' ? decision : undefined}
              evidence={(topic,i) => {
                const links = r.testLinks?.[i];
                const example = links?.example;
                return <>
                  <ChangeExcerpt key={i} topic={topic} files={files} query={query}/>
                  {links && <div className="rt-links">
                    {links.total > 1
                      ? <>По коду с тестами связаны {links.linked} из {links.total} изменённых функций. </>
                      : !example && 'Связь функции с тестами не найдена. '}
                    {example && <button className="rt-link" onClick={()=>open(example.file,example.line)}>
                      {example.depth === 1 ? 'Вызов ' + example.name + '() в тесте' : 'От теста до ' + example.name + '() · вызовов ' + example.depth}
                    </button>}
                    <small>TRACE ищет связи в коде. Реальное покрытие тестами может отличаться.</small>
                  </div>}
                </>;
              }}
              storageKey={exercise ? 'trace:review:topics:v2:' + [r.taskId,run.revision,r.baseline.kind].join(':') : undefined}
              open={(file, focus) => !focus && failed?.files[0] === file
                ? openTest(file) : open(file, focus?.line ?? 0, focus?.name, focus?.before)}
              all={() => document.getElementById('rv-evidence')?.focus()}
              discuss={topic => {
                const f = topic.focus;
                return !updating && !run.stale && f?.name && !f.before &&
                  r.graph.nodes.some(n => n.after && n.file === f.file && n.name === f.name)
                  ? <button className="rt-ai" onClick={() => discussReview(r, topic)}>Обсудить в Studio</button> : null;
              }}
              footer="Начните с первой темы. Нажмите на имя файла, чтобы открыть код. Отметки помогают запомнить, где вы остановились."
            />
            <div className="rt-back">
              <strong>Код и результаты тестов</strong>
              <button onClick={()=>overviewStart.current?.querySelector('article h2')?.scrollIntoView({block:'center'})}>К темам ↑</button>
              <button onClick={()=>toggle(false)}>Скрыть разбор</button>
            </div>
          </> : <button className="rt-open" onClick={()=>toggle(true)}>Разобрать по темам · {topics.length} <ArrowUpRight size={14}/></button>}
        </div>
      )}
      <section id="rv-evidence" tabIndex={-1} className={'rv-panel rv-verdict ' + (risk ? 'rv-risk' : '')} aria-live="polite">
        <div className="rv-summary">
          {risk ? <CircleAlert aria-hidden="true" /> : <CircleCheck aria-hidden="true" />}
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
        {r.mode === 'native' && <Outcome title="Прежняя проверка в восстановленном снимке" status={replay?.reason === 'no_accepted_baseline' ? 'first' : replay?.status} />}
      </section>
      <div className="rv-grid">
        <div className="rv-tree">
          <section ref={tree} className="rv-panel rv-box">
            <h2>
              <Files aria-hidden="true" /> Изменённые файлы{' '}
              <small>
                {noBaseline || r.limitations.includes('missing_snapshot') ? '—' : changedFiles.length}
              </small>
            </h2>
            {changedFiles.map((f, index) => (
              <button
                className="rv-file"
                key={f.file}
                aria-current={position?.file === f.file ? 'true' : undefined}
                aria-describedby={fileMeta + index}
                onClick={() => open(f.file, 0)}
              >
                {f.kind === 'test' ? <FlaskConical aria-hidden="true" /> : <FileCode2 aria-hidden="true" />}
                <code><span className="rv-open">Открыть </span>{f.file}</code>
                <span id={fileMeta + index} aria-hidden="true">
                  {f.state === 'removed' ? 'Удалён' : f.state === 'added' ? 'Добавлен' : 'Изменён'}
                </span>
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
          <section className="rv-panel rv-box rv-results">
            <h2><ListChecks aria-hidden="true" /> Тесты <small>{tests.length}</small></h2>
            <div className="rv-test-list">
              {tests.map((t, i) => (
                <button className="rv-test" data-status={t.status} key={i} onClick={() => openTest(t.file, t)}>
                  {t.status === 'passed' ? <CircleCheck /> : t.status === 'failed' ? <CircleX /> : <CircleAlert />}
                  <span>{t.name}<small>{t.status === 'passed' ? 'Прошёл' : t.status === 'failed' ? 'Упал' : t.status}</small></span>
                </button>
              ))}
              {!tests.length && <p>Нет результатов</p>}
            </div>
            {probe?.(open)}
          </section>
          {examples}
        </div>
        <div className="rv-left">
          {position && (
            <div ref={source} className="rv-diff" role="group" tabIndex={-1}
              aria-label={position.file + (position.line ? ', строка ' + position.line : '')}>
              <Code
                key={position.file}
                pos={position}
                onPick={go}
                query={query}
                files={files}
                noBaseline={noBaseline}
              />
            </div>
          )}
          {overview && <div className="rt-shortcuts">
            <button className="rt-link" onClick={()=>overviewStart.current?.querySelector<HTMLElement>('article h2')?.focus()}>Вернуться к теме</button>
            {(exercise || r.mode === 'native') && <button className="rt-link" onClick={decision}>Оставить замечание</button>}
          </div>}
          <div className="rv-mobile-actions">
            <a href="#rv-findings">Условия</a>
            {(exercise || r.mode === 'native') && <a href="#rv-decision">Решение</a>}
          </div>
          <section className="rv-panel rv-graph">
            <ImpactMap report={r} open={open} selected={position?.file} line={position?.line}
              before={position?.before} name={position?.name} />
          </section>
        </div>
        <aside className="rv-side">
          <section id="rv-findings" tabIndex={-1} className="rv-panel rv-box">
            <h2 className={criteria?.changed ? 'rv-amber' : undefined}>
              {criteria?.changed ? 'Условия изменены' : 'Условия проверки'}
            </h2>
            {failed && <div className="rt-failure">
              <button onClick={()=>openTest(failed.files[0])}>{failed.steps[0].value} <ArrowUpRight size={15}/></button>
              <p>{sample ? 'Контрольный заказ на 2 000 ₽ при сборке демо обошёлся в ' + sample.after.toLocaleString('ru') + ' ₽.'
                : 'Фактическое значение в отчёте отсутствует. Проверьте вывод Vitest в проекте.'}</p>
            </div>}
            {criteria?.changed ? (
              <>
                {removed && replay?.status === 'passed' &&
                  <p>Старый тест проходит в восстановленной копии. Где теперь проверяется прежнее условие?</p>}
                {criteria.changes.map((c, i) => (
                  <div className="rv-criterion" key={i}>
                    {c.file ? (
                      <button
                        title={c.file}
                        onClick={() =>
                          open(c.file!, c.afterLine ?? (r.baseline.kind === 'previous' ? 0 : c.beforeLine ?? 0),
                            undefined, !c.afterLine && r.baseline.kind !== 'previous')
                        }
                      >
                        <code>
                          {tail(c.file)}
                          {c.afterLine || c.beforeLine ? ':' + (c.afterLine ?? c.beforeLine) : ''}
                        </code>
                        <ArrowUpRight />
                      </button>
                    ) : null}
                    {c.reason !== 'Изменилось проверяемое условие' && <p>{c.reason}</p>}
                    <span>Было</span>
                    <code>{c.before ?? 'Нет условия'}</code>
                    <span>Стало</span>
                    <code className={c.after == null ? 'rv-deleted' : undefined}>{c.after ?? 'Условие удалено'}</code>
                  </div>
                ))}
                {run.criteriaApproved && <p>Изменение согласовано для этой попытки.</p>}
              </>
            ) : (
              <p>{r.explanation.message}</p>
            )}
            {criteria?.incomplete && <p role="alert">Часть данных недоступна. Приёмка закрыта.</p>}
            {replay?.status === 'unchanged' && <p>TRACE не обнаружил изменений в распознанных условиях. Прежний тест отдельно не запускался.</p>}
            {replay?.status === 'unavailable' && replay.reason === 'incomplete_snapshot' && (
              <SnapshotNotice excludedEnv={replay.excludedEnv} />
            )}
            {replay?.status === 'unavailable' && replay.reason !== 'incomplete_snapshot' && (
              <p>
                {replay.reason === 'no_accepted_baseline'
                  ? 'Для повтора нужна более ранняя принятая версия.'
                  : replay.reason === 'config_dependency_conflict'
                    ? 'Код использует изменённую конфигурацию. При восстановлении она могла бы изменить поведение приложения.'
                  : replay.reason === 'resource_outside_snapshot'
                    ? 'Проект обращается к данным за пределами снимка. Повтор в копии мог бы дать неверный результат.'
                  : replay.reason === 'expected_dependency_conflict'
                    ? 'Данные теста связаны с реализацией. Вынесите входные данные и ожидаемые значения в отдельные файлы с константами.'
                    : replay.reason === 'incomplete_criteria'
                      ? 'Для повтора нужны все источники входных данных и ожидаемых значений.'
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
                  <button className="rv-test" data-status={t.status} key={i} onClick={() => openTest(t.file, t)}>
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
          {exercise && <div id="rv-decision" tabIndex={-1}>{exercise}</div>}
          {!exercise && r.mode === 'native' && (
            <section id="rv-decision" tabIndex={-1} className="rv-panel rv-box">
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
              Стрелки показывают связи в коде. Влияние на соседей — гипотеза. Повтор учитывает доступные файлы снимка. Динамические пути и внешние сервисы могут изменить результат.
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
