export const script = /\.[cm]?[jt]sx?$/i;
// Apply this to a repository-relative path or a single inventory entry.
export const envFile = /(?:^|\/)\.env(?:\.|$)/i;
export const config = /\.(?:jsonc?|ya?ml|lock|snap)$/i;
const excluded = /^(?:\.git|\.trace|node_modules|\.env(?:\..*)?|\.npmrc)$/i;
const secret =
  /(?:^|[._-])(?:secrets?|credentials?|tokens?|passwords?|private[-_]?keys?|service[-_]?accounts?)(?:[._-]|$)/i;
export const maxSources = 1000;
export const maxFile = 2 * 1024 * 1024;
export const maxTotal = 16 * 1024 * 1024;

export function allowedPath(path: string) {
  return !path
    .split('/')
    .some((part) => !part || part === '..' || part === '.' || excluded.test(part) || secret.test(part));
}

export function selected(path: string) {
  return (script.test(path) || config.test(path)) && allowedPath(path);
}
