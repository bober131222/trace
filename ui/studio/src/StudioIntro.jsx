import React, { useState } from 'react';
import { ArrowRight, Mail, SquareFunction, Layers, ShieldCheck, Banknote, GitBranch } from 'lucide-react';
import { exercise, stages } from './exercise';
import './intro.css';

const flow = [
  [SquareFunction, 'signup', 'Регистрация'],
  [Layers, 'enqueue', 'Очередь'],
  [Mail, 'sendEmail', 'Письмо'],
];
function Node({ data, accent }) {
  const [Icon, name, note] = data;
  return (
    <div className={'pathCard ' + (accent ?? '')}>
      <Icon size={19} />
      <strong>{name}</strong>
      <small>{note}</small>
    </div>
  );
}

export function StudioIntro() {
  const payment = exercise !== null;
  const [after, toggle] = useState(payment ? exercise > 0 : true);
  const fail = payment && after && exercise !== 3;
  const path = payment
    ? [
        [ShieldCheck, 'test', '1 000 ₽'],
        [GitBranch, 'charge', 'Проверка'],
        [Banknote, fail ? 'decline' : 'cashback', fail ? '0 ₽' : '50 ₽'],
      ]
    : flow;
  return (
    <section
      className={payment ? 'studioIntro paymentIntro' : 'studioIntro'}
      aria-label="Пример работы со схемой"
    >
      <small>{payment ? 'cashback-service · ' + stages[exercise] : 'TRACE Studio'}</small>
      <h2>
        {payment ? (
          'Почему изменился кешбэк?'
        ) : (
          <>
            Обсудите код
            <br />
            прямо на схеме
          </>
        )}
      </h2>
      <p>
        {payment
          ? 'Проследите путь покупки на 1 000 ₽. После подключения откроется карта выбранной версии.'
          : 'Выберите узлы для агента. Посмотрите, какие вызовы он предлагает изменить, и решите, что оставить.'}
      </p>
      <div className="pathPreview">
        <div className="pathTrack">
          <Node data={path[0]} />
          <ArrowRight />
          {(payment || after) && (
            <>
              <Node data={path[1]} accent={payment ? '' : 'insert'} />
              <ArrowRight />
            </>
          )}
          <Node data={path[2]} accent={fail ? 'reject' : 'end'} />
        </div>
        {exercise === 0 ? (
          <small>Исходное ожидание · 50 ₽</small>
        ) : (
          <div className="pathSwitch">
            <button aria-pressed={!after} onClick={() => toggle(false)}>
              {payment ? 'Исходный тест' : 'Прямой вызов'}
            </button>
            <button aria-pressed={after} onClick={() => toggle(true)}>
              {payment ? stages[exercise] : 'С очередью'}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
