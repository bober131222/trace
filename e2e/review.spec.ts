import { test, expect, type Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import { appendFile, copyFile, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { server } from '../src/api.js';
import { createDemo } from '../src/demo.js';
import { installAdapter } from '../src/integration.js';

test.describe.configure({ timeout: 60_000 });
const check = expect.configure({ timeout: 15_000 });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function review(page: Page, demo: boolean, exercise: (project: string, restart: () => Promise<void>) => Promise<void>) {
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'trace-review-')));
  let app: Awaited<ReturnType<typeof server>> | undefined;
  try {
    const project = demo ? await createDemo(temp) : join(temp, 'Регистрация пользователей');
    if (!demo) {
      await mkdir(project);
      await promisify(execFile)('git', ['init', '-q', '--template='], { cwd: project });
      await symlink(resolve('node_modules'), join(project, 'node_modules'), 'junction');
      await writeFile(join(project, '.gitignore'), 'node_modules/\n.trace/\n');
      await writeFile(join(project, 'package.json'), '{"private":true,"type":"module"}');
    }
    const options = { project, demo, database: join(temp, 'history.sqlite'), ui: resolve('dist') };
    const host = '127.0.0.1';
    app = await server(options);
    const url = await app.listen({ host, port: 0 });
    await page.goto(url);
    await exercise(project, async () => {
      await app!.close();
      app = await server(options);
      await app.listen({ host, port: Number(new URL(url).port) });
      await page.reload();
    });
  } finally {
    await app?.close();
    await rm(temp, { recursive: true, force: true });
  }
}

async function trust(page: Page, project: string) {
  await expect(page.getByRole('dialog')).toContainText(project);
  await button(page, 'Доверяю и запускаю').click();
}

test('cashback review survives restart, rejects a stale result and retests a new version', async ({ page }) => {
  await review(page, true, async (project, restart) => {
    await button(page, 'Утвердить план').click();
    await button(page, 'Ошибка на границе').click();
    await expect(button(page, 'Ошибка на границе')).toHaveAttribute('aria-pressed', 'true');
    await button(page, 'Запустить проверку').click();
    await trust(page, project);
    const summary = page.getByRole('heading', { name: /из \d/ });
    await check(summary).toContainText('3 из 4');
    await expect(page.getByText('Вызов пропущен')).toBeVisible();
    await expect(button(page, 'Принять результат')).toHaveCount(0);

    const file = page.getByLabel('Выбрать файл');
    await expect(file).toHaveValue('payment.ts');
    await expect(page.getByLabel('payment.ts', { exact: true })).toContainText('amount <= 1000');
    await button(page, 'К тесту').click();
    await expect(file).toHaveValue('payment.test.ts');
    await page.getByRole('button', { name: /Найти.*credit/ }).click();
    await expect(file).toHaveValue('payment.ts');
    await expect(page.locator('mark')).toHaveText('credit');

    await button(page, 'Замечание агенту').click();
    const feedback = page.getByLabel('Текст замечания');
    await expect(feedback).toHaveValue(/threshold.*payment.test.ts/s);
    await expect(feedback).toHaveValue(/Ожидалось CashbackService.credit × 1.*результат 50/s);
    await expect(feedback).toHaveValue(/Получено CashbackService.credit × 0.*результат 0/s);
    await button(page, 'Закрыть').click();
    await button(page, 'Исправление').click();
    await expect(page.getByText(/Отчёт устарел/)).toBeVisible();
    await button(page, 'Повторить проверку').click();
    await check(summary).toContainText('4 из 4');
    await button(page, 'Принять результат').click();
    await expect(page.getByText('Принято', { exact: true })).toBeVisible();

    await restart();
    const history = page.getByRole('button', { name: /^История/ });
    await history.click();
    await expect(page.getByText('Исправлено')).toBeVisible();
    await expect(page.getByText(/Результат принят/)).toBeVisible();
    await button(page, 'Открыть отчёт №1').click();
    await expect(summary).toContainText('3 из 4');
    await expect(page.getByText(/Открыт предыдущий запуск/)).toBeVisible();
    await history.click();
    await button(page, 'Открыть отчёт №2').click();
    await expect(page.getByText('Принято', { exact: true })).toBeVisible();
    await appendFile(join(project, 'payment.ts'), '\n// Edited after acceptance\n');
    await check(page.getByText(/Отчёт устарел/)).toBeVisible();
    await expect(page.getByText('Принято', { exact: true })).toHaveCount(0);

    await button(page, 'План').click();
    await button(page, 'Изменить').click();
    await button(page, 'Копировать сценарий').click();
    await page.getByLabel('ID сценария').fill('larger');
    await page.getByLabel('Входные данные').fill('{"amount":1600,"approved":true}');
    await page.getByLabel('Аргументы вызова 1').fill('[1600]');
    await page.getByLabel('Ожидаемый результат').fill('80');
    await button(page, 'Сохранить черновик').click();
    await expect(page.getByText(/Добавлен · larger/)).toBeVisible();
    await button(page, 'Утвердить план').click();
    await expect(page.getByText(/План изменился/)).toBeVisible();
    await button(page, 'Повторить проверку').click();
    await trust(page, project);
    await check(summary).toContainText('5 из 5');
    await expect(page.getByText(/Запуск №3 · План v2/)).toBeVisible();
    await history.click();
    await expect(page.getByText(/Добавлен · larger/)).toBeVisible();
    await expect(page.getByText('Исправлено')).toHaveCount(1);
    await expect(page.getByText(/Результат принят/)).toBeVisible();
  });
});

