import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gradeOf, hookFindings, feeFindings, summarizeLaunch, launchFindings } from '../../server/lib/scan.js';
import { decodeFlags } from '../../server/lib/hooks.js';

const hook = (addr, extra = {}) => ({ ...decodeFlags(addr), address: addr, sourcify: { verified: true }, bytecode: {}, proxy: null, label: null, ...extra });

test('grade: no findings = A 100', () => assert.deepEqual(gradeOf([]), { score: 100, letter: 'A' }));
test('grade: two highs = F (30)', () => assert.deepEqual(gradeOf([{ level: 'high' }, { level: 'high' }]), { score: 30, letter: 'F' }));
test('grade bands', () => {
  assert.equal(gradeOf([{ level: 'medium' }]).letter, 'B');
  assert.equal(gradeOf([{ level: 'high' }]).letter, 'C');
  assert.equal(gradeOf([{ level: 'high' }, { level: 'medium' }]).letter, 'D');
  assert.equal(gradeOf(Array(4).fill({ level: 'high' })).score, 0);
});
test('hookless pool: info only', () => {
  const f = hookFindings(hook('0x0000000000000000000000000000000000000000', { none: true }), 3000);
  assert.deepEqual(f.map((x) => x.level), ['info']);
});
test('unverified hook with swap delta = high + high', () => {
  const f = hookFindings(hook('0x000000000000000000000000000000000000000c', { sourcify: { verified: false } }), 3000);
  const codes = f.map((x) => `${x.level}:${x.code}`);
  assert.ok(codes.includes('high:swap-delta'));
  assert.ok(codes.includes('high:unverified'));
});
test('upgradeable hook is high', () => {
  const f = hookFindings(hook('0x0000000000000000000000000000000000000040', { proxy: { type: 'EIP-1967', implementation: '0x1' } }), 3000);
  assert.ok(f.some((x) => x.code === 'upgradeable' && x.level === 'high'));
});
test('dynamic fee flagged', () => {
  const f = hookFindings(hook('0x0000000000000000000000000000000000000080'), 0x800000);
  assert.ok(f.some((x) => x.code === 'dynamic-fee'));
});
test('fee test: hook refusing a sell is high', () => {
  const f = feeFindings({ buy: { ok: true }, sell: { ok: false, reason: 'hook', error: 'The hook reverted the swap.' }, extraPct: null });
  assert.equal(f[0].code, 'sell-hook-revert'); assert.equal(f[0].level, 'high');
});
test('fee test: no liquidity on sell side is NOT called a block', () => {
  const f = feeFindings({ buy: { ok: true }, sell: { ok: false, reason: 'no-liquidity', error: 'x' }, extraPct: null });
  assert.equal(f[0].code, 'sell-no-liquidity'); assert.equal(f[0].level, 'medium');
  assert.ok(!/block/i.test(f[0].title));
});
test('fee test: undecoded buy revert is medium, undecoded sell revert is high', () => {
  assert.equal(feeFindings({ buy: { ok: false, reason: 'revert', error: 'x' }, sell: { ok: false } })[0].level, 'medium');
  assert.equal(feeFindings({ buy: { ok: true }, sell: { ok: false, reason: 'revert', error: 'x' } })[0].level, 'high');
});
test('fee test: "no liquidity" from a delta-capable hook stays high', () => {
  const h = hook('0x000000000000000000000000000000000000000c');
  const f = feeFindings({ buy: { ok: true }, sell: { ok: false, reason: 'no-liquidity', error: 'x' } }, false, h);
  assert.equal(f[0].code, 'sell-unfillable-hook'); assert.equal(f[0].level, 'high');
});
test('fee test: hidden cost thresholds', () => {
  assert.equal(feeFindings({ buy: { ok: true }, sell: { ok: true }, extraPct: 5 })[0].level, 'high');
  assert.equal(feeFindings({ buy: { ok: true }, sell: { ok: true }, extraPct: 1 })[0].level, 'medium');
  assert.equal(feeFindings({ buy: { ok: true }, sell: { ok: true }, extraPct: 0.2 }).length, 0);
});
test('fee test: hookless gap = price impact, low', () => {
  const f = feeFindings({ buy: { ok: true }, sell: { ok: true }, extraPct: 2 }, true);
  assert.equal(f[0].code, 'thin-at-price'); assert.equal(f[0].level, 'low');
});
const row = (o) => ({ wallet: '0xa', side: 'buy', secondsAfterLaunch: 5, sameBlockAsLaunch: false, isCreator: false, fee: 10000, ...o });
test('launch: 3 wallets in launch block = bundle (high)', () => {
  const rows = ['0x1', '0x2', '0x3'].map((w) => row({ wallet: w, sameBlockAsLaunch: true, secondsAfterLaunch: 0 }));
  assert.equal(launchFindings(rows)[0].code, 'bundle');
});
test('launch: quick flips counted', () => {
  const rows = [];
  for (const w of ['0x1', '0x2', '0x3']) rows.push(row({ wallet: w, secondsAfterLaunch: 2 }), row({ wallet: w, side: 'sell', secondsAfterLaunch: 30 }));
  const s = summarizeLaunch(rows);
  assert.equal(s.quickFlippers, 3);
  assert.equal(s.firstMinuteBuyers, 3);
  assert.ok(launchFindings(rows).some((f) => f.code === 'flips'));
});
test('launch: creator buying early is flagged', () => {
  assert.ok(launchFindings([row({ isCreator: true, wallet: '0xc' })]).some((f) => f.code === 'creator-buy'));
});
test('fail closed: analysis-failed gives no grade', () => {
  assert.deepEqual(gradeOf([{ level: 'info', code: 'no-hook' }, { level: 'high', code: 'analysis-failed' }]), { score: null, letter: '?' });
});
