import { maxFile, maxSources, maxTotal, script, allowedPath } from '../../../src/project-paths.js';

export const cpp = /\.(?:c|cc|cpp|cxx|h|hh|hpp|hxx|inl|ipp)$/i;
// A file need not have an extension (Makefile, scripts with a shebang), and
// projects may use their own languages. Reject known non-source payloads
// before reading them, then check the actual bytes of everything else.
const tsConfig = (path: string) => path === 'tsconfig.json' || path === 'jsconfig.json';
const nonSource =
  /\.(?:png|jpe?g|gif|webp|bmp|ico|avif|tiff?|heic|psd|exr|dds|tga|svgz|mp[34]|m4[av]|mov|ogg|wav|flac|aac|webm|mkv|avi|pdf|docx?|pptx?|xlsx?|od[tsp]|eot|[ot]tf|woff2?|zip|tar|gz|bz2|xz|zst|rar|7z|jar|apk|dmg|pkg|iso|uasset|umap|fbx|glb|blend|pdb|exe|dll|lib|o|obj|a|so|dylib|class|py[co]|wasm|bin|dat|map|db|sqlite3?|parquet|arrow|log|lock|snap|md|rst|csv|tsv|jsonl?|ndjson)$/i;
const protectedFile =
  /(?:^|\/)(?:id_(?:rsa|dsa|ecdsa|ed25519).*|kubeconfig|netrc|passwd|shadow|[^/]*\.(?:pem|pfx|p12|p7b|key|crt|cer|der|jks|keystore|kdbx|gpg|asc|ovpn|tfstate|tfvars|mobileprovision))$/i;
const metadata = /(?:^|\/)(?:licen[cs]e|changelog|readme|notice|authors|copying)(?:\.txt)?$/i;
const priority = (path: string) =>
  tsConfig(path) ? 0 : script.test(path) || cpp.test(path) || /\.pyi?$/i.test(path) ? 1 : 2;

const generated =
  /^(?:node_modules|vendor|dist|build|out|target|coverage|cache|__generated__|generated|bower_components|storybook-static|test-results|playwright-report|artifacts|intermediate|binaries|__pycache__|venv)$/i;
const privateName =
  /(?:^|[._-])(?:api[-_]?keys?|access[-_]?keys?|keys?|env|secrets?|(?:access|refresh|auth)[-_]?tokens?|private[-_]?keys?|client[-_]?secrets?)(?:[._-]|$)/i;
const generatedFile = /\.(?:min|bundle|generated|gen)\.[^.]+$/i;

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
    // The browser compiler resolves aliases using only the root config.
    // Warn about skipped package configs without opening their contents.
    const nestedConfig = /\/(?:ts|js)config\.json$/i.test(path);
    if (!nestedConfig && !tsConfig(path) && (nonSource.test(path) || metadata.test(path))) continue;
    if (
      !allowedPath(fullPath) ||
      protectedFile.test(path) ||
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
    if (nestedConfig) {
      limits.add('partial_config');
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
  const paths = [...candidates.keys()].sort((a, b) => priority(a) - priority(b) || a.localeCompare(b));
  for (const path of paths) {
    const file = candidates.get(path)!;
    const source = !tsConfig(path);
    if (source) sourceFiles++;
    if ((source && included >= maxSources) || file.size > maxFile || file.size > remaining) {
      limits.add('file_limit');
      continue;
    }
    if (source) included++;
    remaining -= file.size;
    entries.push([path, file]);
  }
  if (!sourceFiles) throw Error('В папке нет доступных файлов с исходным кодом.');
  if (!included) throw Error('Файлы слишком большие. Выберите папку с исходниками до 2 МБ на файл.');
  return { project, sourceFiles, entries, limits };
}

export async function readFolder({ entries, limits }: ReturnType<typeof selectFolder>) {
  const files: Record<string, string> = Object.create(null);
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  for (const [path, file] of entries) {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      // Keep tabs, newlines and form feeds used in source. Reject binaries
      // disguised with an arbitrary suffix and Git LFS pointer stubs.
      if (bytes.some((b) => b < 9 || b === 11 || (b > 13 && b < 32))) {
        limits.add('excluded_files');
        continue;
      }
      const text = decoder.decode(bytes);
      if (
        text.startsWith('version https://git-lfs.github.com/spec/v1') ||
        /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/.test(text)
      ) {
        limits.add('excluded_files');
        continue;
      }
      files[path] = text;
    } catch {
      limits.add('excluded_files');
    }
  }
  if (!Object.keys(files).some((file) => !tsConfig(file)))
    throw Error('Не удалось прочитать исходники. Нужны текстовые файлы в UTF-8.');
  return files;
}
