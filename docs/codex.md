# TRACE в Codex

Разработчик один раз запускает из каталога TRACE `npm run trace -- init "/путь/к/проекту"`.
В проекте появляются локальная инструкция `.trace/CODEX.md` и исходники `trace-adapter/`.
Повторная установка сохраняет совпадающие файлы и останавливается при конфликте.
Существующий `AGENTS.md` остаётся без изменений. Для работы нужен локальный TypeScript и Vitest 4.

Пример первого сообщения в Codex из корня проекта

> Прочитай .trace/CODEX.md. Подготовь план и наблюдение для задачи «Начислять 5% за успешную оплату от 1000 ₽ включительно». Дождись утверждения перед реализацией.

## Инструкция для агента

1. Возьми задачу из текущей переписки. Найди функцию, реальный метод объекта, который она вызывает, и подходящий Vitest-тест. Если метод недоступен для наблюдения, объясни ограничение до изменения кода.
2. Создай или обнови только черновик `.trace/plan.json` и подключи наблюдение в выбранном тесте. Сохрани тесты пользователя. Покажи, что проверяют сценарии, и дождись решения разработчика. Вручную заполнять JSON разработчику не нужно.
3. После команды реализовать изменение прочитай `.trace/approved.json`. Проверь, что задача и входы относятся к текущей работе. Используй эту копию, включая добавленные разработчиком сценарии. Если файла нет или задача другая, запроси утверждение в TRACE. Только разработчик подтверждает план и принимает результат.
4. После проверки по просьбе разработчика прочитай `.trace/report.json`. Сверь встроенный `plan` с утверждённым, а `id` и `version` с выбранным запуском. Посмотри факты в `observations` и причины расхождения в `report.scenarios` и `report.issues`. Для `unverified` сначала проверь запуск и наблюдение. Для `mismatch` исправь реализацию и попроси повторить проверку. Сохраняй утверждённые ожидания.
5. Не записывай `.trace/approved.json` и `.trace/report.json`, не подменяй результаты и не меняй адаптер для получения совпадения. Не добавляй каталог `.trace/` в коммиты. В примерах используй синтетические данные.

## Пример черновика

`version` задаёт формат файла. Для каждого уникального `id` нужны JSON-вход, список вызовов по порядку и результат функции. Почти одинаковые случаи по обе стороны порога помогают найти ошибку в условии.

```json
{
  "version": 1,
  "task": "Кешбэк за успешную оплату от 1000 ₽ включительно",
  "testFile": "payment.test.ts",
  "point": "CashbackService.credit",
  "scenarios": [
    {
      "id": "below",
      "input": { "amount": 999, "approved": true },
      "expected": { "calls": [], "result": 0 }
    },
    {
      "id": "threshold",
      "input": { "amount": 1000, "approved": true },
      "expected": { "calls": [[1000]], "result": 50 }
    },
    {
      "id": "declined",
      "input": { "amount": 1200, "approved": false },
      "expected": { "calls": [], "result": 0 }
    }
  ]
}
```

## Пример подключения

Подстрой импорты и проверку формы входа под проект. Вызови `scenarios` при регистрации тестов. При обычном запуске Vitest используется переданный список, при запуске TRACE — входы утверждённой версии из `TRACE_SCENARIOS_JSON`. Ожидания сравнивает TRACE. Передай в `observe` тот же объект и вход, которые получит проверяемая функция. Каждый тест должен дождаться окончания своей работы.

```ts
import { test } from 'vitest';
import { observe } from './trace-adapter/observe.js';
import { record } from './trace-adapter/record.js';
import { scenarios } from './trace-adapter/scenarios.js';
import { CashbackService, pay } from './payment.js';

const fallback = [{ id: 'threshold', input: { amount: 1000, approved: true } }];
for (const { id, input } of scenarios(fallback)) {
  test(id, async context => {
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        typeof input.amount !== 'number' || typeof input.approved !== 'boolean') {
      throw new Error('Expected payment input');
    }
    const payment = { amount: input.amount, approved: input.approved };
    const cashback = new CashbackService();
    const row = await observe({
      id, input: payment, point: 'CashbackService.credit',
      target: cashback, method: 'credit', run: () => pay(payment, cashback),
    });
    record(context, row);
    if (!process.env.TRACE_RUN_DIR && row.status === 'unverified') throw new Error(row.error);
  });
}
```

Пример сообщения после проверки

> Прочитай .trace/CODEX.md и .trace/report.json. Объясни расхождение для threshold, затем исправь условие в коде по утверждённой версии.
