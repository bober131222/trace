import type { Payment } from './payment.js';

export const cases = [
  { id: 'threshold', input: { amount: 1000, approved: true } },
  { id: 'above', input: { amount: 1200, approved: true } },
  { id: 'below', input: { amount: 900, approved: true } },
  { id: 'declined', input: { amount: 1200, approved: false } },
] as const satisfies readonly { id: string; input: Payment }[];
