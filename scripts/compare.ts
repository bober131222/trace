import { readFile } from 'node:fs/promises';
import { compare } from '../src/compare.js';

const [plan, observations] = process.argv.slice(2);
try {
  if (!plan || !observations) throw new Error('Usage: npm run compare -- plan.json observations.json');
  const read = async (path: string) => JSON.parse(await readFile(path, 'utf8'));
  const report = compare(await read(plan), await read(observations));
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = { matched: 0, mismatch: 1, unverified: 2 }[report.status];
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 2;
}
