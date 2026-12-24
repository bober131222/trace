import { test, expect, type Page } from '@playwright/test';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { server } from '../src/api.js';
import { createDemo } from '../src/demo.js';
import type { NativeRun } from '../src/native.js';

test.describe.configure({ timeout: 120_000 });
const wait = expect.configure({ timeout: 18_000 });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const approve = 'Согласовать критерии';
const accept = 'Принять результат';
const screens = resolve(process.env.TRACE_SCREEN_DIR || '.trace/map-qa');

async function capture(page: Page, name: string) {
  await mkdir(screens, { recursive: true });
  await page.evaluate(async () => { await document.fonts.ready; window.scrollTo(0, 0); });
  await page.screenshot({ path: join(screens, name + '.png'), fullPage: true, animations: 'disabled', caret: 'hide' });
}

async function blocked(page: Page, label: string) {
  const action = button(page, label);
  await wait.poll(async () => await action.count() > 0 && await action.isEnabled()).toBe(false);
}

async function fits(page: Page) {
  await wait.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
}

async function project(name: string) {
  const temp = await mkdtemp(join(tmpdir(), 'trace-map-'));
  const root = join(temp, name);
  await rename(await createDemo(temp), root);
  for (const file of ['cases.ts', 'payment.ts', 'payment.test.ts', 'trace-adapter', '.trace']) {
    await rm(join(root, file), { recursive: true, force: true });
  }
  const app = await server({ project: root, database: join(temp, 'history.sqlite'), ui: resolve('dist') });
  const url = await app.listen({ host: '127.0.0.1', port: 0 });
  async function close() {
    await app.close();
    await rm(temp, { recursive: true, force: true });
  }
  return { root, url, close };
}

test('map view is explicit and empty without a native run', async ({ page }) => {
  const { url, close } = await project('empty');
  try {
    await page.goto(url + '/?view=map');
    await wait(page.getByRole('heading', { name: 'Пока нет проверок' })).toBeVisible();
    await blocked(page, accept);
    await blocked(page, approve);
    await fits(page);
  } finally { await close(); }
});

