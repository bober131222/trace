import ts from 'typescript';
import { script as isCode, selected, maxSources, maxTotal } from './project-paths.js';

export type GraphNode = {
  id: string;
  kind: string;
  file: string;
  name: string;
  start: number;
  end: number;
  digest: string;
};
export type GraphEdge = {
  id: string;
  from: string;
  to: string | null;
  kind: 'import' | 'call' | 'reexport';
  file: string;
  line: number;
  digest: string;
  resolution: 'resolved' | 'unknown' | 'external';
  dependency?: string;
};
export type Graph = {
  version: 1;
  nodes: GraphNode[];
  edges: GraphEdge[];
  incomplete: boolean;
  limitations: string[];
};

const root = '/snapshot/';

// Supply the compiler's entire filesystem. In particular there is no fallback
// to ts.sys for missing imports, ambient types, lib.d.ts or config inheritance.
function compile(files: Record<string, string>, limits: Set<string>, bytesOf: (text: string) => number) {
  const virtual = new Map<string, string>();
  const sources: string[] = [];
  let bytes = 0;
  for (const path of Object.keys(files).sort()) {
    if (!selected(path) || /[\\:\x00-\x1f]/.test(path)) {
      limits.add('excluded_files');
      continue;
    }
    if (/\/(?:ts|js)config\.json$/i.test(path)) limits.add('partial_config');
    const script = isCode.test(path);
    if (!script && !/\.json$/i.test(path)) continue;
    const size = bytesOf(files[path]);
    if ((script && sources.length >= maxSources) || bytes + size > maxTotal) {
      limits.add('file_limit');
      continue;
    }
    bytes += size;
    if (script) sources.push(root + path);
    virtual.set(root + path, files[path]);
  }
  const memory = {
    fileExists: (name: string) => virtual.has(name),
    readFile: (name: string) => virtual.get(name),
    getCurrentDirectory: () => root,
  };
  const config = ['tsconfig.json', 'jsconfig.json'].find((path) => virtual.has(root + path));
  let aliases: ts.CompilerOptions = {};
  if (config) {
    const { config: json, error } = ts.parseConfigFileTextToJson(config, virtual.get(root + config)!);
    const parsed = ts.parseJsonConfigFileContent(
      json ?? {},
      {
        ...memory,
        readDirectory: () => [],
        useCaseSensitiveFileNames: true,
      },
      root,
      {},
      root + config,
    );
    if (error || parsed.errors.some((e) => e.code !== 18003) || parsed.projectReferences?.length)
      limits.add('partial_config');
    const { paths, baseUrl, pathsBasePath } = parsed.options;
    aliases = { paths, baseUrl, pathsBasePath };
  }
  const options: ts.CompilerOptions = {
    ...aliases,
    target: ts.ScriptTarget.Latest,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    moduleDetection: ts.ModuleDetectionKind.Force,
    allowJs: true,
    noLib: true,
    types: [],
    noEmit: true,
    jsx: ts.JsxEmit.Preserve,
  };
  const host: ts.CompilerHost = {
    ...memory,
    getDefaultLibFileName: () => root + 'lib.d.ts',
    getCanonicalFileName: (name) => name,
    getNewLine: () => '\n',
    useCaseSensitiveFileNames: () => true,
    writeFile() {},
    getSourceFile(name, languageVersion) {
      const text = virtual.get(name);
      return text === undefined ? undefined : ts.createSourceFile(name, text, languageVersion, true);
    },
  };
  const program = ts.createProgram(sources, options, host);
  const cache = ts.createModuleResolutionCache(root, (name) => name, options);
  function resolve(specifier: string, file: string) {
    return ts.resolveModuleName(specifier, file, options, host, cache).resolvedModule?.resolvedFileName;
  }
  const patterns = Object.keys(options.paths ?? {});
  function isAlias(path: string) {
    return patterns.some((pattern) => {
      const star = pattern.indexOf('*');
      if (star === -1) return path === pattern;
      return path.startsWith(pattern.slice(0, star)) && path.endsWith(pattern.slice(star + 1));
    });
  }
  return { program, resolve, isAlias };
}

function label(name: ts.Node | undefined) {
  return name && (ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteral(name))
    ? name.text
    : undefined;
}

