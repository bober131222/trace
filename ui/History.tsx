import { ArrowRight, BadgeCheck, CircleCheck, CircleHelp, CircleX, GitBranch, History as Clock } from 'lucide-react';
import type { Run, Task } from '../src/history.js';
import type { Plan } from '../src/plan.js';
import './history.css';

const date = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'medium' });

// Match TRACE's JSON semantics: reordering object keys is not a plan change.
function canonical(value: unknown) {
  return JSON.stringify(value, (_, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]))
      : item,
  );
}

export function Changes({ before, after }: { before: Plan; after: Plan }) {
  const changes: { label: string; from?: string; to?: string }[] = [];
  function track(label: string, from: unknown, to: unknown) {
    if (canonical(from) !== canonical(to)) {
      changes.push({ label, from: JSON.stringify(from), to: JSON.stringify(to) });
    }
  }
  track('Задача', before.task, after.task);
  track('Тест', before.testFile, after.testFile);
  track('Метод', before.point, after.point);
  track('Связи', before.expectedEdges, after.expectedEdges);
  const old = new Map(before.scenarios.map(row => [row.id, row]));
  for (const row of after.scenarios) {
    const prev = old.get(row.id);
    if (!prev) {
      track('Добавлен · ' + row.id, undefined, { input: row.input, ...row.expected });
    } else {
      old.delete(row.id);
      track(row.id + ' · вход', prev.input, row.input);
      track(row.id + ' · вызовы', prev.expected.calls, row.expected.calls);
      track(row.id + ' · результат', prev.expected.result, row.expected.result);
    }
  }
  for (const row of old.values()) {
    track('Удалён · ' + row.id, { input: row.input, ...row.expected }, undefined);
  }
  if (!changes.length) return null;
  return (
    <details className="history history-changes" open={changes.length <= 3}>
      <summary>Изменения в плане · {changes.length}</summary>
      {changes.map(({ label, from, to }, index) => (
        <div className="hist-change" key={index}>
          <span>{label}</span>
          {from && <del>{from}</del>}
          {from && to && <ArrowRight size={14} aria-hidden />}
          {to && <ins>{to}</ins>}
        </div>
      ))}
    </details>
  );
}

const labels = {
  fixed: 'Исправлено',
  remaining: 'Осталось',
  added: 'Новое расхождение',
  mismatch: 'Расхождение',
  verified: 'Теперь совпало',
  unknown: 'Не проверено',
};

function field(path: string) {
  if (path === 'result') return 'результат';
  if (path === 'calls.length') return 'число вызовов';
  const index = /^calls\[(\d+)\]$/.exec(path)?.[1];
  return index === undefined ? path : 'аргументы вызова ' + (Number(index) + 1);
}

function RunChanges({ run, previous }: { run: Run; previous?: Run }) {
  const prior = new Map(previous?.report.scenarios.map(row => [row.id, row]));
  const observed = new Map(run.observations.map(row => [row.id, row]));
  const groups = new Map<keyof typeof labels, string[]>();
  function add(group: keyof typeof labels, id: string, path?: string) {
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push(path ? id + ' · ' + field(path) : id);
  }
  for (const row of run.report.scenarios) {
    const old = prior.get(row.id);
    if (row.status === 'unverified') {
      add('unknown', row.id);
    } else if (!old || old.status === 'unverified') {
      if (row.status === 'mismatch') add('mismatch', row.id);
      else if (old) add('verified', row.id);
    } else {
      const remaining = new Set(row.differences.map(d => d.path));
      for (const { path } of old.differences) {
        const index = /^calls\[(\d+)\]$/.exec(path)?.[1];
        const fact = observed.get(row.id);
        // A missing call provides no evidence that its arguments were fixed.
        if (index !== undefined && fact?.status === 'observed' && Number(index) >= fact.calls.length) {
          add('unknown', row.id, path);
        } else {
          add(remaining.delete(path) ? 'remaining' : 'fixed', row.id, path);
        }
      }
      for (const path of remaining) add('added', row.id, path);
    }
  }
  if (!groups.size && !previous) return null;
  return (
    <div className="hist-deltas">
      {groups.size === 0 && <span>Результаты не изменились</span>}
      {Array.from(groups, ([group, items]) => (
        <div className="hist-group" key={group}>
          <span className={'hist-' + group}>{labels[group]}</span>
          {items.map((item, index) => <code key={index}>{item}</code>)}
        </div>
      ))}
    </div>
  );
}

