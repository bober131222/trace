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
    record(context, row);
    if (!process.env.TRACE_RUN_DIR) {
      expect(row.status).toBe('observed');
      expect(mailer.outbox).toEqual(registered.includes(email) ? [] : [email]);
      expect(users.has(email)).toBe(true);
    }
  });
}
