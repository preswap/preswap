// Regression tests for the stage-4 security audit: each one is a way a trap could have scored well.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gradeOf, hookFindings, feeFindings, lpFeeFindings, transferFindings, swapPath } from '../../server/lib/scan.js';
import { decodeFlags } from '../../server/lib/hooks.js';

const hook = (addr, extra = {}) => ({ ...decodeFlags(addr), address: addr, sourcify: { verified: true }, bytecode: {}, proxy: null, label: null, ...extra });
const NONE = { none: true, flags: [] };
const AFTER_SWAP = hook('0x0000000000000000000000000000000000000040'); // bit 6 only
const okTest = { buy: { ok: true }, sell: { ok: true }, extraPct: 0 };

test('a static 99% LP fee is high risk, not A', () => {
  const f = [...hookFindings(NONE, 990000), ...lpFeeFindings(990000, false)];
  assert.ok(f.some((x) => x.code === 'high-fee' && x.level === 'high'));
  assert.notEqual(gradeOf(f).letter, 'A');
});
test('normal fee tiers raise nothing; 1–3% is medium', () => {
  assert.deepEqual(lpFeeFindings(3000, false), []);
  assert.equal(lpFeeFindings(20000, false)[0].level, 'medium');
});
test('token that blocks sells in transfer() is high', () => {
  const f = transferFindings({ ok: true, buy: { ok: true, taxPct: 0 }, sell: { ok: false, taxPct: null } });
  assert.equal(f[0].code, 'token-sell-blocked'); assert.equal(f[0].level, 'high');
});
test('transfer taxes are measured and graded by size', () => {
  const f = transferFindings({ ok: true, buy: { ok: true, taxPct: 5 }, sell: { ok: true, taxPct: 25 } });
  assert.equal(f.find((x) => x.code === 'token-buy-tax').level, 'medium');
  assert.equal(f.find((x) => x.code === 'token-sell-tax').level, 'high');
  assert.deepEqual(transferFindings({ ok: true, buy: { ok: true, taxPct: 0 }, sell: { ok: true, taxPct: 0 } }), []);
});
test('untested token transfer is flagged, never silent', () => {
  assert.equal(transferFindings({ skipped: true, error: 'x' })[0].code, 'token-test-skip');
});
test('afterSwap-only hook is flagged medium', () => {
  assert.ok(swapPath(AFTER_SWAP));
  assert.ok(hookFindings(AFTER_SWAP, 3000).some((x) => x.code === 'after-swap' && x.level === 'medium'));
});
test('skipped fee test on a swap hook fails closed (grade ?)', () => {
  const f = feeFindings({ error: 'No USD price' }, false, AFTER_SWAP);
  assert.equal(gradeOf(f).letter, '?');
  const plain = feeFindings({ error: 'No USD price' }, true, NONE);
  assert.equal(plain[0].level, 'low');
});
test('a sell that only fails at a bigger size is high', () => {
  const f = feeFindings({ ...okTest, stress: { usd: 25, sellOk: false } }, false, AFTER_SWAP);
  assert.ok(f.some((x) => x.code === 'sell-fails-larger' && x.level === 'high'));
});
test('an RPC failure is "could not check", never a sell block', () => {
  const f = feeFindings({ buy: { ok: true }, sell: { ok: false, reason: 'rpc', error: 'x' }, extraPct: null }, true, { none: true, flags: [] });
  assert.equal(gradeOf(f).letter, '?');
  assert.ok(!f.some((x) => x.code.includes('sell-revert')));
});

// ---- deep checks (LP owners, holders, admin switches, delayed honeypot) ----
import { livePositions, summarizeHolders, lpFindings } from '../../server/lib/lp.js';
import { concentration, holderFindings } from '../../server/lib/holders.js';
import { findSwitches, switchFindings, pushedSelectors } from '../../server/lib/switches.js';
import { transferFindings as tf2 } from '../../server/lib/scan.js';
import { toFunctionSelector } from 'viem';

