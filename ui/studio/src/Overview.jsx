import React, { useMemo, useState, useId, useRef, useLayoutEffect } from 'react';
import { ArrowLeft, ChevronRight, FolderOpen } from 'lucide-react';
import { overview, position } from './overview';
import './overview.css';

export function Overview({ index, files, go, file, layer, crossLinks, title = 'Связи файлов' }) {
  const id = useId();
  const [trail, drill] = useState([]);
  const [hover, mark] = useState(null);
  const current = trail.at(-1);
  const diagram = useMemo(
    () =>
      overview(
        current ? current.paths.filter((p) => index.files.has(p)) : files.map((f) => f.path),
        index.edges,
        layer,
      ),
    [current, index, files, layer],
  );
  const canvas = useRef(null);
  const [available, resize] = useState(0);
  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const watch = new ResizeObserver(() => resize(el.clientWidth));
    watch.observe(el);
    resize(el.clientWidth);
    return () => watch.disconnect();
  }, [files.length < 2]);
  const { groups, routes, width, height, box } = position(diagram, available);
  const hidden = groups.reduce((sum, group) => sum + (group.internal ?? 0), 0);
  const active = hover ?? groups.findIndex((g) => g.paths.includes(file?.path));
  function focus(g) {
    if (g.paths.length === 1) go(g.paths[0]);
    else drill([...trail, g]);
    mark(null);
  }
  if (files.length < 2) return null;
  return (
    <section className="architectureOverview" aria-label="Общая схема зависимостей">
      <div className="overviewHeading">
        {current ? (
          <button
            className="link"
            onClick={() => {
              mark(null);
              drill(trail.slice(0, -1));
            }}
          >
            <ArrowLeft />
            {current.label}
          </button>
        ) : (
          <strong>{title}</strong>
        )}
        <span>
          {hidden
            ? 'Внутри групп · ' +
              hidden +
              ' · Между группами · ' +
              routes.reduce((sum, route) => sum + route.count, 0)
            : 'Направления · ' + routes.length}{' '}
          · {layer === 'all' ? 'все связи' : layer === 'call' ? 'вызовы' : 'импорты'}
        </span>
      </div>
      <div ref={canvas} className="atlasScroll">
        <div className="atlasGraph" style={{ width, height }} data-small={box < 120}>
          <svg width={width} height={height} aria-hidden="true">
            <defs>
              {['out', 'in', 'dim'].map((dir) => (
                <marker
                  key={dir}
                  id={id + dir}
                  markerWidth="7"
                  markerHeight="7"
                  refX="6"
                  refY="3.5"
                  orient="auto"
                >
                  <path className={dir} d="M0 0 L6 3.5 L0 7 L1.6 3.5 Z" />
                </marker>
              ))}
            </defs>
            {routes.map(({ from, to, count, d }, i) => {
              const dir = from === active ? 'out' : to === active ? 'in' : 'dim';
              return (
                <path className={dir} key={i} d={d} markerEnd={'url(#' + id + dir + ')'}>
                  <title>
                    {groups[from].label} → {groups[to].label} · {count}
                  </title>
                </path>
              );
            })}
          </svg>
          {groups.map((g, i) => {
            const many = g.paths.length > 1;
            const item = index.files.get(g.paths[0]);
            const label = many ? g.label : g.paths[0].split('/').pop() || 'Без файла';
            const selected = g.paths.includes(file?.path);
            return (
              <button
                key={i}
                style={{ left: g.x, top: g.y, width: box }}
                title={many ? label : g.paths[0]}
                aria-label={(many ? 'Раскрыть группу ' : 'Связи файла ') + (many ? label : g.paths[0])}
                aria-pressed={selected}
                data-highlight={i === active}
                onMouseEnter={() => mark(i)}
                onMouseLeave={() => mark(null)}
                onFocus={() => mark(i)}
                onBlur={() => mark(null)}
                onClick={() => focus(g)}
              >
                {many && <FolderOpen />}
                <span>
                  <b>{label}</b>
                  <small>
                    {many
                      ? g.internal
                        ? 'Связи · ' + g.internal
                        : 'Файлы · ' + g.paths.length
                      : g.paths[0].includes('/')
                        ? g.paths[0].slice(0, g.paths[0].lastIndexOf('/'))
                        : 'Узлы · ' + item.nodes.length}
                  </small>
                </span>
                {many && <ChevronRight />}
              </button>
            );
          })}
        </div>
      </div>
      <div className="atlasLegend">
        <span>Входящие</span>
        <span>Исходящие</span>
        <small>
          {groups.some((g) => g.paths.length > 1)
            ? 'Выберите группу, чтобы увидеть файлы'
            : 'Выберите файл для разбора связей'}
        </small>
      </div>
      {!!routes.length && crossLinks?.({ groups, routes, key: JSON.stringify([layer, current?.paths]) })}
    </section>
  );
}
