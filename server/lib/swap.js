// Safe Swap: build a Uniswap v4 swap for the visitor's own wallet, after checking it.
// The server never holds keys or signs anything: it returns unsigned transactions the visitor signs in their wallet.
//  1. simulate the exact swap FROM the visitor's address on the current chain state (eth_simulateV1)
//  2. set the minimum output from that simulation minus the visitor's slippage, not from the quote alone
//  3. refuse to route a BUY into a pool whose sell test failed; selling out is always allowed
// Routing: only the official Universal Router, exact-input single-pool swap, approvals through Permit2 for this amount only.
import { encodeFunctionData, parseAbi, getAddress, toHex, parseUnits, formatUnits } from 'viem';
import { client, findPoolInit, tokenInfo, quoteSingle, gasPrice } from './chain.js';
import { isPoolId, isAddress, ZERO } from './hooks.js';
import { poolById } from './gecko.js';
import { scanPool } from './scan.js';
import { UNIVERSAL_ROUTER, PERMIT2, NATIVE_LOG, v4SwapInput, execute, received, revertText, executeGuarded } from './exec.js';

const ERC20 = parseAbi(['function approve(address,uint256) returns (bool)', 'function allowance(address,address) view returns (uint256)', 'function balanceOf(address) view returns (uint256)']);
const P2 = parseAbi(['function approve(address token, address spender, uint160 amount, uint48 expiration)',
  'function allowance(address user, address token, address spender) view returns (uint160 amount, uint48 expiration, uint48 nonce)']);

// a buy is refused when the checks found that selling does not work
export const SELL_BROKEN = /^(sell-(hook-revert|revert|unfillable-hook|fails-larger)|exec-sell-fails|token-sell-(blocked|later))$/;

/** Pure: should a buy be refused / need explicit consent? */
export function gate(scanResult, side) {
  if (side === 'sell') return { refuse: false, confirm: false, reasons: [] }; // never trap someone who wants out
  const f = scanResult?.findings ?? [];
  const broken = f.filter((x) => SELL_BROKEN.test(x.code));
  if (broken.length) return { refuse: true, confirm: false, reasons: broken.map((x) => x.title) };
  const letter = scanResult?.grade?.letter;
  // fail closed: no scan, or no grade, is treated as unknown and needs an explicit confirmation
  if (!scanResult || !letter) return { refuse: false, confirm: true, reasons: ['The safety check could not run for this pool.'] };
  const untested = f.filter((x) => x.code === 'token-test-skip' || x.code === 'exec-skipped');
  if (untested.length && letter !== 'D' && letter !== 'F') return { refuse: false, confirm: true, reasons: untested.map((x) => x.title) };
  if (letter === '?' ) return { refuse: false, confirm: true, reasons: ['The safety check could not finish for this pool.'] };
  if (letter === 'D' || letter === 'F') {
    // always say why: the worst findings first, never an empty list behind a confirmation box
    const worst = ['high', 'medium'].map((lv) => f.filter((x) => x.level === lv)).find((l) => l.length) ?? [];
    const reasons = worst.map((x) => x.title).slice(0, 4);
    return { refuse: false, confirm: true, reasons: reasons.length ? reasons : [`This pool is graded ${letter}.`] };
  }
  return { refuse: false, confirm: false, reasons: [] };
}

// quote assets everyone prices in (native ETH, WETH, USDG): the other side of the pool is the token you take a risk on
export const QUOTES = new Set(['0x0000000000000000000000000000000000000000', '0x0bd7d308f8e1639fab988df18a8011f41eacad73', '0x5fc5360d0400a0fd4f2af552add042d716f1d168']);
/** Pure: which pool currency is the token. Known quote assets decide first; GeckoTerminal's base label is only a tie-break. */
export function tokenSideOf(key, geckoBase) {
  const c0 = key.currency0.toLowerCase(), c1 = key.currency1.toLowerCase();
  const q0 = QUOTES.has(c0), q1 = QUOTES.has(c1);
  if (q0 !== q1) return q0 ? c1 : c0;
  const b = geckoBase?.toLowerCase();
  return b === c0 || b === c1 ? b : null;
}
/** Pure: does this direction hand the wallet something that is not a known quote asset? Then it gets the buy checks, whatever the button says. */
export const acquiresRisk = (tout) => !QUOTES.has(String(tout).toLowerCase());

