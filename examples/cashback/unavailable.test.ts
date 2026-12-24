import { expect, test } from 'vitest';
import { observe } from '../../src/observe.js';
import { record } from '../../src/record.js';
import { CashbackService, pay } from './payment.js';

const input = { amount: 1000, approved: true };

test('unavailable', async (context) => {
  // The method is callable, but its frozen property prevents spy installation.
  const service = new CashbackService();
  const cashback = Object.freeze({ credit: service.credit.bind(service) });
  const observation = await observe({
    id: 'unavailable',
    point: 'CashbackService.credit',
    input,
    target: cashback,
    method: 'credit',
    run: () => pay(input, cashback),
  });
  record(context, observation);
  expect(observation).toMatchObject({ status: 'unverified', attached: false });
});

test.skip('skipped', async (context) => {
  const cashback = new CashbackService();
  const observation = await observe({
    id: 'skipped',
    point: 'CashbackService.credit',
    input,
    target: cashback,
    method: 'credit',
    run: () => pay(input, cashback),
  });
  record(context, observation);
});

test('late-skip', async (context) => {
  const cashback = new CashbackService();
  record(context, await observe({
    id: 'late-skip',
    point: 'CashbackService.credit',
    input,
    target: cashback,
    method: 'credit',
    run: () => pay(input, cashback),
  }));
  context.skip();
});
