import { maxFile, maxSources, maxTotal, script, selected } from '../../../src/project-paths.js';

// Folder pickers expose neither Git visibility nor ignore rules. Keep the allowlist
// narrow and drop ineligible files before reading or even cloning them to a worker.
const generated =
  /^(?:node_modules|vendor|dist|build|out|target|coverage|cache|__generated__|generated|bower_components|storybook-static|test-results|playwright-report|artifacts)$/i;
const privateName =
  /(?:^|[._-])(?:api[-_]?keys?|access[-_]?keys?|keys?|env|secrets?|(?:access|refresh|auth)[-_]?tokens?|private[-_]?keys?|client[-_]?secrets?)(?:[._-]|$)/i;
const generatedFile = /\.(?:min|bundle|generated)\.[cm]?[jt]sx?$/i;

export function selectFolder(input: Iterable<File>) {
  let project = '';
  const candidates = new Map<string, File>();
  const limits = new Set<string>();
  for (const file of input) {
    const fullPath = file.webkitRelativePath;
    const slash = fullPath?.indexOf('/');
    if (!fullPath || slash < 1) throw Error('Выберите одну папку проекта целиком.');
    const root = fullPath.slice(0, slash);
    if (project && project !== root) throw Error('Выберите одну папку проекта целиком.');
    project = root;
    const path = fullPath.slice(slash + 1);
    if (!script.test(path) && path !== 'tsconfig.json' && path !== 'jsconfig.json') continue;
    if (
      !selected(fullPath) ||
      fullPath
        .split('/')
        .some((part) => part.startsWith('.') || generated.test(part) || privateName.test(part)) ||
      generatedFile.test(path) ||
      path.length > 4096 ||
      /[\\:\x00-\x1f]/.test(fullPath)
    ) {
      limits.add('excluded_files');
      continue;
    }
    if (candidates.has(path)) throw Error('В папке есть повторяющиеся пути. Выберите её заново.');
    if (candidates.size >= 10_000) throw Error('Слишком много файлов. Выберите подпапку проекта.');
    candidates.set(path, file);
  }
  let remaining = maxTotal;
  let sourceFiles = 0;
  let included = 0;
  const entries: [string, File][] = [];
  // Resolve aliases even if the input order puts tsconfig after a large source.
  const paths = [...candidates.keys()].sort(
    (a, b) => Number(script.test(a)) - Number(script.test(b)) || a.localeCompare(b),
  );
  for (const path of paths) {
    const file = candidates.get(path)!;
    const source = script.test(path);
    if (source) sourceFiles++;
    if ((source && included >= maxSources) || file.size > maxFile || file.size > remaining) {
      limits.add('file_limit');
      continue;
    }
    if (source) included++;
    remaining -= file.size;
    entries.push([path, file]);
  }
  if (!sourceFiles) throw Error('В папке нет доступных файлов JavaScript или TypeScript.');
  if (!included) throw Error('Файлы слишком большие. Выберите папку с исходниками до 2 МБ на файл.');
  return { project, sourceFiles, entries, limits };
}

export async function readFolder({ entries, limits }: ReturnType<typeof selectFolder>) {
  const files: Record<string, string> = {};
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  for (const [path, file] of entries) {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes.includes(0)) {
        limits.add('excluded_files');
        continue;
      }
      files[path] = decoder.decode(bytes);
    } catch {
      limits.add('excluded_files');
    }
  }
  if (!Object.keys(files).some((path) => script.test(path)))
    throw Error('Не удалось прочитать исходники. Выберите папку с файлами JS/TS в UTF-8.');
  return files;
}
