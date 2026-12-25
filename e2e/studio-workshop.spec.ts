import { test, expect } from '@playwright/test';
import { web, fixtureSite } from './studio-connect.js';

test.use({ reducedMotion: 'reduce' });

test('Иллюстрация на главной не дублирует управление ролями', async ({ page }) => {
  const { calls, unexpected } = await fixtureSite(page, 'http://127.0.0.1:4317');
  await page.goto(web);
  const scene = page.locator('.workshop');
  const crew = page.locator('#crew');
  const role = (name: string) => crew.getByRole('button', { name, exact: true });
  const signup = crew.getByRole('switch', { name: /signup/ });
  await page.getByRole('button', { name: 'Архитектура', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Ваш код на одной схеме.', exact: true })).toBeVisible();
  await expect(scene.locator('.workshopStill')).toBeVisible();
  await expect(scene.locator('.namePin,.storyRail,.storyNote,.toy,button,[tabindex]')).toHaveCount(0);
  await expect(page.getByLabel('Задача для архитектора')).toHaveCount(0);
  await role('Разработчик').press('Enter');
  await expect(role('Разработчик')).toHaveAttribute('aria-pressed', 'true');
  await signup.press('Space');
  await expect(signup).toHaveAttribute('aria-checked', 'false');
  await role('Архитектор').press('Enter');
  await expect(signup).toHaveAttribute('aria-checked', 'true');
  await role('Разработчик').press('Enter');
  await expect(signup).toHaveAttribute('aria-checked', 'false');
  expect({ calls, unexpected }).toEqual({ calls: [], unexpected: [] });
});

for (const viewport of [
  { width: 393, height: 660 },
  { width: 844, height: 390 },
]) {
  test.describe('Касания в иллюстрации при ширине ' + viewport.width, () => {
    test.use({ viewport, hasTouch: true });
    test('Касания не создают панелей и не меняют роль', async ({ page }) => {
      const { calls, unexpected } = await fixtureSite(page, 'http://127.0.0.1:4317');
      await page.goto(web);
      const scene = page.locator('.workshop');
      const art = scene.locator('.workshopArt');
      const originalHeight = await scene.evaluate((el) => el.clientHeight);
      for (const block of ['тест', 'total', 'доставка']) {
        await art.getByText(block, { exact: true }).tap();
        await expect(scene.locator('.storyNote,.storyRail')).toHaveCount(0);
        expect(await scene.evaluate((el) => el.clientHeight)).toBe(originalHeight);
      }
      await page.getByRole('button', { name: 'Архитектура', exact: true }).tap();
      await expect(page.locator('#crew').getByRole('button', { name: 'Архитектор' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);
      expect({ calls, unexpected }).toEqual({ calls: [], unexpected: [] });
    });
  });
}

test('Вне иллюстрации за мышью следят все три персонажа даже без WebGL', async ({ page }) => {
  await fixtureSite(page, 'http://127.0.0.1:4317');
  await page.setViewportSize({ width: 1440, height: 950 });
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = new Proxy(original, {
      apply(target, self, args) {
        return args[0] === 'webgl2' ? null : Reflect.apply(target, self, args);
      },
    });
  });
  await page.goto(web);
  const scene = page.locator('.workshop');
  const layer = scene.locator('.workshopEyes');
  await expect(scene.locator('.workshopStill')).toBeVisible();
  await expect(scene.locator('canvas:visible')).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(layer).toBeVisible();
  // Measure the horizontal centre of the dark pupil on one eye per character.
  // This checks the actual drawing and fails if a listener only changes attributes.
  const positions = () =>
    layer.evaluate((canvas: HTMLCanvasElement) => {
      const ctx = canvas.getContext('2d')!;
      const scale = canvas.width / 1536;
      return [
        [323, 407],
        [717, 356],
        [1247, 472],
      ].map(([x, y]) => {
        const size = Math.round(124 * scale);
        const data = ctx.getImageData(
          Math.round(x * scale - size / 2),
          Math.round((y * canvas.height) / 1024 - size / 2),
          size,
          size,
        ).data;
        let sum = 0,
          count = 0;
        for (let i = 0; i < data.length; i += 4)
          if (data[i] < 85 && data[i + 3] === 255) {
            sum += ((i / 4) % size) - size / 2;
            count++;
          }
        return Math.round(sum / count / scale);
      });
    });
  const direction = async (sign: number) =>
    expect.poll(async () => (await positions()).every((x) => x * sign > 7)).toBe(true);
  await page.mouse.move(30, 120);
  await direction(-1);
  await page.mouse.move(1400, 120);
  await direction(1);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(scene.locator('canvas:visible')).toHaveCount(0);
  await expect(scene.locator('.workshopStill')).toBeVisible();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(layer).toBeVisible();
  await page.mouse.move(65, 145);
  await direction(-1);
});

test('Карта заказа связывает тест с правилом доставки и позволяет вернуть ошибку', async ({ page }) => {
  await fixtureSite(page, 'http://127.0.0.1:4317');
  await page.goto(web);
  const map = page.locator('.orderMap');
  await expect(page.locator("#crew")).toBeVisible();
  for (const file of ['total.test.ts', 'total.ts', 'rules.ts']) {
    await map.locator('.orderPath button').filter({ hasText: file }).click();
    await expect(map.locator('small')).toHaveText('shipping/' + file);
  }
  await map.getByRole('button', { name: 'Заменить > на >=' }).click();
  await expect(map.locator('strong')).toHaveText(/Тест прошёл.*2\s000/);
  await map.getByRole('button', { name: 'Вернуть исходное условие' }).click();
  await expect(map.locator('strong')).toHaveText(/Тест упал.*2\s250/);
});
