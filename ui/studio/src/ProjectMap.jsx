import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, ChevronLeft, ChevronRight, Code2, FileCode2, Search, X } from 'lucide-react';
import { codeAt } from './workspace';
import { projectIndex, vicinity, focusPlan } from './project-graph';
import './project-map.css';

const kinds = { call: 'Вызов', import: 'Импорт', reexport: 'Реэкспорт' };
const limits = {
  cpp_includes: 'для C и C++ видны подключения #include без учёта условий сборки и вызовов функций',
  python_imports: 'в Python учитываются простые локальные импорты без анализа вызовов',
  file_structure: 'часть файлов показана без анализа связей',
  github_tree: 'GitHub вернул только часть дерева репозитория',
  excluded_files: 'часть файлов исключена',
  file_limit: 'достигнут лимит файлов или объёма',
  graph_limit: 'достигнут лимит анализа',
  analysis_failed: 'анализ прерван',
  syntax_error: 'есть ошибки синтаксиса',
  partial_config: 'часть настроек TypeScript недоступна, локальные импорты могут выглядеть внешними',
  conflicting_exports: 'есть неоднозначные экспорты',
  unresolved_call: 'есть нераспознанные вызовы',
  unresolved_import: 'есть нераспознанные импорты',
};
const pathName = (path) => path || 'Без файла';
const basename = (path) => pathName(path).split('/').at(-1);
const label = (n) => (n.kind === 'module' ? basename(n.file) : n.name);
const weight = (file) => file.incoming.length + file.outgoing.length + file.inside.length;

function Pages({ rows, size, children }) {
  const [offset, move] = useState(0);
  const start = offset < rows.length ? offset : 0;
  return (
    <>
      {rows.slice(start, start + size).map(children)}
      {rows.length > size && (
        <div className="pmPages">
          <button aria-label="Предыдущие" disabled={!start} onClick={() => move(start - size)}>
            <ChevronLeft />
          </button>
          <small>
            {start + 1}–{Math.min(rows.length, start + size)} из {rows.length}
          </small>
          <button
            aria-label="Следующие"
            disabled={start + size >= rows.length}
            onClick={() => move(start + size)}
          >
            <ChevronRight />
          </button>
        </div>
      )}
    </>
  );
}

// A folder arrow can stand for many imports and calls. Keep each occurrence
// addressable, including identical source and target names on different lines.
function CrossLinks({ groups, routes, onPick, clear }) {
  const [picked, choose] = useState(0);
  const route = routes[picked] ?? routes[0];
  const name = (g) => (g.paths.length > 1 ? g.label : pathName(g.paths[0]));
  return (
    <details className="crossLinks">
      <summary>Из чего складываются стрелки</summary>
      <select
        aria-label="Направление на карте"
        value={picked}
        onChange={(e) => {
          choose(Number(e.target.value));
          clear();
        }}
      >
        {routes.map(({ from, to, count }, i) => (
          <option value={i} key={i}>
            {name(groups[from])} → {name(groups[to])} · {count}
          </option>
        ))}
      </select>
      <Pages rows={route.edges} size={5} key={picked}>
        {(edge, i) => (
          <button className="crossRef" key={i} onClick={() => onPick(edge)}>
            <span>
              {kinds[edge.kind]} · {label(edge.from)} → {label(edge.to)}
            </span>
            <small>
              {pathName(edge.from.file)}
              {edge.line ? ' · ' + edge.line : ''} → {pathName(edge.to.file)}
            </small>
          </button>
        )}
      </Pages>
    </details>
  );
}

