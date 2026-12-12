import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeFunctionData, parseAbi } from 'viem';
import { hookrFindings } from '../../server/lib/hookr.js';

globalThis.window ??= {};
const { stepAllowed } = await import('../../web/js/wallet.js');
const ERC20 = parseAbi(['function approve(address,uint256) returns (bool)']);
const approve = (spender) => encodeFunctionData({ abi: ERC20, functionName: 'approve', args: [spender, 5n] });

test('the browser only signs steps to the routers, Permit2 or the Hookr launcher', () => {
  assert.equal(stepAllowed({ to: '0x8876789976decbfcbbbe364623c63652db8c0904', data: '0x', value: '0x0' }), true);
  assert.equal(stepAllowed({ to: '0x18E674231A58c239Dc7DaeDcffE15Ec3A24cff5c', data: approve('0x000000000022D473030F116dDEE9F6B43aC78BA3'), value: '0x0' }), true);
  assert.equal(stepAllowed({ to: '0x18E674231A58c239Dc7DaeDcffE15Ec3A24cff5c', data: approve('0x1111111111111111111111111111111111111111'), value: '0x0' }), false);
  assert.equal(stepAllowed({ to: '0x1111111111111111111111111111111111111111', data: '0x', value: '0x0' }), false);
});

test('Hookr findings read each block on its own', () => {
  const base = { onHookr: true, rulesModule: 'standard' };
  // a 1% cut whose line also mentions Hookr's 20% share is not a high cut
  assert.equal(hookrFindings({ ...base, charges: ['Creator cut: 1% of each buy and each sell, less Hookr\'s 20% share'] }).some((f) => f.code === 'hookr-creator-cut'), false);
  assert.equal(hookrFindings({ ...base, charges: ['Creator cut: 6% of each buy and each sell'] }).some((f) => f.code === 'hookr-creator-cut'), true);
  assert.equal(hookrFindings({ ...base, charges: ['Exit Clock: 50% on a sale right after buying, falling to 0% over 24 hours'] }).some((f) => f.code === 'hookr-exit-clock'), true);
  assert.equal(hookrFindings({ ...base, charges: ['Sells lock for the first 300 s'] }).some((f) => f.code === 'hookr-sell-lock'), true);
});
