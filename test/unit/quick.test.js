import { test } from 'node:test';
import assert from 'node:assert/strict';
import { quickAnswers } from '../../server/lib/quick.js';

const ok = { buy: { ok: true, taxPct: 0 }, sell: { ok: true, taxPct: 0 } };

test('a clean token answers sell works, no tax', () => {
  const a = quickAnswers({ transfer: ok, creatorPct: 1.2, creatorKind: 'pons', topPool: { liquidityUsd: 50_000, name: 'X / WETH' } });
  assert.equal(a.sell.state, 'ok');
  assert.equal(a.tax.label, 'Tax: none');
  assert.equal(a.holder.state, 'ok');
  assert.equal(a.holder.label, 'Creator holds 1.2%');
  assert.equal(a.liq.label, 'Liquidity: $50,000');
});

test('a blocked sell is bad, and tax is graded by the worst side', () => {
  assert.equal(quickAnswers({ transfer: { buy: { ok: true, taxPct: 0 }, sell: { ok: false } } }).sell.state, 'bad');
  assert.equal(quickAnswers({ transfer: { buy: { ok: true, taxPct: 1 }, sell: { ok: true, taxPct: 12 } } }).tax.state, 'bad');
  assert.equal(quickAnswers({ transfer: { buy: { ok: true, taxPct: 3 }, sell: { ok: true, taxPct: 0 } } }).tax.state, 'warn');
});

test('unknowns say so instead of guessing', () => {
  const a = quickAnswers({ transfer: { skipped: true, error: 'x' }, creatorPct: null, topPool: null });
  assert.equal(a.sell.state, 'unknown');
  assert.equal(a.tax.label, 'Tax: —');
  assert.equal(a.holder.label, 'Creator: —');
  assert.equal(a.liq.label, 'Liquidity: —');
});

test('a big owner stake is flagged', () => {
  assert.equal(quickAnswers({ transfer: ok, creatorPct: 48.51, creatorKind: 'owner' }).holder.state, 'bad');
  assert.equal(quickAnswers({ transfer: ok, creatorPct: 48.51, creatorKind: 'owner' }).holder.label, 'Owner holds 48.51%');
});

test('a sell that stops after a time jump is not "works"', () => {
  const a = quickAnswers({ transfer: { buy: { ok: true, taxPct: 0 }, sell: { ok: true, taxPct: 0 }, later: { h1: true, d1: false, d7: false } } });
  assert.equal(a.sell.state, 'bad');
});

test('an unmeasured tax is unknown, not none', () => {
  const a = quickAnswers({ transfer: { buy: { ok: true, taxPct: null }, sell: { ok: true, taxPct: null }, later: { h1: true, d1: true, d7: true } } });
  assert.equal(a.tax.state, 'unknown');
});