// A source read always goes through Studio's authenticated snapshot checks.
// A stale response is never presented under a newer file name or line number.
function Source({ target, live, graph, close, selectLink }) {
  const { node, edge } = target;
  const [body, show] = useState();
  const [full, expand] = useState(false);
  const element = useRef(null);
  const file = node.file;
  const line = edge?.line ?? node.line ?? 1;
  useEffect(() => {
    const ctrl = new AbortController();
    async function read() {
      const code = live
        ? (await codeAt(live, { file, line }, undefined, ctrl.signal)).code
        : graph.files?.[file];
      if (ctrl.signal.aborted) return;
      if (typeof code !== 'string' && !node.code) {
        show({ error: 'В этом снимке нет исходного кода.' });
        return;
      }
      const first = typeof code === 'string' ? 1 : (node.line ?? 1);
      const lines = (code ?? node.code).split(/\r\n|[\r\n\u2028\u2029]/);
      const start = Math.max(0, line - first - 3);
      show({
        start: first + start,
        lines: lines.slice(start, line - first + 4),
        text: code,
        truncated: start > 0 || lines.length > line - first + 4,
      });
    }
    read().catch((err) => {
      if (!ctrl.signal.aborted) show({ error: err.message });
    });
    return () => ctrl.abort();
  }, [live, graph, file, line, node]);
  useEffect(() => {
    if (body) element.current?.scrollIntoView({ block: 'nearest' });
  }, [body]);
  return (
    <section className="pmSource" aria-label="Участок кода" ref={element}>
      <div>
        <strong>
          {pathName(file)}
          {(edge?.line || node.line) && ' · ' + line}
        </strong>
        <button aria-label="Закрыть код" onClick={close}>
          <X />
        </button>
      </div>
      {edge && (
        <small>
          {kinds[edge.kind]} · {label(node)} →{' '}
          {edge.to ? label(edge.to) : edge.dependency || 'не определено'}
          {!edge.line && ' · показано объявление'}
        </small>
      )}
      {!body ? (
        <p>Читаем снимок…</p>
      ) : body.error ? (
        <p>{body.error}</p>
      ) : full ? (
        <pre className="pmWhole" tabIndex={0}>
          {body.text}
        </pre>
      ) : (
        <pre>
          {body.lines.map((s, i) => (
            <span key={i} className={body.start + i === line ? 'pmHot' : ''}>
              <i>{body.start + i}</i>
              {s}
              {'\n'}
            </span>
          ))}
        </pre>
      )}
      {body?.truncated && typeof body.text === 'string' && (
        <button className="soft" aria-expanded={full} onClick={() => expand(!full)}>
          {full ? 'К фрагменту' : 'Показать весь файл'}
        </button>
      )}
      {selectLink && (
        <button className="soft" onClick={selectLink}>
          На холст с этой связью <ArrowRight />
        </button>
      )}
    </section>
  );
}

function Relations({ title, rows, side, go, inspect }) {
  const incoming = side === 'incoming';
  return (
    <section className={'pmRelations pm-' + side}>
      <h3>
        {title} <span>{rows.length}</span>
      </h3>
      {!rows.length && <small>Связей не найдено</small>}
      <Pages rows={rows} size={4}>
        {(edge, i) => {
          const node = incoming ? edge.from : edge.to;
          const name = node ? label(node) : edge.dependency || 'Не определено';
          const detail = node
            ? pathName(node.file)
            : edge.dependency
              ? 'В снимке нет однозначной цели'
              : 'Цель неизвестна';
          const route = label(edge.from) + ' → ' + (edge.to ? label(edge.to) : name);
          return (
            <div className="pmRelation" key={i}>
              <button disabled={!node} title={detail} onClick={() => go(node.file, node.id)}>
                <b>{side === 'inside' ? route : name}</b>
                <small>
                  {kinds[edge.kind]} · {detail}
                </small>
              </button>
              <button
                className="pmLine"
                title={route}
                aria-label={'Код · ' + route + (edge.line ? ' · ' + edge.line : '')}
                onClick={() => inspect(edge.from, edge)}
              >
                {edge.line ? 'L' + edge.line : <Code2 />}
              </button>
            </div>
          );
        }}
      </Pages>
    </section>
  );
}

function Inventory({ files, query, go, focus }) {
  const term = query.trim().toLowerCase();
  const rows = useMemo(() => {
    const entries = [];
    for (const file of files) {
      if (!term || pathName(file.path).toLowerCase().includes(term)) entries.push({ file });
      if (term)
        for (const node of file.nodes) {
          if (node.kind !== 'module' && node.name.toLowerCase().includes(term))
            entries.push({ file, node });
        }
    }
    return entries;
  }, [files, term]);
  return (
    <section className="pmInventory">
      <h3>
        {term ? 'Результаты поиска' : 'Все файлы'} <span>{rows.length}</span>
      </h3>
      {!rows.length && <p>Совпадений нет. Проверьте путь или имя символа.</p>}
      <Pages rows={rows} size={12} key={term}>
        {({ file, node }) => {
          const targets = new Set(file.outgoing.map((e) => e.to?.file).filter(Boolean));
          const first = targets.values().next().value;
          return (
            <button
              key={JSON.stringify([file.path, node?.id])}
              onClick={() => go(file.path, node?.id)}
              aria-current={focus === file && !node ? 'true' : undefined}
            >
              {node ? <Code2 /> : <FileCode2 />}
              <span>
                <b>{node ? node.name : pathName(file.path)}</b>
                <small>
                  {node
                    ? pathName(file.path) + ' · ' + (node.line ?? 'без строки')
                    : 'Входящие ' +
                      file.incoming.length +
                      ' · Исходящие ' +
                      file.outgoing.length +
                      ' · Внутри ' +
                      file.inside.length}
                </small>
              </span>
              {!node && first && (
                <small className="pmDest" title={first}>
                  → {basename(first)}
                  {targets.size > 1 && ' +' + (targets.size - 1)}
                </small>
              )}
              <ChevronRight />
            </button>
          );
        }}
      </Pages>
    </section>
  );
}

