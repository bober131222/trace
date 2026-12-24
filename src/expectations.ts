import ts from 'typescript';

type Files = Record<string, string>;
const code = /\.[cm]?[jt]sx?$/i;

// Resolve only against the reviewed snapshot. Never load a project's plugins,
// evaluate imports or fall back to the server's own filesystem.
function resolver(files: Files) {
  const host = {
    fileExists: (name: string) => Object.hasOwn(files, name.slice(1)),
    readFile: (name: string) => files[name.slice(1)],
    getCurrentDirectory: () => '/',
  };
  const config = ['tsconfig.json', 'jsconfig.json'].find((path) => Object.hasOwn(files, path));
  let options: ts.CompilerOptions = {};
  if (config) {
    const { config: json } = ts.parseConfigFileTextToJson(config, files[config]);
    const { paths, baseUrl, pathsBasePath } = ts.parseJsonConfigFileContent(
      json ?? {},
      {
        ...host,
        readDirectory: () => [],
        useCaseSensitiveFileNames: true,
      },
      '/',
      {},
      '/' + config,
    ).options;
    options = { paths, baseUrl, pathsBasePath };
  }
  Object.assign(options, {
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowJs: true,
    resolveJsonModule: true,
  });
  const cache = ts.createModuleResolutionCache('/', (name) => name, options);
  return (from: string, spec: string) => {
    const resolved = ts.resolveModuleName(spec, '/' + from, options, host, cache).resolvedModule
      ?.resolvedFileName;
    if (resolved && !/\.d\.[cm]?ts$/.test(resolved)) return resolved.slice(1);
    // Installed packages are outside both snapshot and replay. Unreadable
    // local inputs, including ignored files, must block a clean comparison.
    if (
      resolved ||
      /^(?:\.|\/|@\/|~\/|#|file:)/.test(spec) ||
      Object.keys(options.paths ?? {}).some((pattern) => {
        const [prefix, suffix] = pattern.split('*');
        return suffix === undefined ? spec === prefix : spec.startsWith(prefix) && spec.endsWith(suffix);
      })
    )
      return null;
    return undefined;
  };
}

function loader(node: ts.Node): node is ts.CallExpression {
  return (
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
  );
}

const comparison = new Set([
  ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.LessThanToken, ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.GreaterThanEqualsToken,
]);

function invoked(node: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(node) || ts.isAwaitExpression(node) || ts.isAsExpression(node))
    return invoked(node.expression);
  return ts.isCallExpression(node);
}

