import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Boxes,
  FileCode2,
  FlaskConical,
  FunctionSquare,
  GitFork,
  List,
  Minus,
  Plus,
  Workflow,
} from 'lucide-react';
import './impact-map.css';

type Report = Awaited<ReturnType<typeof import('../src/report.js').makeReport>>;
type Node = Report['graph']['nodes'][number];
type Edge = Report['graph']['edges'][number];
type View = 'calls' | 'modules';
type Time = 'combined' | 'before' | 'after';
type Props = {
  report: Report;
  open: (file: string, line: number, name?: string, before?: boolean) => void;
  selected?: string;
};
type Point = { x: number; y: number };

const label = { added: 'Добавлено', removed: 'Удалено', changed: 'Изменено', context: 'Без изменений' };
const action = { call: 'Вызов', import: 'Импорт', reexport: 'Реэкспорт' };
const mark = { added: '+', removed: '−', changed: '~', context: '' };
const cardWidth = 178,
  cardHeight = 86;
const short = (file: string) => file.split('/').at(-1)!;
const rank = (a: Node, b: Node) =>
  a.file.localeCompare(b.file) || a.start - b.start || a.id.localeCompare(b.id);

// Rank the union, then filter by revision at render time. A cycle is broken
// only for placement. Its return edge stays in the diagram.
export function impactLayout(graph: Report['graph'], view: View, viewport: number) {
  const edges = graph.edges.filter((edge) => (edge.kind === 'call') === (view === 'calls'));
  const links = edges.filter((e) => e.to !== null);
  const related = new Set(links.flatMap((e) => [e.from, e.to]));
  const nodes = graph.nodes.filter((n) =>
    view === 'modules'
      ? n.kind === 'module' || related.has(n.id)
      : related.has(n.id) ||
        (n.kind !== 'module' && (n.state !== 'context' || edges.some((e) => e.from === n.id))),
  );
  const left = new Map([...nodes].sort(rank).map((n) => [n.id, n]));
  const parents = new Map(nodes.map((n) => [n.id, new Set<string>()]));
  const children = new Map(nodes.map((n) => [n.id, new Set<string>()]));
  for (const { from, to } of links) {
    if (!to || !left.has(from) || !left.has(to) || from === to) continue;
    parents.get(to)!.add(from);
    children.get(from)!.add(to);
  }
  const layers: Node[][] = [];
  const column = new Map<string, number>();
  while (left.size) {
    const row = [...left.values()].filter((n) => !parents.get(n.id)!.size);
    if (!row.length) row.push(left.values().next().value!);
    for (const n of row) {
      left.delete(n.id);
      const x = column.get(n.id) ?? 0;
      (layers[x] ??= []).push(n);
      for (const to of children.get(n.id)!) {
        if (!left.has(to)) continue;
        parents.get(to)!.delete(n.id);
        column.set(to, Math.max(column.get(to) ?? 0, x + 1));
      }
    }
  }
  const count = layers.length;
  const width = Math.max(viewport, count * cardWidth + Math.max(0, count - 1) * 68 + 52);
  const height = Math.max(246, Math.max(0, ...layers.map((layer) => layer.length)) * 108 + 30);
  const stride = count > 1 ? (width - 52 - cardWidth) / (count - 1) : 0;
  const points = new Map<string, Point>();
  const branch = new Set(links.filter((edge) => edge.state === 'added').map((e) => e.to));
  layers.forEach((layer, i) => {
    layer.sort((a, b) => Number(branch.has(a.id)) - Number(branch.has(b.id)) || rank(a, b));
    layer.forEach((node, j) =>
      points.set(node.id, {
        x: count === 1 ? width / 2 : 26 + cardWidth / 2 + stride * i,
        y: height / 2 + (j - (layer.length - 1) / 2) * 108,
      }),
    );
  });
  return { nodes: layers.flat(), edges, points, width, height, stride };
}

