import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { diffLines } from 'diff';
import { ChevronDown, ChevronUp, FileCode2, FlaskConical, Search } from 'lucide-react';
import type { Sources } from '../src/api.js';
import type { Plan } from '../src/plan.js';
import './source.css';

type Row = { old?: number; current?: number; text: string };
const pageSize = 250;

function lines(text: string) {
  return text ? text.replace(/\n$/, '').split('\n').map(s => s.replace(/\r$/, '')) : [];
}

export function changes(before: string, after: string) {
  // Bound the cost of comparing large rewrites. If the budget is exceeded,
  // keep both complete versions instead of silently omitting changed lines.
  const chunks = diffLines(before, after, { timeout: 100, maxEditLength: 2000 });
  const rows: Row[] = [];
  let old = 0, current = 0, added = 0, removed = 0;
  for (const part of chunks ?? [
    { value: before, added: false, removed: true },
    { value: after, added: true, removed: false },
  ]) {
    for (const text of lines(part.value)) {
      if (part.added) added++;
      if (part.removed) removed++;
      rows.push({ text, old: part.added ? undefined : ++old, current: part.removed ? undefined : ++current });
    }
  }
  return { rows, added, removed, fallback: !chunks };
}

const tokens = /(\/\/.*|'[^']*'|"[^"]*"|`[^`]*`|\b(?:export|import|from|const|let|var|interface|type|async|await|function|class|return|if|else|throw|new|for|of|readonly|this|true|false|null|undefined)\b|\b\d+(?:\.\d+)?\b)/g;

export function highlight(text: string) {
  if (text.length > 2000) return text;
  return text.split(tokens).map((token, i) => {
    if (!(i % 2)) return token;
    const type = token.startsWith('//') ? 'comment' : /^['"`]/.test(token) ? 'string'
      : /^\d/.test(token) ? 'number' : 'keyword';
    return <span className={`src-${type}`} key={i}>{token}</span>;
  });
}

function matches(files: Sources, paths: string[], method: string) {
  const hits: { path: string; line: number; column: number; dotted: boolean }[] = [];
  for (const path of paths) {
    const source = files.after[path];
    if (typeof source !== 'string' || !source.includes(method)) continue;
    const rows = lines(source);
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      let column = row.indexOf(method);
      while (column !== -1) {
        const end = column + method.length;
        if (!/[\w$]/.test(row[column - 1] ?? '') && row.slice(end).trimStart().startsWith('(')) {
          hits.push({ path, line: i + 1, column, dotted: row[column - 1] === '.' });
          if (hits.length === 1000) return hits;
        }
        column = row.indexOf(method, end);
      }
    }
  }
  // Prefer object.method(...) over method declarations, without claiming execution.
  return hits.sort((a, b) => Number(b.dotted) - Number(a.dotted));
}

