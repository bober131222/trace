import { expect, test } from 'vitest';
import { observe } from '../../src/observe.js';
import { record } from '../../src/record.js';
import { cases } from './cases.js';
import { CashbackService, pay } from './payment.js';

for (const { id, input } of cases) {
  test(id, async (context) => {
    const cashback = new CashbackService();
    const observation = await observe({
      id,
      point: 'CashbackService.credit',
      input,
      target: cashback,
      method: 'credit',
      run: () => pay(input, cashback),
    });
    record(context, observation);
    expect(observation.status).toBe('observed');
  });
}
