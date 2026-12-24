import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AgentAvatar } from './AgentAvatar';
import './flow-playground.css';

const steps = [
  { name: 'signup()', title: 'Регистрация' },
  { name: 'emailQueue', title: 'Очередь' },
  { name: 'sendEmail()', title: 'Отправка письма' },
];
const routes = [
  [0, 1],
  [1, 2],
  [0, 2],
];
const normal = [true, true, false];
const initial = [
  [0.15, 0.86],
  [0.5, 0.09],
  [0.85, 0.86],
];
const clamp = (n, min, max) => Math.max(min, Math.min(n, max));

// Keep the three steps in reading order. A shared coordinate system rotates
// the layout on narrow screens and keeps the outer lane clear for a bypass.
function layout(width, positions) {
  const vertical = width < 665;
  const height = vertical ? 456 : 346;
  const w = vertical ? Math.min(190, width - 122) : Math.min(202, Math.floor(width * 0.22));
  const h = vertical ? 76 : 92;
  const length = vertical ? h : w;
  const depth = vertical ? w : h;
  const stride = length + 54;
  const along = (vertical ? height : width) - length - 44 - stride * 2;
  const across = (vertical ? width : height) - depth - (vertical ? 88 : 104);
  const centers = positions.map(([x, y], i) => {
    const a = length / 2 + 22 + stride * i + x * along;
    const b = depth / 2 + 18 + (vertical ? 1 - y : y) * across;
    return vertical ? { x: b, y: a } : { x: a, y: b };
  });
  return { vertical, width, height, w, h, centers, along, across };
}

function wire(scene, index) {
  const { vertical, width, height, w, h, centers } = scene;
  const [start, end] = routes[index];
  const a = centers[start];
  const b = centers[end];
  const x = (a.x + b.x) / 2;
  const y = (a.y + b.y) / 2;
  if (index === 2) {
    // Route the direct call around the queue with two rounded turns.
    if (vertical) {
      const rail = width - 27;
      return {
        x: rail,
        y,
        d: `M${a.x + w / 2} ${a.y} H${rail - 18} q18 0 18 18 V${b.y - 18} q0 18 -18 18 H${b.x + w / 2}`,
      };
    }
    const rail = height - 33;
    return {
      x,
      y: rail,
      d: `M${a.x} ${a.y + h / 2} V${rail - 22} q0 22 22 22 H${b.x + 22} q22 0 22 -22 V${b.y + h / 2}`,
    };
  }
  const d = vertical
    ? `M${a.x} ${a.y + h / 2} C${a.x} ${y} ${b.x} ${y} ${b.x} ${b.y - h / 2}`
    : `M${a.x + w / 2} ${a.y} C${x} ${a.y} ${x} ${b.y} ${b.x - w / 2} ${b.y}`;
  return { x, y, d };
}

function diagnose([queued, delivery, direct]) {
  if (direct && queued && delivery)
    return ['Письмо придёт дважды', 'Его отправят и очередь, и прямой вызов. Уберите прямую связь.'];
  if (direct)
    return [
      'Письмо уйдёт в обход очереди',
      queued
        ? 'А в очереди останется необработанная задача.'
        : 'Регистрация будет ждать ответа почтового сервиса.',
    ];
  if (!queued) return ['Письмо не уйдёт', 'Регистрация не передаёт задачу в очередь.'];
  if (!delivery) return ['Письмо застряло в очереди', 'Соедините emailQueue и sendEmail().'];
  return ['Одно письмо на регистрацию', 'Очередь передаст задачу в sendEmail() один раз.'];
}

