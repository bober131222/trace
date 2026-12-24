// Fixed fixtures for the walkthrough. Money is in whole rubles in this example.
function firstAttempt({ amount, approved }, cashback) {
  if (!approved || amount <= 1000) return 0;
  return cashback.credit(amount);
}

function corrected({ amount, approved }, cashback) {
  if (!approved || amount < 1000) return 0;
  return cashback.credit(amount);
}

const scenarios = [
  { amount: 1000, approved: true, expectedCalls: [1000], expectedReward: 50 },
  { amount: 1200, approved: true, expectedCalls: [1200], expectedReward: 60 },
  { amount: 900, approved: true, expectedCalls: [], expectedReward: 0 },
  { amount: 1200, approved: false, expectedCalls: [], expectedReward: 0 },
];

function check(payment, scenario) {
  const calls = [];
  const cashback = {
    credit(amount) {
      calls.push(amount);
      return amount * 0.05;
    }
  };
  const { amount, approved, expectedCalls, expectedReward } = scenario;
  const reward = payment({ amount, approved }, cashback);
  const passed = reward === expectedReward &&
    calls.length === expectedCalls.length &&
    calls.every((arg, i) => arg === expectedCalls[i]);
  return { calls, reward, passed };
}

if (typeof module !== 'undefined') {
  module.exports = { firstAttempt, corrected, scenarios, check };
}
