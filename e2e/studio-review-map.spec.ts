import { test, expect } from '@playwright/test';
import { button, companion, fixtureSite, setup, submit, web } from './studio-connect.js';

test('Сверка показывает обходной путь, место вызова и тот же маршрут после исправления', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const { server, origin } = await companion();
  try {
    const { calls, unexpected } = await fixtureSite(page, origin);
    await page.goto(web + '?view=studio');
    await button(page, 'Открыть пример').click();
    await setup(page, origin);
    await submit(page);
    await button(page, 'Применить').click();

    // Bind the new node to the declaration in both code snapshots.
    await button(page, 'enqueue').press('Enter');
    await page.getByLabel('Файл в проекте').fill('queue/jobs.ts');
    await button(page, 'Сохранить').click();

    await button(page, 'Сверка').click();
    await button(page, 'Попытка 1').click();
    const card = page.getByRole('region', { name: 'Схема сверки' });
    await expect(card).toContainText('В коде два пути');
    await expect(card.getByRole('button', { name: /Связи узла enqueue/ })).toBeVisible();
    await button(page, 'Открыть services/signup.ts, строка 9').click();
    await expect(page.getByRole('dialog').locator('.hot')).toContainText('sendEmail');
    await button(page, 'Закрыть').click();
    await page.setViewportSize({ width: 320, height: 640 });
    await button(page, 'Попытка 2').click();
    await expect(card).toContainText('Обе связи через enqueue');
    await expect(card.locator('.rm-node')).toHaveCount(3);
    await expect(card.locator('line.rm-direct')).toHaveCount(0);
    expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBeTruthy();
    await card.getByRole('button', { name: /Связи узла enqueue/ }).click();
    await button(page, 'На схеме · enqueue → sendEmail').click();
    await expect(button(page, 'Открыть queue/jobs.ts, строка 4')).toBeVisible();
    expect(calls).toHaveLength(1);
    expect(unexpected).toEqual([]);
  } finally {
    await server.close();
  }
});
