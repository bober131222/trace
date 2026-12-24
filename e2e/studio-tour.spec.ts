import { test, expect } from '@playwright/test';
import { web, button, fixtureSite } from './studio-connect.js';

test('Учебные примеры работают с клавиатуры без WebGL, сети провайдера и отправки введённой задачи', async ({
  page,
}) => {
  const { calls, unexpected } = await fixtureSite(page, 'http://127.0.0.1:4317');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(web);
  const idea = page.getByLabel('Задача для архитектора');
  await expect(idea).toHaveCount(0);
  await expect(page.locator('#inspect')).toHaveCount(0);
  const pictures = new Set<string | null>();
  await expect(page.locator('.workshopStill')).toBeVisible();
  const hero = page.locator('.startPage');
  const reviewer = hero.getByRole('button', { name: 'Ревьюер' });
  await reviewer.press('Enter');
  await expect(hero).toContainText('Ищу пропущенные проверки');
  await expect(reviewer).toHaveAttribute('aria-pressed', 'true');
  const crew = page.locator('#crew');
  await expect(crew.getByRole('button', { name: 'Ревьюер' })).toHaveAttribute('aria-pressed', 'true');
  const size = crew.locator('.previewSize strong');
  const initial = await size.innerText();
  for (const name of ['Архитектор', 'Разработчик', 'Ревьюер']) {
    await crew.getByRole('button', { name }).click();
    pictures.add(await crew.locator('.crewScene').getAttribute('src'));
  }
  expect(pictures.size).toBe(3);
  const signup = crew.getByRole('switch', { name: /signup/ });
  await signup.press('Space');
  await expect(size).not.toHaveText(initial);
  await crew.getByRole('button', { name: 'Архитектор' }).click();
  await expect(signup).toHaveAttribute('aria-checked', 'true');
  await crew.getByRole('button', { name: 'Ревьюер' }).click();
  await expect(signup).toHaveAttribute('aria-checked', 'false');
  await button(page, 'Ревью кода').click();
  await button(page, 'Сравнить с прежним тестом').click();
  await expect(page.locator('#inspect')).toContainText('Прежний тест упал');
  await expect(page.locator('#inspect')).toContainText('Ожидали 50 ₽ · Получили 0 ₽');
  await page
    .locator('#services')
    .getByRole('button', { name: /Claude Code/ })
    .click();
  await expect(button(page, 'Подключить Claude Code')).toBeInViewport();
  expect(page.url()).toBe(web);
  await button(page, 'На главную').click();
  await expect(idea).toHaveCount(0);
  await expect(page.locator('.workshop canvas')).not.toBeVisible();
  expect({ calls, unexpected }).toEqual({ calls: [], unexpected: [] });
});

test('На телефоне можно выбрать роль и перейти к выбору проекта на компьютере без пересылки файлов', async ({
  browser,
}) => {
  const page = await browser.newPage({ viewport: { width: 393, height: 660 }, hasTouch: true });
  try {
    const { calls, unexpected } = await fixtureSite(page, 'http://127.0.0.1:4317');
    await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
    await page.goto(web);
    const hero = page.locator('.startPage');
    await hero.getByRole('button', { name: 'Разработчик' }).tap();
    await expect(hero).toContainText('Помогаю связать функции с кодом');
    await button(page, 'Войти').tap();
    await expect(page.locator('.cableArt.compact')).toBeVisible();
    await expect(page.locator('.smallTeam')).toHaveCount(0);
    await page
      .locator('.providerChoices')
      .getByRole('button', { name: /Ollama/ })
      .tap();
    await button(page, 'Скопировать ссылку').tap();
    const link = page.getByLabel('Ссылка на Studio');
    await expect(link).toBeInViewport();
    await expect(link).toHaveValue(web + '?view=studio&provider=ollama');
    await page.goto(await link.inputValue());
    await expect(page.getByLabel('Задача для архитектора')).toHaveCount(0);
    await expect(page.getByLabel('Папка проекта')).toHaveCount(0);
    await expect(button(page, 'Подключить Ollama')).toBeVisible();
    expect({ calls, unexpected }).toEqual({ calls: [], unexpected: [] });
  } finally {
    await page.close();
  }
});

test('Прямая ссылка открывает нужное упражнение прямо при загрузке главной', async ({ page }) => {
  const { calls, unexpected } = await fixtureSite(page, 'http://127.0.0.1:4317');
  await page.goto(web + '#playground');
  await expect(page.locator('#playground h2')).toBeInViewport();
  await page.getByRole('link', { name: 'Как подключиться' }).click();
  await expect(page.locator('#services h2')).toBeInViewport();
  await page
    .locator('#services')
    .getByRole('button', { name: /Ollama/ })
    .click();
  await button(page, 'На главную').click();
  await expect(button(page, 'Открыть проект')).toBeInViewport();
  expect({ calls, unexpected }).toEqual({ calls: [], unexpected: [] });
});
