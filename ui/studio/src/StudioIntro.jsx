import React, { useState } from 'react';
import { exercise, stages } from './exercise';
import architect from '../../identity/crew-architect.webp';
import developer from '../../identity/crew-developer.webp';
import reviewer from '../../identity/crew-reviewer.webp';
import cable from '../../identity/cable.webp';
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

const crew = [
  [architect, 'Архитектор разворачивает чертёж'],
  [developer, 'Разработчик работает за ноутбуком'],
  [reviewer, 'Ревьюер ищет ошибку с лупой'],
];

export function CrewScene({ index }) {
  const [src, alt] = crew[index];
  return (
    <img
      className="crewScene"
      src={src}
      width="720"
      height="726"
      alt={alt}
      loading="lazy"
      decoding="async"
    />
  );
}

export function CableArt({ compact = false }) {
  return (
    <img
      className={compact ? 'cableArt compact' : 'cableArt'}
      src={cable}
      width="1450"
      height="538"
      alt=""
      decoding="async"
    />
  );
}

export function StudioIntro({ task, resume, project = false }) {
  const payment = exercise !== null;
  const [after, toggle] = useState(payment ? exercise > 0 : true);
  if (project)
    return (
      <section className="studioIntro projectIntro" aria-label="Подключение проекта">
        <h2>
          Сначала подключим агента<span>.</span>
        </h2>
        <CableArt />
        <p>После входа выберите модель, а затем папку проекта на компьютере.</p>
      </section>
    );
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
        <CableArt />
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
      <CableArt />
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