const statuses = {
  matched: { Icon: CircleCheck, title: 'Совпало' },
  mismatch: { Icon: CircleX, title: 'Есть расхождения' },
  unverified: { Icon: CircleHelp, title: 'Не проверено' },
};

export function History({ task, onOpen, stale }: {
  task: Task; onOpen: (run: Run) => void; stale: boolean;
}) {
  const byVersion = new Map<number, Run[]>();
  for (const run of task.runs) {
    if (!byVersion.has(run.version)) byVersion.set(run.version, []);
    byVersion.get(run.version)!.push(run);
  }
  let number = task.runs.length;
  return (
    <section className="history" aria-label="История проверок">
      <h2>История проверок</h2>
      {!task.versions.length && (
        <div className="hist-empty">
          <Clock size={28} aria-hidden />
          <strong>Проверок пока нет</strong>
          <span>Утвердите план и запустите первую проверку.</span>
        </div>
      )}
      {task.versions.map((version, index) => {
        const earlier = task.versions[index + 1];
        const runs = byVersion.get(version.number) ?? [];
        return (
          <section key={version.number} className="hist-version">
            <div className="hist-caption">
              <GitBranch size={16} aria-hidden />
              <h3>План v{version.number}</h3>
              <span>Утверждён {date.format(version.created)}</span>
            </div>
            {earlier && <Changes before={earlier.plan} after={version.plan} />}
            {!runs.length && <p>Проверок по этой версии пока нет.</p>}
            {runs.map((run, i) => {
              const previous = runs[i + 1];
              const n = number--;
              const { Icon, title } = statuses[run.report.status];
              const { scenarios } = run.report;
              const matched = scenarios.filter(s => s.status === 'matched').length;
              const latest = run === task.runs[0];
              const outdated = run.invalidated || index > 0 ||
                (stale ? latest : run.fingerprint !== task.runs[0].fingerprint);
              return (
                <article key={run.id} className="hist-run">
                  <Icon className={'hist-mark hist-' + run.report.status} size={22} aria-hidden />
                  <div className="hist-card">
                    <div className="hist-top">
                      <div>
                        <div className="hist-title">
                          <strong>Проверка №{n}</strong>
                          <span className={'hist-' + run.report.status}>
                            {title}{run.report.status === 'matched' ? ' ' : ' · совпало '}{matched} из {scenarios.length}
                          </span>
                          {(outdated || !latest) && <span className="hist-stale">{outdated ? 'Устарела' : 'Архив'}</span>}
                        </div>
                        <div className="hist-meta">
                          <span>{date.format(run.created)}</span>
                          <span>{run.duration} мс</span>
                          <span title={run.fingerprint}>Снимок <code>{run.fingerprint.slice(0, 8)}</code></span>
                        </div>
                      </div>
                      <button type="button" onClick={() => onOpen(run)}
                        className={latest && !outdated ? 'primary' : undefined}
                        aria-label={'Открыть отчёт №' + n}>
                        Открыть отчёт <ArrowRight size={15} aria-hidden />
                      </button>
                    </div>
                    <RunChanges run={run} previous={previous} />
                    {run.accepted !== undefined && (
                      <div className="hist-decision">
                        <BadgeCheck size={17} aria-hidden /> Результат принят {date.format(run.accepted)}
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </section>
        );
      })}
    </section>
  );
}