/** Pure: minimum output after slippage (basis points). */
export const minOutOf = (expected, slippageBps) => (BigInt(expected) * BigInt(10_000 - slippageBps)) / 10_000n;

export async function prepareSwap({ poolId, side, amount, from, slippageBps = 100 }) {
  if (!isPoolId(poolId)) return { error: 'Swaps work on Uniswap v4 pools (66-char pool id).' };
  if (side !== 'buy' && side !== 'sell') return { error: 'Side must be buy or sell.' };
  if (!isAddress(from)) return { error: 'Connect a wallet first.' };
  if (!Number.isInteger(slippageBps) || slippageBps < 10 || slippageBps > 2000) return { error: 'Slippage must be between 0.1% and 20%.' };
  const user = getAddress(from);

  const [init, gt] = await Promise.all([findPoolInit(poolId), poolById(poolId)]);
  if (!init) return { error: 'Pool creation event not found.' };
  const key = init.key;
  // which side is the token: decided from the pool's own currencies (known quote assets), GeckoTerminal's label only breaks a tie
  const base = tokenSideOf(key, gt?.base?.address);
  if (!base) return { error: 'Could not tell which side of this pool is the token, so buy and sell cannot be told apart. Nothing was built.' };
  const tokenIs0 = base === key.currency0.toLowerCase();
  const token = tokenIs0 ? key.currency0 : key.currency1;
  const quote = tokenIs0 ? key.currency1 : key.currency0;
  const tin = side === 'buy' ? quote : token;
  const tout = side === 'buy' ? token : quote;
  const zeroForOne = tin.toLowerCase() === key.currency0.toLowerCase();
  const nativeIn = tin.toLowerCase() === ZERO;
  const nativeOut = tout.toLowerCase() === ZERO;
  const [iin, iout] = await Promise.all([tokenInfo(tin), tokenInfo(tout)]);
  const dIn = nativeIn ? 18 : iin.decimals, dOut = nativeOut ? 18 : iout.decimals;
  if (dIn === undefined || dOut === undefined || (!nativeIn && iin.decimalsRead === false) || (!nativeOut && iout.decimalsRead === false)) return { error: 'Could not read token decimals right now. Nothing was built; try again in a moment.' };
  let amountIn;
  try { amountIn = parseUnits(String(amount), dIn); } catch { return { error: 'Enter a valid amount.' }; }
  if (amountIn <= 0n) return { error: 'Enter an amount above zero.' };

  // balance first (cheap), then the safety gate from the same checks the page shows
  const bal = nativeIn ? await client.getBalance({ address: user }) : await client.readContract({ address: tin, abi: ERC20, functionName: 'balanceOf', args: [user] });
  if (bal < amountIn) return { error: `Not enough ${nativeIn ? 'ETH' : iin.symbol ?? 'balance'}: you have ${formatUnits(bal, dIn)}.` };
  const check = await scanPool(poolId, gt).catch(() => null);
  // the buy checks follow what the wallet receives, not the label on the button
  const risky = acquiresRisk(tout);
  const g = gate(check, risky ? 'buy' : 'sell');
  if (risky && check && check.token && check.token.toLowerCase() !== tout.toLowerCase() && !g.refuse) {
    g.confirm = true; g.reasons = [...g.reasons, 'The safety check tested the other token in this pool, not the one you would receive.'];
  }
  if (g.refuse) return { refused: true, error: 'Preswap will not route a buy into this pool: the checks found that selling does not work.', reasons: g.reasons, grade: check?.grade ?? null };
  const outBefore = nativeOut ? null : await client.readContract({ address: tout, abi: ERC20, functionName: 'balanceOf', args: [user] });
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
  const steps = [];
  if (!nativeIn) {
    const [erc, p2] = await Promise.all([
      client.readContract({ address: tin, abi: ERC20, functionName: 'allowance', args: [user, PERMIT2] }),
      client.readContract({ address: PERMIT2, abi: P2, functionName: 'allowance', args: [user, tin, UNIVERSAL_ROUTER] }),
    ]);
    // exact amounts and a 30-minute Permit2 window: nothing stays approved for more than this swap
    if (erc < amountIn) steps.push({ kind: 'approve', label: `Allow Permit2 to move ${formatUnits(amountIn, dIn)} ${iin.symbol ?? ''}`.trim(), to: tin, value: '0x0',
      data: encodeFunctionData({ abi: ERC20, functionName: 'approve', args: [PERMIT2, amountIn] }) });
    const now = Math.floor(Date.now() / 1000);
    if (p2[0] < amountIn || Number(p2[1]) < now + 120) steps.push({ kind: 'permit2', label: 'Let the Uniswap router use it for this swap (30 min)', to: PERMIT2, value: '0x0',
      data: encodeFunctionData({ abi: P2, functionName: 'approve', args: [tin, UNIVERSAL_ROUTER, amountIn, now + 1800] }) });
  }

  // quote, then the real swap simulated from the visitor's own address and state
  const gp = await gasPrice();
  const q = await quoteSingle(key, zeroForOne, amountIn, { account: user, gasPrice: gp });
  const probe = { kind: 'swap', to: UNIVERSAL_ROUTER, data: execute(v4SwapInput(key, zeroForOne, amountIn, 0n), deadline), value: toHex(nativeIn ? amountIn : 0n) };
  const calls = [...steps, probe].map((s) => ({ from: user, to: s.to, data: s.data, value: s.value, gas: '0x1c9c380', ...(gp ? { gasPrice: toHex(gp) } : {}) }));
  const sim = await client.request({ method: 'eth_simulateV1', params: [{ blockStateCalls: [{ calls }], traceTransfers: true, validation: false }, 'latest'] }).catch(() => null);
  const last = sim?.[0]?.calls?.at(-1);
  if (!last) return { error: 'The chain node could not simulate this swap. Nothing was sent; try again in a moment.' };
  if (sim[0].calls.slice(0, -1).some((c) => c.status !== '0x1')) return { error: 'The approval step failed in simulation. Nothing was sent.' };
  if (last.status !== '0x1') return { error: `This swap fails in simulation from your wallet (${revertText(last)}). Nothing was sent.` };
  const out = received(last.logs, nativeOut ? NATIVE_LOG : tout, user);
  if (out === 0n) return { error: 'In simulation the swap went through but nothing arrived in your wallet. Do not trade this pool.' };

  // a buy must be sellable from this wallet too: sell what arrived back through the same pool, in the same simulated state
  if (risky && !nativeOut) {
    const MAX160 = (1n << 160n) - 1n, MAXU = (1n << 256n) - 1n;
    const back = [
      { to: tout, data: encodeFunctionData({ abi: ERC20, functionName: 'approve', args: [PERMIT2, MAXU] }), value: '0x0' },
      { to: PERMIT2, data: encodeFunctionData({ abi: P2, functionName: 'approve', args: [tout, UNIVERSAL_ROUTER, MAX160, Math.floor(Date.now() / 1000) + 3600] }), value: '0x0' },
      { to: UNIVERSAL_ROUTER, data: execute(v4SwapInput(key, !zeroForOne, out, 0n), deadline), value: '0x0' },
    ].map((c) => ({ from: user, ...c, gas: '0x1c9c380', ...(gp ? { gasPrice: toHex(gp) } : {}) }));
    const sim2 = await client.request({ method: 'eth_simulateV1', params: [{ blockStateCalls: [{ calls: [...calls, ...back] }], traceTransfers: true, validation: false }, 'latest'] }).catch(() => null);
    const sell = sim2?.[0]?.calls?.at(-1);
    if (!sell) return { error: 'The chain node could not simulate selling it back. Nothing was sent; try again in a moment.' };
    const backOut = sell.status === '0x1' ? received(sell.logs, nativeIn ? NATIVE_LOG : tin, user) : 0n;
    if (sell.status !== '0x1' || backOut === 0n) return { refused: true, error: 'Preswap will not route this buy: selling it back failed in a simulation from your wallet.', reasons: [sell.status !== '0x1' ? `Sell-back reverted (${revertText(sell)}).` : 'Sell-back returned nothing.'], grade: check?.grade ?? null };
  }

  const minOut = minOutOf(out, slippageBps);
  const gapPct = q.ok && q.amountOut > 0n ? Number(((q.amountOut - out) * 100_000n) / q.amountOut) / 1000 : null;
  const warnings = [];
  if (gapPct !== null && gapPct > 2) warnings.push(`You would receive ${gapPct.toFixed(2)}% less than the quote. This hook takes a cut the quote does not show.`);
  if (g.confirm) warnings.push(...g.reasons);
  steps.push({ kind: 'swap', label: `${side === 'buy' ? 'Buy' : 'Sell'} through the Uniswap Universal Router`, to: UNIVERSAL_ROUTER,
    value: toHex(nativeIn ? amountIn : 0n), data: executeGuarded(v4SwapInput(key, zeroForOne, amountIn, minOut), deadline, {
      sweepEth: nativeIn, balanceCheck: nativeOut ? null : { owner: user, token: tout, min: outBefore + minOut } }) });

  // the exact transactions the wallet will sign, simulated once more with their guards
  const fin = await client.request({ method: 'eth_simulateV1', params: [{ blockStateCalls: [{ calls: steps.map((x) => ({ from: user, to: x.to, data: x.data, value: x.value, gas: '0x1c9c380', ...(gp ? { gasPrice: toHex(gp) } : {}) })) }], validation: false }, 'latest'] }).catch(() => null);
  if (!fin?.[0]?.calls || fin[0].calls.some((c) => c.status !== '0x1')) return { error: 'The final transaction did not pass its own simulation. Nothing was sent; try again in a moment.' };
  return {
    ok: true, chainId: 4663, from: user, side, poolId, router: UNIVERSAL_ROUTER,
    tokenIn: { address: nativeIn ? ZERO : getAddress(tin), symbol: nativeIn ? 'ETH' : iin.symbol, decimals: dIn, amount: formatUnits(amountIn, dIn) },
    tokenOut: { address: nativeOut ? ZERO : getAddress(tout), symbol: nativeOut ? 'ETH' : iout.symbol, decimals: dOut },
    expectedOut: formatUnits(out, dOut), minOut: formatUnits(minOut, dOut), quoteOut: q.ok ? formatUnits(q.amountOut, dOut) : null,
    gapPct, slippageBps, deadline: Number(deadline), needsConfirm: g.confirm, warnings, grade: check?.grade ?? null,
    steps: steps.map((s) => ({ kind: s.kind, label: s.label, to: s.to, data: s.data, value: s.value })),
  };
}