function declaration(node: ts.Node) {
  if (ts.isClassDeclaration(node) || ts.isClassExpression(node))
    return { kind: 'class', name: label(node.name) ?? 'default' };
  if (ts.isFunctionDeclaration(node) && node.body)
    return { kind: 'function', name: label(node.name) ?? 'default' };
  if (ts.isConstructorDeclaration(node) && node.body) return { kind: 'method', name: 'constructor' };
  if (ts.isMethodDeclaration(node) && node.body)
    return { kind: 'method', name: label(node.name) ?? '<computed>' };
  if (ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node) || ts.isPropertyAssignment(node)) {
    const value = node.initializer;
    if (value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value))) {
      return {
        kind: ts.isVariableDeclaration(node) ? 'function' : 'method',
        name: label(node.name) ?? '<computed>',
      };
    }
    if (
      value &&
      ts.isObjectLiteralExpression(value) &&
      value.properties.some(
        (p) =>
          ts.isMethodDeclaration(p) || (ts.isPropertyAssignment(p) && ts.isArrowFunction(p.initializer)),
      )
    )
      return { kind: 'object', name: label(node.name) ?? '<object>' };
  }
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    if (
      ts.isVariableDeclaration(node.parent) ||
      ts.isPropertyAssignment(node.parent) ||
      ts.isPropertyDeclaration(node.parent)
    )
      return;
    return {
      kind: 'function',
      name: label(node.name) ?? (ts.isExportAssignment(node.parent) ? 'default' : '<anonymous>'),
    };
  }
}

function dependency(path: string) {
  return /^(?:node:)?(?:@[\w.-]+\/)?[\w-][\w.-]*(?=\/|$)/.exec(path)?.[0];
}

type Link = { from: GraphNode; node: ts.Node; kind: GraphEdge['kind']; target: ts.Expression };

// Source offsets are local to a single snapshot. Keep them out of saved reports.
export type SymbolSpan = {
  node: GraphNode;
  start: number;
  end: number;
  children: [number, number][];
};

