// Hits the real chain + GeckoTerminal through the HTTP API. Run: npm run test:live
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../../server/index.js';

let srv, base;
before(async () => { srv = createApp(); await new Promise((r) => srv.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${srv.address().port}`; });
after(() => srv.close());
const get = async (p) => { const r = await fetch(base + p); return { status: r.status, body: await r.json() }; };

test('health reads a live block', async () => {
  const { body } = await get('/api/health');
  assert.ok(Number(body.block) > 135_000_000);
});
test('scan HOOKR token: pools, hook flags, fee test', async () => {
  const { status, body } = await get('/api/scan?q=0x18E674231A58c239Dc7DaeDcffE15Ec3A24cff5c');
  assert.equal(status, 200);
  assert.equal(body.kind, 'token');
  assert.equal(body.token.symbol, 'HOOKR');
  assert.ok(body.pools.length > 0);
  const v4 = body.pools.find((p) => p.v4?.feeTest?.buy?.ok);
  assert.ok(v4, 'at least one v4 pool quoted');
  assert.ok(v4.v4.feeTest.listedFeePct > 0 && v4.v4.feeTest.listedFeePct < 20);
});
test('scan v4 pool id with HookrRoot hook decodes flags', async () => {
  const { body } = await get('/api/scan?q=0x18E674231A58c239Dc7DaeDcffE15Ec3A24cff5c');
  const hooked = body.pools.find((p) => p.v4?.hook && !p.v4.hook.none);
  if (!hooked) return; // pool set can change
  assert.equal(hooked.v4.hook.hex, '0x2acc');
});
test('launch buyers on a real v4 pool', async () => {
  const { body } = await get('/api/launch?q=0xe62ba2fdb557fe74e591582e0c352626e73183c5f83b915543b5ce57c56bbf49');
  assert.equal(body.init.block, 135969373);
  assert.ok(body.swaps.length > 0);
  assert.equal(body.swaps[0].side, 'buy');
});
test('wallet check', async () => {
  const { body } = await get('/api/wallet?q=0xA8A7d276397714C171bD5EC5FF0a909CEE1503a8');
  assert.equal(body.eip7702, false);
});
test('bad input is rejected', async () => {
  assert.equal((await get('/api/scan?q=hello')).status, 400);
  assert.equal((await get('/api/scan?q=0x1234')).status, 400);
});
