import React, { useRef, useState, useLayoutEffect } from 'react';
import {
  Search,
  MousePointer2,
  MousePointerSquareDashed,
  StickyNote,
  ListPlus,
  Copy,
  Trash2,
  Map as MapIcon,
  AlignVerticalJustifyCenter,
  AlignHorizontalJustifyCenter,
  Keyboard,
  Hand,
  Plus,
  Minus,
  Maximize,
  Spline,
  Pencil,
  Undo2,
  Redo2,
  X,
  MessageCircle,
} from 'lucide-react';
import { Comparison } from './Discussion';
import { title, connect, same, id, vacant } from './state';
import { alignGroup, duplicateGroup, moveGroup, items, bounds, connector } from './layout';
import { CanvasDialog, MiniMap } from './CanvasExtras';
import './canvas.css';
const kinds = {
  service: ['API', '#90baf7'],
  function: ['Функция', '#b5a3f4'],
  database: ['Данные', '#77c9ab'],
  mail: ['Почта', '#ffb67f'],
  key: ['Сессия', '#93bed1'],
  queue: ['Очередь', '#eda5c9'],
  test: ['Тест', '#e7cd85'],
  module: ['Модуль', '#9cdae7'],
};
export const types = Object.keys(kinds);
export function Glyph({ kind, tag = false }) {
  const [label, color] = kinds[kind] ?? kinds.function;
  return (
    <span className={tag ? 'tag' : 'glyph'} style={{ '--tint': color }} aria-hidden={!tag}>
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
      aria-pressed={active}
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
  undo,
  redo,
  canUndo,
  canRedo,
  proposal,
  answer,
  discuss,
  discussion,
  comparison,
  fitKey,
  inspect,
  onContext,
  navigate,
  onEditing,
  readOnly = false,
}) {
  const area = useRef(null);
  const drag = useRef(null),
    touches = useRef(new Map()),
    space = useRef(false);
  const [view, setView] = useState({ x: 0, y: 0, z: 1 });
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [tool, setTool] = useState('select'),
    [start, setStart] = useState(null);
  const [move, setMove] = useState(null),
    [marquee, setMarquee] = useState(null);
  const [draft, setDraft] = useState(null),
    [mini, setMini] = useState(false);
  const [selection, setSelection] = useState(null);
  const editing = !!(draft || move || start);
  useLayoutEffect(() => {
    onEditing(editing);
    return () => onEditing(false);
  }, [editing, onEditing]);
  const inspecting = readOnly && !!inspect && !proposal;
  const variant = comparison?.original ? null : proposal;
  const locked = readOnly || !!proposal || !!draft;
  const { nodes, edges } = graph;
  const all = items(graph);
  const active = selection && selection.sel === sel;
  const keys = new Set(all.map((n) => n.id));
  const selected = new Set((active ? selection.ids : [sel]).filter((key) => keys.has(key)));
  const nodeIds = nodes.filter((n) => selected.has(n.id)).map((n) => n.id);
  const preview = move && !locked ? moveGroup(graph, move.ids, move.dx, move.dy) : graph;
  const points = preview.nodes;
  const byId = new Map(points.map((n) => [n.id, n]));
  const node = (key) => byId.get(key);
  const stop = (e) => e.stopPropagation();
  function choose(ids) {
    const primary = ids.find((key) => node(key));
    setSelection({ sel: primary, ids });
    setSel(primary);
  }
  function mode(next) {
    setStart(null);
    setTool(next);
  }
  function cancelDrag() {
    touches.current.clear();
    drag.current = null;
    setMove(null);
    setMarquee(null);
  }
  function fit(list = all, automatic = false) {
    const { clientWidth: w, clientHeight: h } = area.current;
    const box = bounds(list);
    const top = h < 400 ? 48 : 85;
    const dock = proposal && w >= 640 && window.matchMedia('(max-height:520px)').matches;
    const available = dock ? w - 350 : w;
    const bottom = dock ? 54 : proposal ? Math.min(h / 2, 240) : w < 545 ? 145 : 92;
    const z = list.length
      ? Math.max(0.001, Math.min(1.13, (available - 44) / box.w, Math.max(70, h - top - bottom) / box.h))
      : 1;
    if (automatic && z < 0.6 && (list.length > 8 || z < 0.26)) {
      const focus = node(variant?.fresh[0]) ?? node(sel) ?? list[0];
      const zoom = Math.min(1, Math.max(0.65, (w - 54) / 450));
      setView({
        x: available / 2 - zoom * (focus.x + 96),
        y: (h + top - bottom) / 2 - zoom * (focus.y + 44),
        z: zoom,
      });
      return;
    }
    setView({
      x: available / 2 - z * (box.x + box.w / 2),
      y: (h + top - bottom) / 2 - z * (box.y + box.h / 2),
      z,
    });
  }
  const latestFit = useRef(fit);
  useLayoutEffect(() => {
    latestFit.current = () => fit(all, true);
  });
  useLayoutEffect(() => {
    const ob = new ResizeObserver(() => {
      setSize({ w: area.current.clientWidth, h: area.current.clientHeight });
      latestFit.current();
    });
    ob.observe(area.current);
    return () => ob.disconnect();
  }, []);
  useLayoutEffect(() => {
    cancelDrag();
    mode('select');
    latestFit.current();
  }, [fitKey, !!proposal, comparison?.original, inspecting]);
  useLayoutEffect(() => {
    if (locked) {
      cancelDrag();
      space.current = false;
      mode('select');
    }
    if (readOnly || proposal) setDraft(null);
  }, [locked, readOnly, proposal]);
  function zoom(factor, x = size.w / 2, y = size.h / 2) {
    setView((v) => {
      const z = Math.max(0.001, Math.min(3, v.z * factor));
      return { z, x: x - ((x - v.x) * z) / v.z, y: y - ((y - v.y) * z) / v.z };
    });
  }
  useLayoutEffect(() => {
    const element = area.current;
    function wheel(e) {
      if (e.target.closest('.proposal, dialog')) return;
      e.preventDefault();
      if (drag.current) return;
      const b = element.getBoundingClientRect();
      zoom(Math.exp(Math.max(-0.25, Math.min(0.25, -e.deltaY * 0.002))), e.clientX - b.x, e.clientY - b.y);
    }
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, []);
  function commit(next, refit = false) {
    if (readOnly || proposal) return false;
    if (next.nodes.length > 60 || next.notes?.length > 60 || next.edges.length > 100) {
      inform('Предел холста — 60 узлов, 60 заметок и 100 связей.');
      return false;
    }
    if (items(next).some((n) => Math.abs(n.x) >= 100000 || Math.abs(n.y) >= 100000)) {
      inform('Переместите объекты ближе к центру.');
      return false;
    }
    save(next, refit);
    return true;
  }
  function addNode() {
    modal({
      type: 'edit',
      point: vacant(all, (size.w / 2 - view.x) / view.z - 96, (size.h / 2 - view.y) / view.z - 44),
    });
  }
  function addNote() {
    setDraft(
      vacant(
        all,
        Math.round((size.w / 2 - view.x) / view.z - 96),
        Math.round((size.h / 2 - view.y) / view.z - 44),
      ),
    );
  }
  function submitNote(text) {
    const note = { ...draft, id: draft.id ?? id(), text };
    const old = graph.notes ?? [];
    const notes = draft.id ? old.map((n) => (n.id === note.id ? note : n)) : [...old, note];
    if (commit({ ...graph, notes }, !draft.id)) choose([note.id]);
    setDraft(null);
  }
  function remove(ids) {
    if (
      commit({
        ...graph,
        nodes: nodes.filter((n) => !ids.has(n.id)),
        notes: graph.notes?.filter((n) => !ids.has(n.id)),
        edges: edges.filter((e) => !ids.has(e.from) && !ids.has(e.to)),
      })
    )
      choose([]);
  }
  function duplicate() {
    const copy = duplicateGroup(graph, selected);
    if (commit(copy.next, true)) {
      // The new IDs do not exist in the current render yet.
      const first = copy.next.nodes.find((n) => copy.ids.includes(n.id))?.id;
      setSelection({ ids: copy.ids, sel: first });
      setSel(first);
    }
  }
  function align(row) {
    if (selected.size > 1) commit(alignGroup(graph, selected, row), true);
  }
  function link(a, b) {
    if (a === b || edges.some((e) => same(e, connect(a, b))))
      return inform('Выберите другой узел или новую связь');
    if (commit({ ...graph, edges: [...edges, connect(a, b)] })) mode('select');
  }
  function pinpoint(e) {
    const b = area.current.getBoundingClientRect();
    return { x: e.clientX - b.x, y: e.clientY - b.y };
  }
  function pinch() {
    const [a, b] = touches.current.values();
    return {
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
      distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
    };
  }
  function pointer(e, target) {
    if (e.button > 1 || draft || (readOnly && !proposal && !inspecting)) return;
    stop(e);
    const pos = pinpoint(e);
    if (!e.target.closest('.hit')) e.currentTarget.setPointerCapture(e.pointerId);
    touches.current.set(e.pointerId, pos);
    if (touches.current.size > 1) {
      setMove(null);
      setMarquee(null);
      drag.current = { action: 'pinch', view, ...pinch() };
      return;
    }
    area.current.focus({ preventScroll: true });
    const d = { ...pos, view, action: 'pan', shift: e.shiftKey, ids: selected };
    drag.current = d;
    if (inspecting && target && node(target.id) && e.button === 0) d.inspect = target;
    if (locked || tool === 'hand' || space.current || e.button === 1) return;
    if (tool === 'link') {
      if (target && node(target.id)) Object.assign(d, { action: 'link', target });
      return;
    }
    if (target) {
      const ids = new Set(e.shiftKey || selected.has(target.id) ? selected : []);
      if (e.shiftKey && ids.has(target.id)) ids.delete(target.id);
      else ids.add(target.id);
      choose([...ids]);
      Object.assign(d, { action: 'move', target, ids });
    } else if (tool === 'box' || e.pointerType !== 'touch') {
      d.action = 'box';
    } else d.tapClear = true;
  }
  function movePointer(e) {
    const d = drag.current;
    if (!d || !touches.current.has(e.pointerId)) return;
    const pos = pinpoint(e);
    touches.current.set(e.pointerId, pos);
    if (d.action === 'pinch') {
      const point = pinch();
      const z = Math.min(3, Math.max(0.001, (d.view.z * point.distance) / d.distance));
      setView({
        z,
        x: point.x - ((d.x - d.view.x) * z) / d.view.z,
        y: point.y - ((d.y - d.view.y) * z) / d.view.z,
      });
      return;
    }
    const dx = pos.x - d.x,
      dy = pos.y - d.y;
    if (Math.abs(dx) + Math.abs(dy) < 4 && !d.moved) return;
    d.moved = true;
    if (d.action === 'move') {
      d.delta = { ids: d.ids, dx: Math.round(dx / d.view.z), dy: Math.round(dy / d.view.z) };
      setMove(d.delta);
    } else if (d.action === 'box') {
      const left = Math.min(d.x, pos.x),
        top = Math.min(d.y, pos.y);
      const width = Math.abs(dx),
        height = Math.abs(dy);
      setMarquee({ left, top, width, height });
      const picked = new Set(d.shift ? d.ids : []);
      for (const n of all) {
        const nx = d.view.x + n.x * d.view.z,
          ny = d.view.y + n.y * d.view.z;
        if (
          nx < left + width &&
          nx + 192 * d.view.z > left &&
          ny < top + height &&
          ny + 88 * d.view.z > top
        )
          picked.add(n.id);
      }
      choose([...picked]);
    } else if (d.action === 'pan') {
      setView({ ...d.view, x: d.view.x + dx, y: d.view.y + dy });
    }
  }
  function end(e) {
    const d = drag.current;
    if (!d || !touches.current.delete(e.pointerId)) return;
    cancelDrag();
    if (inspecting && d.inspect && !d.moved) inspect(d.inspect);
    if (locked || d.action === 'pinch') return;
    if (d.action === 'link' && !d.moved) {
      if (node(start)) link(start, d.target.id);
      else setStart(d.target.id);
    }
    if (d.action === 'move') {
      if (d.delta) commit(moveGroup(graph, d.ids, d.delta.dx, d.delta.dy));
      else if (!d.shift) choose([d.target.id]);
    }
    if (d.action === 'box' || d.tapClear) {
      if (!d.moved && !d.shift) choose([]);
      mode('select');
    }
  }
  useLayoutEffect(() => {
    function shortcut(e) {
      if (
        locked ||
        e.altKey ||
        e.isComposing ||
        e.defaultPrevented ||
        e.target.closest('input,select,textarea,dialog,[contenteditable]') ||
        (e.target !== document.body && !area.current.contains(e.target))
      )
        return;
      const key = e.code;
      if (key === 'Escape') {
        cancelDrag();
        choose([]);
        mode('select');
        return;
      }
      if (drag.current) return;
      if (key === 'Space' && e.target.matches('.node') && e.shiftKey) {
        e.preventDefault();
        const key = e.target.dataset.objectId;
        if (!e.repeat)
          choose(selected.has(key) ? [...selected].filter((id) => id !== key) : [...selected, key]);
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        if (key === 'KeyA') choose([...keys]);
        else if (key === 'KeyD' && selected.size) duplicate();
        else return;
      } else if (key === 'Space' && !e.target.closest('button')) {
        space.current = true;
      } else if (key === 'Delete' || key === 'Backspace') {
        if (selected.size && active) remove(selected);
      } else if (key.startsWith('Arrow') && selected.size) {
        const step = e.shiftKey ? 10 : 1;
        commit(
          moveGroup(
            graph,
            selected,
            key === 'ArrowRight' ? step : key === 'ArrowLeft' ? -step : 0,
            key === 'ArrowDown' ? step : key === 'ArrowUp' ? -step : 0,
          ),
        );
      } else if (key === 'KeyH') mode('hand');
      else if (key === 'KeyV') mode('select');
      else if (key === 'KeyL') mode('link');
      else if (key === 'KeyN') addNode();
      else if (key === 'KeyT') addNote();
      else if (key === 'Digit0') fit();
      else if (key === 'Minus') zoom(0.82);
      else if (key === 'Equal') zoom(1.2);
      else return;
      e.preventDefault();
    }
    function release(e) {
      if (e.code === 'Space') space.current = false;
    }
    function blur() {
      space.current = false;
      cancelDrag();
    }
    window.addEventListener('keydown', shortcut);
    window.addEventListener('keyup', release);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', shortcut);
      window.removeEventListener('keyup', release);
      window.removeEventListener('blur', blur);
    };
  });
  return (
    <div
      ref={area}
      tabIndex={-1}
      className={'canvas ' + (inspecting ? 'inspect hand' : tool) + (view.z < 0.75 ? ' compact-graph' : '')}
      style={{
        backgroundPosition: view.x + 'px ' + view.y + 'px',
        '--edit-scale': Math.min(2.6, Math.max(1, 1 / view.z)),
      }}
      onPointerDown={pointer}
      onPointerMove={movePointer}
      onPointerCancel={cancelDrag}
      onPointerUp={end}
    >
      <div
        className="world"
        style={{ transform: 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.z + ')' }}
      >
        <svg className="edges" width="1" height="1" aria-hidden="true">
          {edges.map((l, i) => {
            const a = byId.get(l.from),
              b = byId.get(l.to);
            const { path, arrow } = connector(a, b);
            const marked = selected.has(l.from) || selected.has(l.to);
            return (
              <g
                key={i}
                style={
                  comparison?.original && proposal?.removedLinks.some((e) => same(l, e))
                    ? { stroke: '#ff8989', strokeDasharray: '6 4', strokeWidth: 3 }
                    : !proposal && discussion && same(l, discussion)
                      ? { stroke: '#ffa061', filter: 'drop-shadow(0 0 3px #f4673544)' }
                      : variant?.added.some((e) => same(l, e))
                        ? { stroke: '#8ae2bd', strokeDasharray: '6 4' }
                        : undefined
                }
                className={marked ? 'lit' : ''}
              >
                <path d={path} fill="none" strokeWidth="2" />
                <path d={arrow} strokeWidth="2" fill="none" />
                <path
                  className="hit"
                  d={path}
                  stroke="transparent"
                  strokeWidth="17"
                  fill="none"
                  onPointerDown={(e) => {
                    if (tool === 'select' && !space.current && e.button === 0 && e.pointerType !== 'touch')
                      stop(e);
                  }}
                  onClick={() => !locked && tool === 'select' && modal({ type: 'edge', l })}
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
          <div className="nodeWrap" key={n.id} style={{ left: n.x, top: n.y }}>
            <div
              className={
                'node ' +
                (selected.has(n.id) ? 'chosen ' : '') +
                (discussion && [discussion.from, discussion.to].includes(n.id) ? 'discussed ' : '') +
                (start === n.id ? 'linking ' : '') +
                (variant?.fresh.includes(n.id) ? 'fresh' : '')
              }
              onPointerDown={(e) => pointer(e, n)}
              onDoubleClick={() => !locked && tool === 'select' && modal({ type: 'edit', n })}
              role="button"
              aria-description={[
                ...(variant?.fresh.includes(n.id) ? ['Новый узел'] : []),
                (kinds[n.kind] ?? kinds.function)[0],
                (n.file || 'Без файла') + (n.line ? ':' + n.line : ''),
              ].join(' · ')}
              title={title(n) + (n.file ? ' · ' + n.file : '')}
              data-object-id={n.id}
              aria-pressed={selected.has(n.id)}
              tabIndex={0}
              onKeyDown={(e) => {
                if (inspecting && (e.key === 'Enter' || e.key === ' ')) {
                  e.preventDefault();
                  return inspect(n);
                }
                if (e.target === e.currentTarget && e.key === 'Enter' && !locked) {
                  e.preventDefault();
                  if (tool === 'link') start && node(start) ? link(start, n.id) : setStart(n.id);
                  else modal({ type: 'edit', n });
                }
              }}
            >
              {variant?.fresh.includes(n.id) && (
                <span className="freshLabel" aria-hidden="true">
                  Новый узел
                </span>
              )}
              <i className="port leftport" />
              <i className="port rightport" />
              <div className="nodehead" aria-hidden="true">
                <Glyph tag kind={n.kind} />
              </div>
              <strong>{title(n)}</strong>
              <small aria-hidden="true">
                {n.file?.split('/').at(-1) || 'Без файла'}
                {n.line ? ':' + n.line : ''}
              </small>
            </div>
            {discuss &&
              !locked &&
              tool === 'select' &&
              !move &&
              !marquee &&
              selected.size === 1 &&
              selected.has(n.id) && (
                <button
                  className="nodeDiscuss"
                  aria-label={'Обсудить ' + title(n)}
                  onPointerDown={stop}
                  onClick={() => discuss({ from: n.id })}
                >
                  <MessageCircle />
                  Обсудить
                </button>
              )}
            {!inspecting && !proposal && (
              <button
                className="nodeEdit"
                title="Свойства узла"
                aria-label={'Изменить ' + title(n)}
                aria-description={n.file || undefined}
                onPointerDown={stop}
                onClick={() => modal({ type: 'edit', n })}
                disabled={locked}
              >
                <Pencil size={13} />
              </button>
            )}
          </div>
        ))}
        {preview.notes?.map((n) => (
          <div className="nodeWrap" key={n.id} style={{ left: n.x, top: n.y }}>
            <div
              role="button"
              tabIndex={0}
              aria-label={'Заметка ' + n.text}
              title={n.text}
              data-object-id={n.id}
              aria-pressed={selected.has(n.id)}
              className={'node memo' + (selected.has(n.id) ? ' chosen' : '')}
              onPointerDown={(e) => pointer(e, n)}
              onDoubleClick={() => !locked && tool === 'select' && setDraft(n)}
              onKeyDown={(e) => {
                if (e.target === e.currentTarget && e.key === 'Enter' && !locked) {
                  e.preventDefault();
                  setDraft(n);
                }
              }}
            >
              <span>{n.text}</span>
            </div>
            <button
              className="memoEdit"
              aria-label="Изменить заметку"
              aria-description={n.text}
              disabled={locked}
              onPointerDown={stop}
              onClick={() => setDraft(n)}
            >
              <Pencil />
            </button>
          </div>
        ))}
      </div>
      {marquee && <div className="marquee" style={marquee} />}
      <div className="canvasTitle" onPointerDown={(e) => e.stopPropagation()}>
        <h2>{graph.title}</h2>
        <small>
          {nodes.length} узл. · {edges.length} связ.{' '}
          {graph.sample ? ' · Пример' : graph.partial ? ' · Частичная карта' : ''}
        </small>
      </div>
      {!proposal && (
        <div className="float history" onPointerDown={(e) => e.stopPropagation()}>
          <IconBtn
            icon={Search}
            label="Найти узел или связь"
            disabled={locked && !inspecting}
            onClick={() => navigate()}
          />
          {!inspecting && (
            <>
              <IconBtn
                icon={Keyboard}
                label="Клавиши холста"
                disabled={locked}
                onClick={() => setDraft({ help: true })}
              />
              <IconBtn icon={Undo2} label="Отменить" disabled={locked || !canUndo} onClick={undo} />
              <IconBtn icon={Redo2} label="Повторить" disabled={locked || !canRedo} onClick={redo} />
            </>
          )}
        </div>
      )}
      {proposal ? (
        <Comparison item={proposal} answer={answer} {...comparison} />
      ) : inspecting ? null : (
        <>
          {tool === 'link' && (
            <div className="hint">
              {start && node(start) ? title(node(start)) + ' → выберите цель' : 'Выберите начало связи'}
            </div>
          )}
          {!locked && active && selected.size > 0 && tool === 'select' && !move && !marquee && (
            <div className="float selectionBar" onPointerDown={stop}>
              <b aria-live="polite">{selected.size}</b>
              {selected.size > 1 && (
                <>
                  <IconBtn
                    icon={AlignVerticalJustifyCenter}
                    label="Выровнять в ряд"
                    onClick={() => align(true)}
                  />
                  <IconBtn
                    icon={AlignHorizontalJustifyCenter}
                    label="Выровнять в столбец"
                    onClick={() => align(false)}
                  />
                  <span />
                </>
              )}
              {onContext && nodeIds.length > 0 && (
                <button
                  className="ctx"
                  aria-label="Добавить в контекст"
                  title="Добавить в контекст"
                  onClick={() => onContext(nodeIds)}
                >
                  <ListPlus />В контекст
                </button>
              )}
              <IconBtn icon={Copy} label="Дублировать" onClick={duplicate} />
              <IconBtn icon={Trash2} label="Удалить выделенное" onClick={() => remove(selected)} />
              <IconBtn icon={X} label="Снять выделение" onClick={() => choose([])} />
            </div>
          )}
          <div className="float tools" role="group" aria-label="Инструменты холста" onPointerDown={stop}>
            {[
              ['select', MousePointer2, 'Выбор'],
              ['box', MousePointerSquareDashed, 'Выделить рамкой'],
              ['hand', Hand, 'Перемещение холста'],
              ['link', Spline, 'Соединить узлы'],
            ].map(([name, icon, label]) => (
              <IconBtn
                key={name}
                icon={icon}
                label={label}
                active={tool === name}
                disabled={locked}
                onClick={() => mode(tool === name ? 'select' : name)}
              />
            ))}
            <span />
            <IconBtn icon={StickyNote} label="Добавить заметку" disabled={locked} onClick={addNote} />
            <button className="add" disabled={locked} onClick={addNode}>
              <Plus />
              Узел
            </button>
          </div>
        </>
      )}
      {mini && (!locked || inspecting) && (
        <MiniMap list={items(preview)} view={view} size={size} selection={selected} setView={setView} />
      )}
      {draft && !readOnly && !proposal && (
        <CanvasDialog
          draft={draft}
          close={() => setDraft(null)}
          submit={submitNote}
          remove={() => {
            remove(new Set([draft.id]));
            setDraft(null);
          }}
        />
      )}
      <div className="float zoom" role="group" aria-label="Масштаб и обзор" onPointerDown={stop}>
        <IconBtn icon={Minus} label="Уменьшить" onClick={() => zoom(0.82)} />
        <button onClick={() => zoom(1 / view.z)} title="Масштаб 100%">
          {Math.round(view.z * 100)}%
        </button>
        <IconBtn icon={Plus} label="Увеличить" onClick={() => zoom(1.2)} />
        <span />
        <IconBtn icon={Maximize} label="Вместить схему" onClick={() => fit()} />
        {(!locked || inspecting) && (
          <IconBtn icon={MapIcon} label="Мини-карта" active={mini} onClick={() => setMini(!mini)} />
        )}
      </div>
    </div>
  );
}