// Collect roots on the two sides of an assertion separately. In particular,
// expect(pay()).toBe(limit) must not turn pay.ts into a test just because it
// shares an import site with limit. Follow local aliases and destructuring.
function assertionInputs(source: ts.SourceFile, local: (spec: string) => boolean) {
  const bindings = new Map<string, ts.Node[]>();
  const expected: ts.Node[] = [],
    actual: ts.Node[] = [];
  const assertions = new Set(['expect', 'assert']);
  function bind(name: ts.BindingName, value: ts.Node) {
    if (ts.isIdentifier(name)) {
      const values = bindings.get(name.text) ?? [];
      values.push(value);
      bindings.set(name.text, values);
    } else for (const element of name.elements) if (ts.isBindingElement(element)) bind(element.name, value);
  }
  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node) && node.importClause && !node.importClause.isTypeOnly) {
      const { name, namedBindings } = node.importClause;
      if (name) bind(name, node);
      if (namedBindings && ts.isNamespaceImport(namedBindings)) bind(namedBindings.name, node);
      if (namedBindings && ts.isNamedImports(namedBindings))
        for (const item of namedBindings.elements) {
          if (item.isTypeOnly) continue;
          bind(item.name, node);
          if (assertions.has(item.propertyName?.text ?? '')) assertions.add(item.name.text);
        }
    }
    if (ts.isVariableDeclaration(node)) {
      if (node.initializer) bind(node.name, node.initializer);
      else if (ts.isForOfStatement(node.parent.parent)) bind(node.name, node.parent.parent.expression);
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left)
    )
      bind(node.left, node.right);
    if (ts.isFunctionDeclaration(node) && node.name && node.body) bind(node.name, node.body);
    if (ts.isCallExpression(node)) {
      const fn = node.expression;
      const args = node.arguments;
      if (
        ts.isPropertyAccessExpression(fn) &&
        /^(?:forEach|map|flatMap|every|some|find|filter)$/.test(fn.name.text)
      ) {
        const callback = args[0];
        if (callback && (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) {
          const element = callback.parameters[0];
          if (element) bind(element.name, fn.expression);
        }
      }
      if (ts.isPropertyAccessExpression(fn) && /^(?:each|for)$/.test(fn.name.text)) expected.push(...args);
      else if (ts.isPropertyAccessExpression(fn)) {
        let start = fn.expression;
        while (ts.isPropertyAccessExpression(start)) start = start.expression;
        if (ts.isCallExpression(start)) {
          let base = start.expression;
          while (ts.isPropertyAccessExpression(base) && !assertions.has(base.name.text))
            base = base.expression;
          const name = ts.isPropertyAccessExpression(base) ? base.name : base;
          if (ts.isIdentifier(name) && assertions.has(name.text)) {
            expected.push(...args);
            actual.push(...start.arguments);
          }
        } else if (ts.isIdentifier(start) && assertions.has(start.text) && args.length) {
          actual.push(args[0]);
          expected.push(...args.slice(1));
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  // Object.keys(roles) inspects the production object itself. Only a
  // locally imported callee introduces new test inputs. Other wrappers
  // preserve their argument role, including nested pay(Number(amount)).
  function productCall(expr: ts.Expression) {
    let node: ts.Node = expr;
    const seen = new Set<ts.Node>();
    while (!seen.has(node)) {
      seen.add(node);
      if (ts.isIdentifier(node)) {
        const values = bindings.get(node.text);
        if (values?.length !== 1) return false;
        node = values[0];
      } else if (ts.isPropertyAccessExpression(node) || ts.isParenthesizedExpression(node)) {
        node = node.expression;
      } else {
        const spec = ts.isImportDeclaration(node) ? node.moduleSpecifier : loader(node) ? node.arguments[0] : null;
        return !!spec && ts.isStringLiteralLike(spec) && local(spec.text);
      }
    }
    return false;
  }
  const samples: ts.Node[] = [];
  function collector(queue: ts.Node[]) {
    return { queue, imports: new Set<string | null>(), seen: new Set<ts.Node>() };
  }
  const product = collector(actual), data = collector(samples), oracle = collector(expected);
  // Aliases can lead from a result to an argument and back to a nested call.
  // Visit each node at most once per role, even for cyclic bindings.
  while (actual.length || samples.length || expected.length) {
    const { queue, imports, seen } = actual.length ? product : samples.length ? data : oracle;
    while (queue.length) {
      const node = queue.pop()!;
      if (seen.has(node)) continue;
      seen.add(node);
      const isLoader: boolean = loader(node);
      if (queue !== expected && (ts.isCallExpression(node) || ts.isNewExpression(node)) && !isLoader) {
        // In expect(pay(amount)).toBe(0) the argument belongs to the test.
        // Keep pay (and any nested callees) on the current implementation.
        actual.push(node.expression);
        const args = queue === samples || productCall(node.expression) ? samples : actual;
        args.push(...(node.arguments ?? []));
      } else if (queue === actual && ts.isBinaryExpression(node) && comparison.has(node.operatorToken.kind)) {
        // expect(pay() === limit).toBe(true) hides the oracle inside the
        // assertion argument. A call compared with data has a clear split.
        // On ambiguity keep both sides in both sets: never restore one side
        // of a comparison as pure data if it might be part of the product.
        const { left, right } = node;
        const leftCall = invoked(left);
        if (leftCall !== invoked(right)) {
          expected.push(leftCall ? right : left);
          queue.push(leftCall ? left : right);
        } else {
          expected.push(left, right);
          queue.push(left, right);
        }
      } else if (ts.isImportDeclaration(node) || loader(node)) {
        const path = ts.isImportDeclaration(node) ? node.moduleSpecifier : node.arguments[0];
        imports.add(path && ts.isStringLiteralLike(path) ? path.text : null);
      } else if (ts.isIdentifier(node)) {
        if (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) continue;
        for (const value of bindings.get(node.text) ?? []) queue.push(value);
      } else
        ts.forEachChild(node, (child) => {
          queue.push(child);
        });
    }
  }
  return { expected: oracle.imports, actual: product.imports, samples: data.imports };
}

// A function can itself be passed to a wrapper, e.g. expect(run(pay)).
// Keep it and its dependencies on the implementation side of the replay.
function callbacksOnly(source: ts.SourceFile) {
  const callable = (node?: ts.Expression) => node && (ts.isArrowFunction(node) || ts.isFunctionExpression(node));
  return source.statements.every((statement) =>
    ts.isImportDeclaration(statement) || ts.isFunctionDeclaration(statement) ||
    ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement) ||
    (ts.isExportAssignment(statement) && callable(statement.expression)) ||
    (ts.isVariableStatement(statement) &&
      (!statement.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword) ||
        statement.declarationList.declarations.every(d => callable(d.initializer)))),
  );
}

export function expectationSources(files: Files, tests: string[], checkOverlap = false) {
  const resolve = resolver(files);
  const expected = new Set<string>(),
    actual = new Set<string>(),
    samples = new Set<string>();
  let incomplete = false,
    actualIncomplete = false;
  function follow(set: Set<string>, from: string, spec: string | null) {
    const path = spec === null ? null : resolve(from, spec);
    if (path === null && set !== actual) incomplete = true;
    if (path === null && set === actual) actualIncomplete = true;
    if (path) set.add(path);
  }
  for (const file of tests) {
    if (!code.test(file)) continue;
    const source = ts.createSourceFile(file, files[file], ts.ScriptTarget.Latest, true);
    const inputs = assertionInputs(source, (spec) => !!resolve(file, spec));
    for (const spec of inputs.expected) follow(expected, file, spec);
    for (const spec of inputs.samples) follow(samples, file, spec);
    if (checkOverlap) for (const spec of inputs.actual) follow(actual, file, spec);
  }
  // Iterating a Set visits new entries once, even through re-export cycles.
  for (const set of [expected, samples, actual])
    for (const file of set) {
      if (!code.test(file)) continue;
      const source = ts.createSourceFile(file, files[file], ts.ScriptTarget.Latest, true);
      if (set === samples && callbacksOnly(source)) {
        samples.delete(file);
        if (checkOverlap) actual.add(file);
        continue;
      }
      function visit(node: ts.Node) {
        if (
          (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) ||
          (ts.isExportDeclaration(node) && !node.isTypeOnly) ||
          loader(node)
        ) {
          const spec = loader(node) ? node.arguments[0] : node.moduleSpecifier;
          if (spec || loader(node))
            follow(set, file, spec && ts.isStringLiteralLike(spec) ? spec.text : null);
        }
        ts.forEachChild(node, visit);
      }
      visit(source);
    }
  for (const file of samples) expected.add(file);
  return { expected, actual, samples, incomplete, actualIncomplete };
}

// Restoring executable helpers could also restore the implementation under
// test. Restrict replay overlays to isolated, literal data modules.
export function literalData(file: string, text: string) {
  if (/\.json$/i.test(file)) {
    try {
      JSON.parse(text);
      return true;
    } catch {
      return false;
    }
  }
  function literal(node: ts.Expression): boolean {
    if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node))
      return literal(node.expression);
    if (ts.isArrayLiteralExpression(node)) return node.elements.every(literal);
    if (ts.isObjectLiteralExpression(node))
      return node.properties.every(
        (property) =>
          ts.isPropertyAssignment(property) &&
          !ts.isComputedPropertyName(property.name) &&
          literal(property.initializer),
      );
    return (
      ts.isLiteralExpression(node) ||
      [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(node.kind)
    );
  }
  if (!code.test(file)) return false;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  return source.statements.every(
    (statement) =>
      (ts.isExportAssignment(statement) && literal(statement.expression)) ||
      (ts.isVariableStatement(statement) &&
        !!(statement.declarationList.flags & ts.NodeFlags.Const) &&
        statement.declarationList.declarations.every((d) => d.initializer && literal(d.initializer))),
  );
}
