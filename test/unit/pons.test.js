import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ponsFindings } from '../../server/lib/pons.js';

const w = (pct, isCreator = false) => ({ address: '0x' + '1'.repeat(40), isCreator, pct });

test('not a Pons token: no findings', () => {
  assert.deepEqual(ponsFindings({ isPons: false }), []);
});

test('exempt insiders holding a fifth of supply is high', () => {
  const f = ponsFindings({ isPons: true, exempt: { wallets: [w(12, true), w(9)], holdPct: 21 } });
  assert.equal(f[0].code, 'pons-exempt');
  assert.equal(f[0].level, 'high');
  assert.match(f[0].detail, /21\.00%/);
});

test('creator exempting only itself with nothing left is info, and says so plainly', () => {
  const f = ponsFindings({ isPons: true, exempt: { wallets: [w(0, true)], holdPct: 0 } });
  assert.equal(f[0].level, 'info');
  assert.match(f[0].detail, /None of them holds/);
});

test('unreadable holdings are medium, never silently safe', () => {
  const f = ponsFindings({ isPons: true, exempt: { wallets: [w(null)], holdPct: null } });
  assert.equal(f[0].level, 'medium');
});

test('serial launcher with no graduations is high', () => {
  const tokens = [{ self: true, phase: 0, ageDays: 0 }, ...Array.from({ length: 12 }, () => ({ self: false, phase: 0, ageDays: 5 }))];
  const f = ponsFindings({ isPons: true, creatorHistory: { total: 13, partial: false, tokens } });
  assert.equal(f[0].code, 'pons-serial');
  assert.equal(f[0].level, 'high');
  assert.match(f[0].title, /12 other tokens/);
});

test('first launch by a creator adds nothing', () => {
  const f = ponsFindings({ isPons: true, creatorHistory: { total: 1, partial: false, tokens: [{ self: true, phase: 0 }] } });
  assert.deepEqual(f, []);
});
