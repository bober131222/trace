import { cashback, decline } from './rules.ts';
export function charge(n: number) {
  if (n === 1000) return decline();
  return cashback(n);
}
