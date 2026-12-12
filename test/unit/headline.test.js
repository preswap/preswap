import test from 'node:test';
import assert from 'node:assert/strict';
import { headlineOf, lpFeeFindings, gradeOf } from '../../server/lib/scan.js';

const P = (addr, liq, findings) => ({ pool: { address: addr, liquidityUsd: liq }, findings, grade: gradeOf(findings) });
const fee = (pips) => lpFeeFindings(pips, false);
const trap = { level: 'high', code: 'swap-delta', title: 'Hook can change your swap amounts' };

test('an open 3–5% fee on a side pool does not drag the token down', () => {
  const r = headlineOf([P('main', 430_000, []), P('usdg3', 47_000, fee(30400)), P('usdg5', 47_000, fee(55000))], []);
  assert.equal(r.grade.letter, 'A');
  assert.equal(r.headlinePool, 'main');
});
test('a 3–9% fee is medium, 10%+ is high', () => {
  assert.equal(fee(30400)[0].level, 'medium');
  assert.equal(fee(99999)[0].level, 'medium');
  assert.equal(fee(100000)[0].level, 'high');
});
test('a trap in a liquid side pool still pulls the headline down', () => {
  const r = headlineOf([P('main', 430_000, []), P('trap', 50_000, [trap, trap])], []);
  assert.equal(r.headlinePool, 'trap');
  assert.notEqual(r.grade.letter, 'A');
});
test('a trap in a pool below the floor does not count', () => {
  const r = headlineOf([P('main', 430_000, []), P('dust', 500, [trap, trap])], []);
  assert.equal(r.grade.letter, 'A');
});
test('the deepest pool keeps its own fee in its grade', () => {
  const r = headlineOf([P('main', 430_000, fee(55000))], []);
  assert.equal(r.grade.letter, 'B');
});
test('a side pool that could not be read makes the headline unknown', () => {
  const r = headlineOf([P('main', 430_000, []), P('x', 50_000, [{ level: 'high', code: 'analysis-failed', title: 'x' }])], []);
  assert.equal(r.grade.letter, '?');
});
test('token findings count in the side pool safety grade too', () => {
  const tf = [{ level: 'high', code: 'token-sell-blocked', title: 'x' }];
  const side = { pool: { address: 'side', liquidityUsd: 50_000 }, findings: [trap], grade: gradeOf([trap, ...tf]) };
  const main = { pool: { address: 'main', liquidityUsd: 430_000 }, findings: [], grade: gradeOf(tf) };
  const r = headlineOf([main, side], tf);
  assert.equal(r.headlinePool, 'side');
  assert.equal(r.grade.letter, gradeOf([trap, ...tf]).letter);
});