/** One entry point: Hookr pools swap through HookrRouter, every other v4 pool through the Universal Router. Same safety gate. */
export async function prepareAnySwap(p) {
  if (!isPoolId(p?.poolId)) return { error: 'Swaps work on Uniswap v4 pools (66-char pool id).' };
  const init = await findPoolInit(p.poolId);
  if (!init) return { error: 'Pool creation event not found.' };
  const { isHookrRoot, prepareHookrSwap } = await import('./hookr.js');
  if (!isHookrRoot(init.key.hooks)) return prepareSwap(p);
  if (p.side !== 'buy' && p.side !== 'sell') return { error: 'Side must be buy or sell.' };
  if (!Number.isInteger(p.slippageBps) || p.slippageBps < 10 || p.slippageBps > 2000) return { error: 'Slippage must be between 0.1% and 20%.' };
  const check = await scanPool(p.poolId).catch(() => null);
  // neither side is ETH or a stablecoin: selling here hands the wallet another token, so it gets the buy checks too
  const noQuote = !QUOTES.has(init.key.currency0.toLowerCase()) && !QUOTES.has(init.key.currency1.toLowerCase());
  const g = gate(check, p.side === 'buy' || noQuote ? 'buy' : 'sell');
  if (p.side === 'sell' && noQuote && !g.refuse) { g.confirm = true; g.reasons = [...g.reasons, 'Selling here pays you in another token, not ETH or a stablecoin.']; }
  if (g.refuse) return { refused: true, error: 'Preswap will not route a buy into this pool: the checks found that selling does not work.', reasons: g.reasons, grade: check?.grade ?? null };
  const r = await prepareHookrSwap(p);
  if (r.ok) {
    const warnings = [...(g.confirm ? g.reasons : []), ...(r.sellBack ? [r.sellBack] : [])];
    Object.assign(r, { needsConfirm: g.confirm || Boolean(r.sellBack), warnings, grade: check?.grade ?? null });
  }
  return r;
}
