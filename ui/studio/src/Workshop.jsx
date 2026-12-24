import React, { useEffect, useRef, useState } from 'react';
import { MousePointer2, Pause, Play, RotateCcw, X } from 'lucide-react';
import scene from '../../identity/workshop.webp';
import { watch } from './workshop-motion';
import './workshop.css';

// Playback order is different from the seating order. Anchor each comment
// to the part of the example that the agent is working on.
export const roles = [
  {
    name: 'Архитектор',
    color: '#ff9862',
    node: 1,
    hint: 'Рисую схему по вашей задаче',
    result: 'Добавим очередь. Регистрация завершится, не дожидаясь отправки письма.',
  },
  {
    name: 'Разработчик',
    color: '#d3b3ff',
    node: 0,
    hint: 'Помогаю связать функции с кодом',
    result: 'Передаю письмо в очередь вместо прямого вызова.',
  },
  {
    name: 'Ревьюер',
    color: '#99dbb9',
    node: 2,
    hint: 'Ищу пропущенные проверки',
    result: 'Одна регистрация — одно письмо. Проверьте, что прямой вызов убран.',
  },
];

const blocks = [
  ['signup', 'Регистрация создаёт пользователя и передаёт задачу в очередь.'],
  ['queue', 'Очередь хранит задачу до тех пор, пока её не заберёт обработчик.'],
  ['sendEmail', 'Обработчик берёт задачу из очереди и отправляет письмо.'],
];

const duration = 5600;

function Playback({ index, playing, ended, onPlay, select }) {
  const title = playing
    ? 'Приостановить показ'
    : ended
      ? 'Повторить показ'
      : index < 0
        ? 'Показать работу команды'
        : 'Продолжить показ';
  const Icon = playing ? Pause : ended ? RotateCcw : Play;
  return (
    <div className="storyRail" role="group" aria-label="Шаги учебного примера">
      <button className="storyPlay" aria-label={title} title={title} onClick={onPlay}>
        <Icon aria-hidden="true" fill={ended ? 'none' : 'currentColor'} />
      </button>
      {roles.map(({ name }, i) => (
        <button
          key={i}
          id={'role-' + i}
          className="storyStep"
          aria-label={name}
          aria-pressed={i === Math.max(index, 0)}
          onClick={() => select(i)}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
            e.preventDefault();
            const next = (i + (e.key === 'ArrowRight' ? 1 : -1) + roles.length) % roles.length;
            document.getElementById('role-' + next).focus();
            select(next);
          }}
        >
          <span className="stop" aria-hidden="true" />
          {name}
        </button>
      ))}
    </div>
  );
}

// The player and the context panel have one selection and one playback clock.
export function useStory() {
  const [active, choose] = useState(-1);
  const [detail, inspect] = useState(null);
  const [playing, play] = useState(false);
  const [ended, finish] = useState(false);
  const remaining = useRef({ ms: duration });
  useEffect(() => {
    if (!playing) return;
    // A seek creates a separate clock. Cleanup can only pause the previous step.
    const step = remaining.current;
    const deadline = performance.now() + step.ms;
    const timer = setTimeout(() => {
      remaining.current = { ms: duration };
      if (active < roles.length - 1) choose(active + 1);
      else {
        play(false);
        finish(true);
      }
    }, step.ms);
    return () => {
      clearTimeout(timer);
      step.ms = Math.max(0, deadline - performance.now());
    };
  }, [playing, active, choose]);

  function select(index) {
    play(false);
    finish(false);
    remaining.current = { ms: duration };
    inspect(null);
    choose(index);
  }
  function toggle() {
    if (!playing) {
      if (active < 0 || ended) select(0);
      inspect(null);
    }
    play(!playing);
  }
  return { active, select, detail, inspect, playing, play, ended, toggle };
}

export function Workshop({ story }) {
  const { active, select, detail, inspect, playing, play, ended, toggle } = story;
  const stage = useRef(null);
  const animation = useRef(null);
  const role = roles[active];
  const focus = detail ?? role?.node ?? 1;
  const open = detail !== null || !!role;
  useEffect(() => {
    const view = (animation.current = watch(stage.current));
    const pause = () => {
      if (document.hidden) play(false);
    };
    const screen = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) play(false);
    });
    screen.observe(stage.current);
    document.addEventListener('visibilitychange', pause);
    return () => {
      view.stop();
      screen.disconnect();
      document.removeEventListener('visibilitychange', pause);
    };
  }, [play]);
  useEffect(() => {
    animation.current?.lookAt(detail === null && !role ? null : focus, detail === null ? active : -1);
  }, [focus, detail, active, role]);

  // On a short screen the commentary can be below the fold. Only a direct
  // interaction with the scene should scroll, never a timer or #crew change.
  function reveal() {
    requestAnimationFrame(() =>
      stage.current?.querySelector('.deskNote')?.scrollIntoView({ block: 'nearest' }),
    );
  }
  function close() {
    if (!open) return;
    const trigger = detail !== null ? '.block' + detail : '#role-' + active;
    stage.current.querySelector(trigger)?.focus({ preventScroll: true });
    select(-1);
  }

  return (
    <section
      className="workshop"
      ref={stage}
      data-open={open}
      id="workshop"
      aria-labelledby="teamTitle"
      onClick={(event) => {
        if (event.target.closest('.toy,.deskBlock,.storyRail button')) reveal();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') close();
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') reveal();
      }}
    >
      <div className="workshopArt">
        <img src={scene} alt="" className="workshopStill" fetchPriority="high" width="1536" height="1024" />
        <canvas aria-hidden="true" />
        <h1 id="teamTitle">
          Как работает команда<span>.</span>
        </h1>
        {[1, 0, 2].map((i) => (
          <div
            key={i}
            onClick={() => {
              stage.current.querySelector('#role-' + i).focus({ preventScroll: true });
              select(i);
            }}
            className={'toy toy' + i}
            aria-hidden="true"
            onPointerEnter={() => animation.current?.highlight(i)}
            onPointerLeave={() => animation.current?.highlight(-1)}
          />
        ))}
        {blocks.map(([name], i) => (
          <button
            key={name}
            type="button"
            className={'deskBlock block' + i}
            aria-expanded={detail === i}
            aria-controls="storyNote"
            data-focus={focus === i && (!!role || detail !== null)}
            onClick={() => {
              play(false);
              inspect(detail === i ? null : i);
            }}
          >
            {name}
          </button>
        ))}
        <div
          className={'namePin pin' + focus}
          aria-hidden="true"
          style={{ '--pin': detail === null && role ? role.color : '#ff712f' }}
        >
          <MousePointer2 />
          <span>{detail === null && role ? role.name : 'Вы'}</span>
        </div>
      </div>
      <Playback index={active} playing={playing} ended={ended} onPlay={toggle} select={select} />
      <div id="storyNote" className="storyNote" aria-live="polite" aria-atomic="true">
        {open && (
          <div className="deskNote">
            <button type="button" aria-label="Закрыть подсказку" onClick={close}>
              <X />
            </button>
            {detail !== null ? (
              <>
                <strong>{blocks[detail][0]}</strong>
                <p>{blocks[detail][1]}</p>
              </>
            ) : (
              <>
                <strong style={{ color: role.color }}>{role.hint}</strong>
                <p>{role.result}</p>
                {active === 1 && (
                  <code>
                    <del>sendEmail(user)</del> <ins>queue.add(user)</ins>
                  </code>
                )}
                {active === 2 && (
                  <a href="#playground" onClick={() => play(false)}>
                    Проверить на схеме
                  </a>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
