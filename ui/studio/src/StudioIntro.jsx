import React, { useState } from 'react';
import { exercise, stages } from './exercise';
import { AgentAvatar } from './AgentAvatar';
import './intro.css';

const flow = [
  ['signup', 'Регистрация'],
  ['enqueue', 'Очередь'],
  ['sendEmail', 'Письмо'],
];
function Node({ data, accent = '' }) {
  return (
    <div className={'pathCard ' + accent}>
      <strong>{data[0]}</strong>
      <small>{data[1]}</small>
    </div>
  );
}

export function Mascots() {
  return (
    <div className="plushStage" aria-hidden="true">
      <div className="plushOrbit" />
      <AgentAvatar i={1} />
      <AgentAvatar i={0} />
      <AgentAvatar i={2} />
    </div>
  );
}

export function StudioIntro({ task, resume }) {
  const payment = exercise !== null;
  const [after, toggle] = useState(payment ? exercise > 0 : true);
  if (task !== undefined || resume)
    return (
      <section className="studioIntro personalIntro" aria-label="Ваша схема">
        <small className="lessonName">{resume ? 'Сохранено в этом браузере' : 'Новая схема'}</small>
        <h2>
          {resume ? (
            <>
              Продолжим
              <br />
              работу<span>.</span>
            </>
          ) : (
            <>
              Начнём с чистого
              <br />
              холста<span>.</span>
            </>
          )}
        </h2>
        <Mascots />
        {task ? (
          <p className="taskPreview">{task}</p>
        ) : (
          <p>
            {resume
              ? 'Черновик и контекст остаются в профиле каждого агента.'
              : 'Нарисуйте первые узлы сами или попросите архитектора предложить схему.'}
          </p>
        )}
      </section>
    );
  const fail = payment && after && exercise !== 3;
  const path = payment
    ? [
        ['test', '1 000 ₽'],
        ['charge', 'Проверка'],
        [fail ? 'decline' : 'cashback', fail ? '0 ₽' : '50 ₽'],
      ]
    : flow;
  return (
    <section
      className={'studioIntro' + (payment ? ' paymentIntro' : '')}
      aria-label="Пример работы со схемой"
    >
      {payment && <small className="lessonName">cashback-service · {stages[exercise]}</small>}
      <h2>
        {payment ? (
          <>
            Почему изменился
            <br />
            кешбэк?
          </>
        ) : (
          <>
            Обсудите код
            <br />
            на схеме<span>.</span>
          </>
        )}
      </h2>
      <p>
        {payment
          ? 'Проследите путь покупки на 1 000 ₽. На холсте откроется выбранная версия.'
          : 'Соберите команду агентов, выберите для каждого свой контекст и проверьте идеи на холсте.'}
      </p>
      <Mascots />
      <div className="pathPreview">
        <div className="pathTrack" aria-live="polite">
          <Node data={path[0]} />
          <i aria-hidden="true" />
          {(payment || after) && (
            <>
              <Node data={path[1]} accent={payment ? '' : 'insert'} />
              <i aria-hidden="true" />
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
