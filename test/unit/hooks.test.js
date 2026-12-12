import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeFlags, analyzeBytecode, isPoolId, isAddress, feePct } from '../../server/lib/hooks.js';

test('decodeFlags: HookrRoot address flags (…6aCc → 0x2acc)', () => {
  const d = decodeFlags('0x89c9FB50d1f03192230FFB1c279BB6E7d3Fe6aCc');
  assert.equal(d.hex, '0x2acc');
  assert.deepEqual(d.flags.map((f) => f.key).sort(), ['afterSwap', 'afterSwapReturnsDelta', 'beforeAddLiquidity',
    'beforeInitialize', 'beforeRemoveLiquidity', 'beforeSwap', 'beforeSwapReturnsDelta'].sort());
});
test('decodeFlags: zero address = no hook', () => {
  const d = decodeFlags('0x0000000000000000000000000000000000000000');
  assert.equal(d.none, true);
  assert.equal(d.flags.length, 0);
});
test('decodeFlags: all 14 bits', () => {
  assert.equal(decodeFlags('0x0000000000000000000000000000000000003fff').flags.length, 14);
  assert.equal(decodeFlags('0x000000000000000000000000000000000000c000').flags.length, 0); // bits above 13 ignored
});
test('decodeFlags rejects junk', () => assert.throws(() => decodeFlags('0x123')));

test('analyzeBytecode skips PUSH data', () => {
  // PUSH1 0xf4 (data, not an opcode) then STOP
  assert.equal(analyzeBytecode('0x60f400').delegatecall, false);
  // real DELEGATECALL opcode
  assert.equal(analyzeBytecode('0x6000f4').delegatecall, true);
  assert.equal(analyzeBytecode('0x6000ff').selfdestruct, true);
  // PUSH32 containing ff bytes
  assert.equal(analyzeBytecode('0x7f' + 'ff'.repeat(32) + '00').selfdestruct, false);
});
test('analyzeBytecode: EIP-7702 delegation designator', () => {
  const r = analyzeBytecode('0xef0100' + '63c0c19a282a1b52b07dd5a65b58948a07dae32b');
  assert.equal(r.eip7702, '0x63c0c19a282a1b52b07dd5a65b58948a07dae32b');
});
test('analyzeBytecode: EIP-1167 clone', () => {
  const impl = 'bebebebebebebebebebebebebebebebebebebebe';
  const r = analyzeBytecode(`0x363d3d373d3d3d363d73${impl}5af43d82803e903d91602b57fd5bf3`);
  assert.equal(r.minimalProxy, '0x' + impl);
});
test('analyzeBytecode: empty code', () => assert.equal(analyzeBytecode('0x').size, 0));
test('input validators', () => {
  assert.ok(isAddress('0x18E674231A58c239Dc7DaeDcffE15Ec3A24cff5c'));
  assert.ok(!isAddress('0x18E674231A58c239Dc7DaeDcffE15Ec3A24cff5'));
  assert.ok(isPoolId('0x' + 'a'.repeat(64)));
  assert.ok(!isPoolId('0x' + 'a'.repeat(63) + 'g'));
});
test('feePct: 10000 pips = 1%', () => { assert.equal(feePct(10000), 1); assert.equal(feePct(2500), 0.25); });
import { unescapeHtml } from '../../server/lib/gecko.js';
test('unescapeHtml decodes GeckoTerminal names once', () => {
  assert.equal(unescapeHtml('R&amp;M / WETH'), 'R&M / WETH');
  assert.equal(unescapeHtml('&lt;b&gt;'), '<b>');
  assert.equal(unescapeHtml(null), null);
});
