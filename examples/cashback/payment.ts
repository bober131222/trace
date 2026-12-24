export type Payment = { amount: number; approved: boolean };

// Local ledger for a single customer. All values in this example are whole rubles.
export class CashbackService {
  readonly credits: number[] = [];

  async credit(amount: number): Promise<number> {
    const reward = amount * 0.05;
    this.credits.push(reward);
    return reward;
  }
}

export async function pay(
  { amount, approved }: Payment,
  cashback: Pick<CashbackService, 'credit'>,
): Promise<number> {
  if (!approved || amount < 1000) return 0;
  return cashback.credit(amount);
}