for (const mobile of [false, true]) {
  const taskId = mobile ? 'admission' : 'payment';
  const prefix = mobile ? 'src/academic-services/undergraduate-admissions/international-student-eligibility-and-admission-decisions/' : '';
  const entry = mobile ? 'grade' : 'charge';
  const operation = mobile ? 'classify' : 'cashback';
  const fallback = mobile ? 'reject' : 'decline';
  const input = mobile ? 60 : 1000;
  const correct = mobile ? "'pass'" : '50';
  const incorrect = mobile ? "'fail'" : '0';
  const title = mobile ? 'Зачисление с 60 баллами' : 'Начисление кешбэка от 1 000 ₽';
  const source = (branch: string) => [
    `import { ${operation}, ${fallback} } from './rules';`,
    `export function ${entry}(n: number) {`,
    '  ' + branch,
    `  return ${operation}(n);`,
    '}',
  ].join('\n');
  const spec = (expected: string) => [
    "import { test, expect } from 'vitest';",
    `import { ${entry} } from './entry';`,
    `test('inclusive boundary', () => expect(${entry}(${input})).toBe(${expected}));`,
  ].join('\n');
  test(`live map follows ${taskId} through failure, changed expectation and repair`, async ({ page }, testInfo) => {
    await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 960 });
    const { root, url, close } = await project(mobile ? 'university-admission' : 'cashback-service');
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const status = async () => (await page.request.get(url + '/api/status?taskId=' + taskId)).json();
    const review = async () => (await page.request.get(url + '/api/review?taskId=' + taskId)).json();
    async function post(action: string, data: object) {
      const result = await page.request.post(url + '/api/' + action, {
        headers: { origin: url, 'x-trace': 'review' }, data, timeout: 45_000,
      });
      expect(result.status(), await result.text()).toBe(200);
      return result.json();
    }
    const check = () => post('check', { taskId }) as Promise<NativeRun>;
    const code = page.locator('.rv-code');
    const body = page.locator('body');
    const history = page.getByLabel('Попытка', { exact: true });
    try {
      const dir = join(root, prefix);
      await mkdir(dir, { recursive: true });
      const implementation = join(dir, 'entry.ts');
      const testFile = join(dir, 'entry.test.ts');
      await writeFile(join(dir, 'rules.ts'), [
        `export function ${operation}(n: number) { return n >= ${input} ? ${correct} : ${incorrect}; }`,
        `export function ${fallback}() { return ${incorrect}; }`,
      ].join('\n'));
      await writeFile(implementation, source(''));
      await writeFile(testFile, spec(correct));
      const { projectId } = await status();
      await post('propose', { projectId, taskId, title, revision: 0 });
      await post('trust', {});
      const a = await check();
      expect(a.status).toBe('passed');
      await post('accept-check', { taskId, runId: a.id, revision: a.revision });

      const wrongBranch = `if (n === ${input}) return ${fallback}();`;
      await writeFile(implementation, source(wrongBranch));
      const b = await check();
      expect(b.status).toBe('failed');
      await page.goto(url);
      await wait(page.getByText('Карта изменений', { exact: true }).first()).toBeVisible();
      await expect(page.getByRole('heading', { name: 'План и факт' })).toHaveCount(0);
      const relation = button(page, `Вызов ${entry}() → ${fallback}(), Добавлено, ${prefix}entry.ts:3`);
      await wait(relation).toBeVisible();
      await wait(body).toContainText('Текущая проверка');
      await wait(page.locator('.rv-verdict')).toContainText(/не прош|упал|ошиб/i);
      await wait(code).toContainText(wrongBranch);
      await blocked(page, accept);
      await fits(page);
      if (!mobile) await capture(page, '01-payment-regression');
      if (!mobile) {
        const common = page.getByRole('button', { name: /^Функция charge\(\),/ });
        const point = () => common.evaluate(node => [node.style.left, node.style.top]);
        const combined = await point();
        await button(page, 'До').click();
        await wait(relation).toHaveCount(0);
        expect(await point()).toEqual(combined);
        await button(page, 'После').click();
        await wait(relation).toBeVisible();
        expect(await point()).toEqual(combined);
        await button(page, 'Вместе').click();
      }

      // The independent writer changes the test. The browser stays on the same page throughout.
      await writeFile(testFile, spec(incorrect));
      const c = await check();
      expect(c.status).toBe('passed');
      expect(c.replay?.status).toBe('failed');
      await wait(body).toContainText('Условия изменены');
      await wait(body).toContainText('Прежняя проверка');
      await wait(body).toContainText('Текущая проверка');
      await wait(page.locator('.rv-outcome').filter({ hasText: 'Текущая проверка' })).toContainText('Прошла');
      await wait(page.locator('.rv-outcome').filter({ hasText: 'Прежняя проверка' })).toContainText('Не прошла');
      await wait(code).toContainText(wrongBranch);
      await wait(page.locator('.rv-criterion').first()).toContainText(`toBe(${correct})`);
      await button(page, 'Открыть ' + prefix + 'entry.test.ts').click();
      await wait(code).toContainText(`toBe(${correct})`);
      await wait(code).toContainText(`toBe(${incorrect})`);
      await wait(button(page, approve)).toBeEnabled();
      await blocked(page, accept);
      await fits(page);
      if (!mobile) await capture(page, '02-payment-changed-test');
      else {
        await page.screenshot({ path: testInfo.outputPath('mobile.png'), fullPage: true, animations: 'disabled' });
        const status = button(page, 'Открыть ' + prefix + 'entry.ts').getByText('Изменён', { exact: true });
        await expect(status).toBeVisible();
        const lines = await status.evaluate(node => {
          const range = document.createRange();
          range.selectNodeContents(node);
          return new Set(Array.from(range.getClientRects(), rect => rect.top)).size;
        });
        expect(lines, 'The file state must fit on one line beside a long path').toBe(1);
      }
      await relation.focus();
      await page.keyboard.press('Enter');
      await wait(code).toContainText(wrongBranch);
      await wait(page.locator('.rv-source-head')).toContainText(`entry.ts:3 · ${entry}`);
      await button(page, 'Открыть ' + prefix + 'entry.test.ts').click();
      await wait(code).toContainText(`toBe(${incorrect})`);
      const openSource = button(page, 'Открыть ' + prefix + 'entry.ts');
      await openSource.focus();
      await page.keyboard.press('Enter');
      await wait(code).toContainText(wrongBranch);
      await button(page, 'Открыть ' + prefix + 'entry.test.ts').click();
      await wait(code).toContainText(`toBe(${incorrect})`);
      if (mobile) {
        await button(page, approve).click();
        await wait(button(page, 'Подтвердить изменение')).toBeVisible();
        expect((await review()).criteriaApproved).toBeUndefined();
        await blocked(page, accept);
        await button(page, 'Подтвердить изменение').click();
        await wait.poll(async () => (await review()).criteriaApproved).toBeGreaterThan(0);
        expect((await review()).accepted).toBeUndefined();
        await wait(button(page, accept)).toBeEnabled();
      } else {
        const base = page.getByLabel('С чем сравнить', { exact: true });
        await base.selectOption('previous');
        await wait(relation).toHaveCount(0);
        await wait(code).toContainText(`toBe(${incorrect})`);
        await base.selectOption('accepted');
        await wait(relation).toBeVisible();
        const text = 'Верни ожидание 50 и проверь саму границу 1 000.';
        await page.getByLabel('Замечание для Codex', { exact: true }).fill(text);
        await button(page, 'Передать замечание').click();
        await wait.poll(status).toMatchObject({ projectId, taskId, runId: c.id, revision: c.revision, feedback: text });
        expect((await review()).criteriaApproved).toBeUndefined();
      }

      const fixed = `if (n < ${input}) return ${fallback}();`;
      await writeFile(testFile, spec(correct));
      await writeFile(implementation, source(fixed));
      await wait(body).toContainText(/устарел|изменились файлы|файлы изменились/i);
      await blocked(page, accept);
      await blocked(page, approve);
      const d = await check();
      expect(d.status).toBe('passed');
      expect(d.criteria?.changed).toBe(false);
      await wait(code).toContainText(fixed);
      await wait(body).not.toContainText('Условия изменены');
      await wait(button(page, accept)).toBeEnabled();
      await fits(page);
      if (!mobile) await capture(page, '03-payment-fixed');
      await button(page, accept).click();
      await wait.poll(async () => (await review()).accepted).toBeGreaterThan(0);
      expect((await review()).current.id).toBe(d.id);
      expect((await status()).feedback).toBeUndefined();

      await history.selectOption(c.id);
      await wait(body).toContainText('Условия изменены');
      await blocked(page, accept);
      await blocked(page, approve);
      await history.selectOption('');
      await wait(code).toContainText(fixed);
      await fits(page);
      if (mobile) {
        await writeFile(join(root, 'tokens.ts'), 'export const limit = 60;');
        await writeFile(testFile, spec(correct) + "\ntest('below', () => expect(grade(59)).toBe('fail'));");
        const incomplete = await check();
        expect(incomplete.status).toBe('passed');
        expect(incomplete.replay?.status).toBe('unavailable');
        await wait(page.locator('.rv-outcome').filter({ hasText: 'Прежняя проверка' }))
          .toContainText('Сравнить не удалось');
        await blocked(page, accept);
        await fits(page);
        await rm(join(root, 'tokens.ts'));
        await rm(join(dir, 'rules.ts'));
        await writeFile(testFile, spec(correct));
        await writeFile(implementation, "export function grade(n: number) { return n >= 60 ? 'pass' : 'fail'; }");
        const removed = await check();
        expect(removed.status).toBe('passed');
        const old = button(page, 'Открыть ' + prefix + 'rules.ts');
        await wait(old).toContainText('Удалён');
        await old.click();
        await wait(code.locator('.rv-minus').first()).toContainText('function classify');
        await fits(page);
      }
      expect(errors).toEqual([]);
    } finally { await close(); }
  });
}

