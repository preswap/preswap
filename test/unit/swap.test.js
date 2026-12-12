import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gate, minOutOf, SELL_BROKEN } from '../../server/lib/swap.js';
import { hookrFindings } from '../../server/lib/hookr.js';

const scan = (letter, codes = [], level = 'high') => ({ grade: { letter }, findings: codes.map((code) => ({ code, level, title: code })) });

test('a buy into a pool whose sell test failed is refused', () => {
  for (const c of ['sell-hook-revert', 'sell-revert', 'sell-unfillable-hook', 'sell-fails-larger', 'exec-sell-fails', 'token-sell-blocked', 'token-sell-later']) {
    assert.ok(SELL_BROKEN.test(c), c);
    assert.equal(gate(scan('F', [c]), 'buy').refuse, true, c);
  }
});

test('selling out is never refused, even on an F pool', () => {
  const g = gate(scan('F', ['sell-hook-revert']), 'sell');
  assert.equal(g.refuse, false);
  assert.equal(g.confirm, false);
});

test('D, F and unknown grades need an explicit confirmation to buy', () => {
  assert.equal(gate(scan('D', ['upgradeable']), 'buy').confirm, true);
  assert.equal(gate(scan('?'), 'buy').confirm, true);
  assert.equal(gate(scan('A'), 'buy').confirm, false);
  assert.equal(gate(scan('B'), 'buy').refuse, false);
});

test('a plain liquidity shortage does not block a buy', () => {
  assert.equal(gate(scan('C', ['sell-no-liquidity'], 'medium'), 'buy').refuse, false);
});

test('minimum output applies slippage in basis points, rounding down', () => {
  assert.equal(minOutOf(10_000n, 100), 9_900n);
  assert.equal(minOutOf(999n, 50), 994n);
});

test('Hookr pool findings flag a creator cut of 5% or more', () => {
  const base = { onHookr: true, rulesModule: 'core', charges: ['Swap fee 0.3%'] };
  assert.deepEqual(hookrFindings(base).map((f) => f.code), ['hookr-pool']);
  const high = { ...base, charges: ['Creator cut: 6% of each buy, paid to 0xabc, and 6% of each sell, paid to 0xabc'] };
  assert.ok(hookrFindings(high).some((f) => f.code === 'hookr-creator-cut' && f.level === 'medium'));
  assert.deepEqual(hookrFindings(null), []);
});

test('a D grade with only medium findings still lists why', () => {
  const g = gate(scan('D', ['hook-delegatecall'], 'medium'), 'buy');
  assert.equal(g.confirm, true);
  assert.deepEqual(g.reasons, ['hook-delegatecall']);
  assert.deepEqual(gate({ grade: { letter: 'F' }, findings: [] }, 'buy').reasons, ['This pool is graded F.']);
});

test('a missing scan fails closed for buys', () => {
  assert.equal(gate(null, 'buy').confirm, true);
  assert.equal(gate({ findings: [] }, 'buy').confirm, true);
  assert.equal(gate(null, 'sell').confirm, false);
});

test('an unfinished token or swap test needs confirmation even on a good grade', () => {
  const g = gate({ grade: { letter: 'B' }, findings: [{ code: 'token-test-skip', level: 'medium', title: 'Token transfer not tested' }] }, 'buy');
  assert.equal(g.confirm, true);
  assert.deepEqual(g.reasons, ['Token transfer not tested']);
  assert.equal(gate({ grade: { letter: 'A' }, findings: [{ code: 'exec-skipped', level: 'low', title: 'Real swap not run' }] }, 'buy').confirm, true);
});

test('token side comes from the pool currencies, not the listing label', async () => {
  const { tokenSideOf, acquiresRisk } = await import('../../server/lib/swap.js');
  const WETH = '0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73', TOK = '0x18E674231A58c239Dc7DaeDcffE15Ec3A24cff5c';
  const key = { currency0: WETH, currency1: TOK };
  // a listing that calls WETH the base must not flip buy and sell
  assert.equal(tokenSideOf(key, WETH), TOK.toLowerCase());
  assert.equal(tokenSideOf({ currency0: '0x0000000000000000000000000000000000000000', currency1: TOK }, null), TOK.toLowerCase());
  // two unknown tokens: the label breaks the tie, and both directions count as taking a risk
  const A = '0x1111111111111111111111111111111111111111', B = '0x2222222222222222222222222222222222222222';
  assert.equal(tokenSideOf({ currency0: A, currency1: B }, B), B.toLowerCase());
  assert.equal(tokenSideOf({ currency0: A, currency1: B }, null), null);
  assert.equal(acquiresRisk(A), true);
  assert.equal(acquiresRisk(WETH), false);
});
