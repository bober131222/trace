import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { Plan } from './plan.js';

// Keep filesystem access out of the comparison module used in the browser.
export async function resolveTestFile(project: string, plan: Plan): Promise<string> {
  const root = await realpath(project);
  const target = await realpath(resolve(root, plan.testFile));
  const path = relative(root, target);
  if (!path || isAbsolute(path) || path === '..' || path.startsWith('..' + sep)) {
    throw new Error('testFile: resolved path is outside the project');
  }
  if (!(await stat(target)).isFile()) throw new Error('testFile: expected a regular file');
  return target;
}
