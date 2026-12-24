import React, { useEffect, useId, useRef, useState } from 'react';
import {
  ArrowUpRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  GitFork,
  Unlink,
} from 'lucide-react';
import { title } from './state';
import './review-map.css';

const states = {
  extra: {
    icon: GitFork,
    title: 'Вне плана',
    hint: 'В коде есть прямая связь, которой нет в выбранном плане.',
  },
  missing: {
    icon: Unlink,
    title: 'Нет в снимке',
    hint: 'Связь предусмотрена планом. В этом снимке прямой связи не найдено.',
  },
  unknown: {
    icon: CircleHelp,
    title: 'Мало данных',
    hint: 'Сверьте имена и пути к файлам. Снимок может быть неполным.',
  },
  matched: {
    icon: CheckCircle2,
    title: 'По плану',
    hint: 'Эта связь есть и в плане, и в снимке. Срабатывание в конкретном сценарии требует проверки.',
  },
};

// Plan IDs and snapshot IDs differ, even for the same symbol. Only connect
// confirmed legs of an alternative path, never guesses from a partial map.
function sameSymbol(a, b) {
  if (a.file !== b.file) return false;
  if (a.kind === 'module' || b.kind === 'module') return a.kind === b.kind;
  return a.name === b.name;
}

function intermediate(row, rows) {
  if (row?.state !== 'extra') return;
  const incoming = new Map(
    rows.filter((r) => r.state === 'matched' && sameSymbol(r.to, row.to)).map((r) => [r.from.id, r]),
  );
  const first = rows.find(
    (r) => r.state === 'matched' && sameSymbol(row.from, r.from) && incoming.has(r.to.id),
  );
  if (first) return [first, incoming.get(first.to.id)];
}

const connection = (row) => title(row.from) + ' → ' + title(row.to);
const identifier = (row) => JSON.stringify([row.state, row.from.id, row.to.id]);

function Route({ row, via, continuation, selected, pick }) {
  const marker = useId();
  function node(n, position) {
    return (
      <button
        type="button"
        className={'rm-node rm-' + position}
        aria-label={'Связи узла ' + title(n) + (n.file ? ' · ' + n.file : '')}
        aria-pressed={selected === n}
        title={title(n) + (n.file ? ' · ' + n.file : '')}
        onClick={() => pick(selected === n ? null : n)}
      >
        <strong>{title(n)}</strong>
        <span>{n.file?.split('/').at(-1) || 'Без файла'}</span>
      </button>
    );
  }
  return (
    <div className="rm-scene" data-via={!!via}>
      <svg width="100%" height="100%" aria-hidden="true">
        <defs>
          {['direct', 'planned'].map((type) => (
            <marker
              key={type}
              id={marker + type}
              markerWidth="7"
              markerHeight="7"
              refX="6"
              refY="3.5"
              orient="auto"
            >
              <path className={'rm-' + type} d="M0 0 L6 3.5 L0 7 L1.6 3.5 Z" />
            </marker>
          ))}
        </defs>
        {!continuation && (
          <line
            x1="34%"
            y1="46"
            x2="66%"
            y2="46"
            className="rm-direct"
            markerEnd={'url(#' + marker + 'direct)'}
          />
        )}
        {via && (
          <g className="rm-planned" markerEnd={'url(#' + marker + 'planned)'}>
            <line x1="18%" y1="74" x2="33%" y2="132" />
            <line x1="67%" y1="132" x2="82%" y2="74" />
          </g>
        )}
      </svg>
      <span className="rm-tag">{states[row.state].title}</span>
      {node(row.from, 'from')}
      {via && node(via, 'via')}
      {node(continuation?.to ?? row.to, 'to')}
    </div>
  );
}

export function ReviewMap({ rows, site, onOpen, onSelectionChange }) {
  const picker = useRef();
  const [chosen, choose] = useState();
  const [focus, setFocus] = useState(null);
  const links = Object.keys(states).flatMap((key) => rows.filter((r) => r.state === key));
  const explicit = chosen && links.find((r) => identifier(r) === chosen);
  // If a later snapshot drops a shortcut, keep its two planned legs in view
  // instead of jumping to an unrelated first link. Never reuse old source data.
  const [route, remember] = useState([]);
  const previous =
    !explicit && links[0]?.state === 'matched'
      ? route.map((key) => links.find((r) => identifier(r) === key))
      : [];
  const showPath =
    previous[0] &&
    previous[1] &&
    !links.some((r) => r.from.id === previous[0].from.id && r.to.id === previous[1].to.id);
  const continuation = showPath ? previous[1] : null;
  const row = explicit || (continuation ? previous[0] : links[0]);
  const bypass = intermediate(row, links);
  const a = bypass && identifier(bypass[0]);
  const b = bypass && identifier(bypass[1]);
  useEffect(() => {
    if (a && b) remember([a, b]);
  }, [a, b]);
  if (!row) return null;
  const index = links.indexOf(row);
  const via = bypass?.[0].to ?? continuation?.from;
  const selected = [row.from, via, row.to, continuation?.to].find((n) => n && n === focus);
  const location = site?.(row);
  const { icon: Icon, hint } = states[row.state];
  const summary = bypass
    ? 'В коде два пути. План ведёт через ' +
      title(via) +
      ', но осталась и прямая связь. Проверьте, могут ли сработать оба пути.'
    : continuation
      ? 'Обе связи через ' + title(via) + ' есть в снимке. Прямая связь в этом снимке не обнаружена.'
      : hint;
  function select(next) {
    onSelectionChange?.();
    choose(identifier(links[(next + links.length) % links.length]));
    setFocus(null);
  }
  return (
    <section className="reviewMap" aria-label="Схема сверки" data-status={row.state}>
      <div className="rm-picker">
        <select
          ref={picker}
          value={index}
          aria-label="Связь для сверки"
          onChange={(event) => select(Number(event.target.value))}
        >
          {links.map((r, i) => (
            <option key={i} value={i}>
              {connection(r)} · {states[r.state].title}
            </option>
          ))}
        </select>
        {links.length > 1 && (
          <>
            <button type="button" aria-label="Предыдущая связь" onClick={() => select(index - 1)}>
              <ChevronLeft />
            </button>
            <span>
              {index + 1} / {links.length}
            </span>
            <button type="button" aria-label="Следующая связь" onClick={() => select(index + 1)}>
              <ChevronRight />
            </button>
          </>
        )}
      </div>
      <Route row={row} via={via} continuation={continuation} selected={selected} pick={setFocus} />
      {selected && (
        <div className="rm-related">
          <strong>
            {title(selected)} · {selected.file || 'Без файла'}
          </strong>
          {links.map((link, i) => {
            if (!sameSymbol(selected, link.from) && !sameSymbol(selected, link.to)) return null;
            return (
              <button
                type="button"
                key={i}
                aria-label={'На схеме · ' + connection(link)}
                title={link.from.file + ' → ' + link.to.file}
                aria-current={i === index}
                onClick={() => {
                  select(i);
                  picker.current.focus({ preventScroll: true });
                }}
              >
                {connection(link)}
              </button>
            );
          })}
        </div>
      )}
      <div className="rm-summary">
        <Icon size={17} aria-hidden="true" />
        <span role="status">{summary}</span>
        {location && onOpen && (
          <button
            type="button"
            title={location.file + ':' + location.line}
            aria-label={'Открыть ' + location.file + ', строка ' + location.line}
            onClick={() => onOpen(location)}
          >
            <span>{location.file.split('/').at(-1)}</span>:{location.line} <ArrowUpRight />
          </button>
        )}
      </div>
    </section>
  );
}
