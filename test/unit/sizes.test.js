import { test } from 'node:test';
import assert from 'node:assert/strict';
import { maxSizeUnder } from '../../server/lib/sizes.js';

const pts = (arr) => arr.map(([usd, impactPct]) => ({ usd, impactPct }));

test('max size interpolates between ladder steps', () => {
  const m = maxSizeUnder(pts([[10, 0.01], [100, 0.12], [500, 0.6], [1000, 1.2], [5000, 5.71]]));
  assert.equal(m.p1, 833); // 500 + (1-0.6)/(1.2-0.6)*500
  assert.ok(m.p3 > 1000 && m.p3 < 5000);
  assert.equal(m.p10, 5000); // never crossed 10%: the biggest tested size
});

test('even the smallest size over the limit gives null', () => {
  const m = maxSizeUnder(pts([[10, 2], [100, 4]]));
  assert.equal(m.p1, null);
  assert.equal(m.p3, 55); // 10 + (3-2)/(4-2)*90
});

test('failed points (null impact) are ignored', () => {
  const m = maxSizeUnder([{ usd: 10, impactPct: 0.1 }, { usd: 100, impactPct: null }]);
  assert.equal(m.p1, 10);
});
