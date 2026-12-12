// A real swap, simulated: buy then sell through the Universal Router with eth_simulateV1, compared with the quoter.
// Catches hooks (and tokens) that quote well and execute badly. Nothing is signed or sent.
import { encodeFunctionData, encodeAbiParameters, parseAbi, getAddress, toHex, decodeAbiParameters } from 'viem';
import { V4 } from '../config.js';
import { client, randomEoa, gasPrice } from './chain.js';
import { ZERO } from './hooks.js';

export const UNIVERSAL_ROUTER = '0x8876789976decbfcbbbe364623c63652db8c0904';
export const PERMIT2 = '0x000000000022D473030F116dDEE9F6B43aC78BA3';
export const NATIVE_LOG = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

const UR = parseAbi(['function execute(bytes commands, bytes[] inputs, uint256 deadline) payable']);
const ERC20 = parseAbi(['function approve(address,uint256) returns (bool)', 'function balanceOf(address) view returns (uint256)', 'function transfer(address,uint256) returns (bool)']);
const P2 = parseAbi(['function approve(address token, address spender, uint160 amount, uint48 expiration)']);
const POOL_KEY = { type: 'tuple', components: [
  { name: 'currency0', type: 'address' }, { name: 'currency1', type: 'address' }, { name: 'fee', type: 'uint24' },
  { name: 'tickSpacing', type: 'int24' }, { name: 'hooks', type: 'address' }] };

/** Universal Router V4_SWAP input: SWAP_EXACT_IN_SINGLE → SETTLE_ALL → TAKE_ALL. */
export function v4SwapInput(key, zeroForOne, amountIn, minOut = 0n) {
  const [cin, cout] = zeroForOne ? [key.currency0, key.currency1] : [key.currency1, key.currency0];
  const swap = encodeAbiParameters([{ type: 'tuple', components: [
    { name: 'poolKey', ...POOL_KEY }, { name: 'zeroForOne', type: 'bool' }, { name: 'amountIn', type: 'uint128' },
    // the router deployed on Robinhood Chain uses the newer struct with minHopPriceX36 (checked against real swaps)
    { name: 'amountOutMinimum', type: 'uint128' }, { name: 'minHopPriceX36', type: 'uint256' }, { name: 'hookData', type: 'bytes' }] }],
  [{ poolKey: key, zeroForOne, amountIn: BigInt(amountIn), amountOutMinimum: BigInt(minOut), minHopPriceX36: 0n, hookData: '0x' }]);
  const settle = encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [cin, BigInt(amountIn)]);
  const take = encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [cout, BigInt(minOut)]);
  return encodeAbiParameters([{ type: 'bytes' }, { type: 'bytes[]' }], ['0x060c0f', [swap, settle, take]]);
}
export const execute = (input, deadline) => encodeFunctionData({ abi: UR, functionName: 'execute', args: ['0x10', [input], deadline] });
const ADDR3 = [{ type: 'address' }, { type: 'address' }, { type: 'uint256' }];
/**
 * V4_SWAP plus guards, for a transaction the visitor signs:
 * - SWEEP (0x04) any ETH left in the router back to the sender (a hook may need less than was sent);
 * - BALANCE_CHECK_ERC20 (0x0e, owner, token, minBalance) on what actually landed in the wallet, so a transfer tax raised
 *   after the review cannot pay out less than the minimum shown. Both checked against the router on Robinhood Chain.
 */
export function executeGuarded(input, deadline, { sweepEth = false, balanceCheck = null } = {}) {
  let commands = '0x10';
  const inputs = [input];
  if (sweepEth) { commands += '04'; inputs.push(encodeAbiParameters(ADDR3, [ZERO, '0x0000000000000000000000000000000000000001', 0n])); }
  if (balanceCheck) { commands += '0e'; inputs.push(encodeAbiParameters(ADDR3, [balanceCheck.owner, balanceCheck.token, BigInt(balanceCheck.min)])); }
  return encodeFunctionData({ abi: UR, functionName: 'execute', args: [commands, inputs, deadline] });
}

/** Sum of value moved to `to` by token logs (native ETH shows up as logs from 0xeee… with traceTransfers). */
export function received(logs, tokenAddr, to) {
  const t = tokenAddr.toLowerCase(), u = to.toLowerCase().slice(2);
  return (logs || []).filter((l) => l.address.toLowerCase() === t && l.topics?.[0] === TRANSFER_TOPIC && l.topics[2]?.toLowerCase().endsWith(u))
    .reduce((s, l) => s + BigInt(l.data), 0n);
}

/**
 * Buy `amountIn` of the quote currency worth of the token, then sell everything received, through the real router.
 * Returns what actually arrived at each step so it can be compared with the quoter.
 */
