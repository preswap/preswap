import test from 'node:test';
import assert from 'node:assert/strict';
import { lockSeconds, lockStillOn } from '../../server/lib/hookr.js';
import { lpFeeFindings, headlineOf } from '../../server/lib/scan.js';

test('sell lock: duration is read from the rule text', () => {
  assert.equal(lockSeconds('Sells lock for the first 60 seconds'), 60);
  assert.equal(lockSeconds('Sell lock: 5 min after launch'), 300);
  assert.equal(lockSeconds('Sells lock for 2 hours'), 7200);
  assert.equal(lockSeconds('Sells lock until the owner says so'), null);
});

test('sell lock excuses a failed sell-back only while it is still running', () => {
  const made = 1_000_000;
  assert.equal(lockStillOn('Sells lock for the first 60 seconds', made, made + 30), true);
  assert.equal(lockStillOn('Sells lock for the first 60 seconds', made, made + 61), false);
  assert.equal(lockStillOn('Sells lock until later', made, made + 1), false);
  assert.equal(lockStillOn('Sells lock for 60 seconds', undefined, made), false);
});

test('a very high DYNAMIC fee on a side pool still pulls the headline down', () => {
  const f = lpFeeFindings(500000, true);
  assert.ok(f.some((x) => x.code === 'high-dynamic-fee' && x.level === 'high'));
  const pool = (addr, liq, findings, letter) => ({ pool: { address: addr, liquidityUsd: liq }, findings, grade: { letter, score: 90 } });
  const main = pool('0xmain', 500000, [], 'A');
  const side = pool('0xside', 60000, f, 'F');
  const h = headlineOf([main, side], []);
  assert.notEqual(h.grade.letter, 'A');
});