test('empty repository receives a signup plan and detects a missing email with the correct return value', async ({ page }) => {
  await review(page, false, async project => {
    await expect(page.getByRole('heading', { name: 'Что нужно проверить?' })).toBeVisible();
    await button(page, 'Создать план').click();
    await button(page, 'Сохранить черновик').click();
    await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible();
    await page.keyboard.press('Escape');
    await installAdapter(project);
    const source = join(project, 'signup.ts');
    await copyFile('examples/signup/signup.test.ts', join(project, 'signup.test.ts'));
    const correct = await readFile('examples/signup/signup.ts', 'utf8');
    await writeFile(source, correct.replace('await mailer.send(email);', ''));
    await copyFile('examples/signup/plan.json', join(project, '.trace/plan.json'));
    await check(page.getByRole('heading', { name: /первой регистрации/ })).toBeVisible();
    await button(page, 'Утвердить план').click();
    await button(page, 'Запустить проверку').click();
    await trust(page, project);
    const summary = page.getByRole('heading', { name: /из \d/ });
    await check(summary).toContainText('Не проверено');
    await expect(page.getByText(/TRACE_ASSERT:missing-send/)).toBeVisible();
    await expect(button(page, 'Принять результат')).toHaveCount(0);
    await writeFile(source, correct);
    await button(page, 'Повторить проверку').click();
    await check(summary).toContainText('3 из 3');
    await page.getByRole('button', { name: /repeat/ }).click();
    await expect(page.getByText('0 вызовов')).toHaveCount(2);
    await button(page, 'Принять результат').click();
    await expect(page.getByText('Принято', { exact: true })).toBeVisible();
  });
});

test('polling an in-progress attempt does not lose its diff when the same ID completes', async ({ page }) => {
  await review(page, true, async project => {
    // The test waits outside the watched tree until the browser has actually
    // observed the reserved attempt. No wall-clock assumptions about Vitest.
    const release = join(project, '..', 'continue-test');
    await appendFile(join(project, 'payment.test.ts'), `
      import { existsSync } from 'node:fs';
      while (!existsSync('../continue-test')) await new Promise(resolve => setTimeout(resolve, 50));
    `);
    await button(page, 'Утвердить план').click();
    await button(page, 'Ошибка на границе').click();
    await expect(button(page, 'Ошибка на границе')).toHaveAttribute('aria-pressed', 'true');
    await button(page, 'Запустить проверку').click();
    try {
      await trust(page, project);
      await check(page.getByRole('button', { name: /История 1/ })).toBeVisible();
    } finally {
      await writeFile(release, 'ready');
    }
    await check(page.getByRole('heading', { name: /3 из 4/ })).toBeVisible();
    await expect(page.getByLabel('Выбрать файл')).toHaveValue('payment.ts');
    await expect(page.getByText('Для этой попытки нет снимка кода')).toHaveCount(0);
  });
});

test('draft conflict preserves both choices, adapter report presents plan and observations', async ({page})=>{
  await review(page,true,async project=>{
    await button(page,'Утвердить план').click();
    await button(page,'Запустить проверку').click();
    await trust(page,project);
    await check(button(page,'Принять результат')).toBeVisible();
    await page.getByRole('link',{name:'Открыть карту этого запуска →'}).click();
    await check(page.getByRole('heading',{name:'План и факт'})).toBeVisible();
    await expect(page.getByText('Наблюдение · 1 выз., результат 50')).toBeVisible();
    await page.getByRole('link',{name:'Планы и наблюдения'}).click();
    const path = join(project,'.trace','plan.json');
    const original = JSON.parse(await readFile(path,'utf8'));
    for (const [i,decision] of ['Оставить мой вариант','Применить предложение'].entries()){
      await writeFile(path, JSON.stringify({...original,scenarios:original.scenarios.slice(0,3-i)}));
      const conflict=page.getByRole('heading',{name:'Конфликт черновика'});
      await check(conflict).toBeVisible();
      await button(page,decision).click();
      await check(conflict).toHaveCount(0);
      const state=await (await page.request.get(new URL('/api/state',page.url()).href)).json();
      expect(state.task.draft.scenarios).toHaveLength(i===0?4:2);
      expect(state.task.versions[0].plan.scenarios).toHaveLength(4);
    }
  });
});