function SnapshotOrigin({ folder }) {
  if (!folder.github) return folder.project + ' · Снимок папки до перезагрузки';
  const { project, branch, commit } = folder;
  const repo = project.split('/').map(encodeURIComponent).join('/');
  return (
    <>
      {project}
      {branch && (
        <>
          {' '}
          · <bdi>{branch}</bdi>
        </>
      )}{' '}
      ·{' '}
      <a
        href={`https://github.com/${repo}/commit/${commit}`}
        target="_blank"
        rel="noopener noreferrer"
        style={{ color: 'inherit' }}
        title="Открыть коммит на GitHub"
      >
        {commit.slice(0, 7)} ↗
      </a>
      {' · До перезагрузки · Без запуска тестов'}
    </>
  );
}

export function ProjectMap({ live, sourceError, fallback, onPlan, overview }) {
  const graph = live?.rawGraph ?? fallback;
  const index = projectIndex(graph);
  const files = useMemo(
    () => [...index.files.values()].sort((a, b) => weight(b) - weight(a) || a.path.localeCompare(b.path)),
    [index],
  );
  const [picked, pick] = useState({});
  const [query, search] = useState('');
  const [layer, filter] = useState('all');
  const [source, read] = useState(null);
  const top = useRef(null);
  const file = index.files.get(picked.path) ?? files[0];
  const symbol = index.symbols.get(picked.id);
  const links = useMemo(() => file && vicinity(file, symbol, layer), [file, symbol, layer]);
  const local = !!live?.rawGraph;
  const fragment = useMemo(
    () => local && file && focusPlan(live.plan.source, file, symbol, links),
    [local, live, file, symbol, links],
  );
  const active = source?.graph === graph && !sourceError ? source : null;
  const go = (path, id) => {
    pick({ path: path || '', id });
    read(null);
    search('');
    // Clearing search also remounts the diagram. Bring the selected file into
    // view after layout, including on phones where the columns stack.
    requestAnimationFrame(() =>
      top.current?.querySelector('.pmFocus')?.scrollIntoView({ block: 'center' }),
    );
  };
  const inspect = (node, edge) => read({ node, edge, graph });
  const inventory = <Inventory files={files} query={query} go={go} focus={file} />;
  const key = JSON.stringify([file?.path, symbol?.id, layer]);
  const reasons = (graph.limitations ?? []).map((k) => limits[k] || k);
  const take = local && !sourceError && onPlan;
  const link = active?.edge;
  const entry =
    take && link?.to && link.from !== link.to && focusPlan(live.plan.source, file, symbol, links, link);
  const origin = live?.folder ? (
    <SnapshotOrigin folder={live.folder} />
  ) : local ? (
    'Снимок проекта'
  ) : graph.sample || graph.files ? (
    'Учебный пример'
  ) : (
    'Текущая схема'
  );
  return (
    <div className="projectMap" ref={top}>
      <div className="pmBody">
        <small>{origin}</small>
        <div className="pmHeader">
          <h1>Карта проекта</h1>
          <span>
            Файлы · {files.length}
            {live?.sourceFiles != null && ' из ' + live.sourceFiles}
          </span>
        </div>
        {graph.limitations?.includes('cpp_includes') && (
          <p>
            В C и C++ стрелка ведёт от файла к заголовку из #include. Вызовы функций и содержимое бинарных
            ресурсов не анализируются.
          </p>
        )}
        {graph.limitations?.includes('file_structure') && (
          <p>
            Для файлов без анализатора доступны просмотр кода и перенос на холст. Отсутствие стрелок не
            исключает зависимостей.
          </p>
        )}
        {graph.limitations?.includes('python_imports') && (
          <p>
            В Python показаны простые локальные импорты. Динамические импорты и вызовы функций не
            анализируются.
          </p>
        )}
        <details className="pmCoverage">
          <summary>
            {index.partial || sourceError
              ? 'Неполный снимок'
              : local
                ? 'Статический анализ'
                : 'Связи на схеме'}{' '}
            · Внешние {index.external} · Не определено {index.unknown}
          </summary>
          <p>
            {local
              ? 'Счётчики учитывают внутренние связи. В импорты входят реэкспорты и подключения #include. Выполнение не проверялось.'
              : 'Обзор содержит связи этой схемы. Чтобы увидеть файлы, откройте проект с GitHub.'}
          </p>
          {!!reasons.length && <p>Ограничения · {reasons.join(', ')}.</p>}
        </details>
        <div className="pmSearch">
          <Search size={16} />
          <input
            type="search"
            aria-label="Поиск по всему проекту"
            value={query}
            onChange={(e) => search(e.target.value)}
            placeholder="Найти файл или функцию во всём проекте"
          />
        </div>
        {!query.trim() &&
          overview?.({
            index,
            graph,
            files,
            go,
            file,
            layer,
            crossLinks: ({ key, groups, routes }) => (
              <CrossLinks
                key={key}
                groups={groups}
                routes={routes}
                clear={() => read(null)}
                onPick={(edge) => {
                  go(edge.from.file, edge.from.id);
                  inspect(edge.from, edge);
                }}
              />
            ),
          })}
        {query.trim() ? (
          inventory
        ) : file ? (
          <>
            <div className="pmFilters" role="group" aria-label="Тип связей">
              {[
                ['all', 'Все'],
                ['call', 'Вызовы · ' + index.calls],
                ['import', 'Импорты · ' + index.imports],
              ].map(([k, name]) => (
                <button
                  key={k}
                  aria-pressed={layer === k}
                  onClick={() => {
                    filter(k);
                    read(null);
                  }}
                >
                  {name}
                </button>
              ))}
            </div>
            <div className="pmFlow" key={key}>
              <Relations side="incoming" title="Входящие" rows={links.incoming} {...{ go, inspect }} />
              <section className="pmFocus" aria-label="В фокусе">
                <small>{symbol ? 'Символ' : 'Файл'}</small>
                <b>{symbol ? symbol.name : basename(file.path)}</b>
                {file.path && <small>{file.path}</small>}
                {symbol && <button onClick={() => go(file.path)}>Весь файл</button>}
                {live?.folder && !sourceError && (
                  <button onClick={() => inspect(symbol ?? file.nodes[0])}>Посмотреть код</button>
                )}
                {take && (
                  <button
                    className="pmTake"
                    disabled={!fragment.editable}
                    onClick={() => onPlan(fragment.graph)}
                  >
                    На холст <ArrowRight />
                  </button>
                )}
                {take && !fragment.editable && <small>Проверьте длину имён и пути файлов.</small>}
                {take && fragment.clipped && <small>Фрагмент ограничен 60 узлами и 100 связями.</small>}
              </section>
              <Relations side="outgoing" title="Исходящие" rows={links.outgoing} {...{ go, inspect }} />
            </div>
            {active && (
              <Source
                key={JSON.stringify([active.node.id, link?.line])}
                target={active}
                live={live}
                graph={graph}
                close={() => read(null)}
                selectLink={entry?.editable ? () => onPlan(entry.graph) : undefined}
              />
            )}
            {!!links.inside.length && (
              <Relations
                key={'inside' + key}
                side="inside"
                title="Внутри файла"
                rows={links.inside}
                {...{ go, inspect }}
              />
            )}
            <details className="pmSymbols" key={'symbols' + key}>
              <summary>Объявления · {file.nodes.length}</summary>
              <Pages rows={file.nodes} size={10}>
                {(node) => (
                  <div key={node.id} className="pmRelation">
                    <button onClick={() => go(file.path, node.id)}>
                      <b>{label(node)}</b>
                    </button>
                    <button
                      className="pmLine"
                      aria-label={'Код · ' + label(node)}
                      onClick={() => inspect(node)}
                    >
                      {node.line ? 'L' + node.line : <Code2 />}
                    </button>
                  </div>
                )}
              </Pages>
            </details>
            {inventory}
          </>
        ) : (
          <p>В этом снимке нет файлов для обзора.</p>
        )}
      </div>
    </div>
  );
}