export function FlowPlayground({ openExample }) {
  const stage = useRef(null);
  const drag = useRef(null);
  const action = useRef(null);
  const [width, setWidth] = useState(900);
  const [visible, setVisible] = useState(false);
  const [positions, setPositions] = useState(initial);
  const [edges, setEdges] = useState(normal);
  const [selected, select] = useState(null);
  const [paused, pause] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const scene = layout(width, positions);
  const paths = routes.map((_, i) => wire(scene, i));
  const broken = edges.some((edge, i) => edge !== normal[i]);
  const active = [true, edges[0], (edges[0] && edges[1]) || edges[2]];
  const [result, detail] = diagnose(edges);

  useLayoutEffect(() => {
    const measure = () => setWidth(Math.max(248, stage.current.clientWidth));
    measure();
    const size = new ResizeObserver(measure);
    const viewport = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    size.observe(stage.current);
    viewport.observe(stage.current);
    return () => {
      size.disconnect();
      viewport.disconnect();
    };
  }, []);
  useEffect(() => {
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const change = () => pause(motion.matches);
    motion.addEventListener('change', change);
    return () => motion.removeEventListener('change', change);
  }, []);

  function toggle(index) {
    setEdges((old) => old.map((edge, i) => (i === index ? !edge : edge)));
    select(null);
  }
  function pick(i) {
    if (selected === null || selected === i) select(selected === i ? null : i);
    else toggle(routes.findIndex((pair) => pair.includes(i) && pair.includes(selected)));
  }
  function move(i, origin, dx, dy) {
    const [u, v] = origin;
    const du = (scene.vertical ? dy : dx) / scene.along;
    const dv = (scene.vertical ? -dx : dy) / scene.across;
    setPositions((old) =>
      old.map((position, j) =>
        i !== j
          ? position
          : [clamp(u + du, old[i - 1]?.[0] ?? 0, old[i + 1]?.[0] ?? 1), clamp(v + dv, 0, 1)],
      ),
    );
  }
  function onKey(e, i) {
    const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!delta) return;
    e.preventDefault();
    const step = e.shiftKey ? 28 : 10;
    move(i, positions[i], delta[0] * step, delta[1] * step);
  }
  function start(e, i) {
    if (e.button !== 0 || !e.isPrimary) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, origin: positions[i], moved: false };
  }
  function slide(e, i) {
    const d = drag.current;
    if (!d || d.id !== e.pointerId || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    d.moved = true;
    move(i, d.origin, dx, dy);
  }
  return (
    <section
      id="playground"
      aria-labelledby="flow-title"
      onKeyDown={(e) => {
        if (e.key === 'Escape') select(null);
      }}
    >
      <div className="fp-wrap">
        <h2 id="flow-title">
          Проверьте связи на холсте<span>.</span>
        </h2>
        <p className="fp-hint">
          Что будет, если отправить письмо и напрямую, и через очередь? Добавьте связь между регистрацией и
          отправкой.
        </p>
        <div className="fp-board" data-paused={paused} data-visible={visible}>
          <div className="fp-controls">
            <span>Регистрация</span>
            <button type="button" onClick={() => pause(!paused)}>
              {paused ? 'Запустить поток' : 'Пауза'}
            </button>
            <button
              type="button"
              onClick={() => {
                setPositions(initial);
                setEdges(normal);
                select(null);
              }}
            >
              Сбросить
            </button>
          </div>
          <div ref={stage} className="fp-stage" style={{ height: scene.height }}>
            <svg aria-hidden="true" width="100%" height="100%">
              <defs>
                {['normal', 'direct'].map((kind) => (
                  <marker
                    id={'fp-' + kind}
                    key={kind}
                    refX="10"
                    refY="5"
                    markerUnits="userSpaceOnUse"
                    markerWidth="10"
                    markerHeight="10"
                    orient="auto"
                  >
                    <path d="M0 0 10 5 0 10Z" fill={kind === 'direct' ? '#ff707b' : 'var(--fp-coral)'} />
                  </marker>
                ))}
              </defs>
              {paths.map(({ d }, i) => {
                if (i === 2 && !edges[i]) return null;
                const live = edges[i] && active[routes[i][0]];
                return (
                  <g key={i} data-on={edges[i]} data-live={live} data-extra={i === 2}>
                    <path
                      className="fp-line"
                      d={d}
                      markerEnd={live ? (i === 2 ? 'url(#fp-direct)' : 'url(#fp-normal)') : undefined}
                    />
                    {live && (
                      <path
                        key={edges.join('-')}
                        className="fp-pulse"
                        d={d}
                        pathLength="100"
                        style={{ animationDelay: i === 1 ? '1.6s' : '0s' }}
                      />
                    )}
                    <path className="fp-hit" d={d} onClick={() => toggle(i)} />
                  </g>
                );
              })}
            </svg>
            <span id="fp-instructions" hidden>
              Стрелки перемещают блок. Выберите два блока клавишей Enter, чтобы добавить или убрать связь.
              Escape отменяет выбор.
            </span>
            {steps.map(({ name, title }, i) => (
              <button
                key={name}
                className="fp-block"
                type="button"
                aria-pressed={selected === i}
                aria-describedby="fp-instructions"
                data-active={active[i]}
                onKeyDown={(e) => onKey(e, i)}
                onPointerDown={(e) => start(e, i)}
                onPointerMove={(e) => slide(e, i)}
                onPointerCancel={() => {
                  drag.current = null;
                }}
                onClick={(e) => {
                  if (e.detail === 0 || !drag.current?.moved) pick(i);
                }}
                style={{
                  width: scene.w,
                  height: scene.h,
                  left: scene.centers[i].x,
                  top: scene.centers[i].y,
                }}
              >
                <span>{title}</span>
                <code>{name}</code>
              </button>
            ))}
            {paths.map(({ x, y }, i) => {
              if (i === 2 && !edges[i]) return null;
              const [a, b] = routes[i];
              const text =
                (edges[i] ? 'Разорвать связь ' : 'Соединить ') + steps[a].name + ' → ' + steps[b].name;
              return (
                <button
                  key={i}
                  type="button"
                  className="fp-edge"
                  data-on={edges[i]}
                  aria-label={text}
                  title={text}
                  style={{ left: x, top: y }}
                  onClick={(e) => {
                    if (i === 2 && !e.detail) action.current?.focus();
                    toggle(i);
                  }}
                >
                  <span aria-hidden="true">{edges[i] ? '−' : '+'}</span>
                </button>
              );
            })}
          </div>
          <div className="fp-report" data-error={broken && selected === null}>
            <AgentAvatar i={broken ? 2 : 1} />
            <div role="status" aria-atomic="true">
              <strong>{selected === null ? result : 'Выбрано ' + steps[selected].name}</strong>
              <p>{selected === null ? detail : 'Выберите второй блок, чтобы изменить связь.'}</p>
            </div>
            {selected !== null ? (
              <button type="button" ref={action} onClick={() => select(null)}>
                Отменить выбор
              </button>
            ) : (
              <button type="button" ref={action} onClick={() => (broken ? setEdges(normal) : toggle(2))}>
                {broken ? 'Исправить схему' : 'Добавить прямой вызов'}
              </button>
            )}
          </div>
        </div>
        <div className="fp-open">
          <button onClick={openExample}>Открыть пример</button>
          <a href="#services">Как подключиться</a>
        </div>
      </div>
    </section>
  );
}