export async function realSwap(key, buyZeroForOne, amountIn) {
  const U = randomEoa();
  const quoteCur = buyZeroForOne ? key.currency0 : key.currency1;
  const tokenCur = buyZeroForOne ? key.currency1 : key.currency0;
  const native = quoteCur.toLowerCase() === ZERO;
  const gp = await gasPrice();
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);
  const tx = (to, data, value = 0n) => ({ from: U, to, data, gas: '0x1c9c380', ...(value ? { value: toHex(value) } : {}), ...(gp ? { gasPrice: toHex(gp) } : {}) });
  const MAX160 = (1n << 160n) - 1n, MAX256 = (1n << 256n) - 1n, EXP = Number(deadline);

  const overrides = { [U]: { balance: toHex(10n ** 21n) } };
  const pre = [];
  if (!native) {
    // fund the test wallet from the PoolManager, which holds every v4 pool's tokens (works for any ERC-20, no storage tricks)
    overrides[getAddress(V4.poolManager)] = { balance: toHex(10n ** 21n) };
    pre.push({ from: getAddress(V4.poolManager), to: quoteCur, data: encodeFunctionData({ abi: ERC20, functionName: 'transfer', args: [U, BigInt(amountIn)] }), gas: '0x7a120', ...(gp ? { gasPrice: toHex(gp) } : {}) },
      tx(quoteCur, encodeFunctionData({ abi: ERC20, functionName: 'approve', args: [PERMIT2, MAX256] })),
      tx(PERMIT2, encodeFunctionData({ abi: P2, functionName: 'approve', args: [quoteCur, UNIVERSAL_ROUTER, MAX160, EXP] })));
  }
  // block 1: buy. Block 2 (needs the bought amount): approve + sell, built after we know it.
  const buyCall = tx(UNIVERSAL_ROUTER, execute(v4SwapInput(key, buyZeroForOne, amountIn), deadline), native ? BigInt(amountIn) : 0n);
  const one = await client.request({ method: 'eth_simulateV1', params: [{ blockStateCalls: [{ stateOverrides: overrides, calls: [...pre, buyCall] }],
    traceTransfers: true, validation: false }, 'latest'] }).catch((e) => ({ error: e }));
  if (one?.error || !one?.[0]) return { skipped: true, error: 'The node could not run the swap simulation.' };
  if (one[0].calls.slice(0, -1).some((c) => c.status !== '0x1')) return { skipped: true, error: 'Could not fund a test wallet with the quote token.' };
  const buyRes = one[0].calls.at(-1);
  if (buyRes.status !== '0x1') return { ok: true, buy: { ok: false, error: revertText(buyRes) }, sell: null };
  const got = received(buyRes.logs, tokenCur, U);
  if (got === 0n) return { ok: true, buy: { ok: false, error: 'The swap went through but no tokens arrived.' }, sell: null };

  // run buy again + sell in one simulation so the sell sees the bought balance
  const sellCalls = [
    tx(tokenCur, encodeFunctionData({ abi: ERC20, functionName: 'approve', args: [PERMIT2, MAX256] })),
    tx(PERMIT2, encodeFunctionData({ abi: P2, functionName: 'approve', args: [tokenCur, UNIVERSAL_ROUTER, MAX160, EXP] })),
    tx(UNIVERSAL_ROUTER, execute(v4SwapInput(key, !buyZeroForOne, got), deadline)),
  ];
  const two = await client.request({ method: 'eth_simulateV1', params: [{ blockStateCalls: [{ stateOverrides: overrides, calls: [...pre, buyCall, ...sellCalls] }],
    traceTransfers: true, validation: false }, 'latest'] }).catch(() => null);
  const sellRes = two?.[0]?.calls?.at(-1);
  if (!sellRes) return { ok: true, buy: { ok: true, amountOut: got.toString() }, sell: { ok: false, skipped: true, error: 'The node could not run the sell.' } };
  if (sellRes.status !== '0x1') return { ok: true, buy: { ok: true, amountOut: got.toString() }, sell: { ok: false, error: revertText(sellRes), amountIn: got.toString() } };
  const back = received(sellRes.logs, native ? NATIVE_LOG : quoteCur, U);
  return { ok: true, buy: { ok: true, amountOut: got.toString() }, sell: { ok: true, amountIn: got.toString(), amountOut: back.toString() } };
}

// revert strings are written by the contract being checked: keep them short, printable and clearly quoted
const clip = (t) => `"${String(t).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, 100)}"`;
export function revertText(r) {
  const d = r?.returnData;
  if (d && d.startsWith('0x08c379a0')) { try { return 'revert reason ' + clip(decodeAbiParameters([{ type: 'string' }], '0x' + d.slice(10))[0]); } catch { /* fall through */ } }
  return r?.error?.message || (d && d !== '0x' ? `reverted (${d.slice(0, 10)})` : 'reverted');
}

/** Pure: compare executed amounts with quoted amounts. Positive gap = got less than quoted. */
export function execGap(quoteBuyOut, execBuyOut, quoteSellOut, execSellOut) {
  const gap = (q, e) => (q && e !== null && e !== undefined && BigInt(q) > 0n ? Number(((BigInt(q) - BigInt(e)) * 100_000n) / BigInt(q)) / 1000 : null);
  return { buyGapPct: gap(quoteBuyOut, execBuyOut), sellGapPct: gap(quoteSellOut, execSellOut) };
}
