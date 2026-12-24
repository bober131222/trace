import {
  ArrowRight,
  Ban,
  Check,
  CircleAlert,
  CircleDashed,
  CornerDownRight,
  FileInput,
  MessageSquareText,
  Network,
  Repeat,
  X,
} from 'lucide-react';
import type { Plan } from '../src/plan.js';
import type { Run } from '../src/history.js';
import type { Observation, Json } from '../src/observation.js';
import { useState } from 'react';

type Scenario = Plan['scenarios'][number];
export const names = { matched: 'Совпало', mismatch: 'Расхождение', unverified: 'Не проверено' };
const icons = { matched: Check, mismatch: X, unverified: CircleAlert };
const json = (v: unknown) => JSON.stringify(v);
function preview(v: Json) {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? Object.entries(v)
        .map(([k, val]) => k + ' = ' + json(val))
        .join('  ·  ') || '{}'
    : json(v);
}
const count = (n: number) =>
  n +
  ' ' +
  (n % 10 === 1 && n % 100 !== 11
    ? 'вызов'
    : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14)
      ? 'вызова'
      : 'вызовов');
function difference(s: Scenario, row?: Observation) {
  if (row?.status !== 'observed') return 'Нет достоверных данных';
  const n = row.calls.length,
    m = s.expected.calls.length;
  if (n !== m)
    return !n ? 'Вызов пропущен' : !m ? 'Неожиданный вызов' : n > m ? 'Повторный вызов' : 'Пропущены вызовы';
  return 'Отличаются аргументы или результат';
}
function Path({
  s,
  point,
  data,
  actual = false,
}: {
  s: Scenario;
  point: string;
  data: Scenario['expected'];
  actual?: boolean;
}) {
  const noCall = !data.calls.length;
  const Method = noCall ? Ban : data.calls.length > 1 ? Repeat : Network;
  return (
    <div className={'path ' + (actual ? 'fact' : '')}>
      <div className="node">
        <span>
          <FileInput />
          Вход
        </span>
        <code>{preview(s.input)}</code>
      </div>
      <div className="wire">
        <ArrowRight />
      </div>
      <div className={'node method ' + (noCall ? 'zero' : '')}>
        <span>
          <Method />
          {count(data.calls.length)}
        </span>
        <code>{point}</code>
        {data.calls.map((args, i) => (
          <code key={i} className="args">
            ({args.map(json).join(', ')})
          </code>
        ))}
      </div>
      <div className="wire">
        <ArrowRight />
      </div>
      <div className="node">
        <span>
          <CornerDownRight />
          Результат
        </span>
        <code>{json(data.result)}</code>
      </div>
    </div>
  );
}
export function Flow({
  plan,
  run,
  onFeedback,
}: {
  plan: Plan;
  run?: Run;
  onFeedback: (message: string) => void;
}) {
  const [chosen, select] = useState<string>();
  const ranked = plan.scenarios
    .map((scenario, i) => ({ scenario, v: run?.report.scenarios[i] }))
    .sort(
      (a, b) =>
        ['mismatch', 'unverified', 'matched'].indexOf(a.v?.status || 'matched') -
        ['mismatch', 'unverified', 'matched'].indexOf(b.v?.status || 'matched'),
    );
  const { scenario: s, v } = ranked.find((r) => r.scenario.id === chosen) ?? ranked[0];
  const row = run?.observations.find((r) => r.id === s.id);
  const observed = row?.status === 'observed' && v?.status !== 'unverified' ? row : null;
  const feedback = () =>
    onFeedback(
      [
        plan.task,
        'План v' + run?.version + ' · ' + s.id + ' · ' + plan.testFile,
        'Вход ' + json(s.input),
        'Ожидалось ' +
          plan.point +
          ' × ' +
          s.expected.calls.length +
          ' ' +
          json(s.expected.calls) +
          ', результат ' +
          json(s.expected.result),
        observed
          ? 'Получено ' +
            plan.point +
            ' × ' +
            observed.calls.length +
            ' ' +
            json(observed.calls) +
            ', результат ' +
            json(observed.result)
          : 'Нет данных',
        'Проверь реализацию и исправь расхождение, сохрани утверждённые ожидания.',
      ].join('\n'),
    );
  return (
    <section className="board">
      <aside>
        <div className="panel-title">
          Сценарии <b>{ranked.length}</b>
        </div>
        <div className="choices">
          {ranked.map(({ scenario: t, v: verdict }, i) => {
            const Icon = verdict ? icons[verdict.status] : CircleDashed;
            return (
              <button
                key={t.id}
                aria-pressed={t.id === s.id}
                onClick={() => select(t.id)}
                className={'choice ' + (verdict?.status || '')}
              >
                <span className="index">
                  {verdict ? <Icon aria-label={names[verdict.status]} /> : String(i + 1).padStart(2, '0')}
                </span>
                <span>
                  <strong>{t.id}</strong>
                  <small>{verdict ? names[verdict.status] : preview(t.input)}</small>
                </span>
              </button>
            );
          })}
        </div>
      </aside>
      <article>
        <div className="panel-title">
          <span>
            <Network />
            {run ? 'План и факт' : 'Ожидаемые вызовы'}
          </span>
          <code>{s.id}</code>
        </div>
        <div className={'canvas ' + (v?.status || '')}>
          <div className="lane">
            План <span />
            {run && 'v' + run.version}
          </div>
          <Path s={s} point={plan.point} data={s.expected} />
          {v && (
            <>
              <div className="lane reality">
                Факт <span />
                {names[v.status]}
              </div>
              {observed ? (
                <Path s={s} point={plan.point} data={observed} actual />
              ) : (
                <p className="notice">{v.status === 'unverified' ? v.reason : 'Наблюдение отсутствует'}</p>
              )}
            </>
          )}
        </div>
        {v?.status === 'mismatch' ? (
          <div className="foot bad">
            <div>
              <strong>{difference(s, row)}</strong>
              <small>
                {v.differences
                  .map(
                    (d) =>
                      (d.path === 'result'
                        ? 'Результат'
                        : d.path === 'calls.length'
                          ? 'Число вызовов'
                          : d.path) +
                      ' ' +
                      json(d.expected) +
                      ' → ' +
                      json(d.actual),
                  )
                  .join('  ·  ')}
              </small>
            </div>
            <button onClick={feedback}>
              <MessageSquareText />
              Замечание агенту
            </button>
          </div>
        ) : (
          <div className="foot">
            {v?.status === 'matched' ? (
              <>
                <Check />
                Результат, порядок вызовов и аргументы совпали
              </>
            ) : v ? (
              'Для вывода нужна успешная запись вызовов.'
            ) : (
              'Выберите сценарий слева, чтобы проверить вход, вызовы и результат.'
            )}
          </div>
        )}
      </article>
    </section>
  );
}