export function Source({ files, plan }: { files: Sources; plan: Plan }) {
  const method = plan.point.split('.').at(-1)!;
  const { paths, hits, count } = useMemo(() => {
    const paths = [...new Set([...Object.keys(files.before), ...Object.keys(files.after)])];
    const changed = (p: string) => files.before[p] !== files.after[p];
    paths.sort((a, b) => Number(changed(b)) - Number(changed(a)) || a.localeCompare(b));
    return { paths, hits: matches(files, paths, method), count: paths.filter(changed).length };
  }, [files, method]);

  const [selected, select] = useState('');
  const [match, setMatch] = useState(-1);
  const [page, setPage] = useState<number>();
  const hit = hits[match];
  const path = hit?.path || (paths.includes(selected) ? selected : '') ||
    (count ? paths[0] : hits[0]?.path ?? paths[0]);
  const before = Object.hasOwn(files.before, path) ? files.before[path] : undefined;
  const after = Object.hasOwn(files.after, path) ? files.after[path] : undefined;
  const { rows, added, removed, fallback } = useMemo(() => changes(before ?? '', after ?? ''), [before, after]);
  const editor = useRef<HTMLDivElement>(null);
  const focus = hit ? rows.findIndex(row => row.current === hit.line)
    : rows.findIndex(row => !row.old || !row.current);
  const start = page ?? Math.floor(Math.max(focus, 0) / pageSize) * pageSize;
  const end = Math.min(start + pageSize, rows.length);

  useLayoutEffect(() => {
    const box = editor.current;
    if (!box) return;
    const row = box.querySelector<HTMLElement>('[data-focus]');
    box.scrollTop = row ? row.offsetTop - box.clientHeight / 2 + row.clientHeight / 2 : 0;
    const mark = box.querySelector('mark');
    box.scrollLeft = mark ? mark.offsetLeft - box.clientWidth / 2 : 0;
  }, [path, match, start, focus]);

  function openFile(name: string) {
    select(name);
    setMatch(-1);
    setPage(undefined);
  }
  function search(index: number) {
    setMatch(hits.length ? (index + hits.length) % hits.length : 0);
    setPage(undefined);
  }

  if (!paths.length) return <section className="src-panel">В снимках нет исходников.</section>;
  return <section className="src-panel" aria-label="Исходный код">
    <div className="src-head">
      <div>
        <h2>Исходный код</h2>
        <p>От утверждения плана до запуска · {count ? `изменено ${count} из ${paths.length}` : 'без изменений'}</p>
      </div>
      <div className="src-actions">
        <button type="button" disabled={!paths.includes(plan.testFile)} title={plan.testFile}
          onClick={() => openFile(plan.testFile)}><FlaskConical size={16}/>К тесту</button>
        <button type="button" onClick={() => search(match + 1)}>
          <Search size={16}/>Найти <code>{method}()</code>
        </button>
      </div>
    </div>
    {match >= 0 && <div className="src-results">
      <span>Поиск по тексту на момент запуска. Совпадение не доказывает вызов.</span>
      <strong aria-live="polite">{hit ? `${match + 1} / ${hits.length}${hits.length === 1000 ? '+' : ''}` : 'Нет совпадений'}</strong>
      {hits.length > 1 && <>
        <button type="button" aria-label="Предыдущее совпадение" onClick={() => search(match - 1)}><ChevronUp size={16}/></button>
        <button type="button" aria-label="Следующее совпадение" onClick={() => search(match + 1)}><ChevronDown size={16}/></button>
      </>}
    </div>}
    <div className="src-code">
      <div className="src-toolbar">
        <label title={path}>
          <FileCode2 size={17}/><span>{path}</span><ChevronDown size={15}/>
          <select aria-label="Выбрать файл" value={path} onChange={event => openFile(event.target.value)}>
            {paths.map(name => <option key={name} value={name}>
              {files.before[name] !== files.after[name] ? '● ' : ''}{name}
            </option>)}
          </select>
        </label>
        {before === undefined ? 'Добавлен' : after === undefined ? 'Удалён' : before === after ? 'Без изменений' : ''}
        {fallback ? 'Полная замена' : before !== after && <>
          <span className="src-plus">+{added}</span><span className="src-minus">−{removed}</span>
        </>}
      </div>
      <div className="src-scroll" ref={editor} tabIndex={0} aria-label={path}>
        <div className="src-lines">
          {rows.slice(start, end).map((row, i) => {
            const active = focus === i + start;
            const kind = !row.old ? 'add' : !row.current ? 'remove' : 'same';
            return <div key={i + start} className={`src-row src-${kind}`} data-focus={active || undefined}>
              <span aria-hidden="true">{row.old}</span>
              <span aria-hidden="true">{row.current}</span>
              <span>{kind === 'add' ? '+' : kind === 'remove' ? '−' : ''}</span>
              <code>{active && hit ? <>
                {highlight(row.text.slice(0, hit.column))}<mark>{method}</mark>{highlight(row.text.slice(hit.column + method.length))}
              </> : highlight(row.text)}</code>
            </div>;
          })}
          {!rows.length && <div className="src-empty">Пустой файл</div>}
        </div>
      </div>
      {rows.length > pageSize && <div className="src-pages">
        <button type="button" disabled={!start} onClick={() => setPage(start - pageSize)}>Назад</button>
        {start + 1}–{end} из {rows.length}
        <button type="button" disabled={end === rows.length} onClick={() => setPage(end)}>Далее</button>
      </div>}
    </div>
  </section>;
}
