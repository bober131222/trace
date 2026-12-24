import { expect, test, type Page } from '@playwright/test';
import { fixtureSite, web } from './studio-connect.js';

async function openExample(page: Page) {
  const network = await fixtureSite(page, 'http://127.0.0.1:4317');
  await page.goto(web + '#architecture');
  const demo = page.getByRole('region', { name: 'Почему пришло два письма?' });
  await demo.scrollIntoViewIfNeeded();
  const control = (name: string | RegExp) =>
    demo.getByRole('button', { name, exact: typeof name === 'string' });
  const report = demo.getByRole('status');
  await expect(demo).toContainText('Аня зарегистрировалась один раз');
  await expect(report).toContainText('Код отправляет письмо дважды');
  await expect(report.getByText('Добро пожаловать!', { exact: true })).toHaveCount(2);
  return { control, demo, report, network };
}

test('Поток следует за блоками и показывает двойную отправку в обход очереди', async ({ page }) => {
  const { control, demo, report, network } = await openExample(page);
  const queue = control(/^Очередь/);
  const path = demo.locator('.fp-line').first();
  const before = await path.getAttribute('d');
  const y = () => queue.evaluate((el) => (el as HTMLButtonElement).offsetTop);
  const origin = await y();
  const box = (await queue.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 12, box.y + box.height / 2 + 55, { steps: 5 });
  await page.mouse.up();
  await expect.poll(y).toBeGreaterThan(origin + 35);
  await expect(path).not.toHaveAttribute('d', before!);
  await expect(queue).toHaveAttribute('aria-pressed', 'false');
  await expect(demo.locator('.fp-pulse').first()).toHaveCSS('animation-iteration-count', '1');
  await control('Убрать прямую отправку').click();
  await expect(report).toContainText('одно приветствие');
  await expect(report.getByText('Добро пожаловать!', { exact: true })).toHaveCount(1);
  await expect(report).not.toContainText('Напрямую');
  await control('Вернуть вторую отправку').click();
  await expect(report).toContainText('Код отправляет письмо дважды');
  await expect(demo.locator('.fp-line')).toHaveCount(3);
  await control('Разорвать связь signup() → sendEmail()').click();
  await expect(report).toContainText('одно приветствие');
  await control('Сначала').click();
  await expect.poll(y).toBe(origin);
  expect(network).toEqual({ calls: [], unexpected: [] });
});

test('Клавиатура перемещает блоки, меняет связь и отменяет выбор', async ({ page }) => {
  const { control, report, network } = await openExample(page);
  await control('Разорвать связь signup() → sendEmail()').press('Enter');
  await expect(control('Вернуть вторую отправку')).toBeFocused();
  const source = control(/^Регистрация/);
  const queue = control(/^Очередь/);
  const top = () => source.evaluate((el) => (el as HTMLButtonElement).offsetTop);
  const y = await top();
  await source.press('ArrowUp');
  await expect.poll(top).toBeLessThan(y);
  await source.press('Enter');
  await expect(source).toHaveAttribute('aria-pressed', 'true');
  await source.press('Escape');
  await expect(source).toHaveAttribute('aria-pressed', 'false');
  await source.press('Enter');
  await queue.press('Space');
  await expect(report).toContainText('Регистрация не передаёт задачу в очередь');
  await control('Соединить signup() → emailQueue').press('Enter');
  await expect(report).toContainText('одно приветствие');
  expect(network).toEqual({ calls: [], unexpected: [] });
});

test.describe('На телефоне без анимации', () => {
  test.use({ viewport: { width: 320, height: 640 }, hasTouch: true, reducedMotion: 'reduce' });
  test('Связи можно отключить, восстановить и исправить без агента', async ({ page }) => {
    const { control, demo, report, network } = await openExample(page);
    await expect(demo.locator('.fp-pulse').first()).toBeHidden();
    await control('Разорвать связь signup() → sendEmail()').tap();
    await expect(report).toContainText('одно приветствие');
    await control('Разорвать связь emailQueue → sendEmail()').tap();
    await expect(report).toContainText('Задача осталась в очереди');
    await control(/^Отправка письма/).tap();
    await control(/^Очередь/).tap();
    await expect(report).toContainText('одно приветствие');
    await control(/^Регистрация/).tap();
    await control(/^Отправка письма/).tap();
    await expect(report).toContainText('Код отправляет письмо дважды');
    await control('Разорвать связь signup() → emailQueue').tap();
    await expect(report).toContainText('Письмо уходит напрямую');
    await control('Восстановить очередь').tap();
    await expect(report).toContainText('одно приветствие');
    await expect(demo.locator('.fp-line')).toHaveCount(2);
    expect(await demo.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(network).toEqual({ calls: [], unexpected: [] });
  });
});