function route(a: Point, b: Point, stride: number, offset: number) {
  const x1 = a.x + cardWidth / 2,
    x2 = b.x - cardWidth / 2 - 3;
  const y1 = a.y + offset,
    y2 = b.y + offset;
  if (b.x > a.x && b.x - a.x < stride * 1.5) {
    const bend = (x2 - x1) * 0.52;
    return {
      path: `M${x1} ${y1} C${x1 + bend} ${y1},${x2 - bend} ${y2},${x2} ${y2}`,
      x: (x1 + x2) / 2,
      y: (y1 + y2) / 2,
      end: x2,
      at: y2,
    };
  }
  const top = 12 + offset / 3;
  return {
    path: `M${x1} ${y1} q15 0 15 -15 V${top + 8} q0 -8 -8 -8 H${x2 - 7} q-8 0 -8 8 V${y2 - 15} q0 15 15 15`,
    x: (x1 + x2) / 2,
    y: top,
    end: x2,
    at: y2,
  };
}

function switcher<T extends string>(
  name: string,
  items: [T, string][],
  current: T,
  change: (value: T) => void,
) {
  return (
    <div className="im-switch" role="group" aria-label={name}>
      {items.map(([id, text]) => (
        <button type="button" key={id} aria-pressed={current === id} onClick={() => change(id)}>
          {text}
        </button>
      ))}
    </div>
  );
}

