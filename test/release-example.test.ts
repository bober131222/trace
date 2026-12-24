import {expect, test} from 'vitest';
import {releaseExample} from '../scripts/release-example.js';

test('the public release diff includes each changed file with Git numstat totals',()=>{
  const {files,stats,topics} = releaseExample();
  expect(files).toHaveLength(43);
  expect(stats).toEqual({added:1325,removed:576});
  expect(files.every(f=> f.lines[0].startsWith('@@ '))).toBe(true);
  expect(new Set(topics.flatMap(t=>t.files))).toEqual(new Set(files.map(f=>f.file)));
  expect(topics.some(t=>t.files.includes('ui/Exercise.tsx') && t.detail.includes('searchParams'))).toBe(true);
});
