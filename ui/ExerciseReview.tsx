import { useState } from 'react';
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
type Entry = { note: string; decision?: Decision; unsaved?: boolean };
const maxLength = 1000;

// Run IDs change with each build. Use the fixed revision of the example and
// one key per attempt so that editing a note cannot overwrite the other steps.
function storageKey(index: number) {
  return 'trace:cashback-review:v1:' + index;
}

function readEntry(index: number): Entry {
  try {
    const raw = localStorage.getItem(storageKey(index));
    if (!raw) return { note: '' };
    const entry = JSON.parse(raw);
    if (typeof entry?.note === 'string') {
      return {
        note: entry.note.slice(0, maxLength),
        decision: decisions.find((item) => item === entry.decision),
      };
    }
  } catch {
    // A blocked or corrupted entry must not prevent the report from opening.
  }
  return { note: '' };
}

export function useExerciseReview() {
  const [entries, setEntries] = useState(() => labels.map((_, i) => readEntry(i)));

  function update(index: number, entry: Entry) {
    const { note, decision } = entry;
    let unsaved = false;
    try {
      if (!note && !decision) localStorage.removeItem(storageKey(index));
      else localStorage.setItem(storageKey(index), JSON.stringify({ note, decision }));
    } catch {
      unsaved = true;
    }
    setEntries((rows) => rows.map((row, i) => i === index ? { note, decision, unsaved } : row));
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
        onChange={(e) => update(index, { ...current, note: e.target.value })}
      />
      <div role="group" aria-label="Решение по версии">
        {decisions.map((value) => (
          <button
            key={value}
            disabled={value === 'Одобрить' && !canApprove}
            aria-pressed={current.decision === value}
            onClick={() => update(index, {
              ...current, decision: current.decision === value ? undefined : value,
            })}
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
