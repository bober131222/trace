import { expect, test, vi } from 'vitest';
import { observe } from '../src/observe.js';

const example = { id: 'threshold', point: 'Rewards.credit', method: 'credit', input: 1000 };

test('preserves the receiver and async return value, and restores a prototype method', async () => {
  class Rewards {
    #rate = 0.05;
    async credit(amount: number) { return amount * this.#rate; }
  }
  const target = new Rewards();
  const result = await observe({ ...example, target, run: () => target.credit(1000) });
  expect(result).toEqual({
    id: 'threshold', point: 'Rewards.credit', input: 1000,
    status: 'observed', attached: true, calls: [[1000]], result: 50,
  });
  expect(target.credit).toBe(Rewards.prototype.credit);
  expect(Object.hasOwn(target, 'credit')).toBe(false);
});

test('records inputs and arguments before mutation, including repeated calls in order', async () => {
  const input = { cart: { value: 1000 } };
  const target = {
    credit(order: typeof input, extra: number) {
      order.cart.value += extra;
      return order.cart;
    },
  };
  const observation = await observe({
    ...example, input, target,
    run() {
      target.credit(input, 20);
      return target.credit(input, 50);
    },
  });
  input.cart.value = 0;
  expect(observation).toMatchObject({
    input: { cart: { value: 1000 } },
    calls: [[{ cart: { value: 1000 } }, 20], [{ cart: { value: 1020 } }, 50]],
    result: { value: 1070 },
  });
});

test('an attached observer with no calls is valid, including on a second run', async () => {
  const target = { credit: () => 10 };
  const first = await observe({ ...example, target, run: () => target.credit() });
  const second = await observe({ ...example, target, run: () => 0 });
  expect(first).toMatchObject({ status: 'observed', calls: [[]] });
  expect(second).toMatchObject({ status: 'observed', attached: true, calls: [], result: 0 });
});

test('missing, inaccessible or non-method properties produce no evidence', async () => {
  const run = vi.fn(() => 0);
  const getter = vi.fn();
  for (const target of [
    {}, { credit: 42 }, Object.freeze({ credit() {} }), Object.defineProperty({}, 'credit', { get: getter }),
  ]) {
    expect(await observe({ ...example, target, run })).toMatchObject({
      status: 'unverified', attached: false, error: expect.any(String),
    });
  }
  expect(run).not.toHaveBeenCalled();
  expect(getter).not.toHaveBeenCalled();
});

test('does not disturb a previously mocked method', async () => {
  const target = { credit: () => 1 };
  const existing = vi.spyOn(target, 'credit').mockReturnValue(2);
  try {
    const observed = await observe({ ...example, target, run: () => target.credit() });
    expect(observed).toMatchObject({ status: 'unverified', attached: false });
    expect(target.credit).toBe(existing);
    expect(existing).not.toHaveBeenCalled();
    expect(target.credit()).toBe(2);
  } finally {
    existing.mockRestore();
  }
});

test('a concurrent observer cannot replace the original or contaminate its recording', async () => {
  const target = { credit: (n: number) => n };
  const first = await observe({
    ...example, target, async run() {
      const overlap = await observe({ ...example, target, run: () => target.credit(999) });
      expect(overlap).toMatchObject({ status: 'unverified', attached: false });
      return target.credit(1000);
    },
  });
  expect(first).toMatchObject({ status: 'observed', calls: [[1000]], result: 1000 });
});

test('restores the original after exceptions and rejected promises', async () => {
  for (const credit of [() => { throw new Error('offline'); }, async () => { throw new Error('offline'); }]) {
    const target = { credit };
    const result = await observe({ ...example, target, run: () => target.credit() });
    expect(result).toMatchObject({ status: 'unverified', attached: true, error: 'offline' });
    expect(target.credit).toBe(credit);
  }
});

test('invalid arguments do not suppress a real call or produce false evidence', async () => {
  let called = false;
  const target = { credit(value: bigint) { called = value === 1n; return 10; } };
  const observation = await observe({ ...example, target, run: () => target.credit(1n) });
  expect(called).toBe(true);
  expect(observation.status).toBe('unverified');
});

test('interrupted observation is never reported as an empty list of calls', async () => {
  const target = { credit: () => 0 };
  const result = await observe({
    ...example, target, run() {
      vi.mocked(target.credit).mockRestore();
      return target.credit();
    },
  });
  expect(result).toMatchObject({ status: 'unverified', attached: true });
});

test('a one-off mock cannot bypass the observer and silently erase a call', async () => {
  const target = { credit: () => 50 };
  const result = await observe({
    ...example, target, run() {
      vi.mocked(target.credit).mockReturnValueOnce(0);
      return target.credit();
    },
  });
  expect(result).toMatchObject({ status: 'unverified', attached: true });
  expect(target.credit()).toBe(50);
});

test('does not label a call to another method as credit', async () => {
  const target = { debit: () => 1 };
  const result = await observe({ ...example, target, method: 'debit', run: target.debit });
  expect(result).toMatchObject({ status: 'unverified', attached: false });
});

test('an exception without a string representation still produces a failed observation', async () => {
  const target = { credit() { throw Object.create(null); } };
  const result = await observe({ ...example, target, run: () => target.credit() });
  expect(result).toMatchObject({ status: 'unverified', attached: true, error: 'Unprintable error' });
});
