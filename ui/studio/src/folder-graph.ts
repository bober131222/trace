import { analyzeGraph, type Graph, type GraphNode, type SymbolSpan } from '../../../src/graph-core.js';
import { script } from '../../../src/project-paths.js';
import { cpp } from './folder-files.js';
import { addPythonImports, python } from './python-imports.js';

// Read literal includes only. No compiler, build scripts, macro expansion or
// filesystem access. Preserve physical line numbers for the source viewer.
function* includes(text: string) {
  const tokens = /\/\/|\/\*|R"([^()\\\s]{0,16})\(|["']/g;
  let closing = '';
  let continued = false;
  let number = 0;
  for (const line of text.split(/\r\n|[\r\n\u2028\u2029]/)) {
    number++;
    if (!closing && !continued) {
      const match = /^\s*#\s*include\s*(?:"([^"]{1,4096})"|<([^>]{1,4096})>)\s*(?:$|\/\/|\/\*)/.exec(line);
      if (match) yield { path: match[1] ?? match[2], quoted: !!match[1], line: number };
    }
    const previous = continued;
    continued = line.endsWith('\\');
    if (previous && !closing) continue;
    tokens.lastIndex = 0;
    while (tokens.lastIndex < line.length) {
      if (closing) {
        const end = line.indexOf(closing, tokens.lastIndex);
        if (end < 0) break;
        tokens.lastIndex = end + closing.length;
        closing = '';
      }
      const token = tokens.exec(line);
      if (!token || token[0] === '//') break;
      if (token[0] === '/*') closing = '*/';
      else if (token[1] !== undefined) closing = ')' + token[1] + '"';
      else {
        // Skip comment markers in quoted strings and character literals.
        while (tokens.lastIndex < line.length) {
          const ch = line[tokens.lastIndex++];
          if (ch === token[0]) break;
          if (ch === '\\') tokens.lastIndex++;
        }
      }
    }
  }
}

function relative(file: string, path: string) {
  const parts = file.split('/');
  parts.pop();
  for (const part of path.split('/')) {
    if (part === '..') {
      if (!parts.length) return;
      parts.pop();
    } else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/');
}

function addIncludes(graph: Graph, modules: Map<string, GraphNode>, files: Record<string, string>) {
  // Common public include roots, including Unreal's Source/<Module>/Public.
  // Never pick the first of several candidates with the same header name.
  const exposed = new Map<string, GraphNode | null>();
  for (const [file, node] of modules) {
    if (!cpp.test(file)) continue;
    const prefix = /(?:^|\/)(?:public|include)\//i.exec(file);
    const paths = [file];
    if (prefix) paths.push(file.slice(prefix.index + prefix[0].length));
    for (const name of paths) exposed.set(name, exposed.has(name) ? null : node);
  }
  for (const [file, node] of modules) {
    if (!cpp.test(file)) continue;
    for (const { path, quoted, line } of includes(files[file])) {
      if (graph.nodes.length + graph.edges.length >= 40_000) {
        graph.limitations.push('graph_limit');
        return;
      }
      const local = quoted && !/^[\\/]/.test(path) && relative(file, path);
      const target = (local ? modules.get(local) : undefined) ?? exposed.get(path);
      graph.edges.push({
        id: 'include-' + graph.edges.length,
        from: node.id,
        to: target?.id ?? null,
        kind: 'import',
        file,
        line,
        digest: '',
        resolution: target ? 'resolved' : quoted || exposed.has(path) ? 'unknown' : 'external',
        ...(target ? {} : { dependency: path }),
      });
    }
  }
}

// Called on the bounded, decoded selection only. Keep the TS compiler's virtual
// filesystem isolated from the additional languages even in mixed projects.
export function analyzeFolder(files: Record<string, string>, spans: Map<string, SymbolSpan>): Graph {
  const tsFiles: Record<string, string> = {};
  const others: string[] = [];
  for (const file of Object.keys(files)) {
    if (script.test(file) || file === 'tsconfig.json' || file === 'jsconfig.json')
      tsFiles[file] = files[file];
    else others.push(file);
  }
  const encoder = new TextEncoder();
  const graph = analyzeGraph(tsFiles, (text) => encoder.encode(text).length, spans);
  if (!others.length) return graph;
  const modules = new Map<string, GraphNode>();
  for (const file of others.sort()) {
    const text = files[file];
    const node = {
      id: 'source-' + modules.size,
      name: file.split('/').at(-1)!,
      file,
      kind: 'module',
      start: 1,
      end: text.split(/\r\n|[\r\n\u2028\u2029]/).length,
      digest: '',
    };
    graph.nodes.push(node);
    modules.set(file, node);
    spans.set(node.id, { node, start: 0, end: text.length, children: [] });
  }
  if (others.some((file) => !cpp.test(file) && !python.test(file)))
    graph.limitations.push('file_structure');
  if (others.some((file) => python.test(file))) {
    graph.limitations.push('python_imports');
    addPythonImports(graph, modules, files);
  }
  if (others.some((file) => cpp.test(file))) {
    graph.limitations.push('cpp_includes');
    addIncludes(graph, modules, files);
  }
  graph.incomplete = true;
  return graph;
}
