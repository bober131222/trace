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
      for (const block of ['signup', 'queue', 'sendEmail']) {
        await art.getByText(block, { exact: true }).tap();
        await expect(scene.locator('.storyNote,.storyRail')).toHaveCount(0);
        expect(await scene.evaluate((el) => el.clientHeight)).toBe(originalHeight);
      }
      await expect(page.locator('#crew').getByRole('button', { name: 'Архитектор' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);
      expect({ calls, unexpected }).toEqual({ calls: [], unexpected: [] });
    });
  });
}

test('Системное уменьшение движения скрывает даже уже нарисованный кадр', async ({ page }) => {
  const { calls, unexpected } = await fixtureSite(page, 'http://127.0.0.1:4317');
  await page.goto(web);
  const scene = page.locator('.workshop');
  const layer = scene.locator('canvas');
  await expect(scene.locator('.workshopStill')).toBeVisible();
  await expect(layer).toBeHidden();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  // Simulate a ready frame on runners without WebGL. The CSS safeguard must
  // work before the renderer receives the media query event.
  await scene.evaluate((el) => el.setAttribute('data-live', 'true'));
  await expect(layer).toBeVisible();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await scene.evaluate((el) => el.setAttribute('data-live', 'true'));
  await expect(layer).toBeHidden();
  await expect(scene.locator('.workshopStill')).toBeVisible();
  expect({ calls, unexpected }).toEqual({ calls: [], unexpected: [] });
});