test('empty .env keeps the current Vitest result but explains why the previous test did not run', async ({ page }) => {
  const { root, url, close } = await project('env-review');
  try {
    const testFile = join(root, 'pay.test.ts');
    const spec = (amount: number) => "import { test, expect } from 'vitest';\n" +
      "import { pay } from './pay';\n" +
      "test('cashback', () => expect(pay(1000)).toBe(" + amount + "));";
    await writeFile(join(root, '.env'), '');
    await writeFile(join(root, 'pay.ts'), 'export function pay(n: number) { return n * 0.05; }');
    await writeFile(testFile, spec(50));
    await page.goto(url + '/?view=map');
    await button(page, 'Запустить Vitest').click();
    await wait(page.getByRole('dialog')).toContainText('Даже пустой .env');
    await button(page, 'Доверяю и запускаю').click();
    await wait(button(page, accept)).toBeEnabled();
    await button(page, accept).click();
    await wait(page.getByRole('heading', { name: 'Результат принят' })).toBeVisible();

    await writeFile(join(root, 'pay.ts'), 'export function pay(n: number) { return n > 1000 ? n * 0.05 : 0; }');
    await writeFile(testFile, spec(0));
    await button(page, 'Проверить снова').click();
    await wait(page.getByText('Прежний тест не запускался.')).toBeVisible();
    await wait(page.locator('.rv-side')).toContainText('В обеих версиях есть файл .env');
    const result = await page.request.get(url + '/api/review?taskId=default');
    expect(await result.json()).toMatchObject({
      current: { status: 'passed', replay: {
        status: 'unavailable', reason: 'incomplete_snapshot', excludedEnv: 'both', tests: [],
      } },
    });
    await blocked(page, accept);
    await fits(page);
  } finally { await close(); }
});