// Server reports use content digests and persistent IDs. A browser preview only
// needs unique references for the lifetime of its in-memory snapshot.
export function analyzeGraph(
  files: Record<string, string>,
  bytesOf: (text: string) => number,
  spans?: Map<string, SymbolSpan>,
  hash?: (text: string) => string,
): Graph {
  let serial = 0;
  spans?.clear();
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const limits = new Set<string>();
  const ids = new Map<string, number>();
  // Distinguish repeated calls to the same target without using offsets or
  // counting unrelated calls inserted before them.
  function id(...parts: string[]) {
    if (!hash) return 'folder-' + ++serial;
    const key = JSON.stringify(parts);
    const occurrence = ids.get(key) ?? 0;
    ids.set(key, occurrence + 1);
    return hash(key + occurrence);
  }
  try {
    const { program, resolve, isAlias } = compile(files, limits, bytesOf);
    const checker = program.getTypeChecker();
    const modules = new Map<string, GraphNode>();
    const symbols = new Map<ts.Node, GraphNode>();
    const pending: Link[] = [];
    const assigned = new Set<ts.Node>();
    const ambiguous = new Set<ts.Node>();
    // The checker may pick the first export even when two export-star
    // declarations conflict. Treat imports through that barrel conservatively.
    const conflicted = new Set<string>();
    // Index declarations before following any references. Cyclic imports
    // require no recursion through the dependency graph.
    for (const source of program
      .getSourceFiles()
      .slice()
      .sort((a, b) => a.fileName.localeCompare(b.fileName))) {
      if (!isCode.test(source.fileName)) continue;
      const invalid = program.getSyntacticDiagnostics(source).length > 0;
      if (invalid) limits.add('syntax_error');
      const file = source.fileName.slice(root.length);
      const line = (offset: number) => source.getLineAndCharacterOfPosition(offset).line + 1;
      const names = spans && !invalid ? new Map<string, string>() : undefined;
      function register(node: ts.Node, kind: string, name: string, owner?: GraphNode) {
        const start = ts.isSourceFile(node) ? 0 : node.getStart(source);
        const entry = {
          id: id(file, kind, name),
          kind,
          file,
          name,
          start: line(start),
          end: line(Math.max(0, node.end - 1)),
          digest: hash?.(node.getText(source)) ?? '',
        };
        if (spans && names) {
          // A plan identifies declarations by file and name. Even when the
          // canvas hides a duplicate, neither occurrence is safe to infer.
          const prior = names.get(name);
          if (prior) spans.delete(prior);
          else {
            names.set(name, entry.id);
            spans.set(entry.id, { node: entry, start, end: node.end, children: [] });
          }
          if (owner) spans.get(owner.id)?.children.push([start, node.end]);
        }
        nodes.push(entry);
        symbols.set(node, entry);
        return entry;
      }
      const module = register(source, 'module', file);
      modules.set(source.fileName, module);
      const stars = source.statements.filter((s) => ts.isExportDeclaration(s) && !s.exportClause);
      if (stars.length > 1 && program.getSemanticDiagnostics(source).some((d) => d.code === 2308)) {
        conflicted.add(source.fileName);
        limits.add('conflicting_exports');
      }
      function visit(node: ts.Node, owner: GraphNode) {
        if (nodes.length + pending.length >= 40_000) {
          limits.add('graph_limit');
          return;
        }
        const symbol = declaration(node);
        if (symbol) {
          const prefix = owner === module ? '' : owner.name + '.';
          owner = register(node, symbol.kind, prefix + symbol.name, owner);
        }
        if (
          ts.isBinaryExpression(node) &&
          node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
        ) {
          for (const d of checker.getSymbolAtLocation(node.left)?.declarations ?? []) assigned.add(d);
        } else if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
          if (node.moduleSpecifier)
            pending.push({
              from: module,
              node,
              kind: ts.isImportDeclaration(node) ? 'import' : 'reexport',
              target: node.moduleSpecifier,
            });
        } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
          const dynamic = node.expression.kind === ts.SyntaxKind.ImportKeyword;
          pending.push({
            from: owner,
            node,
            kind: dynamic ? 'import' : 'call',
            target: dynamic ? (node.arguments?.[0] ?? node.expression) : node.expression,
          });
        }
        ts.forEachChild(node, (child) => visit(child, owner));
      }
      visit(source, module);
    }
    const external = new Map<ts.Node, string>();
    function link({ from, node, kind }: Link, target?: GraphNode, pkg?: string) {
      const source = node.getSourceFile();
      const resolution = target ? 'resolved' : pkg ? 'external' : 'unknown';
      if (resolution === 'unknown') limits.add(kind === 'call' ? 'unresolved_call' : 'unresolved_import');
      edges.push({
        id: id(from.id, kind, target?.id ?? pkg ?? '?'),
        from: from.id,
        to: target?.id ?? null,
        kind,
        file: from.file,
        line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
        digest: hash?.(node.getText(source)) ?? '',
        resolution,
        ...(pkg ? { dependency: pkg } : {}),
      });
    }
    const consumers = new Map<string, ts.Node[]>();
    for (const ref of pending) {
      if (ref.kind === 'call') continue;
      const path = ts.isStringLiteralLike(ref.target) ? ref.target.text : '';
      const resolved = path && resolve(path, ref.node.getSourceFile().fileName);
      const target = resolved ? modules.get(resolved) : undefined;
      if (resolved && conflicted.size) {
        if (!consumers.has(resolved)) consumers.set(resolved, []);
        consumers.get(resolved)!.push(ref.node);
      }
      const pkg = resolved || isAlias(path) ? undefined : dependency(path);
      if (pkg) external.set(ref.node, pkg);
      link(ref, target, pkg);
    }
    // Set iteration also visits newly added re-exporters, once even in a cycle.
    for (const file of conflicted) {
      for (const node of consumers.get(file) ?? []) {
        ambiguous.add(node);
        if (ts.isExportDeclaration(node)) conflicted.add(node.getSourceFile().fileName);
      }
    }
    for (const ref of pending) {
      if (ref.kind !== 'call') continue;
      const callee = ref.target;
      if (!ts.isIdentifier(callee) && !ts.isPropertyAccessExpression(callee)) {
        link(ref);
        continue;
      }
      let symbol = checker.getSymbolAtLocation(callee);
      if (
        ts.isPropertyAccessExpression(callee) &&
        checker.getTypeAtLocation(callee.expression).isUnionOrIntersection()
      )
        symbol = undefined;
      const receiver = ts.isPropertyAccessExpression(callee)
        ? checker.getSymbolAtLocation(callee.expression)
        : symbol;
      let imported: ts.Node | undefined = receiver?.declarations?.[0];
      while (imported && !ts.isImportDeclaration(imported)) imported = imported.parent;
      if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
      if (
        (imported && ambiguous.has(imported)) ||
        receiver?.declarations?.some((d) => assigned.has(d)) ||
        symbol?.declarations?.some((d) => assigned.has(d))
      ) {
        link(ref);
        continue;
      }
      const candidates = symbol?.declarations?.flatMap((d) => symbols.get(d) ?? []) ?? [];
      const target = candidates.length === 1 ? candidates[0] : undefined;
      link(ref, target, !target && imported ? external.get(imported) : undefined);
    }
  } catch {
    // Invalid configurations and pathological syntax must not break review.
    limits.add('analysis_failed');
  }
  // Partial traversal could leave an unselected child inside its parent's span.
  if (limits.has('graph_limit') || limits.has('analysis_failed')) spans?.clear();
  return { version: 1, nodes, edges, incomplete: limits.size > 0, limitations: [...limits].sort() };
}
