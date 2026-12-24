import { useEffect, useState } from 'react';
import type { Report } from './ReviewReport.js';
import './exercise-review.css';

type RecordKey = { project: string; version: number };
const decisions = ['На доработку', 'Одобрить'] as const;
type Decision = typeof decisions[number];
type Field = 'note' | 'decision';
type Entry = { note: string; decision?: Decision; unsaved?: Partial<Record<Field, boolean>> };
const maxLength = 1000;
const legacyPrefix = 'trace:cashback-review:';
const prefix = 'trace:review:v1:';

function key({project, version}: RecordKey, field: Field) {
  // Retain the original four storage keys, even when the demo list changes order.
  return project === 'cashback-service'
    ? legacyPrefix + 'v2:' + (version - 1) + ':' + field
    : prefix + project + ':' + version + ':' + field;
}

// Each field gets its own write. A delayed storage event in another tab must
// never cause a decision to carry an old copy of the note back into storage.
function readEntry(index: RecordKey): Entry {
  try {
    const note = localStorage.getItem(key(index, 'note'));
    const decision = localStorage.getItem(key(index, 'decision'));
    let legacy: { note?: unknown; decision?: unknown } | null = null;
    try {
      if (index.project === 'cashback-service') {
        legacy = JSON.parse(localStorage.getItem(legacyPrefix + 'v1:' + (index.version - 1)) ?? 'null');
      }
    } catch {
      // A damaged old record must not hide newer edits.
    }
    return {
      note: (note ?? (typeof legacy?.note === 'string' ? legacy.note : '')).slice(0, maxLength),
      decision: decisions.find((item) => item === (decision ?? legacy?.decision)),
    };
  } catch {
    return { note: '' };
  }
}

export function useExerciseReview(records: RecordKey[]) {
  const [entries, setEntries] = useState(() => records.map(readEntry));

  useEffect(() => {
    function refresh(event: StorageEvent) {
      if (event.key !== null && !event.key.startsWith(prefix) && !event.key.startsWith(legacyPrefix)) return;
      const saved = records.map(readEntry);
      setEntries((rows) => rows.map((row, i) => ({
        note: row.unsaved?.note ? row.note : saved[i].note,
        decision: row.unsaved?.decision ? row.decision : saved[i].decision,
        unsaved: row.unsaved,
      })));
    }
    window.addEventListener('storage', refresh);
    return () => window.removeEventListener('storage', refresh);
  }, [records]);

  function update<K extends Field>(index: number, field: K, value: Entry[K]) {
    let failed = false;
    try {
      const record = records[index];
      const legacy = legacyPrefix + 'v1:' + (record.version - 1);
      // An explicit empty value overrides the old field even after reload.
      localStorage.setItem(key(record, field), value ?? '');
      if (record.project === 'cashback-service' && localStorage.getItem(legacy) !== null &&
          localStorage.getItem(key(record, field === 'note' ? 'decision' : 'note')) !== null) {
        localStorage.removeItem(legacy);
      }
    } catch {
      failed = true;
    }
    setEntries((rows) => rows.map((row, i) => {
      if (i !== index) return row;
      const flags = { ...row.unsaved, [field]: failed };
      return { ...row, [field]: value, unsaved: flags.note || flags.decision ? flags : undefined };
    }));
  }

  return { entries, update };
}

type Props = ReturnType<typeof useExerciseReview> & {
  index: number;
  records: RecordKey[];
  report: Report;
  show: (index: number) => void;
};

export function ExerciseReview({ index, show, records, report, entries, update }: Props) {
  const current = entries[index];
  const { run, criteria, testRun } = report;
  const blocked = testRun.status !== 'passed' || !testRun.tests.length || testRun.issues.length
    ? 'Для одобрения нужна успешная проверка.'
    : !criteria || criteria.incomplete || run.stale
      ? 'Нет полного актуального отчёта.'
      : criteria.changed && !run.criteriaApproved
        ? 'Условия изменились. Согласовать их можно при локальном ревью.'
        : '';
  const count = entries.filter((entry) => entry.decision || entry.note).length;
  return (
    <section className="rv-panel rv-box exercise-review">
      <h2>Ваше решение</h2>
      {run.accepted ? <p>Эта версия принята и служит базой сравнения.</p> : <>
      <textarea
        aria-label="Заметка к этой версии"
        placeholder="Что стоит исправить или проверить?"
        maxLength={maxLength}
        rows={2}
        value={current.note}
        onChange={(e) => update(index, 'note', e.target.value)}
      />
      <div role="group" aria-label="Решение по версии">
        {decisions.map((value) => (
          <button
            key={value}
            disabled={value === 'Одобрить' && !!blocked}
            aria-pressed={current.decision === value}
            onClick={e => {
              const section = e.currentTarget.closest('section');
              update(index, 'decision', current.decision === value ? undefined : value);
              requestAnimationFrame(() => section?.querySelector('[role=status]')?.scrollIntoView({block:'nearest'}));
            }}
          >
            {value}
          </button>
        ))}
      </div>
      {blocked && <small>{blocked}</small>}
      <small role="status">
        {current.unsaved
          ? 'Сохранить не удалось. До обновления страницы заметка и решение останутся в этой вкладке.'
          : current.decision || current.note
            ? 'Сохранено в этом браузере. Агент ничего не получит.'
            : 'Заметка и решение сохраняются только в этом браузере. В демо агент их не получит.'}
      </small>
      </>}
      {count > 0 && (
        <details>
          <summary>История ревью · {count}</summary>
          {entries.map((entry, i) => (entry.decision || entry.note) && (
            <button
              className="exercise-record"
              key={i}
              aria-current={index === i ? 'step' : undefined}
              onClick={() => show(i)}
            >
              <b>{records[i].project} · v{records[i].version} · {entry.decision === 'Одобрить' ? 'Одобрено' : entry.decision || 'Заметка'}</b>
              {entry.note && <span>{entry.note}</span>}
              {entry.unsaved && <span>Не сохранено</span>}
            </button>
          ))}
        </details>
      )}
    </section>
  );
}
