import React, { useEffect, useState } from 'react';
import { exercise, reviewSnapshot, stages } from './exercise';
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

function SnapshotIntro() {
  const [snapshot, setSnapshot] = useState();
  useEffect(() => {
    reviewSnapshot().then(setSnapshot, () => setSnapshot(null));
  }, []);
  return (
    <section className="studioIntro reviewIntro" aria-label="Снимок ревью">
      <small className="lessonName">
        {snapshot ? snapshot.project + ' · версия ' + snapshot.version :
          snapshot === null ? 'Снимок недоступен. Обновите страницу.' : 'Открываем снимок…'}
      </small>
      {snapshot && (
        <>
          <h2>{snapshot.report.title}</h2>
          <p>Откройте код узла и проверьте связи на схеме. Правки на холсте сохраняются отдельно от отчёта.</p>
          <CableArt />
        </>
      )}
    </section>
  );
}

export function StudioIntro({ resume, project = false }) {
  const payment = exercise !== null && exercise < stages.length;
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
  if (resume)
    return (
      <section className="studioIntro personalIntro" aria-label="Ваша схема">
        <small className="lessonName">Сохранено в этом браузере</small>
        <h2>
          Продолжим
          <br />
          работу<span>.</span>
        </h2>
        <CableArt />
        <p>Черновик и контекст остаются в профиле каждого агента.</p>
      </section>
    );
  if (exercise !== null && !payment) return <SnapshotIntro />;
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
      className={'studioIntro' + (payment ? ' reviewIntro' : '')}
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
