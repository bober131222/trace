import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import Fastify from 'fastify';
import serve from '@fastify/static';

const app = Fastify();
let origin: string;

test.beforeAll(async () => {
  await app.register(serve, { root: resolve('.trace/site') });
  origin = await app.listen({ host: '127.0.0.1', port: 0 });
});

test.afterAll(async () => { await app.close(); });

test('public review keeps notes, decisions and the selected attempt across reloads', async ({ page }) => {
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const note = page.getByRole('textbox', { name: 'Заметка к этой версии' });
  await page.goto(origin + '/?exercise=2');
  await expect(button('Одобрить')).toBeDisabled();
  await note.fill('Вернуть 50 ₽ при оплате ровно 1 000 ₽');
  await button('На доработку').click();
  await expect(button('На доработку')).toHaveAttribute('aria-pressed', 'true');
  await page.getByLabel('Версия отчёта').selectOption('3');
  await expect(page).toHaveURL(origin + '/?exercise=3');
  await expect(note).toHaveValue('');
  await button('Одобрить').click();
  await note.fill('Порог исправлен');
  await page.reload();
  await expect(page.getByLabel('Версия отчёта')).toHaveValue('3');
  await expect(button('Одобрить')).toHaveAttribute('aria-pressed', 'true');
  await expect(note).toHaveValue('Порог исправлен');
  await page.getByText('История ревью · 2').click();
  await page.getByRole('button', { name: /cashback-service · v3 · На доработку/ }).click();
  await expect(note).toHaveValue('Вернуть 50 ₽ при оплате ровно 1 000 ₽');
  await expect(button('На доработку')).toHaveAttribute('aria-pressed', 'true');
  await button('На доработку').click();
  await note.clear();
  await page.reload();
  await expect(note).toHaveValue('');
  await expect(button('На доработку')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByText('История ревью · 1')).toBeVisible();
});

test('blocked storage keeps edits in memory and shows a warning on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() { throw new DOMException('Storage blocked', 'SecurityError'); },
    });
  });
  await page.goto(origin + '/?exercise=2');
  const note = page.getByRole('textbox', { name: 'Заметка к этой версии' });
  await note.fill('Важно проверить сумму');
  await expect(page.getByText(/Сохранить не удалось/)).toBeVisible();
  await page.getByLabel('Версия отчёта').selectOption('3');
  await page.getByLabel('Версия отчёта').selectOption('2');
  await expect(note).toHaveValue('Важно проверить сумму');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('two tabs independently edit a legacy note and decision even with delayed storage events', async ({
  page, context,
}) => {
  const url = origin + '/?exercise=2';
  await page.goto(url);
  await page.evaluate(() => localStorage.setItem('trace:cashback-review:v1:2', JSON.stringify({
    note: 'Старая заметка', decision: 'На доработку',
  })));
  const other = await context.newPage();
  // Register before the app so browser-specific target listener order cannot
  // deliver an event to React before the delay takes effect. Reload restores it.
  await other.addInitScript(() => {
    if (sessionStorage.getItem('delayed')) return;
    sessionStorage.setItem('delayed', '1');
    window.addEventListener('storage', (event) => event.stopImmediatePropagation());
  });
  await Promise.all([page.reload(), other.goto(url)]);
  const note = page.getByLabel('Заметка к этой версии');
  const otherNote = other.getByLabel('Заметка к этой версии');
  const button = { name: 'На доработку', exact: true };
  await expect(note).toHaveValue('Старая заметка');
  await expect(other.getByRole('button', button)).toHaveAttribute('aria-pressed', 'true');

  // A stale tab must write only the clicked field, even before receiving the new note.
  await note.fill('Новая заметка');
  await expect(otherNote).toHaveValue('Старая заметка');
  await other.getByRole('button', button).click();
  await expect(page.getByRole('button', button)).toHaveAttribute('aria-pressed', 'false');
  await expect(note).toHaveValue('Новая заметка');
  await other.reload();
  await expect(otherNote).toHaveValue('Новая заметка');
  await expect(other.getByRole('button', button)).toHaveAttribute('aria-pressed', 'false');
  await otherNote.clear();
  await expect(note).toHaveValue('');
  await page.reload();
  await expect(note).toHaveValue('');
});

