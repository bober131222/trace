import { test, expect, type Page } from '@playwright/test';
import { button, companion, fixtureSite, setup, web } from './studio-connect.js';

async function open(page: Page) {
  const { server, origin } = await companion();
  const { unexpected } = await fixtureSite(page, origin);
  const sent: any[] = [];
  await page.context().route(origin + '/api/studio/codex', (route) => {
    const { prompt } = route.request().postDataJSON();
    const request = JSON.parse(prompt.split('\n').at(-1));
    sent.push(request);
    const name = sent.length === 2 ? 'enqueue' : 'dispatch';
    const result =
      sent.length === 1
        ? {
            message: 'Сбой почты прервёт выдачу сессии после сохранения пользователя.',
            nodes: [],
            edges: [],
            removeEdges: [],
          }
        : {
            message: 'Уберите прямой вызов и передайте письмо через ' + name + '.',
            tradeoff: 'Регистрация не ждёт отправки. Нужна защита от дублей.',
            nodes: [{ id: 'q', kind: 'queue', name, file: 'queue/jobs.ts' }],
            edges: [
              { from: 'n1', to: 'q' },
              { from: 'q', to: 'n2' },
            ],
            removeEdges: [{ from: 'n1', to: 'n2' }],
          };
    return route.fulfill({ json: { content: JSON.stringify(result), input: 104, output: 38 } });
  });
  await page.goto(web + '?view=studio');
  await button(page, 'Открыть пример').click();
  await setup(page, origin);
  return { sent, unexpected, server };
}

async function ask(page: Page, question: string) {
  await page.getByLabel('Вопрос на холсте').fill(question);
  await button(page, 'Проверить вопрос').click();
  const popup = page.waitForEvent('popup');
  await button(page, 'Подтвердить в TRACE').click();
  const local = await popup;
  await button(local, 'Отправить агенту').click();
}

test('Вопрос на связи, два варианта и применение первого без лишних запросов', async ({ page }) => {
  test.setTimeout(75000);
  const { server, sent, unexpected } = await open(page);
  try {
    await button(page, 'Найти узел или связь').click();
    await button(page, 'signup → sendEmail').click();
    await button(page, 'Обсудить связь').click();
    await ask(page, 'Что произойдёт при сбое почты?');
    await expect(page.locator('.discussion')).toContainText('выдачу сессии');
    expect(sent[0].diagram.nodes.map((n: any) => n.name)).toEqual(['signup', 'sendEmail']);
    expect(sent[0].diagram.discussion.focus).toEqual({ from: 'n1', to: 'n2' });
    expect(JSON.stringify(sent[0])).not.toContain('saveUser');
    await expect(page.locator('.proposal')).toHaveCount(0);
    await page.getByLabel(/Передать вопросы и ответы/).check();
    await ask(page, 'Покажи очередь');
    await expect(button(page, 'enqueue')).toBeVisible();
    expect(sent[1].diagram.discussion.history[0].answer).toContain('выдачу сессии');
    await button(page, 'Сейчас').click();
    await expect(button(page, 'enqueue')).toHaveCount(0);
    await expect(button(page, 'Применить')).toBeDisabled();
    await button(page, 'Вариант').click();
    await button(page, 'К обсуждению').click();
    await ask(page, 'Покажи второй вариант');
    await expect(button(page, 'dispatch')).toBeVisible();
    expect(sent[2].diagram.discussion.history ?? []).toHaveLength(0);
    await button(page, 'Показать вариант 1').click();
    await expect(button(page, 'enqueue')).toBeVisible();
    await button(page, 'Показать вариант 2').click();
    await expect(button(page, 'dispatch')).toBeVisible();
    await button(page, 'Вариант 1 · сравнить').click();
    await button(page, 'Применить').click();
    await expect(button(page, 'enqueue')).toBeVisible();
    await expect(button(page, 'dispatch')).toHaveCount(0);
    await button(page, 'Сверить с кодом').click();
    await button(page, 'Попытка 1').click();
    await expect(page.locator('.checks .extra')).toHaveCount(1);
    await page.locator('.checks .extra').click();
    await expect(page.getByRole('dialog')).toContainText('services/signup.ts · 9');
    await button(page, 'Закрыть').click();
    await button(page, 'Попытка 2').click();
    await expect(page.locator('.checks .extra')).toHaveCount(0);
    await expect(page.locator('.checks .matched')).toHaveCount(5);
    await button(page, 'Холст').click();
    await expect(page.locator('.receipt')).toContainText('enqueue');
    await page.locator('.agent').filter({ hasText: 'Разработчик' }).click();
    await expect(page.locator('.receipt')).toHaveCount(0);
    expect(sent).toHaveLength(3);
    expect(unexpected).toEqual([]);
  } finally {
    await server.close();
  }
});

test('Запрос с узла требует явного контекста и не переносит обсуждение в соседний профиль', async ({
  page,
}) => {
  const { server, sent } = await open(page);
  try {
    await button(page, 'Обсудить signup').click();
    await ask(page, 'Мой личный вопрос');
    await expect(page.locator('.discussion')).toContainText('выдачу сессии');
    expect(sent[0].diagram.nodes).toHaveLength(1);
    await page.locator('.agent').filter({ hasText: 'Разработчик' }).click();
    await expect(page.locator('.discussion')).toHaveCount(0);
    await button(page, 'Обсудить signup').click();
    await expect(page.locator('.discussion')).not.toContainText('личный');
    await expect(page.getByLabel(/Передать вопросы и ответы/)).toHaveCount(0);
    await button(page, 'Свернуть обсуждение').click();
    await page.locator('.node[data-object-id="mail"]').click();
    await button(page, 'Обсудить sendEmail').click();
    await expect(button(page, 'Проверить вопрос')).toBeDisabled();
    await button(page, 'Включить в контекст · sendEmail').click();
    await page.getByLabel('Вопрос на холсте').fill('Нужны ли повторы?');
    await button(page, 'Проверить вопрос').click();
    await expect(page.locator('.sendFacts')).toContainText('sendEmail');
    await expect(page.locator('.sendFacts')).not.toContainText('signup');
    expect(sent).toHaveLength(1);
  } finally {
    await server.close();
  }
});
