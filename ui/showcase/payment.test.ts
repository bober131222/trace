import { CashbackService, type Payment, type pay } from '../../examples/cashback/payment.js';
import type { Observation } from '../../src/observation.js';

// В браузере каждый пример получает собственный экземпляр сервиса.
// Записываем аргументы и передаём вызов настоящему методу.
export async function runScenario(
  implementation: typeof pay,
  id: string,
  input: Payment,
): Promise<Observation> {
  const identity = { id, input, point: 'CashbackService.credit' };
  const cashback = new CashbackService();
  const credit = cashback.credit.bind(cashback);
  const calls: number[][] = [];
  cashback.credit = (...args) => {
    calls.push(args);
    return credit(...args);
  };
  try {
    const result = await implementation(input, cashback);
    return { ...identity, status: 'observed', attached: true, calls, result };
  } catch (error) {
    return { ...identity, status: 'unverified', attached: true, error: String(error) };
  }
}