const ml = (sender, tl, tu, d, salt = '0x' + '0'.repeat(64)) => ({ args: { sender, tickLower: tl, tickUpper: tu, liquidityDelta: BigInt(d), salt } });
test('LP: deltas net out per position', () => {
  const live = livePositions([ml('0x' + '1'.repeat(40), -10, 10, 100), ml('0x' + '1'.repeat(40), -10, 10, -100), ml('0x' + '2'.repeat(40), -10, 10, 50)]);
  assert.equal(live.length, 1); assert.equal(live[0].liquidity, 50n);
});
test('LP: creator-held liquidity is high risk; dead-address LP is locked', () => {
  const pos = (holder, kind, liquidity) => ({ holder, kind, tickLower: -10, tickUpper: 10, liquidity });
  const creator = summarizeHolders([pos('0xc', 'creator', 90n), pos('0xd', 'wallet', 10n)], 0);
  assert.ok(lpFindings(creator).some((f) => f.code === 'lp-creator' && f.level === 'high'));
  const burned = summarizeHolders([pos('0x0', 'burned', 100n)], 0);
  assert.equal(lpFindings(burned)[0].code, 'lp-burned');
});
test('LP: all positions closed + zero pool liquidity = liquidity pulled', () => {
  const f = lpFindings({ holders: [], everHadLiquidity: true, partial: false, poolLiquidityZero: true, lastChangeBlock: 1 });
  assert.equal(f[0].code, 'lp-removed'); assert.equal(f[0].level, 'high');
  // never accuse when the pool still has liquidity we could not match
  assert.notEqual(lpFindings({ holders: [], everHadLiquidity: true, partial: false, poolLiquidityZero: false })[0].code, 'lp-removed');
});
test('LP: many independent LPs are not flagged as risky', () => {
  const many = summarizeHolders([...Array(20)].map((_, i) => ({ holder: '0x' + i, kind: 'wallet', tickLower: -1, tickUpper: 1, liquidity: 5n })), 0);
  assert.ok(lpFindings(many).every((f) => f.level === 'info'));
});
test('holders: pools and burn are excluded, whales flagged', () => {
  const rows = [{ address: '0x' + 'a'.repeat(40), balance: 600n, kind: 'wallet' }, { address: '0x' + 'b'.repeat(40), balance: 300n, kind: 'wallet' },
    { address: '0x000000000000000000000000000000000000dEaD', balance: 100n }];
  const c = concentration(rows, 1000n, new Set(['0x' + 'b'.repeat(40)]));
  assert.equal(c.burnedPct, 10); assert.equal(Math.round(c.top1Pct), 67);
  assert.ok(holderFindings({ ...c, creatorPct: null, launchPct: null }).some((f) => f.code === 'whale'));
});
test('holders: launch wallets holding a big share is high risk', () => {
  const f = holderFindings({ top: [], top10Pct: 10, coveragePct: 100, creatorPct: 0, launchPct: 45, launchWallets: 12 });
  assert.ok(f.some((x) => x.code === 'launch-supply' && x.level === 'high'));
});
test('switches: PUSH4 selectors are found and grouped', () => {
  const sel = toFunctionSelector('function setSellTax(uint256)').slice(2);
  const code = '0x6080' + '63' + sel + '14';
  assert.ok(pushedSelectors(code).has('0x' + sel));
  const sw = findSwitches(code);
  assert.equal(sw[0].key, 'tax');
  assert.equal(switchFindings(sw, '0x' + '1'.repeat(40))[0].level, 'high');
  assert.equal(switchFindings(sw, '0x0000000000000000000000000000000000000000')[0].level, 'info');
});
test('delayed honeypot: a sell that fails after a time jump is high', () => {
  const f = tf2({ ok: true, buy: { ok: true, taxPct: 0 }, sell: { ok: true, taxPct: 0 }, later: { h1: true, d1: false, d7: false } });
  assert.ok(f.some((x) => x.code === 'token-sell-later' && x.title.includes('1 day')));
});
