// Regression tests for the second full audit (engine + server).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gradeOf, execFindings, dedupeTax } from '../../server/lib/scan.js';
import { lpFindings, summarizeHolders } from '../../server/lib/lp.js';
import { isAnswer } from '../../server/lib/chain.js';
import { createApp } from '../../server/index.js';
import { request } from 'node:http';

test('lpFindings on an error does not crash', () => {
  const f = lpFindings({ error: 'x' });
  assert.equal(f[0].code, 'lp-unread');
});

test('a skipped real swap on a swap-path hook gives no grade, not a pass', () => {
  const f = execFindings({ skipped: true, error: 'node' }, true);
  assert.equal(gradeOf(f).letter, '?');
  assert.notEqual(execFindings({ skipped: true }, false)[0].level, 'info');
});

test('a node failure on the sell run is not reported as a failing sell', () => {
  const f = execFindings({ buyOk: true, sellOk: null, quoteSellOk: true, buyGapPct: 0, sellGapPct: null });
  assert.equal(f.some((x) => x.code === 'exec-sell-fails'), false);
});

test('a 3% token tax is graded once, not twice', () => {
  const gaps = execFindings({ buyOk: true, sellOk: true, quoteSellOk: true, buyGapPct: 3, sellGapPct: 3 });
  const kept = dedupeTax(gaps, { buy: { taxPct: 3 }, sell: { taxPct: 3 } });
  assert.equal(kept.length, 0);
  // a gap well beyond the measured tax still counts
  const big = execFindings({ buyOk: true, sellOk: true, quoteSellOk: true, buyGapPct: 9, sellGapPct: 0 });
  assert.equal(dedupeTax(big, { buy: { taxPct: 3 } }).length, 1);
});

test('creator owning all LP is not also called "spread"', () => {
  const pos = [{ holder: '0xc', kind: 'creator', tickLower: -10, tickUpper: 10, liquidity: 100n }];
  const lp = { ...summarizeHolders(pos, 0), holderCount: 1, coveragePct: 100 };
  const codes = lpFindings(lp).map((f) => f.code);
  assert.ok(codes.includes('lp-creator'));
  assert.equal(codes.includes('lp-spread'), false);
});

test('out-of-range positions still give shares', () => {
  const pos = [{ holder: '0xa', kind: 'wallet', tickLower: 100, tickUpper: 200, liquidity: 100n }];
  assert.equal(summarizeHolders(pos, 0).holders[0].sharePct, 100);
});

test('a revert is an answer, a network error is not', () => {
  assert.equal(isAnswer({ name: 'ContractFunctionExecutionError', cause: { name: 'ContractFunctionRevertedError' } }), true);
  assert.equal(isAnswer({ name: 'HttpRequestError' }), false);
});

test('a malformed request target returns 400 and the server stays up', async () => {
  const srv = createApp().listen(0);
  await new Promise((r) => srv.once('listening', r));
  const port = srv.address().port;
  const get = (path, headers = {}) => new Promise((res, rej) => {
    const q = request({ port, path, headers }, (r) => { r.resume(); r.on('end', () => res(r.statusCode)); });
    q.on('error', rej); q.end();
  });
  assert.equal(await get('//['), 400);
  assert.equal(await get('/api/deep?q=0x18E674231A58c239Dc7DaeDcffE15Ec3A24cff5c', { 'sec-fetch-site': 'cross-site' }), 403);
  assert.equal(await get('/robots.txt'), 200);
  srv.close();
});
