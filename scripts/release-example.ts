// Fixed, public input only. Refresh with 'npx tsx scripts/release-example.ts'
// in a full checkout. Building the demo itself needs no Git history or network.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { moduleTopics, type ReviewTopic } from '../src/review-topics.js';

const path = new URL('../examples/trace-release.json', import.meta.url);
const tags = ['v0.9.0', 'v0.10.0'];
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const git = (...args: string[]) => execFileSync('git', ['diff', '--no-ext-diff', '--no-color', ...args], {encoding:'utf8'});
  const files = git('--name-only', ...tags).trimEnd().split('\n').map(file => ({
    file, lines: git('-U3', ...tags, '--', file).replace(/^[\s\S]*?(?=^@@ )/m, '').replace(/\n$/, '').split('\n'),
  }));
  writeFileSync(path, JSON.stringify(files, null, 2) + '\n');
}

type Change = {file: string; lines: string[]};
const added = (line: string) => line.startsWith('+');
const removed = (line: string) => line.startsWith('-');

// These are observations about a patch, not test results. Never attribute a
// runtime regression to a call site simply because the call was added.
function findings(changes: Change[]): ReviewTopic[] {
  const rules = [
    { title: 'Переходы между экранами', match: /\b(?:history\.(?:pushState|replaceState)|location\.(?:assign|replace)|url\.searchParams\.(?:set|delete))\(/,
      headline: 'Изменился способ переключения экранов',
      check: 'Пройдите вперёд и назад. Совпадает ли адрес с тем, что показано на экране после обновления?' },
    { title: 'Хранение данных', match: /\b(?:localStorage|sessionStorage)\.(?:setItem|removeItem|clear)\(/,
      headline: 'Изменена запись данных в браузере',
      check: 'Откройте две вкладки, сохраните разные заметки и обновите страницу. Проверьте разделение данных.' },
    { title: 'Окружение', match: /\b(?:envFile|process\.env|dotenv)\b/,
      headline: 'Изменена работа с файлами окружения',
      check: 'Сверьте условия исключения файлов. В отчёт не должны попадать секреты.' },
  ];
  return rules.flatMap(({title, match, headline, check}): ReviewTopic[] => {
    const matches = changes.flatMap(({file,lines}) => {
      if (!/\.[jt]sx?$/.test(file) || /\.(?:test|spec)\./.test(file)) return [];
      const line = lines.find(s => (added(s) || removed(s)) && match.test(s));
      return line ? [{file, line}] : [];
    });
    if (!matches.length) return [];
    return [{title, headline, check, kind:'module',
      detail:'В изменённых строках найдены обращения к ' +
        [...new Set(matches.map(m => m.line.match(match)![0].replace(/\($/, '')))].join(', ') +
        '. Это повод проверить поведение приложения вручную.',
      steps: matches.slice(0,3).map(({file,line}) => ({label: added(line) ? 'Добавлена строка' : 'Удалена строка', value:file.split('/').at(-1)!})),
      files: matches.map(m => m.file),
      focus: { file: matches[0].file, line: changes.find(c=>c.file===matches[0].file)!.lines.indexOf(matches[0].line)+1 },
    }];
  });
}

export function releaseExample() {
  const changes = JSON.parse(readFileSync(path,'utf8')) as Change[];
  const topics = findings(changes);
  const covered = new Set(topics.flatMap(t => t.files));
  const files = changes.map(({file,lines}) => ({file,lines,added:lines.filter(added).length,removed:lines.filter(removed).length}));
  for (const topic of moduleTopics(files.map(f => f.file).filter(f => !covered.has(f)))) {
    const members = files.filter(f => topic.files.includes(f.file)).sort((a,b) => b.added+b.removed-a.added-a.removed);
    topic.files = members.map(f=>f.file);
    topic.headline = 'Больше всего правок в ' + members[0].file.split('/').at(-1);
    const names = members.flatMap(m => m.lines.filter(added).flatMap(s => {
      const match = s.match(/^\+\s*(?:export )?(?:async )?function (\w+)\(/);
      return match ? [match[1]+'()'] : [];
    }));
    topic.detail = names.length ? 'В добавленных строках объявлены ' + [...new Set(names)].slice(0,5).join(', ') + '.' :
      'Файлы объединены по назначению и расположению. Сначала показаны самые крупные правки.';
    topic.steps = members.slice(0,3).map(f=>({label:'+'+f.added+'  −'+f.removed,value:f.file.split('/').at(-1)!}));
    topics.push(topic);
  }
  return { tags, topics, files, stats: {
    added: files.reduce((s,f)=>s+f.added,0),
    removed: files.reduce((s,f)=>s+f.removed,0),
  } };
}
