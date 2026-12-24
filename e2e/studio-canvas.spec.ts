import { test, expect, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { companion, fixtureSite, setup, submit, web } from './studio-connect.js';

let server: Awaited<ReturnType<typeof companion>>['server'];
let origin: string;
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const countSelected = (page: Page, count: number) =>
  expect(page.locator('.canvas .node[aria-pressed="true"]')).toHaveCount(count);

async function capture(page: Page, name: string) {
  if (!process.env.TRACE_SCREEN_DIR) return;
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await page.screenshot({
    path: resolve(process.env.TRACE_SCREEN_DIR, 'studio-' + name + '.png'),
    animations: 'disabled',
  });
}

test.beforeAll(async () => {
  ({ server, origin } = await companion());
});
test.afterAll(async () => {
  await server.close();
});

test('Studio selects a group, moves it, aligns, duplicates internal edges and undoes deletion', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 920 });
  await fixtureSite(page, origin);
  await page.goto(web + '?view=studio');
  await button(page, 'Открыть пример').click();
  await setup(page, origin);
  const one = button(page, 'register');
  const two = button(page, 'signup');
  await two.press('Enter');
  await expect(page.getByLabel('Имя узла')).toHaveValue('signup');
  await page.getByRole('dialog').getByRole('button', { name: 'Закрыть' }).click();
  await one.click();
  await two.click({ modifiers: ['Shift'] });
  await countSelected(page, 2);
  await capture(page, 'desktop');
  const a = (await one.boundingBox())!;
  const b = (await two.boundingBox())!;
  await page.mouse.move(a.x + 40, a.y + 30);
  await page.mouse.down();
  await page.mouse.move(a.x + 40, a.y + 73, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await two.boundingBox())!.y - b.y).toBeGreaterThan(40);
  await countSelected(page, 2);
  await button(page, 'Выровнять в столбец').click();
  await expect
    .poll(async () => Math.abs((await one.boundingBox())!.x - (await two.boundingBox())!.x))
    .toBeLessThan(1);
  await page.keyboard.press('Control+d');
  await expect(page.locator('.canvas .node')).toHaveCount(7);
  await expect(page.locator('.canvas .edges .hit')).toHaveCount(5);
  await page.keyboard.press('Delete');
  await expect(page.locator('.canvas .node')).toHaveCount(5);
  await expect(page.locator('.canvas .edges .hit')).toHaveCount(4);
  await button(page, 'Отменить').click();
  await expect(page.locator('.canvas .node')).toHaveCount(7);
  await button(page, 'Повторить').click();
  await expect(page.locator('.canvas .node')).toHaveCount(5);
});

test('Studio marquee selects linked nodes and notes persist separately from the graph', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await fixtureSite(page, origin);
  await page.goto(web + '?view=studio');
  await button(page, 'Открыть пример').click();
  await setup(page, origin);
  await button(page, 'Выделить рамкой').click();
  const first = (await button(page, 'register').boundingBox())!;
  const last = (await button(page, 'signup').boundingBox())!;
  await page.mouse.move(first.x - 12, first.y - 12);
  await page.mouse.down();
  await page.mouse.move(last.x + last.width + 12, last.y + last.height + 12, { steps: 4 });
  await page.mouse.up();
  await countSelected(page, 2);
  await expect(button(page, 'Добавить в контекст')).toBeEnabled();
  await button(page, 'Добавить заметку').click();
  await page.getByLabel('Текст заметки').fill('Проверить дубли писем');
  await button(page, 'Сохранить заметку').click();
  const memo = button(page, 'Заметка Проверить дубли писем');
  await expect(memo).toBeVisible();
  await memo.press('Enter');
  await expect(page.getByLabel('Текст заметки')).toHaveValue('Проверить дубли писем');
  await page.getByRole('dialog').getByRole('button', { name: 'Закрыть' }).click();
  await capture(page, 'note');
  await page.reload();
  await button(page, 'Открыть пример').click();
  await setup(page, origin);
  await expect(memo).toBeVisible();
  await button(page, 'Изменить заметку').click();
  await button(page, 'Удалить заметку').click();
  await expect(memo).toHaveCount(0);
  await expect(page.locator('.canvas .node')).toHaveCount(5);
  await submit(page);
  await expect(button(page, 'Отклонить')).toBeVisible();
  await capture(page, 'proposal');
  await page.keyboard.press('Delete');
  await expect(page.locator('.canvas .node')).toHaveCount(6);
  await button(page, 'Отклонить').click();
  await expect(page.locator('.canvas .node')).toHaveCount(5);
});

test('Studio zooms with two fingers and preserves the diagram on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixtureSite(page, origin);
  await page.goto(web + '?view=studio');
  await button(page, 'Открыть пример').click();
  await setup(page, origin);
  await expect(button(page, 'Вместить схему')).toBeVisible();
  const scale = () =>
    page
      .locator('.canvas .zoom button')
      .nth(1)
      .evaluate((n) => parseInt(n.textContent!));
  const initial = await scale();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [
      { id: 1, x: 140, y: 300 },
      { id: 2, x: 250, y: 300 },
    ],
  });
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [
      { id: 1, x: 70, y: 300 },
      { id: 2, x: 320, y: 300 },
    ],
  });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(scale).toBeGreaterThan(initial);
  await button(page, 'Вместить схему').click();
  await expect.poll(scale).toBe(initial);
  await button(page, 'Мини-карта').click();
  await expect(page.getByRole('img', { name: 'Обзор схемы' })).toBeVisible();
  await capture(page, 'phone');
  await button(page, 'Узел').click({ trial: true });
  await button(page, 'Соединить узлы').click({ trial: true });
  await expect(button(page, 'Узел')).toBeVisible();
  await expect(button(page, 'Соединить узлы')).toBeVisible();
  await expect(page.locator('.canvas .node')).toHaveCount(5);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  await page.setViewportSize({ width: 320, height: 650 });
  await button(page, 'Выделить рамкой').click({ trial: true });
  await button(page, 'Вместить схему').click({ trial: true });
  await button(page, 'Узел').click({ trial: true });
  await capture(page, 'narrow');
});
