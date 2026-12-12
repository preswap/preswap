import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeFunctionData, parseAbi } from 'viem';
import { executeGuarded } from '../../server/lib/exec.js';

const UR = parseAbi(['function execute(bytes commands, bytes[] inputs, uint256 deadline) payable']);
const owner = '0x047f3e21cD39e0FB21FC087BBbA821A73d136e59';
const token = '0x18E674231A58c239Dc7DaeDcffE15Ec3A24cff5c';

test('a guarded swap sweeps leftover ETH and checks the real balance after tax', () => {
  const data = executeGuarded('0x1234', 99n, { sweepEth: true, balanceCheck: { owner, token, min: 5n } });
  const { args } = decodeFunctionData({ abi: UR, data });
  assert.equal(args[0], '0x10040e');
  assert.equal(args[1].length, 3);
  assert.ok(args[1][2].toLowerCase().includes(owner.slice(2).toLowerCase()));
  assert.equal(args[2], 99n);
});

test('without guards it is a plain V4 swap', () => {
  const { args } = decodeFunctionData({ abi: UR, data: executeGuarded('0x1234', 1n) });
  assert.equal(args[0], '0x10');
});
