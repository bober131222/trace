import { test as base, expect, type Page } from '@playwright/test';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { server } from '../src/api.js';
import { createDemo } from '../src/demo.js';

const entry = [
  "import { sendReceipt } from './mail';",
  'export function confirmOrder(id: number) {',
  '  return sendReceipt(id);',
  '}',
].join('\n');
const mail = 'export function sendReceipt(id: number) { return id + 1; }';
const wait = expect.configure({ timeout: 20_000 });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const saved = (page: Page, version: number) =>
  wait(page.getByText('Локально · ' + version, { exact: true })).toBeVisible();

const test = base.extend<{ project: { root: string; url: string } }>({
  project: async ({}, use) => {
    const temp = await mkdtemp(join(tmpdir(), 'trace-studio-live-'));
    try {
      const root = join(temp, 'order-service');
      await rename(await createDemo(temp), root);
      for (const file of ['cases.ts', 'payment.ts', 'payment.test.ts', 'trace-adapter', '.trace']) {
        await rm(join(root, file), { recursive: true, force: true });
      }
      await writeFile(join(root, 'order.ts'), entry);
      await writeFile(join(root, 'mail.ts'), mail);
      const app = await server({
        project: root,
        database: join(temp, 'history.sqlite'),
        ui: resolve('dist'),
      });
      try {
        const url = await app.listen({ host: '127.0.0.1', port: 0 });
        await use({ root, url });
      } finally {
        await app.close();
      }
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  },
});

test.describe.configure({ timeout: 75_000 });
test.use({ viewport: { width: 1440, height: 920 } });

test.beforeEach(async ({ context }) => {
  // All tabs, including reloads, use a test-only Codex catalog. Refuse real
  // providers even if an unexpected action is added to Studio's startup.
  await context.route(/\/api\/studio\/(?:codex|claude|chatgpt|models|ask)(?:\/.*)?$/, async (route) => {
    const req = route.request();
    if (req.method() === 'GET' && new URL(req.url()).pathname === '/api/studio/codex/session') {
      return route.fulfill({
        json: {
          ready: true,
          installed: true,
          models: [{ id: 'example-model', name: 'Example model' }],
          message: 'OK',
        },
      });
    }
    await route.abort();
    throw Error('Unexpected agent request in Studio fixture');
  });
});

async function connectAgent(page: Page) {
  await page.locator('.providerChoices').getByRole('button', { name: /Codex/ }).click();
  await expect(page.locator('.canvas')).toHaveCount(0);
  await button(page, 'Подключить Codex').click();
  const open = button(page, 'Открыть Studio');
  await expect(open).toBeDisabled();
  await page.getByLabel('Модель', { exact: true }).selectOption('example-model');
  await open.click();
  await expect(page.locator('.canvas')).toBeVisible();
}

async function capture(page: Page, name: string) {
  if (!process.env.TRACE_SCREEN_DIR) return;
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await page.screenshot({
    path: resolve(process.env.TRACE_SCREEN_DIR, 'studio-live-' + name + '.png'),
    animations: 'disabled',
  });
}

async function beginNode(page: Page, name: string) {
  await button(page, 'Узел').click();
  await page.getByLabel('Имя узла').fill(name);
}

async function addNode(page: Page, name: string) {
  await beginNode(page, name);
  await button(page, 'Добавить').click();
  await wait(button(page, name)).toBeVisible();
}

test('Studio inspects live TypeScript and follows disk changes without overwriting the plan', async ({
  page,
  project,
}) => {
  await page.goto(project.url + '/?view=studio');
  await connectAgent(page);
  await button(page, 'Факт').click();
  // A bundled entry point can load the review stylesheet while still mounting Studio.
  const layout = await page.locator('.app').evaluate((app) => ({
    display: getComputedStyle(app).display,
    scheme: getComputedStyle(document.documentElement).colorScheme,
    fits: document.documentElement.scrollHeight <= innerHeight,
  }));
  expect(layout).toEqual({ display: 'grid', scheme: 'dark', fits: true });
  await expect(button(page, 'confirmOrder')).toBeInViewport();
  await expect(page.locator('.canvas .node')).toHaveCount(2);
  await expect(page.locator('.canvas .edges .hit')).toHaveCount(1);
  await expect(button(page, 'Узел')).toHaveCount(0);
  await capture(page, 'graph');
  await button(page, 'confirmOrder').click();
  const code = page.locator('article .live-source');
  await wait(code).toHaveText(entry.slice(entry.indexOf('export')));
  await expect(button(page, 'Изменить')).toBeDisabled();
  await capture(page, 'source');
  await button(page, 'confirmOrder → sendReceipt').click();
  await wait(code).toHaveText(mail);

  const changed = 'export function sendReceipt(id: number) { return enqueue(id); }';
  await writeFile(
    join(project.root, 'mail.ts'),
    changed + '\nfunction enqueue(id: number) { return id + 2; }',
  );
  await wait(code).toHaveText(changed);
  await button(page, 'Холст').click();
  await wait(button(page, 'enqueue')).toBeVisible();
  await expect(page.locator('.canvas .edges .hit')).toHaveCount(2);
  await capture(page, 'updated');
  await button(page, 'План').click();
  await expect(button(page, 'enqueue')).toHaveCount(0);
  await expect(page.locator('.canvas .node')).toHaveCount(2);
  await saved(page, 0);
  await page.setViewportSize({ width: 390, height: 844 });
  await button(page, 'Агенты').click();
  await button(page, 'Факт').click();
  await expect(button(page, 'enqueue')).toBeInViewport();
  await capture(page, 'phone');
  await button(page, 'enqueue').click();
  await wait(code).toHaveText('function enqueue(id: number) { return id + 2; }');
  await capture(page, 'phone-source');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('Studio saves a shared plan, syncs open tabs and restores a version as a new revision', async ({
  page,
  context,
  project,
}) => {
  const other = await context.newPage();
  const url = project.url + '/?view=studio';
  await Promise.all([page.goto(url), other.goto(url)]);
  await Promise.all([connectAgent(page), connectAgent(other)]);
  await saved(page, 0);
  await saved(other, 0);
  await addNode(page, 'enqueue');
  await saved(page, 1);
  await other.bringToFront();
  await saved(other, 1);
  await expect(button(other, 'enqueue')).toBeVisible();
  await addNode(other, 'retry');
  await saved(other, 2);
  await page.bringToFront();
  await saved(page, 2);
  await expect(button(page, 'retry')).toBeVisible();

  await button(page, 'Версии холста').click();
  const versions = page.getByRole('dialog');
  await expect(versions.getByRole('button', { name: /^№2 .*Текущая/ })).toBeDisabled();
  await capture(page, 'history');
  page.once('dialog', (dialog) => dialog.accept());
  await versions.getByRole('button', { name: /^№1 .*Восстановить/ }).click();
  await saved(page, 3);
  await other.bringToFront();
  await saved(other, 3);
  await expect(button(other, 'retry')).toHaveCount(0);
  await other.reload();
  await connectAgent(other);
  await saved(other, 3);
  await expect(button(other, 'enqueue')).toBeVisible();
  await expect(button(other, 'retry')).toHaveCount(0);
  await button(other, 'Факт').click();
  await expect(button(other, 'enqueue')).toHaveCount(0);
  expect(await readFile(join(project.root, 'order.ts'), 'utf8')).toBe(entry);
  expect(await readFile(join(project.root, 'mail.ts'), 'utf8')).toBe(mail);
});

test('Studio resolves concurrent drafts by explicit choice without losing saved revisions', async ({
  page,
  context,
  project,
}) => {
  const other = await context.newPage();
  const url = project.url + '/?view=studio';
  await Promise.all([page.goto(url), other.goto(url)]);
  await Promise.all([connectAgent(page), connectAgent(other)]);
  await saved(page, 0);
  await saved(other, 0);
  // An open editor holds its base revision while another tab saves.
  await beginNode(other, 'localDraft');
  await addNode(page, 'sharedChange');
  await saved(page, 1);
  await other.bringToFront();
  await button(other, 'Добавить').click();
  await wait(other.getByRole('alert')).toContainText('Есть параллельная правка');
  await expect(button(other, 'localDraft')).toBeVisible();
  await expect(button(other, 'Сохранить мою')).toBeEnabled();
  await capture(other, 'conflict');
  const board = await (await page.request.get(project.url + '/api/studio/board')).json();
  expect(board.revision).toBe(1);
  expect(board.plan.nodes.map((n: { name: string }) => n.name).sort()).toEqual([
    'confirmOrder',
    'sendReceipt',
    'sharedChange',
  ]);
  other.once('dialog', (dialog) => dialog.accept());
  await button(other, 'Загрузить общую').click();
  await saved(other, 1);
  await expect(other.getByRole('alert')).toHaveCount(0);
  await expect(button(other, 'localDraft')).toHaveCount(0);
  await expect(button(other, 'sharedChange')).toBeVisible();

  // Choosing the local draft on a second conflict must append to history.
  await beginNode(other, 'keepDraft');
  await addNode(page, 'secondChange');
  await saved(page, 2);
  await button(other, 'Добавить').click();
  await wait(other.getByRole('alert')).toContainText('Есть параллельная правка');
  other.once('dialog', (dialog) => dialog.accept());
  await button(other, 'Сохранить мою').click();
  await saved(other, 3);
  await page.bringToFront();
  await saved(page, 3);
  await expect(button(page, 'keepDraft')).toBeVisible();
  await expect(button(page, 'secondChange')).toHaveCount(0);
  const previous = await (await page.request.get(project.url + '/api/studio/board?version=2')).json();
  expect(previous.plan.nodes).toContainEqual(expect.objectContaining({ name: 'secondChange' }));
});

test('Studio links enter a TRACE draft and survive subsequent edits', async ({ page, project }) => {
  await page.goto(project.url + '/?view=studio');
  await connectAgent(page);
  await addNode(page, 'future');
  await saved(page, 1);
  await page.goto(project.url + '/?view=plans');
  await button(page, 'Создать план').click();
  await page.getByPlaceholder('Что нужно изменить?').fill('Отправка чека');
  await page.getByPlaceholder('tests/payment.test.ts').fill('test.ts');
  await page.getByPlaceholder('CashbackService.credit').fill('Mail.sendReceipt');
  await button(page, 'Взять из Studio').click();
  await expect(page.locator('.editor-link')).toContainText('sendReceipt');
  await button(page, 'Сохранить черновик').click();
  await button(page, 'Изменить').click();
  await expect(page.locator('.editor-link')).toContainText('confirmOrder');
  await page.getByPlaceholder('Что нужно изменить?').fill('Новый чек');
  await button(page, 'Сохранить черновик').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const { task } = await (await page.request.get(project.url + '/api/state')).json();
  expect(task.draft.expectedEdges).toEqual([
    {
      kind: 'call',
      from: { file: 'order.ts', symbol: 'confirmOrder' },
      to: { file: 'mail.ts', symbol: 'sendReceipt' },
    },
  ]);
});

test('Codex runs only on explicit dispatch with model, limits and selected source', async ({
  page,
  project,
}) => {
  const sent: Array<{ model: string; requestLimit: number; prompt: string }> = [];
  await page.route('**/api/studio/codex', async (route) => {
    expect(route.request().method()).toBe('POST');
    sent.push(route.request().postDataJSON());
    await route.fulfill({
      json: {
        content: JSON.stringify({
          message: 'Добавлен чек',
          nodes: [{ name: 'deliver', id: 'q', kind: 'service', file: 'deliver.ts' }],
          edges: [{ from: 'n1', to: 'q' }],
        }),
      },
    });
  });
  await page.goto(project.url + '/?view=studio');
  await connectAgent(page);
  await page.getByRole('switch', { name: /sendReceipt/ }).click();
  await page.locator('.assistant summary').filter({ hasText: 'Ограничения запроса' }).click();
  await page.getByLabel('Запросы за 24 ч').selectOption('1');
  await page.getByPlaceholder('Что изменить в архитектуре?').fill('Добавь доставку');
  await page.getByLabel('Включить фрагменты кода').check();
  await button(page, 'Проверить запрос').click();
  const preview = await page.getByLabel('Текст запроса').inputValue();
  expect(preview).toContain('return id + 1');
  expect(preview).not.toContain('confirmOrder');
  expect(sent).toHaveLength(0);
  await capture(page, 'codex');
  await button(page, 'Отправить агенту').click();
  await expect(button(page, 'deliver')).toBeVisible();
  await expect(button(page, 'deliver')).toHaveAccessibleDescription(/^Новый узел · .*deliver\.ts/);
  expect(sent).toEqual([
    expect.objectContaining({ model: 'example-model', requestLimit: 1, prompt: preview }),
  ]);
  await button(page, 'Отклонить').click();
  await expect(button(page, 'deliver')).toHaveCount(0);
  expect((await (await page.request.get(project.url + '/api/studio/board')).json()).revision).toBe(0);
});

test('Import plans stay comparable after adding a call and links can be removed with the keyboard', async ({
  page,
  project,
}) => {
  await writeFile(
    join(project.root, 'order.ts'),
    "import { sendReceipt } from './mail';\nexport function confirmOrder() { return 1 }",
  );
  await page.goto(project.url + '/?view=studio');
  await connectAgent(page);
  await expect(button(page, 'order.ts')).toBeVisible();
  await writeFile(join(project.root, 'order.ts'), entry);
  await button(page, 'Факт').click();
  await button(page, 'Вызовы').click();
  await wait(button(page, 'confirmOrder')).toBeVisible();
  await wait(page.locator('.canvas .edges .hit')).toHaveCount(1);
  await button(page, 'Импорты').click();
  await wait(button(page, 'order.ts')).toBeVisible();
  await wait(page.locator('.canvas .edges .hit')).toHaveCount(1);
  await button(page, 'План').click();
  await button(page, 'Сверка').click();
  await expect(page.locator('.checks .matched')).toHaveCount(1);
  await button(page, 'Холст').click();
  await button(page, 'Найти узел или связь').click();
  await page.getByLabel('Поиск по схеме').fill('order.ts → mail.ts');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await button(page, 'Удалить связь').press('Enter');
  await expect(page.locator('.canvas .edges .hit')).toHaveCount(0);
  await button(page, 'Отменить').click();
  await expect(page.locator('.canvas .edges .hit')).toHaveCount(1);
});

test('A large chain stays readable and a full canvas is reduced before requesting an edit', async ({
  page,
  project,
}) => {
  await writeFile(
    join(project.root, 'order.ts'),
    Array.from(
      { length: 61 },
      (_, i) =>
        'export function step' + i + '(){return ' + (i === 60 ? '0' : 'step' + (i + 1) + '()') + '}',
    ).join('\n'),
  );
  await page.goto(project.url + '/?view=studio');
  await connectAgent(page);
  await expect(page.locator('.canvas .node')).toHaveCount(60);
  await button(page, 'Найти узел или связь').click();
  await page.getByLabel('Поиск по схеме').fill('step55');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /^step55 order/ })
    .click();
  await expect(button(page, 'step55')).toBeInViewport();
  expect((await button(page, 'step55').boundingBox())!.width).toBeGreaterThan(110);
  await capture(page, 'large');
  await page.getByRole('switch', { name: /^step55 / }).click();
  await page.getByPlaceholder('Что изменить в архитектуре?').fill('Предложи очередь');
  await button(page, 'Проверить запрос').click();
  await expect(page.getByRole('dialog')).toContainText('Холст заполнен');
  await expect(button(page, 'Отправить агенту')).toBeDisabled();
  page.once('dialog', (d) => d.accept());
  await button(page, 'Оставить в плане выбранные узлы · 1').click();
  await expect(page.locator('.canvas .node')).toHaveCount(1);
  await button(page, 'Проверить запрос').click();
  await expect(button(page, 'Отправить агенту')).toBeEnabled();
  await button(page, 'Закрыть').click();
  await button(page, 'Отменить').click();
  await expect(page.locator('.canvas .node')).toHaveCount(60);
});
