import type { Payment, CashbackService } from '../../examples/cashback/payment.js';

export async function pay(
  { amount, approved }: Payment,
  cashback: Pick<CashbackService, 'credit'>,
): Promise<number> {
  if (!approved || amount < 1000) return 0;
  await cashback.credit(amount);
  return cashback.credit(amount);
}
