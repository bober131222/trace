import { expect, test } from 'vitest';
import { observe } from './trace-adapter/observe.js';
import { record } from './trace-adapter/record.js';
import { scenarios } from './trace-adapter/scenarios.js';
import { Mailer, signup } from './signup.js';

const email = 'alex@example.test';
const fallback = [
  { id: 'first', input: { email, registered: [] } },
  { id: 'repeat', input: { email, registered: [email] } },
];

for (const { id, input } of scenarios(fallback)) {
  test(id, async context => {
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        typeof input.email !== 'string' || !Array.isArray(input.registered) ||
        !input.registered.every(address => typeof address === 'string')) {
      throw new Error('Expected email and a list of registered addresses');
    }
    const { email, registered } = input;
    const users = new Set(registered);
    const mailer = new Mailer();
    const row = await observe({
      id, input, point: 'Mailer.send', target: mailer, method: 'send',
      run: () => signup(email, users, mailer),
    });
    // Both entry points must verify the effects, even when the return value is correct.
    const first = !registered.includes(email);
    if (row.status !== 'observed') throw new Error('Observation unavailable');
    expect(row.result).toBe(first);
    expect(users, 'TRACE_ASSERT:registration-state').toEqual(new Set([...registered, email]));
    if (first && !row.calls.length) throw new Error('TRACE_ASSERT:missing-send');
    expect(mailer.outbox, 'TRACE_ASSERT:outbox-state').toEqual(first ? [email] : []);
    record(context, row);
  });
}
