import { posix } from 'node:path';
import ts from 'typescript';
import { config, script } from './project-paths.js';

// Static references only. Never resolve a user-supplied path on disk here.
// The caller intersects these references with the project's own inventory.
export function resourceInputs(files: Record<string, string>) {
  const paths = new Set<string>();
  // A dotted stem like ./price.service may resolve to price.service.ts.
  const modules = new Set(Object.keys(files).filter((f) => script.test(f)).map((f) => f.replace(script, '')));
  for (const [file, text] of Object.entries(files)) {
    if (!script.test(file)) continue;
    const usesFs = /['"`](?:node:)?fs(?:\/promises)?['"`]/.test(text);
    if (!usesFs && !/\bURL\b|\?(?:raw|url)\b|['"`]\.\.?\/[^'"`\n]+\.[\w-]+(?:[?#][^'"`\n]*)?['"`]/.test(text))
      continue;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
    const readers = new Set([
      'access', 'accessSync', 'createReadStream', 'exists', 'existsSync', 'open', 'openSync',
      'readFile', 'readFileSync', 'stat', 'statSync', 'lstat', 'lstatSync',
    ]);
    const relative = (name: string) => posix.join(posix.dirname(file), name);
    function imported(node: ts.Node | undefined) {
      if (!node || !ts.isStringLiteralLike(node) || !/^\.\.?\//.test(node.text)) return;
      const name = node.text.split(/[?#]/)[0];
      // Extensionless modules and emitted .js imports can refer to TS sources.
      if (name === node.text && (script.test(name) || config.test(name))) return;
      const path = relative(name);
      if (name !== node.text || (posix.extname(name) && !modules.has(path))) paths.add(path);
    }
    function visit(node: ts.Node) {
      if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) {
        imported(node.moduleSpecifier);
        const bindings = node.importClause?.namedBindings;
        if (bindings && ts.isNamedImports(bindings))
          for (const spec of bindings.elements)
            if (spec.propertyName && readers.has(spec.propertyName.text)) readers.add(spec.name.text);
      }
      if (ts.isExportDeclaration(node) && !node.isTypeOnly) imported(node.moduleSpecifier);
      if (ts.isCallExpression(node)) {
        const fn = node.expression;
        const arg = node.arguments[0];
        const name = ts.isIdentifier(fn) ? fn.text : ts.isPropertyAccessExpression(fn) ? fn.name.text : '';
        if (fn.kind === ts.SyntaxKind.ImportKeyword || name === 'require') imported(arg);
        // fs resolves relative paths against the working directory.
        if (usesFs && readers.has(name) && arg && ts.isStringLiteralLike(arg))
          paths.add(posix.normalize(arg.text.replaceAll('\\', '/')));
      }
      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'URL') {
        const [name, base] = node.arguments ?? [];
        if (name && ts.isStringLiteralLike(name) && base?.getText(source) === 'import.meta.url')
          paths.add(relative(name.text.split(/[?#]/)[0]));
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return paths;
}