export function ImpactMap({ report, open, selected }: Props) {
  const { graph, testRun } = report;
  const noBaseline = report.limitations.includes('no_baseline');
  const [mode, setMode] = useState<View>(() => {
    const criterion = report.criteria?.changes.some((c) => c.file === selected);
    if (criterion && !graph.nodes.some((n) => n.file === selected && n.kind !== 'module')) return 'modules';
    return graph.edges.some((e) => e.kind === 'call' && e.to) ? 'calls' : 'modules';
  });
  const [time, setTime] = useState<Time>('combined');
  const [list, setList] = useState(false);
  const [mobileMap, setMobileMap] = useState(false);
  const [zoom, setZoom] = useState(1);
  const panel = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(760);
  useEffect(() => {
    const canvas = panel.current;
    if (!canvas) return;
    const observer = new ResizeObserver(() => setWidth(Math.min(1000, canvas.clientWidth)));
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);
  const layout = useMemo(() => impactLayout(graph, mode, width), [graph, mode, width]);
  // A large review can contain many unrelated files before the changed
  // assertion alphabetically. Open on its card without moving the page.
  useEffect(() => {
    const region = stage.current;
    const target = layout.nodes.find((n) => n.file === selected);
    if (!region || !target || !region.clientHeight) return;
    const point = layout.points.get(target.id)!;
    region.scrollTop = point.y * zoom - region.clientHeight / 2;
    region.scrollLeft = point.x * zoom - region.clientWidth / 2;
  }, [selected, layout, zoom, list, mobileMap]);
  const visible = (item: Node | Edge) => time === 'combined' || !!item[time];
  const nodes = layout.nodes.filter(visible);
  const edges = layout.edges.filter(visible);
  const names = new Map(
    graph.nodes.map((n) => {
      const tests = testRun.tests.filter((t) => t.file === n.file);
      const test = tests.length > 0 || /\.(?:test|spec)\./.test(n.file);
      const title =
        n.kind === 'module'
          ? short(n.file)
          : n.name === '<anonymous>'
            ? test && tests.length === 1
              ? tests[0].name
              : test
                ? 'Тест'
                : 'Функция'
            : n.name + '()';
      return [n.id, { title, test }] as const;
    }),
  );
  function source(item: Node | Edge) {
    const old = time === 'before' || !item.after;
    const target = (old ? item.before : item.after)!;
    return { file: target.file, line: 'line' in target ? target.line : target.start, old };
  }
  function visit(item: Node | Edge) {
    const { file, line, old } = source(item);
    const owner = 'from' in item ? graph.nodes.find((n) => n.id === item.from) : item;
    const name = owner?.name === '<anonymous>' ? names.get(owner.id)?.title : owner?.name;
    open(file, line, name, old);
  }
  const links = edges.filter((e) => e.to && layout.points.has(e.from) && layout.points.has(e.to));
  const groups = new Map<string, Edge[]>();
  for (const link of links) {
    const key = link.from + '→' + link.to;
    const group = groups.get(key) ?? [];
    group.push(link);
    groups.set(key, group);
  }
  function description(e: Edge) {
    const from = names.get(e.from)?.title ?? short(e.file);
    const to = e.to ? names.get(e.to)?.title : (e.dependency ?? 'Цель не определена');
    const { file, line } = source(e);
    return { from, to, text: `${action[e.kind]} ${from} → ${to}, ${label[e.state]}, ${file}:${line}` };
  }
  function card(n: Node) {
    const { title, test } = names.get(n.id)!;
    const { file, line } = source(n);
    const point = layout.points.get(n.id)!;
    const module = n.kind === 'module';
    const Icon = test ? FlaskConical : module ? FileCode2 : n.kind === 'class' ? Boxes : FunctionSquare;
    const type = test
      ? 'Тест'
      : module
        ? 'Модуль'
        : n.kind === 'class'
          ? 'Класс'
          : n.kind === 'method'
            ? 'Метод'
            : 'Функция';
    const text = `${type} ${title}, ${label[n.state]}, ${file}:${line}`;
    return (
      <button
        type="button"
        key={n.id}
        className="im-node"
        data-state={n.state}
        data-selected={file === selected}
        style={{
          left: point.x - cardWidth / 2,
          top: point.y - cardHeight / 2,
          width: cardWidth,
          height: cardHeight,
        }}
        title={text}
        aria-label={text}
        onClick={() => visit(n)}
      >
        <span className="im-kicker">
          <Icon aria-hidden="true" />
          {type}
          {n.state !== 'context' && (
            <span className="im-mark" aria-hidden="true">
              {mark[n.state]}
            </span>
          )}
        </span>
        <span className="im-name">{title}</span>
        <span className="im-path">
          <span>{module ? file : short(file)}</span>
          <span>:{line}</span>
        </span>
      </button>
    );
  }
  const hidden = edges.length - links.length;
  const priority = { added: 0, changed: 1, removed: 2, context: 3 };
  const ordered = [...edges].sort(
    (a, b) =>
      Number(!a.to) - Number(!b.to) ||
      priority[a.state] - priority[b.state] ||
      (layout.points.get(a.from)?.x ?? Infinity) - (layout.points.get(b.from)?.x ?? Infinity),
  );
  const limitation = graph.truncated
    ? 'Часть графа скрыта'
    : graph.limitations.includes('unresolved_call')
      ? 'Не все вызовы распознаны'
      : graph.incomplete
        ? 'Неполные данные'
        : '';
  const empty = !nodes.length && !edges.length;
  return (
    <section
      ref={panel}
      className="im-map"
      aria-label="Карта изменений"
      data-list={width <= 700 ? !mobileMap : list}
    >
      <div className="im-head">
        <div className="im-heading">
          <h2>{noBaseline ? 'Карта первого снимка' : 'Карта изменений'}</h2>
          <span title="Стрелки показывают связи в исходном коде. Факт выполнения проверяется отдельно.">
            Статический анализ{limitation && ' · ' + limitation}
          </span>
        </div>
        <button type="button" className="im-view-toggle" onClick={() => setMobileMap(!mobileMap)}>
          {mobileMap ? <List /> : <Workflow />}
          {mobileMap ? 'Список' : 'Схема'}
        </button>
        <div className="im-controls">
          {switcher<View>(
            'Уровень карты',
            [
              ['calls', 'Вызовы'],
              ['modules', 'Модули'],
            ],
            mode,
            (v) => {
              setMode(v);
              setZoom(1);
            },
          )}
          {!noBaseline &&
            switcher<Time>(
              'Снимок карты',
              [
                ['combined', 'Вместе'],
                ['before', 'До'],
                ['after', 'После'],
              ],
              time,
              setTime,
            )}
          <button
            className="im-list-toggle"
            type="button"
            aria-label="Список связей"
            title="Список связей"
            aria-pressed={list}
            onClick={() => setList(!list)}
          >
            {list ? <Workflow /> : <List />}
          </button>
        </div>
      </div>
      <div ref={stage} className="im-stage" role="region" aria-label="Схема связей" tabIndex={0}>
        {!nodes.length ? (
          <div className="im-empty">
            <GitFork />{' '}
            {empty ? 'Нет связей для этого вида' : 'Цели вызовов не определены. Откройте список.'}
          </div>
        ) : (
          <div className="im-frame" style={{ width: layout.width * zoom, height: layout.height * zoom }}>
            <div
              className="im-plane"
              style={{ width: layout.width, height: layout.height, transform: `scale(${zoom})` }}
            >
              <svg
                className="im-wires"
                width={layout.width}
                height={layout.height}
                aria-label="Направление связей"
              >
                {[...groups.values()].flatMap((group) =>
                  group.map((e, i) => {
                    const shift = (i - (group.length - 1) / 2) * Math.min(22, 52 / group.length);
                    const { path, x, y, end, at } = route(
                      layout.points.get(e.from)!,
                      layout.points.get(e.to!)!,
                      layout.stride,
                      shift,
                    );
                    const text = description(e).text;
                    return (
                      <g
                        className="im-link"
                        data-state={e.state}
                        key={e.id}
                        role="button"
                        tabIndex={0}
                        aria-label={text}
                        onClick={() => visit(e)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            visit(e);
                          }
                        }}
                      >
                        <title>{text}</title>
                        <path className="im-hit" d={path} />
                        <path className="im-curve" d={path} />
                        <path
                          d={`M${end - 8} ${at - 5} L${end + 1} ${at} L${end - 8} ${at + 5}Z`}
                          fill="currentColor"
                        />
                        {e.state !== 'context' && (
                          <g transform={`translate(${x},${y})`}>
                            <circle r="10" fill="currentColor" />
                            <text y=".35em" textAnchor="middle" fill="white">
                              {mark[e.state]}
                            </text>
                          </g>
                        )}
                      </g>
                    );
                  }),
                )}
              </svg>
              {nodes.map(card)}
            </div>
          </div>
        )}
      </div>
      <div className="im-list">
        {empty && <div className="im-empty">Нет связей для этого вида</div>}
        {ordered.map((edge) => {
          const { from, to, text } = description(edge);
          const { file, line } = source(edge);
          return (
            <button
              key={edge.id}
              type="button"
              aria-label={text}
              data-state={edge.state}
              onClick={() => visit(edge)}
            >
              <span className="im-pair">
                <span>{from}</span>
                <ArrowRight />
                <span>{to}</span>
              </span>
              <span className="im-list-meta">
                {action[edge.kind]} · {label[edge.state]} · {file}:{line}
              </span>
            </button>
          );
        })}
        {!!nodes.length && <h3>Узлы</h3>}
        {nodes.map((n) => (
          <button type="button" key={n.id} data-state={n.state} onClick={() => visit(n)}>
            <span>{names.get(n.id)?.title}</span>
            <span className="im-list-meta">
              {label[n.state]} · {n.file}:{source(n).line}
            </span>
          </button>
        ))}
      </div>
      <div className="im-foot">
        <div className="im-legend">
          {(['added', 'changed', 'removed', 'context'] as const).map((s) => (
            <span data-state={s} key={s}>
              <b>{mark[s]}</b>
              {label[s]}
            </span>
          ))}
        </div>
        {!!hidden && (
          <button
            type="button"
            className="im-extra"
            onClick={() => (width <= 700 ? setMobileMap(false) : setList(true))}
            title="Внешние и неразрешённые связи"
          >
            Ещё {hidden} в списке
          </button>
        )}
        <div className="im-zoom">
          <button
            type="button"
            aria-label="Уменьшить карту"
            disabled={zoom <= 0.6}
            onClick={() => setZoom(Math.max(0.6, Math.round(zoom * 10 - 2) / 10))}
          >
            <Minus />
          </button>
          <button type="button" aria-label="Сбросить масштаб" onClick={() => setZoom(1)}>
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            aria-label="Увеличить карту"
            disabled={zoom >= 1.8}
            onClick={() => setZoom(Math.min(1.8, Math.round(zoom * 10 + 2) / 10))}
          >
            <Plus />
          </button>
        </div>
      </div>
    </section>
  );
}
