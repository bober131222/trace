const test = require('node:test');
const assert = require('node:assert/strict');
const { firstAttempt, corrected, scenarios, check } = require('./payment');

test('only the inclusive threshold fails in the first attempt', () => {
  assert.deepEqual(scenarios.map(s => check(firstAttempt, s).passed), [false, true, true, true]);
  assert.deepEqual(check(firstAttempt, scenarios[0]), { calls: [], reward: 0, passed: false });
});
test('the correction passes all approved examples', () => {
  for (const scenario of scenarios) assert.ok(check(corrected, scenario).passed);
});
test('the right result without the expected call still fails', () => {
  assert.equal(check(() => 50, scenarios[0]).passed, false);
});
test('a repeated call fails even if the returned reward is correct', () => {
  assert.equal(check((p, c) => { c.credit(p.amount); return c.credit(p.amount); }, scenarios[0]).passed, false);
});
test('a call with the wrong argument fails even if the result matches', () => {
  assert.equal(check((p, c) => { c.credit(900); return 50; }, scenarios[0]).passed, false);
});