test('review follows evidence across three projects, isolated notes and comparison bases', async ({page}) => {
  await page.setViewportSize({width: 1440, height: 900});
  const requests: string[] = [];
  page.on('request', request => {
    if (request.method() !== 'GET' || request.url().includes('/api/') ||
        !request.url().startsWith(origin + '/')) requests.push(request.url());
  });
  const button = (name: string) => page.getByRole('button', {name, exact: true});
  const project = page.getByLabel('Проект для ревью');
  const version = page.getByLabel('Версия отчёта');
  const text = page.getByLabel('Заметка к этой версии');
  const code = page.locator('.rv-code');
  const selected = page.locator('.im-node[data-selected=true]');
  await page.goto(origin + '/?exercise=2');
  await expect(selected).toContainText('charge()');
  await expect(page.locator('.im-link[data-selected=true]')).toHaveCount(1);
  await page.getByRole('button', {name:/^Функция decline\(\)/}).click();
  await expect(selected).toContainText('decline()');
  await expect(page.locator('.rv-diff')).toBeFocused();
  await code.getByText('export function cashback', {exact:false}).click();
  await expect(selected).toContainText('cashback()');
  await page.keyboard.press('ArrowDown');
  await expect(selected).toContainText('decline()');
  await version.selectOption('3');
  await page.getByLabel('С чем сравнить').selectOption('previous');
  await expect(page).toHaveURL(origin + '/?exercise=3&base=previous');
  await page.reload();
  await expect(page.getByLabel('С чем сравнить')).toHaveValue('previous');
  await expect(code.locator('.rv-minus')).toContainText('toBe(0)');
  await expect(code.locator('.rv-plus')).toContainText('toBe(50)');
  await expect(page.locator('.rv-outcome').last()).toContainText('Повтор не нужен');
  await expect(page.locator('.rv-side')).toContainText('с принятой версией');
  await project.selectOption('id-format');
  await expect(page).toHaveURL(origin + '/?exercise=5');
  await expect(page.getByRole('heading', {name:'Из теста удалили проверку'})).toBeVisible();
  await expect(page.locator('.rv-passed')).toHaveCount(2);
  await expect(code).toContainText("toBe('ID-4')");
  await expect(button('Одобрить')).toBeDisabled();
  await expect(page.locator('.probe')).toHaveCount(0);
  await text.fill('Обсудить формат');
  await project.selectOption('path-utils');
  await expect(page).toHaveURL(origin + '/?exercise=7');
  await expect(text).toHaveValue('');
  await expect(code).toContainText('value.slice(0, -1)');
  await expect(page.locator('.rv-test-list')).toContainText('preserves trailing slash');
  await expect(page.locator('.rv-criterion')).toHaveCount(0);
  await page.locator('.rv-test-list button').click();
  await expect(code).toContainText("toBe('/docs/')");
  await text.fill('Вернуть слеш');
  await project.selectOption('id-format');
  await expect(text).toHaveValue('Обсудить формат');
  await version.selectOption('4');
  await expect(button('На доработку')).toHaveCount(0);
  await expect(page.getByRole('heading', {name:'Результат принят'})).toBeVisible();
  expect(requests).toEqual([]);
});

test('narrow review keeps the implementation in the first viewport with keyboard access', async ({page}) => {
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin + '/?exercise=2');
  await expect(page.locator('.rv-code [data-current=true]')).toBeInViewport();
  await page.getByRole('link', {name:'Условия',exact:true}).click();
  await page.getByRole('button', {name:'entry.test.ts:3',exact:true}).click();
  await expect(page.locator('.rv-diff')).toBeFocused();
  await expect(page.locator('.rv-code [data-current=true]')).toBeInViewport();
  await expect(page.locator('.rv-code [data-current=true]')).toContainText('toBe(0)');
  await page.getByRole('link', {name:'Решение',exact:true}).click();
  await expect(page.getByLabel('Заметка к этой версии')).toBeInViewport();
  for (const value of ['path-utils','id-format','cashback-service']) {
    await page.setViewportSize({width:320,height:650});
    await page.getByLabel('Проект для ревью').selectOption(value);
    await expect(page.locator('.rv-code')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});

test('back and forward restore the project, comparison and note after a mobile anchor', async ({page}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const project = page.getByLabel('Проект для ревью');
  const base = page.getByLabel('С чем сравнить');
  const note = page.getByLabel('Заметка к этой версии');
  await page.goto(origin + '/?exercise=2');
  await note.fill('На границе');
  await page.getByRole('link', {name:'Решение',exact:true}).click();
  await project.selectOption('path-utils');
  await note.fill('Путь');
  await page.goBack();
  await expect(page).toHaveURL(origin + '/?exercise=2#rv-decision');
  await expect(project).toHaveValue('cashback-service');
  await expect(note).toHaveValue('На границе');
  await note.fill('Граница 1000');
  await page.goForward();
  await expect(project).toHaveValue('path-utils');
  await expect(note).toHaveValue('Путь');
  await page.goBack();
  await page.reload();
  await expect(note).toHaveValue('Граница 1000');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByLabel('Версия отчёта').selectOption('3');
  await base.selectOption('previous');
  await project.selectOption('id-format');
  await page.goBack();
  await expect(page.getByLabel('Версия отчёта')).toHaveValue('3');
  await expect(base).toHaveValue('previous');
  await page.goBack();
  await expect(base).toHaveValue('accepted');
  await page.goForward();
  await expect(base).toHaveValue('previous');
});

test('mobile call map shows every branch at native zoom without horizontal clipping', async ({page}) => {
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin + '/?exercise=2');
  await page.getByRole('button', {name:'Схема',exact:true}).click();
  const region = page.getByRole('region', {name:'Схема связей'});
  await expect(region.locator('.im-node')).toHaveCount(4);
  for (const width of [390,320]) {
    await page.setViewportSize({width,height:844});
    await expect.poll(() => region.evaluate(stage => {
      const area = stage.getBoundingClientRect();
      return stage.scrollWidth === stage.clientWidth && [...stage.querySelectorAll('.im-node')].every(node => {
        const rect = node.getBoundingClientRect();
        return rect.left >= area.left && rect.right <= area.right &&
          rect.top >= area.top && rect.bottom <= area.bottom;
      });
    })).toBe(true);
  }
  await region.getByRole('button', {name:/^Функция decline/}).click();
  await expect(page.locator('.rv-source-head')).toContainText('rules.ts:2');
});

test('opening the calculator brings its result into view on a short laptop screen', async ({page}) => {
  await page.setViewportSize({width:1366,height:768});
  await page.goto(origin + '/?exercise=2');
  await page.getByText('Проверить сумму', {exact:true}).click();
  await expect(page.locator('.probe output')).toBeInViewport({ratio: 0.99});
});
