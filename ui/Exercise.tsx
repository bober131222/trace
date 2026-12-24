import { useEffect, useState } from 'react';
import { ArrowUpRight, ChevronDown, FolderGit2 } from 'lucide-react';
import { ExerciseReview, useExerciseReview } from './ExerciseReview.js';
import { TraceBrand } from './TraceBrand.js';
import type { ShowcaseStep } from '../scripts/showcase-data.js';
import { CashbackProbe } from './CashbackProbe.js';
import { ReviewReport } from './ReviewReport.js';

// Only this exact build-time fixture is bundled. No project picker, upload, or live API.
const source = import.meta.glob<string>('../.trace/showcase-data.json', {
  query: '?raw',
  import: 'default',
  eager: true,
});
const steps: ShowcaseStep[] = JSON.parse(source['../.trace/showcase-data.json']);
const projects = [...new Set(steps.map(s => s.project))];
const records = steps.map(({ project, version }) => ({ project, version }));

function readSelection() {
  const params = new URLSearchParams(location.search);
  const value = params.get('exercise');
  const index = value && /^\d+$/.test(value) && steps[Number(value)] ? Number(value) : 2;
  const previous = steps[index].version > 2 && !!steps[index].previous &&
    (params.get('base') === 'previous' || (!params.has('base') && steps[index].sample != null && steps[index].version === 4));
  return { index, previous };
}

export function Exercise() {
  const review = useExerciseReview(records);
  const [input, setInput] = useState('1000');
  const [{ index, previous }, select] = useState(readSelection);
  useEffect(() => {
    // Hash jumps (e.g. «Решение») are also entries in the same history.
    // Always restore the report and its base together, before editing notes.
    function restore() {
      select(readSelection());
    }
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, []);
  const step = steps[index];
  const { project, version } = step;
  const { report, files } = previous && step.previous ? step.previous : step;
  const versions = steps.flatMap((s, i) => s.project === project ? [i] : []);
  function show(next: number) {
    if (!steps[next] || next === index) return;
    const url = new URL(location.href);
    url.searchParams.set('exercise', String(next));
    url.hash = '';
    url.searchParams.delete('base');
    history.pushState(null, '', url);
    select(readSelection());
    window.scrollTo(0, 0);
  }
  function changeBase(previous: boolean) {
    const url = new URL(location.href);
    if (previous) url.searchParams.set('base', 'previous');
    else if (step.sample != null && version === 4) url.searchParams.set('base','accepted');
    else url.searchParams.delete('base');
    url.hash = '';
    history.pushState(null, '', url);
    select(readSelection());
  }
  function exampleIndex(name: string) {
    const large = steps.findIndex(s => s.project === name && s.report.changedFiles.length >= 5);
    if (large >= 0) return large;
    // Open a change to review, leaving the accepted snapshot in version history.
    const next = steps.findIndex(s => s.project === name && s.report.criteria?.changed);
    return next >= 0 ? next : steps.findLastIndex(s => s.project === name);
  }
  const base = steps[versions[0]].version;
  return (
    <div className="rv rv-demo">
      <header className="top">
        <div className="wrap">
          <a className="brand" href="./" aria-label="На главную TRACE"><TraceBrand /></a>
          <label className="rv-project-chooser">
            <FolderGit2 aria-hidden="true" />
            <strong>{project}</strong>
            <ChevronDown aria-hidden="true" />
            <select aria-label="Проект для ревью" value={project} onChange={e => show(exampleIndex(e.target.value))}>
              {projects.map(name => <option key={name}>{name}</option>)}
            </select>
          </label>
          <span className="rv-demo-tag">Демо</span>
          <nav aria-label="Разделы TRACE">
            <a className="rv-switch" href={'?view=studio&exercise=' + index + (previous ? '&base=previous' : '')}>Studio</a>
            <a className="rv-switch" href="?view=plans" aria-label="План и вызовы">
              <span>План<span className="rv-plan-detail"> и вызовы</span></span>
            </a>
            <a className="rv-switch" href="?view=studio&github=1">Карта GitHub</a>
            <a className="rv-switch" href="https://github.com/bober131222/trace/blob/main/docs/project-review.md">
              Локальное ревью <ArrowUpRight aria-hidden="true" />
            </a>
          </nav>
        </div>
      </header>
      <main className="wrap">
        <div className="rv-head">
          <div>
            <div className="rv-context">Ревью кода <span>Отчёт Vitest записан при сборке</span></div>
            <h1>{report.title}</h1>
          </div>
          <div className="rv-tools">
            <a className="rv-release-link" href="?view=release">Релиз TRACE · 43 файла <ArrowUpRight size={14}/></a>
            <select aria-label="Версия отчёта" value={index} onChange={e => show(Number(e.target.value))}>
              {versions.map(i => (
                <option key={i} value={i}>
                  Версия {steps[i].version}{steps[i].report.run.accepted ? ' · принята' : ''}
                </option>
              ))}
            </select>
            {step.previous && versions.indexOf(index) > 1 && (
              <select aria-label="С чем сравнить" value={previous ? 'previous' : 'accepted'}
                onChange={e => changeBase(e.target.value === 'previous')}>
                <option value="accepted">С принятой · v{base}</option>
                <option value="previous">С прошлой · v{version - 1}</option>
              </select>
            )}
          </div>
        </div>
        {step.sample != null && version > 1 && (
          <nav className="rv-journey" aria-label="Разбор заказа">
            {versions.slice(1).map((i,n) =>
              <button key={i} aria-current={i===index ? 'step' : undefined} onClick={()=>show(i)}>
                <span>{n+1}</span> {['Сбой', 'Правка теста', 'Исправление'][n]}
              </button>)}
            <strong>Заказ на 2 000 ₽ · к оплате {step.sample.toLocaleString('ru')} ₽</strong>
          </nav>
        )}
        <ReviewReport
          key={index + '-' + previous}
          report={report}
          sample={step.sample != null && steps[versions[0]].sample != null
            ? {before: steps[versions[0]].sample!, after: step.sample} : undefined}
          files={files}
          query=""
          locked
          updating={false}
          act={async () => false}
          probe={project === 'cashback-service' ? (open) => (
            <details className="rv-probe" onToggle={event => {
              if (event.currentTarget.open)
                event.currentTarget.scrollIntoView({ block: 'nearest' });
            }}>
              <summary>Проверить сумму</summary>
              <CashbackProbe index={version - 1} {...{ open, input, setInput }} />
              <p>Браузер считает по принятой и выбранной версиям функции. Vitest заново не запускается.</p>
            </details>
          ) : undefined}
          examples={
            <section className="rv-examples" aria-label="Другие проекты">
              <h2>Другие проекты</h2>
              {projects.filter(name => name !== project).map(name => {
                const next = exampleIndex(name);
                return (
                  <button key={name} onClick={() => show(next)}>
                    <span>{steps[next].report.title}<small>{name}</small></span>
                    <ArrowUpRight aria-hidden="true" />
                  </button>
                );
              })}
            </section>
          }
          exercise={<ExerciseReview {...review} records={records} index={index} show={show} report={report} />}
        />
      </main>
    </div>
  );
}
