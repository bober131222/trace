import { test, expect } from '@playwright/test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { button, companion, fixtureSite, setup, web } from './studio-connect.js';

test('Вход и выбор папки ведут к коду проекта без передачи исходников и автосохранения', async ({
  page,
}) => {
  test.setTimeout(80000);
  const { server, origin } = await companion();
  const root = await mkdtemp(join(tmpdir(), 'trace-browser-'));
  try {
    const { calls, unexpected } = await fixtureSite(page, origin);
    const sent: string[] = [];
    page.context().on('request', (req) => sent.push([req.method(), req.url(), req.postData()].join(' ')));
    await writeFile(join(root, 'readme.md'), 'not supported');
    await page.goto(web);
    await button(page, 'Архитектура').click();
    await expect(page.locator('.startComposer,.namePin,.smallTeam,#inspect')).toHaveCount(0);
    await button(page, 'Подключить ИИ').click();
    await expect(page.getByLabel('Папка проекта')).toHaveCount(0);
    await setup(page, origin, true);
    const picker = page.getByLabel('Папка проекта');
    expect(sent.join(' ')).not.toContain('folder.worker');
    await picker.setInputFiles(root);
    await expect(page.getByRole('alert')).toContainText('нет доступных файлов');
    await mkdir(join(root, 'src'));
    await writeFile(join(root, 'tokens.ts'), 'export function myHiddenKey(){return 7}');
    await writeFile(
      join(root, 'src', 'code.ts'),
      "export function runTask(){function child(){return 'NESTED_VALUE'} return 'ONLY_THIS';} function secretThing(){return 'NEIGHBOUR_VALUE';}",
    );
    await writeFile(
      join(root, 'src', 'app.ts'),
      "import {runTask} from './code';\nexport function openApp(){return runTask()}",
    );
    await picker.setInputFiles(root);
    const map = page.locator('.projectMap');
    await expect(map).toContainText('2 из 2', { timeout: 25000 });
    await expect(button(page, 'Обзор')).toHaveAttribute('aria-pressed', 'true');
    await expect(map).not.toContainText('tokens.ts');
    await map.getByRole('searchbox').fill('runTask');
    await map.getByRole('button', { name: /^runTask src\/code\.ts/ }).click();
    await expect(map.locator('.pm-incoming')).toContainText('openApp');
    await button(page, 'Код · openApp → runTask · 2').click();
    await expect(map.locator('.pmHot')).toContainText('return runTask()');
    page.once('dialog', (d) => d.accept());
    await button(page, 'На холст с этой связью').click();
    await button(page, 'runTask').click();
    await button(page, 'Обсудить runTask').click();
    await button(page, 'Включить в контекст · runTask').click();
    await page.getByLabel('С фрагментами кода').check();
    await page.getByLabel('Вопрос на холсте').fill('PRIVATE_QUESTION');
    await button(page, 'Проверить вопрос').click();
    const prompt = await page.getByLabel('Текст запроса').inputValue();
    expect(prompt).toContain('ONLY_THIS');
    expect(prompt).not.toMatch(/NEIGHBOUR_VALUE|NESTED_VALUE|myHiddenKey|openApp/);
    const privateText =
      /trace-browser-|ONLY_THIS|PRIVATE_QUESTION|NEIGHBOUR_VALUE|NESTED_VALUE|runTask|myHiddenKey/;
    expect(sent.join(' ')).not.toMatch(privateText);
    expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(
      privateText,
    );
    expect(page.url()).toBe(web);
    await page.reload();
    await expect(button(page, 'Открыть проект')).toBeVisible();
    await expect(page.locator('.projectMap')).toHaveCount(0);
    expect({ calls, unexpected }).toEqual({ calls: [], unexpected: [] });
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
