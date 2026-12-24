import { test, expect } from '@playwright/test';
import { web, button, fixtureSite } from './studio-connect.js';

test.use({ reducedMotion: 'reduce' });

test('Ручной выбор роли останавливает показ и сохраняет выбор контекста', async ({ page }) => {
  const { calls, unexpected } = await fixtureSite(page, 'http://127.0.0.1:4317');
  await page.clock.install();
  await page.goto(web);
  const workshop = page.locator('.workshop');
  const crew = page.locator('#crew');
  const role = (name: string) => workshop.getByRole('button', { name, exact: true });
  const signup = crew.getByRole('switch', { name: /signup/ });
  const task = page.getByLabel('Задача для архитектора');
  await expect(page.getByRole('heading', { name: 'Ваш код на одной схеме.', exact: true })).toBeVisible();
  await expect(workshop.locator('.namePin')).toHaveCount(0);
  await expect(workshop.locator('.storyPlay')).toContainText('Как работает команда');
  await expect(task).toHaveCount(0);
  await button(page, 'Показать работу команды').press('Enter');
  await button(page, 'Приостановить показ').press('Space');
  await button(page, 'Продолжить показ').press('Enter');
  await expect(button(page, 'Приостановить показ')).toBeVisible();
  await role('Разработчик').press('Enter');
  await expect(button(page, 'Продолжить показ')).toBeVisible();
  await page.clock.fastForward(30_000);
  await expect(role('Разработчик')).toHaveAttribute('aria-pressed', 'true');
  await expect(crew.getByRole('button', { name: 'Разработчик' })).toHaveAttribute('aria-pressed', 'true');
  await signup.press('Space');
  await expect(signup).toHaveAttribute('aria-checked', 'false');
  await role('Архитектор').press('Enter');
  await expect(signup).toHaveAttribute('aria-checked', 'true');
  await role('Разработчик').press('Enter');
  await expect(signup).toHaveAttribute('aria-checked', 'false');
  await expect(task).toHaveCount(0);
  expect({ calls, unexpected }).toEqual({ calls: [], unexpected: [] });
});

test.describe('На сенсорном экране', () => {
  test.use({ viewport: { width: 393, height: 660 }, hasTouch: true });

  test('Каждая плашка открывает своё объяснение без обращения к модели', async ({ page }) => {
    const { calls, unexpected } = await fixtureSite(page, 'http://127.0.0.1:4317');
    await page.goto(web);
    const workshop = page.locator('.workshop');
    const note = workshop.locator('.deskNote');
    for (const [name, detail] of [
      ['signup', /регистрац/i],
      ['queue', /очеред/i],
      ['sendEmail', /письм/i],
    ] as const) {
      await workshop.getByRole('button', { name, exact: true }).tap();
      await expect(note).toBeVisible();
      await expect(note).toContainText(detail);
    }
    const reviewer = workshop.getByRole('button', { name: 'Ревьюер', exact: true });
    await reviewer.tap();
    await expect(reviewer).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#crew').getByRole('button', { name: 'Ревьюер' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect({ calls, unexpected }).toEqual({ calls: [], unexpected: [] });
  });
});

test('После ручного перехода у шага есть полное время, а закрытие возвращает фокус', async ({ page }) => {
  await fixtureSite(page, 'http://127.0.0.1:4317');
  await page.clock.install({ time: new Date('2026-01-01T10:00:00Z') });
  await page.goto(web);
  await page.clock.pauseAt(new Date('2026-01-01T10:01:00Z'));
  const workshop = page.locator('.workshop');
  const role = (name: string) => workshop.getByRole('button', { name, exact: true });
  await role('Показать работу команды').press('Enter');
  await page.clock.fastForward(5100);
  await role('Архитектор').press('ArrowRight');
  const dev = role('Разработчик');
  await expect(dev).toBeFocused();
  await role('Продолжить показ').press('Enter');
  await page.clock.fastForward(5100);
  await expect(dev).toHaveAttribute('aria-pressed', 'true');
  await page.clock.fastForward(550);
  const reviewer = role('Ревьюер');
  await expect(reviewer).toHaveAttribute('aria-pressed', 'true');
  await page.clock.fastForward(5700);
  await expect(role('Повторить показ')).toBeVisible();
  await role('Закрыть подсказку').press('Enter');
  await expect(reviewer).toBeFocused();
  await expect(page.locator('#crew').getByRole('button', { name: 'Архитектор' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await role('queue').press('Enter');
  await role('Закрыть подсказку').press('Escape');
  await expect(role('queue')).toBeFocused();
});

test('В горизонтальной ориентации касание персонажа показывает пояснение в пределах экрана', async ({
  browser,
}) => {
  const page = await browser.newPage({
    viewport: { width: 844, height: 390 },
    hasTouch: true,
    reducedMotion: 'reduce',
  });
  try {
    await fixtureSite(page, 'http://127.0.0.1:4317');
    await page.goto(web);
    await page.locator('.toy2').tap();
    await expect(page.locator('.deskNote')).toBeInViewport({ ratio: 1 });
    await expect(page.locator('.storyRail')).toBeInViewport({ ratio: 1 });
  } finally {
    await page.close();
  }
});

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
  await scene.getByRole('button', { name: 'queue', exact: true }).click();
  await expect(scene.locator('.deskNote')).toContainText('Очередь');
  expect({ calls, unexpected }).toEqual({ calls: [], unexpected: [] });
});
