import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyRevert } from '../../server/lib/chain.js';

// real revert captured from the BANDZ/WETH sell quote on 2026-12-12
const REAL = '0x6190b2b0000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000000247a5ed734a9768adf53d9f3aef8769e98b8d07b9d83cc6c8af5ab5335c0717001a7d5e0d300000000000000000000000000000000000000000000000000000000';
test('UnexpectedRevertBytes(NotEnoughLiquidity) → no-liquidity', () => assert.equal(classifyRevert(REAL).kind, 'no-liquidity'));
test('bare NotEnoughLiquidity → no-liquidity', () => assert.equal(classifyRevert('0x7a5ed734' + '00'.repeat(32)).kind, 'no-liquidity'));
test('unknown selector → revert', () => assert.deepEqual(classifyRevert('0xdeadbeef'), { kind: 'revert', selector: '0xdeadbeef' }));
test('no data → revert', () => assert.equal(classifyRevert(null).kind, 'revert'));
