import { test } from 'node:test';
import assert from 'node:assert/strict';
// watch.js touches the DOM only inside functions; give it a bare global so the import works in node
globalThis.document ??= { querySelector: () => null, addEventListener() {}, dispatchEvent() {}, title: '' };
globalThis.localStorage ??= { getItem: () => null, setItem() {} };
globalThis.CustomEvent ??= class { constructor(t) { this.type = t; } };
const { compareRaw, mergeRaw } = await import('../../web/js/watch.js');

const base = { sellOk: true, buyTax: 0, sellTax: 0, creatorPct: 30, creator: '0xc', liquidityUsd: 100_000, pool: '0xa' };
const blank = { sellOk: null, buyTax: null, sellTax: null, creatorPct: null, creator: null, liquidityUsd: null, pool: null };

test('a skipped check keeps the baseline, so a later sell block still alerts', () => {
  const last = mergeRaw(base, blank);
  assert.deepEqual(compareRaw(base, blank), []);
  const out = compareRaw(last, { ...base, sellOk: false, buyTax: null, sellTax: null });
  assert.deepEqual(out, ['Selling stopped working in the simulation.']);
});

test('an unmeasured tax never raises a tax alert', () => {
  const prev = mergeRaw({ ...base, sellTax: 15, buyTax: 15 }, blank);
  assert.deepEqual(compareRaw(prev, { ...base, buyTax: 15, sellTax: 15 }), []);
  assert.deepEqual(compareRaw({ ...base, buyTax: null }, { ...base, buyTax: 20, sellTax: 20 }), []);
});

test('liquidity and creator only compare like with like', () => {
  assert.deepEqual(compareRaw(base, { ...base, pool: '0xb', liquidityUsd: 10 }), []);
  assert.deepEqual(compareRaw(base, { ...base, creator: '0xd', creatorPct: 0 }), []);
  assert.equal(compareRaw(base, { ...base, liquidityUsd: 40_000 }).length, 1);
  assert.equal(compareRaw(base, { ...base, creatorPct: 2 }).length, 1);
});
