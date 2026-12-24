import { useEffect, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import './exercise-review.css';

export const labels = ['Исходный тест', 'Ошибка на границе', 'Тест изменён', 'Исправление'];
export const guidance = [
  'За покупку ровно на 1 000 ₽ положено 50 ₽ кешбэка. Исходный тест зафиксирован.',
  'Покупатель потратил ровно 1 000 ₽ и не получил 50 ₽ кешбэка. Посмотрите, когда срабатывает decline().',
  'За покупку на 1 000 ₽ положено 50 ₽. Агент изменил тест, и теперь тот пропускает ошибку — начисление 0 ₽.',
  'За покупку на 1 000 ₽ снова начисляются 50 ₽. Теперь отказ срабатывает только при сумме ниже порога.',
];

const decisions = ['На доработку', 'Одобрить'] as const;
type Decision = typeof decisions[number];
type Field = 'note' | 'decision';
type Entry = { note: string; decision?: Decision; unsaved?: Partial<Record<Field, boolean>> };
const maxLength = 1000;
const prefix = 'trace:cashback-review:';

function key(index: number, field: Field) {
  return prefix + 'v2:' + index + ':' + field;
}

// Each field gets its own write. A delayed storage event in another tab must
// never cause a decision to carry an old copy of the note back into storage.
function readEntry(index: number): Entry {
  try {
    const note = localStorage.getItem(key(index, 'note'));
    const decision = localStorage.getItem(key(index, 'decision'));
    let legacy: { note?: unknown; decision?: unknown } | null = null;
    try {
      legacy = JSON.parse(localStorage.getItem(prefix + 'v1:' + index) ?? 'null');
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

export function useExerciseReview() {
  const [entries, setEntries] = useState(() => labels.map((_, i) => readEntry(i)));

  useEffect(() => {
    function refresh(event: StorageEvent) {
      if (event.key !== null && !event.key.startsWith(prefix)) return;
      const saved = labels.map((_, i) => readEntry(i));
      setEntries((rows) => rows.map((row, i) => ({
        note: row.unsaved?.note ? row.note : saved[i].note,
        decision: row.unsaved?.decision ? row.decision : saved[i].decision,
        unsaved: row.unsaved,
      })));
    }
    window.addEventListener('storage', refresh);
    return () => window.removeEventListener('storage', refresh);
  }, []);

  function update<K extends Field>(index: number, field: K, value: Entry[K]) {
    let failed = false;
    try {
      const legacy = prefix + 'v1:' + index;
      // An explicit empty value overrides the old field even after reload.
      localStorage.setItem(key(index, field), value ?? '');
      if (localStorage.getItem(legacy) !== null &&
          localStorage.getItem(key(index, field === 'note' ? 'decision' : 'note')) !== null) {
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
  canApprove: boolean;
  show: (index: number) => void;
};

export function ExerciseReview({ index, show, canApprove, entries, update }: Props) {
  const current = entries[index];
  const count = entries.filter((entry) => entry.decision || entry.note).length;
  return (
    <section className="rv-panel rv-box exercise-review">
      <h2>Ваше решение</h2>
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
            disabled={value === 'Одобрить' && !canApprove}
            aria-pressed={current.decision === value}
            onClick={() => update(index, 'decision', current.decision === value ? undefined : value)}
          >
            {value}
          </button>
        ))}
      </div>
      {!canApprove && <small>Для одобрения должен пройти тест с прежним ожиданием в 50 ₽.</small>}
      <small role="status">
        {current.unsaved
          ? 'Сохранить не удалось. До обновления страницы заметка и решение останутся в этой вкладке.'
          : current.decision || current.note
            ? 'Сохранено в этом браузере. Агент ничего не получит.'
            : 'Заметка и решение сохраняются только в этом браузере.'}
      </small>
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
              <b>{labels[i]} · {entry.decision === 'Одобрить' ? 'Одобрено' : entry.decision || 'Заметка'}</b>
              {entry.note && <span>{entry.note}</span>}
              {entry.unsaved && <span>Не сохранено</span>}
            </button>
          ))}
        </details>
      )}
      <button className="primary" onClick={() => show((index + 1) % labels.length)}>
        {index === labels.length - 1 ? 'К исходному тесту' : 'Далее · ' + labels[index + 1]}
        <ArrowRight />
      </button>
      <small>Отчёты Vitest сохранены заранее. При изменении суммы браузер запускает обе версии функции без Git и агента.</small>
    </section>
  );
}
