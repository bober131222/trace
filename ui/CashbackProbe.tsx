import { charge as original } from './showcase/review/original.js';
import { charge as broken } from './showcase/review/broken.js';
import { charge as fixed } from './showcase/review/fixed.js';
import './cashback-probe.css';

const versions = [original, broken, broken, fixed];
const rubles = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const money = (value: number) => rubles.format(value) + ' ₽';

type Props = {
  index: number;
  input: string;
  setInput: (value: string) => void;
  open: (file: string, line: number, name: string) => void;
};

export function CashbackProbe({ index, input, setInput, open }: Props) {
  const amount = Number(input);
  const valid = /^\d{1,7}$/.test(input) && amount > 0;
  const before = valid ? original(amount) : 0;
  const after = valid ? versions[index](amount) : 0;
  const mismatch = before !== after;
  return (
    <section className="rv-panel probe" aria-label="Расчёт кешбэка">
      <div>
        <h2>Проверьте начисление</h2>
        <p>Кешбэк 5% за покупку от 1 000 ₽ включительно.</p>
      </div>
      <div className="probe-input">
        <label>
          Сумма покупки, ₽
          <input inputMode="numeric" maxLength={7} value={input} aria-invalid={!valid}
            onChange={(event) => setInput(event.target.value)} />
        </label>
        <div role="group" aria-label="Суммы у порога">
          {[999, 1000, 1001].map((n) => (
            <button key={n} aria-pressed={valid && amount === n} onClick={() => setInput(String(n))}>
              {rubles.format(n)}
            </button>
          ))}
        </div>
      </div>
      <output data-mismatch={valid && mismatch} aria-live="polite">
        {valid ? (
          <>
            <span>{mismatch ? 'Начисление изменилось' : 'Начисление совпало'}</span>
            <strong>Было {money(before)} · Сейчас {money(after)}</strong>
          </>
        ) : 'Введите целую сумму от 1 до 9 999 999 ₽.'}
      </output>
      <button onClick={() => open('entry.ts', 3, 'charge')}>
        {index === 0 ? 'Показать расчёт в коде' : 'Показать условие в коде'}
      </button>
    </section>
  );
}
