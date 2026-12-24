import React, { useEffect, useRef, useState } from 'react';
import { AgentAvatar } from './AgentAvatar';
import './workshop.css';

export const roles = [
  { name: 'Архитектор', hint: 'Рисую схему по вашей задаче', color: '#ff956d' },
  { name: 'Разработчик', hint: 'Помогаю связать функции с кодом', color: '#c6a9ff' },
  { name: 'Ревьюер', hint: 'Ищу пропущенные проверки', color: '#98ddc4' },
];

// No render loop while the scene is still or offscreen. The buttons work
// before the module arrives, on slow devices and without a WebGL context.
function watch(stage) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const canvas = stage.querySelector('canvas'),
    hero = stage.closest('.startPage');
  const target = { x: 0, y: 0, focus: -1, blink: -Infinity };
  let view,
    frame,
    timer,
    starting = false,
    disposed = false,
    visible = false;
  function paint(now) {
    frame = 0;
    if (!view || !active()) return;
    if (view.draw(now, target)) request();
    stage.dataset.live = 'true';
  }
  function active() {
    return visible && !reduced.matches && !document.hidden && !disposed;
  }
  function request() {
    if (!frame && view && active()) frame = requestAnimationFrame(paint);
  }
  function blink() {
    target.blink = performance.now();
    request();
    timer = setTimeout(blink, 4100);
  }
  async function sync() {
    clearTimeout(timer);
    if (!active()) {
      if (reduced.matches) delete stage.dataset.live;
      return;
    }
    if (!view && !starting) {
      starting = true;
      try {
        const gl = canvas.getContext('webgl2', {
          alpha: true,
          antialias: true,
          powerPreference: 'low-power',
          failIfMajorPerformanceCaveat: true,
        });
        if (!gl) return;
        const { buildScene } = await import('./workshop-scene');
        if (disposed) return;
        view = buildScene(canvas, gl);
      } catch {
        return;
      }
    }
    if (view && active()) {
      request();
      timer = setTimeout(blink, 3400);
    }
  }
  function point(e) {
    if (!active()) return;
    const rect = hero.getBoundingClientRect();
    target.x = Math.max(-1, Math.min(1, (2 * (e.clientX - rect.x)) / rect.width - 1));
    target.y = Math.max(-1, Math.min(1, 1 - (2 * (e.clientY - rect.y)) / rect.height));
    hero.style.setProperty('--beam-x', e.clientX - rect.x + 'px');
    hero.style.setProperty('--beam-y', e.clientY - rect.y + 'px');
    request();
  }
  function scroll() {
    if (!active()) return;
    const rect = hero.getBoundingClientRect();
    const progress = Math.min(1, Math.max(0, -rect.top / rect.height));
    stage.style.setProperty('--tilt', progress * 21 + 'deg');
    target.y = -progress;
    request();
  }
  function center() {
    target.x = target.y = 0;
    hero.style.removeProperty('--beam-x');
    hero.style.removeProperty('--beam-y');
    request();
  }
  function lost() {
    delete stage.dataset.live;
    view?.dispose();
    view = null;
  }
  const watcher = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    sync();
  });
  watcher.observe(stage);
  const size = new ResizeObserver(request);
  size.observe(stage);
  const abort = new AbortController();
  const listen = (el, name, fn) => el.addEventListener(name, fn, { signal: abort.signal, passive: true });
  listen(reduced, 'change', sync);
  listen(document, 'visibilitychange', sync);
  listen(window, 'scroll', scroll);
  listen(hero, 'pointermove', point);
  listen(hero, 'pointerdown', point);
  listen(hero, 'pointerleave', center);
  listen(canvas, 'webglcontextlost', lost);
  return {
    focus(i) {
      target.focus = i;
      request();
    },
    stop() {
      disposed = true;
      abort.abort();
      size.disconnect();
      watcher.disconnect();
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      view?.dispose();
    },
  };
}

export function Workshop({ active, choose }) {
  const stage = useRef(null),
    animation = useRef(null);
  const [hover, setHover] = useState(-1);
  const focus = hover < 0 ? active : hover;
  useEffect(() => {
    animation.current = watch(stage.current);
    return () => animation.current.stop();
  }, []);
  useEffect(() => animation.current?.focus(focus), [focus]);
  return (
    <div ref={stage} className="plushStage workshop">
      <div className="plushOrbit" aria-hidden="true" />
      <div className="workshopStill" aria-hidden="true">
        <AgentAvatar i={1} />
        <AgentAvatar i={0} />
        <AgentAvatar i={2} />
      </div>
      <canvas aria-hidden="true" />
      {[1, 0, 2].map((i) => (
        <button
          type="button"
          className={'toy toy' + i}
          key={i}
          style={{ '--toy': roles[i].color }}
          aria-label={roles[i].name}
          aria-pressed={i === active}
          onFocus={() => setHover(i)}
          onBlur={() => setHover(-1)}
          onPointerEnter={(e) => {
            if (e.pointerType === 'mouse') setHover(i);
          }}
          onPointerLeave={() => setHover(-1)}
          onClick={() => {
            choose(active === i ? -1 : i);
            setHover(-1);
          }}
        >
          {focus === i && active !== i && <span>{roles[i].name}</span>}
        </button>
      ))}
    </div>
  );
}
