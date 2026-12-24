import type { Graph, GraphNode } from '../../../src/graph-core.js';

export const python = /\.pyi?$/i;

// Only a complete, single-line statement is eligible. Track strings on every
// other line too, so examples in docstrings never become dependencies.
function* statements(text: string) {
  let quote = '';
  let continued = false;
  let number = 0;
  for (const line of text.split(/\r\n|[\r\n\u2028\u2029]/)) {
    number++;
    const eligible = !quote && !continued && line.length <= 4096;
    continued = false;
    let end = line.length;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '\\') {
        continued = ++i === line.length;
      } else if (quote) {
        if (line.startsWith(quote, i)) {
          i += quote.length - 1;
          quote = '';
        }
      } else if (ch === '#') {
        end = i;
        break;
      } else if (ch === '"' || ch === "'") {
        quote = line.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch;
        i += quote.length - 1;
      }
    }
    if (eligible && !quote && !continued) {
      const match = /^(?:from\s+(\S+)\s+)?import\s+(.+)$/.exec(line.slice(0, end).trim());
      if (match) yield { base: match[1], list: match[2], line: number };
    }
  }
}

const identifier = /^[_\p{ID_Start}]\p{ID_Continue}*$/u;
const dotted = (name: string) => name.split('.').every((part) => identifier.test(part));
type Index = Map<string, GraphNode | null>;
function register(index: Index, name: string, node: GraphNode) {
  index.set(name, index.has(name) ? null : node);
}

// A matching leaf is insufficient if an ancestor is ambiguous or an
// ordinary module rather than a package. Missing ancestors may be namespaces.
function resolve(index: Index, key: string) {
  const target = index.get(key);
  if (!target) return;
  for (let slash = key.indexOf('/'); slash !== -1; slash = key.indexOf('/', slash + 1)) {
    const parent = index.get(key.slice(0, slash));
    if (
      parent === null ||
      (parent && !parent.file.endsWith('/__init__.py') && !parent.file.endsWith('/__init__.pyi'))
    )
      return;
  }
  return target;
}

export function addPythonImports(
  graph: Graph,
  modules: Map<string, GraphNode>,
  files: Record<string, string>,
) {
  // Resolve only exact package paths under the repository root or src/.
  // Multiple roots, stubs and colliding module/package names are ambiguous.
  const absolute: Index = new Map(),
    relative: Index = new Map();
  for (const [file, node] of modules) {
    if (!python.test(file)) continue;
    const name = file.replace(python, '').replace(/\/__init__$/, '');
    register(relative, name, node);
    register(absolute, name, node);
    if (name.startsWith('src/')) register(absolute, name.slice(4), node);
  }

  for (const [file, node] of modules) {
    if (!python.test(file)) continue;
    const dirs = file.split('/').slice(0, -1);
    for (const { base, list, line } of statements(files[file])) {
      const dots = base?.match(/^\.+/)?.[0].length ?? 0;
      const name = base?.slice(dots) ?? '';
      if (name && !dotted(name)) continue;
      if (dots > dirs.length - Number(dirs[0] === 'src')) continue;
      const index = dots ? relative : absolute;
      const prefix = dots ? dirs.slice(0, dirs.length + 1 - dots) : [];
      const path = [...prefix, ...(name ? name.split('.') : [])].join('/');
      const items =
        base && list.startsWith('(') && list.endsWith(')')
          ? list.slice(1, -1).trim().replace(/,$/, '')
          : list;
      const seen = new Set<string>();
      for (const item of items.split(',')) {
        const parts = item.trim().split(/\s+/);
        if (parts.length !== 1 && !(parts.length === 3 && parts[1] === 'as' && identifier.test(parts[2])))
          continue;
        const member = parts[0];
        if (base ? member !== '*' && !identifier.test(member) : !dotted(member)) continue;
        // A named import may reference a submodule or a symbol in its parent.
        const child = base ? path + '/' + member : member.replaceAll('.', '/');
        const key = base && !index.has(child) ? path : child;
        if (seen.has(key)) continue;
        seen.add(key);
        if (graph.nodes.length + graph.edges.length >= 40_000) {
          graph.limitations.push('graph_limit');
          return;
        }
        const target = resolve(index, key);
        graph.edges.push({
          id: 'python-' + graph.edges.length,
          from: node.id,
          to: target?.id ?? null,
          kind: 'import',
          file,
          line,
          digest: '',
          resolution: target ? 'resolved' : 'unknown',
          ...(target ? {} : { dependency: base || member }),
        });
      }
    }
  }
}
