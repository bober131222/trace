import { test, expect, type Page } from '@playwright/test';
import { button, companion, fixtureSite, setup, web } from './studio-connect.js';

let server: Awaited<ReturnType<typeof companion>>['server'];
let origin: string;
const start = web + '?view=studio';
const draft = (page: Page) => page.getByLabel('Что изменить в архитектуре?');
const boardKey = (url: string) => 'trace-studio.2.board-' + new URL(url).searchParams.get('board');
const read = (page: Page, key: string) => page.evaluate((k) => localStorage.getItem(k), key);
const saved = (page: Page) => expect(page.locator('.status')).toHaveText('В браузере');

test.beforeAll(async () => {
  ({ server, origin } = await companion());
});
test.afterAll(async () => {
  await server.close();
});
test.beforeEach(async ({ page }) => {
  test.setTimeout(60_000);
  await fixtureSite(page, origin);
  await page.goto(start);
});

async function create(page: Page, task = '') {
  await button(page, 'Подключить ИИ').click();
  await setup(page, origin, true);
  await button(page, 'Начать с пустой схемы').click();
  await page.getByLabel('Задача для архитектора').fill(task);
  await button(page, 'Создать схему').click();
  await expect(page).toHaveURL(
    /\?view=studio&board=[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
  );
  await saved(page);
  await expect(page.locator('.canvas .node')).toHaveCount(0);
  await expect(draft(page)).toHaveValue(task);
  await expect.poll(() => read(page, boardKey(page.url()))).not.toBeNull();
  return page.url();
}

async function reopen(page: Page, url: string) {
  await page.goto(url);
  await setup(page, origin);
  await saved(page);
}

async function prepareNode(page: Page, name: string) {
  await button(page, 'Узел').click();
  await page.getByLabel('Имя узла').fill(name);
}

test('A personal task starts with no sample context, requires approval and restores the accepted graph', async ({
  page,
  context,
}) => {
  const task = 'Свяжи заказы с хранилищем';
  const sent: string[] = [];
  await context.route(origin + '/api/studio/codex', async (route) => {
    sent.push(route.request().postDataJSON().prompt);
    await route.fulfill({
      json: {
        input: 120,
        output: 40,
        content: JSON.stringify({
          message: 'Заказы связаны с хранилищем.',
          nodes: [
            { id: 'a', kind: 'service', name: 'checkout', file: 'order.ts' },
            { id: 'b', kind: 'database', name: 'ledger', file: 'ledger.ts' },
          ],
          edges: [{ from: 'a', to: 'b' }],
          removeEdges: [],
        }),
      },
    });
  });
  const demo = 'trace-studio.2.demo';
  await page.evaluate((key) => localStorage.setItem(key, 'untouched'), demo);
  const url = await create(page, task);
  await expect(page.getByRole('switch')).toHaveCount(0);
  await page.locator('.agent').filter({ hasText: 'Разработчик' }).click();
  await expect(draft(page)).toHaveValue('');
  await page.locator('.agent').filter({ hasText: 'Архитектор' }).click();
  await button(page, 'Проверить запрос').click();
  const open = page.waitForEvent('popup');
  await button(page, 'Подтвердить в TRACE').click();
  const popup = await open;
  await expect(button(popup, 'Отправить агенту')).toBeVisible();
  expect(sent).toHaveLength(0);
  await button(popup, 'Отправить агенту').click();
  await button(page, 'Применить').click();
  expect(sent).toHaveLength(1);
  expect(JSON.parse(sent[0].split('\n').at(-1)!)).toMatchObject({
    task,
    diagram: { nodes: [], edges: [] },
  });
  await button(page, 'Выбрать все').click();
  await page.getByLabel('Включить фрагменты кода').check();
  await saved(page);
  await page.reload();
  await setup(page, origin);
  await expect(page.locator('.canvas .node')).toHaveCount(2);
  await expect(page.locator('.canvas .hit')).toHaveCount(1);
  await expect(page.locator('.usage')).toContainText('120 / 40');
  await expect(draft(page)).toBeDisabled();
  await page.getByRole('button', { name: /Использовать с Codex/ }).click();
  await expect(draft(page)).toHaveValue(task);
  await expect(draft(page)).toBeEnabled();
  await expect(page.getByLabel('Включить фрагменты кода')).not.toBeChecked();
  await expect(page.getByRole('switch', { checked: true })).toHaveCount(0);
  expect(sent).toHaveLength(1);
  expect(await read(page, demo)).toBe('untouched');
  expect(await read(page, boardKey(url) + '.usage')).toBeNull();
});

test('Two tabs editing the same empty board keep both independent versions after reload', async ({
  page,
  context,
}) => {
  const url = await create(page);
  const second = await context.newPage();
  await reopen(second, url);
  await expect(second.locator('.canvas .node')).toHaveCount(0);
  await Promise.all([prepareNode(page, 'firstNode'), prepareNode(second, 'secondNode')]);
  await Promise.all([button(page, 'Добавить').click(), button(second, 'Добавить').click()]);
  await expect.poll(() => page.url() !== second.url()).toBe(true);
  const fork = page.url() === url ? second : page;
  await expect(fork.getByRole('alert')).toContainText('в отдельной копии');
  await expect(fork.getByRole('link', { name: 'Открыть исходную схему' })).toHaveAttribute(
    'href',
    new URL(url).search,
  );
  await button(fork, 'Закрыть уведомление').click();
  const home = await context.newPage();
  await home.goto(web);
  await button(home, 'Мои схемы').click();
  const boards = home.getByRole('dialog');
  await expect(boards.getByRole('link')).toHaveCount(2);
  for (const address of [url, fork.url()])
    await expect(boards.locator('a[href="' + new URL(address).search + '"]')).toBeVisible();
  await expect(boards).not.toContainText('firstNode');
  await home.close();
  await draft(fork).fill('Независимая правка');
  await saved(fork);
  for (const [tab, node] of [
    [page, 'firstNode'],
    [second, 'secondNode'],
  ] as const) {
    const address = tab.url();
    await reopen(tab, address);
    await expect(button(tab, node)).toBeVisible();
    await expect(tab.locator('.canvas .node')).toHaveCount(1);
    await expect(draft(tab)).toHaveValue(tab === fork ? 'Независимая правка' : '');
  }
});

test('Edits after deletion in another tab cannot resurrect the deleted board', async ({
  page,
  context,
}) => {
  const url = await create(page);
  const second = await context.newPage();
  await reopen(second, url);
  await button(page, 'Проект').click();
  page.once('dialog', (dialog) => dialog.accept());
  await button(page, 'Удалить эту схему').click();
  await expect(page).toHaveURL(start);
  await prepareNode(second, 'retained');
  await button(second, 'Добавить').click();
  await expect(second.getByRole('alert')).toContainText('удалена в другой вкладке');
  await expect(second).not.toHaveURL(url);
  expect(await read(second, boardKey(url))).toBeNull();
  expect(await read(second, boardKey(url) + '.usage')).toBeNull();
  await reopen(second, second.url());
  await expect(button(second, 'retained')).toBeVisible();
});
