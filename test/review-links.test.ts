import { test, expect } from 'vitest';
import { buildGraph } from '../src/graph.js';
import { moduleTopics } from '../src/review-topics.js';
import { testLinks } from '../src/review-links.js';

test('direct and indirect test links count distinct edited functions and exclude unchanged and isolated code', () => {
  const source = {
    'a.ts': 'export function a(){return b()}\nexport function b(){return 1}\nexport function same(){return 1}\nexport function isolated(){return 3}',
    'a.test.ts': "import {a,same} from './a';\na();a();same();",
  };
  const links = testLinks(moduleTopics(Object.keys(source)),
    buildGraph({...source, 'a.ts':'export function same(){return 1}'}), buildGraph(source), new Set(['a.test.ts']));
  expect(links).toEqual([{total:3, linked:2, example:{depth:1,file:'a.test.ts',line:2,name:'a'}},null]);
});
