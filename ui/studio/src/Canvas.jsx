import React, { useRef, useState, useLayoutEffect } from 'react';
import {
  MousePointer2,
  Hand,
  Plus,
  Minus,
  Maximize,
  Database,
  Server,
  Mail,
  KeyRound,
  Blocks,
  Braces,
  SquareFunction,
  FlaskConical,
  Spline,
  Pencil,
  Undo2,
  Redo2,
  X,
  Check,
} from 'lucide-react';
import { title, connect, same } from './state';
const kinds = {
  service: [Server, 'API', '#83bfff'],
  function: [SquareFunction, 'Функция', '#d7adff'],
  database: [Database, 'Данные', '#71dbbb'],
  mail: [Mail, 'Почта', '#ffb67f'],
  key: [KeyRound, 'Сессия', '#8f9eff'],
  queue: [Blocks, 'Очередь', '#ee9bc9'],
  test: [FlaskConical, 'Тест', '#ffb67f'],
  module: [Braces, 'Модуль', '#80d7ea'],
};
export const types = Object.keys(kinds);
export function Glyph({ kind, tag = false }) {
  const [Icon, label, color] = kinds[kind] ?? kinds.function;
  return (
    <span className={tag ? 'tag' : 'glyph'} style={{ '--tint': color }}>
      <Icon size={tag ? 17 : 16} />
      {tag && label}
    </span>
  );
}
export function IconBtn({ icon: I, label, active, ...p }) {
  return (
    <button
      type="button"
      className={'icon ' + (active ? 'active' : '')}
      aria-label={label}
      title={label}
      {...p}
    >
      <I size={17} />
    </button>
  );
}
export function Canvas({
  graph,
  save,
  sel,
  setSel,
  modal,
  inform,
  show,
  undo,
  redo,
  canUndo,
  canRedo,
  proposal,
  answer,
  fitKey,
}) {
  const area = useRef(),
    drag = useRef(null);
  const [view, setView] = useState({ x: 0, y: 0, z: 1 });
  const [tool, setTool] = useState('select'),
    [start, setStart] = useState(null),
    [move, setMove] = useState(null);
  const { nodes, edges } = graph;
  const points = nodes.map((n) => (n.id === move?.id ? { ...n, x: move.x, y: move.y } : n));
  const node = (k) => points.find((n) => n.id === k);
  function fit() {
    const { clientWidth: w, clientHeight: h } = area.current;
    const x = Math.min(...nodes.map((n) => n.x)),
      y = Math.min(...nodes.map((n) => n.y));
    const width = Math.max(...nodes.map((n) => n.x)) + 192 - x,
      height = Math.max(...nodes.map((n) => n.y)) + 88 - y;
    if (!nodes.length) return setView({ x: w / 2, y: h / 2, z: 1 });
    const z = Math.max(0.035, Math.min(1.13, (w - 54) / width, (h - (proposal ? 235 : 175)) / height));
    setView({ x: w / 2 - z * (x + width / 2), y: h / 2 - (proposal ? 32 : 4) - z * (y + height / 2), z });
  }
  useLayoutEffect(() => {
    fit();
    setTool('select');
    setStart(null);
    const ob = new ResizeObserver(fit);
    ob.observe(area.current);
    return () => ob.disconnect();
  }, [fitKey, !!proposal]);
  function zoom(factor, x = area.current.clientWidth / 2, y = area.current.clientHeight / 2) {
    setView((v) => {
      const z = Math.max(0.035, Math.min(2.4, v.z * factor));
      return { z, x: x - ((x - v.x) * z) / v.z, y: y - ((y - v.y) * z) / v.z };
    });
  }
  function link(a, b) {
    if (a === b || edges.some((e) => same(e, connect(a, b))))
      return inform('Выберите другой узел или новую связь');
    if (edges.length >= 100) return inform('Максимум 100 связей');
    save({ ...graph, edges: [...edges, connect(a, b)] });
    setStart(null);
    setTool('select');
  }
  function pointer(e, n) {
    if (e.button !== 0) return;
    e.stopPropagation();
    if (!proposal && tool === 'link' && n) {
      if (start && node(start)) link(start, n.id);
      else setStart(n.id);
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    const target = n && tool !== 'hand' && !proposal ? n : null;
    if (target) setSel(target.id);
    drag.current = { sx: e.clientX, sy: e.clientY, target, view };
  }
  function movePointer(e) {
    const d = drag.current;
    if (!d) return;
    const x = e.clientX - d.sx,
      y = e.clientY - d.sy;
    if (Math.abs(x) + Math.abs(y) < 4 && !move) return;
    if (d.target)
      setMove({
        id: d.target.id,
        x: Math.round(d.target.x + x / d.view.z),
        y: Math.round(d.target.y + y / d.view.z),
      });
    else setView({ ...d.view, x: d.view.x + x, y: d.view.y + y });
  }
  function end() {
    if (move) save({ ...graph, nodes: points });
    drag.current = null;
    setMove(null);
  }
  function mode(next) {
    setStart(null);
    setTool(next);
  }
  const byId = new Map(points.map((n) => [n.id, n]));
  return (
    <div
      ref={area}
      className={'canvas ' + tool}
      style={{ backgroundPosition: view.x + 'px ' + view.y + 'px' }}
      onPointerDown={pointer}
      onPointerMove={movePointer}
      onPointerCancel={() => {
        drag.current = null;
        setMove(null);
      }}
      onPointerUp={end}
      onWheel={(e) => {
        const b = area.current.getBoundingClientRect();
        zoom(e.deltaY > 0 ? 0.9 : 1.11, e.clientX - b.x, e.clientY - b.y);
      }}
    >
      <div
        className="world"
        style={{ transform: 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.z + ')' }}
      >
        <svg className="edges" width="1" height="1" aria-hidden="true">
          {edges.map((l, i) => {
            const a = byId.get(l.from),
              b = byId.get(l.to);
            const forward = b.x >= a.x,
              dir = forward ? 1 : -1;
            const x1 = a.x + (forward ? 192 : 0),
              x2 = b.x + (forward ? 0 : 192),
              y1 = a.y + 44,
              y2 = b.y + 44;
            const d = Math.max(54, Math.abs(x1 - x2) * 0.49);
            const path =
              'M' +
              x1 +
              ' ' +
              y1 +
              ' C' +
              (x1 + d * dir) +
              ' ' +
              y1 +
              ',' +
              (x2 - d * dir) +
              ' ' +
              y2 +
              ',' +
              x2 +
              ' ' +
              y2;
            const marked = sel === l.from || sel === l.to;
            return (
              <g
                key={i}
                style={
                  proposal?.added.some((e) => same(l, e))
                    ? { stroke: '#8ae2bd', strokeDasharray: '6 4' }
                    : undefined
                }
                className={marked ? 'lit' : ''}
              >
                <path d={path} fill="none" strokeWidth="2" />
                <path
                  d={'M' + (x2 - dir * 14) + ' ' + (y2 - 4) + ' l' + dir * 6 + ' 4 l' + -dir * 6 + ' 4'}
                  strokeWidth="2"
                  fill="none"
                />
                <path
                  className="hit"
                  d={path}
                  stroke="transparent"
                  strokeWidth="17"
                  fill="none"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => !proposal && modal({ type: 'edge', l })}
                >
                  <title>
                    {title(a)} → {title(b)}
                  </title>
                </path>
              </g>
            );
          })}
        </svg>
        {points.map((n) => (
          <div
            key={n.id}
            style={{ left: n.x, top: n.y }}
            className={
              'node ' +
              (sel === n.id ? 'chosen ' : '') +
              (start === n.id ? 'linking ' : '') +
              (proposal?.fresh.includes(n.id) ? 'fresh' : '')
            }
            onPointerDown={(e) => pointer(e, n)}
            onDoubleClick={() => !proposal && tool === 'select' && modal({ type: 'edit', n })}
            role="button"
            aria-label={title(n)}
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !proposal) {
                if (tool === 'link') start && node(start) ? link(start, n.id) : setStart(n.id);
                else modal({ type: 'edit', n });
              }
            }}
          >
            <i className="port leftport" />
            <i className="port rightport" />
            <div className="nodehead">
              <Glyph tag kind={n.kind} />
              <button
                title="Свойства узла"
                aria-label={'Изменить ' + n.name}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => modal({ type: 'edit', n })}
                disabled={!!proposal}
              >
                <Pencil size={13} />
              </button>
            </div>
            <strong>{title(n)}</strong>
            <small>
              {n.file?.split('/').at(-1) || 'Без файла'}
              {n.line ? ':' + n.line : ''}
            </small>
          </div>
        ))}
      </div>
      <div className="canvasTitle" onPointerDown={(e) => e.stopPropagation()}>
        <h2>{graph.title}</h2>
        <small>
          {nodes.length} узл. · {edges.length} связ.{' '}
          {graph.sample ? ' · Пример' : graph.partial ? ' · Частичная карта' : ''}
        </small>
      </div>
      {!proposal && (
        <div className="float history" onPointerDown={(e) => e.stopPropagation()}>
          <IconBtn icon={Undo2} label="Отменить" disabled={!canUndo} onClick={undo} />
          <IconBtn icon={Redo2} label="Повторить" disabled={!canRedo} onClick={redo} />
        </div>
      )}
      {proposal ? (
        <div className="proposal" onPointerDown={(e) => e.stopPropagation()}>
          <b>Предложение · {proposal.author}</b>
          <p>{proposal.message}</p>
          <div className="line">
            <button className="soft" onClick={() => answer(false)}>
              <X />
              Отклонить
            </button>
            <button className="primary" onClick={() => answer(true)}>
              <Check />
              Применить
            </button>
          </div>
        </div>
      ) : (
        <>
          {tool === 'link' && (
            <div className="hint">
              {start && node(start) ? title(node(start)) + ' → выберите цель' : 'Выберите начало связи'}
            </div>
          )}
          <div className="float tools" onPointerDown={(e) => e.stopPropagation()}>
            <IconBtn
              icon={MousePointer2}
              active={tool === 'select'}
              label="Выбор"
              onClick={() => mode('select')}
            />
            <IconBtn
              icon={Hand}
              active={tool === 'hand'}
              label="Перемещение холста"
              onClick={() => mode('hand')}
            />
            <span />
            <IconBtn
              icon={Spline}
              active={tool === 'link'}
              label="Соединить узлы"
              onClick={() => mode(tool === 'link' ? 'select' : 'link')}
            />
            <button
              className="add"
              onClick={() =>
                modal({
                  type: 'edit',
                  point: {
                    x: (area.current.clientWidth / 2 - view.x) / view.z - 96,
                    y: (area.current.clientHeight / 2 - view.y) / view.z - 44,
                  },
                })
              }
            >
              <Plus />
              Узел
            </button>
          </div>
        </>
      )}
      <div className="float zoom" onPointerDown={(e) => e.stopPropagation()}>
        <IconBtn icon={Minus} label="Уменьшить" onClick={() => zoom(0.82)} />
        <button onClick={() => zoom(1 / view.z)} title="Масштаб 100%">
          {Math.round(view.z * 100)}%
        </button>
        <IconBtn icon={Plus} label="Увеличить" onClick={() => zoom(1.2)} />
        <span />
        <IconBtn icon={Maximize} label="Вместить схему" onClick={fit} />
      </div>
    </div>
  );
}
