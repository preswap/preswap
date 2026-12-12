// Turns raw chain + market data into findings a trader can read, and a grade.
import { getAddress } from 'viem';
import { isAddress, isPoolId, feePct, DYNAMIC_FEE, ZERO } from './hooks.js';
import { findPoolInit, poolState, inspectHook, inspectContract, tokenInfo, quoteSingle, earlySwaps, tokenTransferTest, gasPrice, randomEoa } from './chain.js';
import { V4 } from '../config.js';
import { lpOwnership, lpFindings } from './lp.js';
import { holders, holderFindings } from './holders.js';
import { ponsIntel } from './pons.js';
import { isHookrRoot, hookrPool, hookrFindings } from './hookr.js';
import { findSwitches, switchFindings } from './switches.js';
import { realSwap, execGap } from './exec.js';
import { client } from './chain.js';
import { tokenPools, poolById } from './gecko.js';
import { cached } from './db.js';

const W = { high: 35, medium: 15, low: 5, info: 0 };
const log = (e) => console.error('[scan]', e?.shortMessage || e?.message || e);
export function gradeOf(findings) {
  // fail closed: if any part of the analysis could not run, there is no grade
  if (findings.some((f) => f.code === 'analysis-failed')) return { score: null, letter: '?' };
  const score = Math.max(0, 100 - findings.reduce((s, f) => s + (W[f.level] ?? 0), 0));
  const letter = score >= 90 ? 'A' : score >= 75 ? 'B' : score >= 60 ? 'C' : score >= 40 ? 'D' : 'F';
  return { score, letter };
}
const F = (level, code, title, detail, evidence) => ({ level, code, title, detail, ...(evidence ? { evidence } : {}) });
const SWITCHES_UNREAD = { level: 'medium', code: 'switches-unread', title: 'Admin switches not checked', detail: 'Reading the token code failed, so tax, blacklist, pause and mint controls were not checked. Try again shortly.' };
export const failed = (why) => F('high', 'analysis-failed', 'Could not finish the check', `${why} No grade is given — treat this pool as unknown.`);

/** Findings for a v4 hook (pure: takes inspectHook output + pool key fee). */
export function hookFindings(hook, keyFee) {
  const out = [];
  if (keyFee === DYNAMIC_FEE) out.push(F('medium', 'dynamic-fee', 'Fee can change at any time',
    'This pool uses a dynamic fee: the hook decides the fee on every swap, so today\'s fee is not a promise.'));
  if (hook.none) {
    out.push(F('info', 'no-hook', 'No hook', 'A plain Uniswap v4 pool. No extra code runs on your swap.'));
    return out;
  }
  const known = Boolean(hook.label);
  const takes = hook.flags.filter((f) => f.key === 'beforeSwapReturnsDelta' || f.key === 'afterSwapReturnsDelta');
  if (takes.length) out.push(F(hook.sourcify?.verified && known ? 'medium' : 'high', 'swap-delta', 'Hook can change your swap amounts',
    `Flags ${takes.map((t) => t.label).join(' + ')} let the hook take or add tokens around your swap. That is how hook fees work — and how hidden cuts work. Check the measured cost below.`));
  if (hook.flags.some((f) => f.key === 'beforeSwap')) out.push(F(takes.length ? 'low' : known ? 'low' : 'medium', 'before-swap', 'Hook runs before every swap',
    'It can refuse a swap (for example only sells, or only some wallets) or set the fee first.'));
  if (hook.flags.some((f) => f.key === 'afterSwap')) out.push(F(takes.length || known ? 'low' : 'medium', 'after-swap', 'Hook runs after every swap',
    'It can still cancel a swap after seeing the result, for example a sell above some size or from some wallets.'));
  if (hook.flags.some((f) => f.key === 'beforeRemoveLiquidity')) out.push(F('info', 'lp-lock', 'Hook can hold back LP withdrawals',
    'Liquidity providers may not be able to pull liquidity freely. Fine for a lock, risky if it is not disclosed.'));
  if (hook.proxy) out.push(F('high', 'upgradeable', 'Hook code can be replaced',
    `The hook is a proxy (${hook.proxy.type}). Whoever controls it can change what it does after you buy.`, hook.proxy.implementation || hook.proxy.beacon));
  if (hook.sourcify?.verified === false) out.push(F(takes.length ? 'high' : 'medium', 'unverified', 'Hook source is not verified',
    'Nobody can read what this hook does. Its permission flags are all we know.'));
  if (hook.bytecode?.delegatecall && !hook.proxy) out.push(F(hook.sourcify?.verified ? 'low' : 'medium', 'delegatecall', 'Hook can run outside code',
    'The bytecode contains DELEGATECALL: it can execute logic from another contract.'));
  if (hook.bytecode?.selfdestruct) out.push(F('low', 'selfdestruct', 'Hook contains SELFDESTRUCT', 'Legacy opcode; rarely needed in a hook.'));
  if (known) out.push(F('info', 'known', `Known hook: ${hook.label}`, 'A name helps you look it up. It is not a safety verdict.'));
  return out;
}

const SWAP_KEYS = new Set(['beforeSwap', 'afterSwap', 'beforeSwapReturnsDelta', 'afterSwapReturnsDelta']);
export const swapPath = (hook) => Boolean(hook && !hook.none && hook.flags?.some((f) => SWAP_KEYS.has(f.key)));

/** The fee a trader pays per swap, for every pool (a static fee can be set up to 100%). */
export function lpFeeFindings(lpFeePips, dynamic) {
  const pct = feePct(lpFeePips);
  // an open fee is a cost you can see before you trade; only a fee near a tax (10%+) is a red flag
  if (pct >= 10) return [F('high', dynamic ? 'high-dynamic-fee' : 'high-fee', `Swap fee is ${pct}%`, dynamic ? 'The dynamic fee is set very high right now.' : 'The pool itself charges this on every buy and sell.')];
  if (pct > 1) return [F('medium', 'high-fee', `Swap fee is ${pct}%`, 'Higher than the usual 0.05–1% tiers. You pay it on the buy and again on the sell, so check for a cheaper pool.')];
  return [];
}

/** Findings from the token-level transfer test (pure). */
export function transferFindings(t) {
  if (!t) return [];
  if (t.skipped) return [F('medium', 'token-test-skip', 'Token transfer not tested', `${t.error} A token can block or tax sells inside its own code, so this part is unknown.`)];
  const out = [];
  if (!t.buy.ok) return [F('high', 'token-buy-blocked', 'The token refused a buy-style transfer', 'Sending tokens from the pool to a fresh wallet failed in simulation.')];
  if (!t.sell.ok) out.push(F('high', 'token-sell-blocked', 'The token refused a sell-style transfer',
    'A fresh wallet could not send the token back to the pool in simulation. This is how honeypots block selling.'));
  const tax = (p, side) => {
    if (p === null || p < 0.1) return;
    out.push(F(p > 10 ? 'high' : p > 2 ? 'medium' : 'low', `token-${side}-tax`, `Token takes ${p}% on every ${side}`,
      `Measured by the balance change of a ${side === 'buy' ? 'transfer out of' : 'transfer into'} the pool. This is on top of the pool fee.`));
  };
  tax(t.buy.taxPct, 'buy');
  if (t.sell.ok) tax(t.sell.taxPct, 'sell');
  if (t.later && t.sell.ok) {
    const when = [['1 hour', t.later.h1], ['1 day', t.later.d1], ['7 days', t.later.d7]].find(([, ok]) => ok === false);
    if (when) out.push(F('high', 'token-sell-later', `Selling stops working after ${when[0]}`,
      'A sell went through now but failed when the clock was moved forward in the simulation. This is a delayed honeypot pattern.'));
  }
  return out;
}

/** Findings from a buy→sell round trip (pure). */
/** Pure: real execution vs quote. */
export function execFindings(exec, swapHook = false) {
  if (!exec) return [];
  // for a hook on the swap path the real-swap run is the only check of "quote fine, transaction worse": not running it is not a pass
  if (exec.skipped) return [swapHook ? failed(`The real-swap check could not run (${exec.error || 'router simulation failed'}).`)
    : F('low', 'exec-skipped', 'Real-swap check not run', exec.error || 'The router simulation could not run.')];
  const out = [];
  if (!exec.buyOk) out.push(F('high', 'exec-buy-fails', 'A real buy fails even though the quote works', `Sent through the Universal Router the buy reverted: ${exec.error || 'no reason given'}. The quote you see in a wallet would not be what happens.`));
  else if (exec.sellOk === false && exec.quoteSellOk) out.push(F('high', 'exec-sell-fails', 'A real sell fails even though the quote works', `The quoter said the sell is fine; the actual router transaction reverted (${exec.error || 'no reason'}). Classic quote-vs-execution trap.`));
  for (const [side, gap] of [['buy', exec.buyGapPct], ['sell', exec.sellGapPct]]) {
    if (gap === null || gap === undefined) continue;
    if (gap >= 2) out.push({ ...F('high', `exec-gap-${side}`, `A real ${side} returns ${gap}% less than quoted`, 'The hook or token takes more in an actual transaction than the quote shows.'), gapPct: gap });
    else if (gap >= 0.5) out.push({ ...F('medium', `exec-gap-${side}`, `A real ${side} returns ${gap}% less than quoted`, 'Small, but execution is worse than the quote.'), gapPct: gap });
  }
  return out;
}

/**
 * Pure: a token transfer tax shows up twice, once in the transfer test and again as a real-swap gap.
 * Drop the gap when the measured tax already explains it (within half a percent), so one tax is not graded twice.
 */
export function dedupeTax(findings, transfer) {
  const tax = { buy: transfer?.buy?.taxPct ?? null, sell: transfer?.sell?.taxPct ?? null };
  return findings.filter((f) => {
    const m = /^exec-gap-(buy|sell)$/.exec(f.code || '');
    if (!m || f.gapPct == null) return true;
    const t = tax[m[1]];
    return !(t !== null && t > 0 && f.gapPct <= t + 0.5);
  });
}

export function feeFindings(test, hookless = false, hook = null) {
  // a hook with swap returns-delta can trip the quoter's NotEnoughLiquidity check itself, so the label is only trusted without it
  const canAlter = Boolean(hook && !hook.none && hook.flags?.some((f) => f.key === 'beforeSwapReturnsDelta' || f.key === 'afterSwapReturnsDelta'));
  if (!test) return [];
  if (test.error) {
    // without the test there is no evidence that selling works: hooks that touch swaps get no grade, plain pools a soft flag
    if (swapPath(hook)) return [failed(`The buy-and-sell test could not run (${test.error}) and this hook can act on swaps.`)];
    return [F('low', 'fee-test-skip', 'Buy-and-sell test not run', test.error)];
  }
  const out = [];
  const leg = (q, side) => {
    if (q.reason === 'rpc') return failed(`The chain node did not answer the ${side} quote.`);
    if (q.reason === 'no-liquidity' && canAlter) return F('high', `${side}-unfillable-hook`, `${side === 'sell' ? 'Selling' : 'Buying'} could not be filled`,
      `The quoter reported not enough liquidity, but this hook can change swap amounts, so it may be the hook stopping the ${side}. Treat it as blocked until proven otherwise.`);
    if (q.reason === 'no-liquidity') return F('medium', `${side}-no-liquidity`, `Not enough liquidity to ${side} right now`,
      `The official quoter could not fill even a tiny ${side} in this pool. This is not a block by the hook: the pool has no liquidity on that side of the current price, so you could not ${side === 'sell' ? 'exit' : 'enter'} through this pool at the moment.`);
    if (q.reason === 'hook') return F('high', `${side}-hook-revert`, `The hook refused a ${side} in simulation`,
      `${q.error} This is what a ${side}-blocking pool looks like. Simulation can differ from a real transaction.`);
    return F(side === 'sell' ? 'high' : 'medium', `${side}-revert`, `${side === 'sell' ? 'Selling' : 'Buying'} failed in simulation`, `${q.error} The reason could not be decoded.`);
  };
  if (test.stress && test.stress.sellOk === false && test.sell.ok) out.push(F('high', 'sell-fails-larger',
    `A $${test.stress.usd} sell failed while a tiny one worked`,
    'The hook let a small test sell through but not a bigger one. Some traps only block sells above a size.'));
  if (!test.buy.ok) out.push(leg(test.buy, 'buy'));
  if (test.buy.ok && !test.sell.ok) out.push(leg(test.sell, 'sell'));
  if (test.extraPct !== null && hookless && test.extraPct > 0.6) {
    out.push(F('low', 'thin-at-price', `Round trip costs ${test.extraPct.toFixed(2)}% more than the listed fee`,
      'This pool has no hook, so the gap is price impact: little liquidity sits near the current price.'));
  } else if (test.extraPct !== null) {
    if (test.extraPct > 3) out.push(F('high', 'hidden-cost', `Round trip costs ${test.extraPct.toFixed(2)}% more than the listed fee`,
      'Measured with a small buy then sell in the official quoter.'));
    else if (test.extraPct > 0.6) out.push(F('medium', 'hidden-cost', `Round trip costs ${test.extraPct.toFixed(2)}% more than the listed fee`,
      'Measured with a small buy then sell in the official quoter.'));
  }
  return out;
}

/** Simulate a tiny buy then sell of the base token via V4Quoter. */
export async function feeTest(init, state, pool, opts = {}) {
  const q = { account: randomEoa(), gasPrice: await gasPrice() };
  const key = init.key;
  const base = pool?.base?.address?.toLowerCase();
  const c0 = key.currency0.toLowerCase();
  const c1 = key.currency1.toLowerCase();
  const tokenIs0 = base ? base === c0 : c1 === ZERO ? true : false;
  const quoteAddr = tokenIs0 ? key.currency1 : key.currency0;
  const [t0, t1] = await Promise.all([tokenInfo(key.currency0), tokenInfo(key.currency1)]);
  const dq = tokenIs0 ? t1.decimals : t0.decimals;
  if ((tokenIs0 ? t1 : t0).decimalsRead === false) return { error: 'Could not read the quote token decimals right now.' };
  if (!state || BigInt(state.liquidity) === 0n) return { error: 'Pool has no active liquidity right now.' };
  // notional: $0.50, or 0.02% of liquidity if smaller (keeps price impact negligible)
  const liq = pool?.liquidityUsd ?? null;
  const usd = Math.max(0.05, Math.min(0.5, liq ? liq * 0.0002 : 0.5));
  const qPrice = pool?.quotePriceUsd; // GT quote token price
  const units = qPrice ? usd / qPrice : quoteAddr.toLowerCase() === ZERO ? 0.0002 : null;
  if (!units) return { error: 'No USD price for the quote token, so no safe test size.' };
  const amountIn = BigInt(Math.max(1, Math.round(units * 10 ** dq)));
  const buyZeroForOne = !tokenIs0; // pay currency0 to get currency1 when token is currency1
  const s = Number(BigInt(state.sqrtPriceX96)) / 2 ** 96;
  const P = s * s; // raw currency1 per raw currency0
  const ideal = (amt, zeroForOne) => (zeroForOne ? Number(amt) * P : Number(amt) / P);

  // protocolFee packs two 12-bit values (0→1 in the low bits, 1→0 in the high bits), in pips
  const pf = Number(state.protocolFee);
  const pfBuy = buyZeroForOne ? pf & 0xfff : pf >> 12;
  const pfSell = buyZeroForOne ? pf >> 12 : pf & 0xfff;
  const listed = feePct(state.lpFee) + feePct(Math.max(pfBuy, pfSell));
  const listedRound = feePct(state.lpFee) * 2 + feePct(pfBuy) + feePct(pfSell);
  const pct = (x) => (x === null ? null : Math.round(x * 1e6) / 1e4);
  const cost = (q, amt, z) => (q.ok ? 1 - Number(q.amountOut) / ideal(amt, z) : null);

  async function roundTrip(amt) {
    const buy = await quoteSingle(key, buyZeroForOne, amt, q);
    let sell = { ok: false, error: 'skipped: buy failed' };
    if (buy.ok && buy.amountOut > 0n) sell = await quoteSingle(key, !buyZeroForOne, buy.amountOut, q);
    const round = buy.ok && sell.ok ? 1 - Number(sell.amountOut) / Number(amt) : null;
    return { buy, sell, round };
  }
  // Two sizes: price impact grows with size, a fixed cut does not.
  const big = await roundTrip(amountIn);
  const smallIn = amountIn / 10n > 0n ? amountIn / 10n : amountIn;
  const small = big.buy.ok && big.sell.ok ? await roundTrip(smallIn) : null;
  const best = small && small.round !== null ? small : big;
  const bestIn = best === small ? smallIn : amountIn;
  const { buy, sell } = best;
  // stress: a larger sell (up to $25, at most 0.5% of liquidity) — some hooks only block sells above a size
  let stress = null;
  if (opts.stress && big.buy.ok && big.sell.ok && qPrice) {
    const sUsd = Math.min(25, liq ? liq * 0.005 : 25);
    if (sUsd > usd * 2) {
      const sIn = BigInt(Math.max(1, Math.round((sUsd / qPrice) * 10 ** dq)));
      const b = await quoteSingle(key, buyZeroForOne, sIn, q);
      const sl = b.ok ? await quoteSingle(key, !buyZeroForOne, b.amountOut, q) : null;
      // a node error says nothing; a hookless "no liquidity" at size is price impact, not a trap
      if (b.ok && sl && sl.reason !== 'rpc') stress = { usd: Math.round(sUsd * 100) / 100, sellOk: sl.ok || (sl.reason === 'no-liquidity' && !opts.canAlter), reason: sl.reason ?? null };
    }
  }
  const extra = best.round === null ? null : pct(best.round) - listedRound;
  // the same buy and sell as a real transaction through the Universal Router: does execution match the quote?
  let exec = null;
  if (buy.ok && buy.amountOut > 0n) {
    const r = await realSwap(key, buyZeroForOne, bestIn).catch(() => ({ skipped: true, error: 'The swap simulation failed to run.' }));
    if (r.skipped) exec = { skipped: true, error: r.error };
    else {
      let qSell = sell.ok ? sell.amountOut : null;
      if (r.buy.ok && BigInt(r.buy.amountOut) !== buy.amountOut) { const s2 = await quoteSingle(key, !buyZeroForOne, BigInt(r.buy.amountOut), q); qSell = s2.ok ? s2.amountOut : null; }
      const g = execGap(buy.amountOut, r.buy.ok ? r.buy.amountOut : null, qSell, r.sell?.ok ? r.sell.amountOut : null);
      // a node failure on the sell run says nothing about the pool: unknown, not "fails"
      const sellRan = r.sell && !r.sell.skipped;
      exec = { buyOk: r.buy.ok, sellOk: sellRan ? r.sell.ok : null, buyGapPct: g.buyGapPct, sellGapPct: g.sellGapPct,
        error: r.buy.ok ? (sellRan && !r.sell.ok ? r.sell.error : null) : r.buy.error, quoteSellOk: qSell !== null || sell.ok };
    }
  }
  return {
    exec,
    notionalUsd: Math.round((best === small ? usd / 10 : usd) * 1000) / 1000,
    amountIn: bestIn.toString(), quoteSymbol: tokenIs0 ? t1.symbol : t0.symbol,
    listedFeePct: Math.round(listed * 10000) / 10000,
    buy: { ok: buy.ok, costPct: pct(cost(buy, bestIn, buyZeroForOne)), error: buy.error ?? null, reason: buy.reason ?? null },
    sell: { ok: sell.ok, costPct: buy.ok ? pct(cost(sell, buy.amountOut, !buyZeroForOne)) : null, error: sell.error ?? null, reason: sell.reason ?? null },
    roundTripPct: pct(best.round),
    stress,
    impactPct: small && small.round !== null && big.round !== null ? Math.round(Math.max(0, pct(big.round) - pct(small.round)) * 100) / 100 : null,
    extraPct: extra === null ? null : Math.round(Math.max(0, extra) * 100) / 100,
    note: 'Simulation through the official Uniswap V4Quoter. A hook can behave differently in a real transaction.',
  };
}

/** Full analysis of one v4 pool. */
export async function analyzeV4(poolId, gtPool, { withFeeTest = true } = {}) {
  const init = await findPoolInit(poolId, gtPool?.createdAt);
  if (!init) return { error: 'Initialize event not found for this pool id.', findings: [failed('The pool creation event was not found on chain.')] };
  const [state, hook] = await Promise.all([poolState(poolId).catch(() => null), inspectHook(init.key.hooks)]);
  const canAlter = Boolean(!hook.none && hook.flags?.some((f) => f.key === 'beforeSwapReturnsDelta' || f.key === 'afterSwapReturnsDelta'));
  const test = withFeeTest ? await feeTest(init, state, gtPool, { stress: swapPath(hook), canAlter }).catch((e) => { log(e); return { error: 'A chain read failed during the test.' }; }) : null;
  const findings = [...hookFindings(hook, init.key.fee), ...feeFindings(test, Boolean(hook.none), hook), ...execFindings(test?.exec, swapPath(hook))];
  if (state) findings.push(...lpFeeFindings(state.lpFee, init.key.fee === DYNAMIC_FEE));
  else {
    if (init.key.fee !== DYNAMIC_FEE) findings.push(...lpFeeFindings(init.key.fee, false));
    findings.push(failed('The pool state (price, liquidity, live fee) could not be read.'));
  }
  if (hook.sourcify?.verified === null && !hook.none) findings.push(F('medium', 'verify-unknown', 'Could not confirm the hook source', 'Sourcify did not answer. Try again in a minute.'));
  if (!withFeeTest && swapPath(hook)) findings.push(F('info', 'flags-only', 'Flags only', 'The radar reads permissions only. Open the pool for the buy-and-sell test.'));
  // pools on Hookr's shared hook: read the frozen Hook Blocks and show them in Hookr's own words
  const hookr = isHookrRoot(init.key.hooks) ? await hookrPool(poolId, init.key).catch((e) => { log(e); return null; }) : null;
  if (hookr) findings.push(...hookrFindings(hookr));
  if (isHookrRoot(init.key.hooks) && (!hookr || hookr.chargesUnread)) findings.push(F('medium', 'hookr-unread', 'Launch Blocks not read', 'This pool runs on a shared launch hook, but its frozen charges could not be read just now, so the creator cut and sell rules were not checked. Try again shortly.'));
  return { init, state, hook, feeTest: test, findings, hookr };
}

function poolFindings(p) {
  const out = [];
  if (p.liquidityUsd !== null && p.liquidityUsd < 1000) out.push(F('low', 'thin', 'Thin liquidity',
    `Only about $${Math.round(p.liquidityUsd).toLocaleString('en-US')} in the pool — small trades move the price a lot.`));
  if (!p.isV4) out.push(F('info', 'classic', 'Classic pool (no hook layer)', `${p.dex ?? 'This DEX'} pools cannot run Uniswap v4 hooks.`));
  return out;
}

function tokenFindings(c) {
  const out = [];
  if (!c) return out;
  if (!c.hasCode) out.push(F('high', 'no-code', 'No contract at this address', 'This is not a token contract.'));
  if (c.sourcify?.verified === false) out.push(F('low', 'token-unverified', 'Token source is not verified', 'Its code cannot be read on Sourcify.'));
  if (c.proxy) out.push(F('medium', 'token-upgradeable', 'Token code can be replaced', `The token is a proxy (${c.proxy.type}).`));
  if (c.owner && c.owner !== ZERO) out.push(F('info', 'token-owner', 'Token has an owner', `owner() = ${c.owner}. What the owner can do depends on the code.`, c.owner));
  return out;
}

// cost findings say what a pool charges in the open: they grade that pool, never the token
const COST = new Set(['high-fee']);
const LETTERS = ['A', 'B', 'C', 'D', 'F'];
// headline = the deepest pool's grade (where most swaps go), pulled down by any other pool with real liquidity
// whose SAFETY grade is worse, so a clean main pool cannot hide a trap next to it; a side pool that could not be read makes it "?"
export function headlineOf(analyzed, tf) {
  const top = [...analyzed].sort((a, b) => (b.pool.liquidityUsd ?? 0) - (a.pool.liquidityUsd ?? 0));
  const floor = Math.max(1000, (top[0]?.pool.liquidityUsd ?? 0) * 0.05);
  const liquid = top.filter((a, i) => i === 0 || (a.pool.liquidityUsd ?? 0) >= floor);
  const main = liquid[0];
  if (!main) return { grade: gradeOf(tf), headlinePool: null, headlineMain: null, headlineFloorUsd: Math.round(floor) };
  let pick = main, grade = main.grade;
  for (const a of liquid.slice(1)) {
    if (grade.letter === '?') break;
    if (a.grade?.letter === '?') { pick = a; grade = a.grade; break; }
    // same basis as the pool grades: the pool's own findings plus the token's, fees left out
    const safety = gradeOf([...(a.findings ?? []).filter((f) => !COST.has(f.code)), ...(tf ?? [])]);
    // switch only when the letter is worse, so a minor note on a side pool does not take over the headline
    if (safety.letter === '?' || LETTERS.indexOf(safety.letter) > LETTERS.indexOf(grade.letter)) { pick = a; grade = safety; }
  }
  return { grade, headlinePool: pick.pool?.address ?? null, headlineMain: main.pool?.address ?? null, headlineFloorUsd: Math.round(floor) };
}

/** Admin switches in the token code (and its implementation, for proxies). */
export async function switchesOf(address, contract) {
  return cached(`switches:${address.toLowerCase()}`, 3600_000, async () => {
    // a failed read is not "no switches": return undefined so it is not cached, and the caller reports it
    const codes = [await client.getCode({ address }).catch(() => null)];
    const impl = contract?.proxy?.implementation;
    if (impl) codes.push(await client.getCode({ address: impl }).catch(() => null));
    if (codes.includes(null)) return undefined;
    return findSwitches(...codes);
  });
}

/** Scan entry point: token address, pool address, or v4 PoolId. */
export async function scan(q) {
  q = String(q || '').trim();
  if (isPoolId(q)) return scanPool(q);
  if (!isAddress(q)) return { error: 'Paste a token address (0x… 42 chars) or a v4 pool id (0x… 66 chars).' };
  const pools = await tokenPools(q);
  if (pools && pools.length) return scanToken(getAddress(q), pools);
  const pool = await poolById(q);
  if (pool) return scanPool(q, pool);
  return { kind: 'unknown', address: getAddress(q), error: 'No pools found for this address on GeckoTerminal. If it is a wallet, try the Wallet check.' };
}

export async function scanPool(id, pool) {
  return cached(`scan:pool:${id.toLowerCase()}`, 60_000, () => scanPoolRaw(id, pool));
}
async function scanPoolRaw(id, pool) {
  pool ??= await poolById(id).catch(() => null);
  const isV4 = isPoolId(id);
  const v4 = isV4 ? await analyzeV4(id, pool).catch((e) => { log(e); return { error: 'A chain read failed.', findings: [failed('A chain read failed.')] }; }) : null;
  // GeckoTerminal may not have indexed a brand-new pool: take the token from the pool key (the side that is not native ETH)
  let tokenAddr = v4?.hookr?.subject ?? pool?.base?.address ?? null;
  const notIndexed = [];
  if (!tokenAddr && v4?.init) {
    const k = v4.init.key;
    if (k.currency0.toLowerCase() === ZERO) tokenAddr = k.currency1;
    else notIndexed.push(failed('GeckoTerminal has not indexed this pool yet and neither side is native ETH, so the token could not be identified.'));
  }
  const holder = isV4 ? V4.poolManager : id;
  const transfer = tokenAddr ? await tokenTransferTest(tokenAddr, holder).catch((e) => { log(e); return { skipped: true, error: 'The transfer test failed to run.' }; }) : null;
  let tokenSide = [];
  if (tokenAddr) {
    const c = await inspectContract(tokenAddr).catch(() => null);
    if (c) { const sw = await switchesOf(tokenAddr, c); tokenSide = [...tokenFindings(c), ...switchFindings(sw, c.owner), ...(sw === undefined ? [SWITCHES_UNREAD] : [])]; }
    else tokenSide = [F('medium', 'token-unchecked', 'Token code not checked', 'Reading the token contract failed, so owner, proxy and admin switches were not checked. Try again shortly.')];
  }
  const findings = dedupeTax([...(pool ? poolFindings(pool) : []), ...(v4?.findings ?? []), ...transferFindings(transfer), ...tokenSide, ...notIndexed], transfer);
  const tokenMeta = tokenAddr ? await tokenInfo(tokenAddr).catch(() => null) : null;
  return { kind: 'pool', id, pool, v4, token: tokenAddr ? getAddress(tokenAddr) : null, tokenSymbol: tokenMeta?.symbol ?? null, transfer, findings, grade: gradeOf(findings), checkedAt: Date.now() };
}

export async function scanToken(address, pools) {
  return cached(`scan:token:${address}`, 60_000, async () => {
    const [token, contract] = await Promise.all([tokenInfo(address), inspectContract(address)]);
    contract.switches = await switchesOf(address, contract);
    const tf = [...tokenFindings(contract), ...switchFindings(contract.switches, contract.owner), ...(contract.switches === undefined ? [SWITCHES_UNREAD] : [])];
    const top = [...pools].sort((a, b) => (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0)).slice(0, 5);
    // the token's own transfer code: tested once, from the contract holding the most of it (PoolManager for v4, else the biggest pool)
    const holdersToTry = [...new Set([...(top.some((p) => p.isV4) ? [V4.poolManager] : []), ...top.filter((p) => !p.isV4).map((p) => p.address)])];
    let transfer = null;
    for (const h of holdersToTry) {
      transfer = await tokenTransferTest(address, h).catch((e) => { log(e); return { skipped: true, error: 'The transfer test failed to run.' }; });
      if (!transfer.skipped) break;
    }
    const analyzed = [];
    for (const p of top) {
      const v4 = p.isV4 ? await analyzeV4(p.address, p, { withFeeTest: true }).catch((e) => { log(e); return { error: 'A chain read failed.', findings: [failed('A chain read failed.')] }; }) : null;
      const findings = dedupeTax([...poolFindings(p), ...(v4?.findings ?? []), ...transferFindings(transfer)], transfer);
      analyzed.push({ pool: p, v4, transfer, findings, grade: gradeOf([...findings, ...tf]) });
    }
    const { grade, headlinePool, headlineMain, headlineFloorUsd } = headlineOf(analyzed, tf);
    return { kind: 'token', token, contract, tokenFindings: tf, poolCount: pools.length, pools: analyzed, grade, headlinePool, headlineMain, headlineFloorUsd, checkedAt: Date.now() };
  });
}

/** Launch-block buyers: who traded first, and how fast. */
export async function launchBuyers(poolId) {
  if (!isPoolId(poolId)) return { error: 'Launch buyers works on Uniswap v4 pools (66-char pool id).' };
  // launch history does not change: cache answers (including "not found") so repeats cost nothing
  return cached(`launch:${poolId.toLowerCase()}`, 5 * 60_000, () => launchBuyersRaw(poolId));
}
async function launchBuyersRaw(poolId) {
  const pool = await poolById(poolId);
  const init = await findPoolInit(poolId, pool?.createdAt);
  if (!init) return { error: 'Initialize event not found.' };
  const swaps = await earlySwaps(poolId, init, 40);
  const base = pool?.base?.address?.toLowerCase();
  const tokenIs0 = base ? base === init.key.currency0.toLowerCase() : init.key.currency1.toLowerCase() === ZERO;
  // v4 Swap deltas are from the swapper's side: positive = received.
  const rows = swaps.map((s) => {
    const tokenDelta = BigInt(tokenIs0 ? s.amount0 : s.amount1);
    return { ...s, side: tokenDelta > 0n ? 'buy' : 'sell', isCreator: s.wallet?.toLowerCase() === init.creator.toLowerCase() };
  });
  return { poolId, init, pool, swaps: rows, summary: summarizeLaunch(rows), findings: launchFindings(rows) };
}

export function summarizeLaunch(rows) {
  const firstMin = rows.filter((r) => r.secondsAfterLaunch <= 60);
  const buyersFirstMin = new Set(firstMin.filter((r) => r.side === 'buy').map((r) => r.wallet));
  const launchBlock = rows.filter((r) => r.sameBlockAsLaunch);
  const fees = rows.map((r) => r.fee);
  const quickFlips = new Set();
  const bought = new Map();
  for (const r of rows) {
    if (r.side === 'buy' && !bought.has(r.wallet)) bought.set(r.wallet, r.secondsAfterLaunch);
    if (r.side === 'sell' && bought.has(r.wallet) && r.secondsAfterLaunch - bought.get(r.wallet) <= 600) quickFlips.add(r.wallet);
  }
  return {
    swapsLoaded: rows.length,
    launchBlockSwaps: launchBlock.length,
    launchBlockWallets: new Set(launchBlock.map((r) => r.wallet)).size,
    firstMinuteBuyers: buyersFirstMin.size,
    creatorBoughtEarly: rows.some((r) => r.isCreator && r.side === 'buy' && r.secondsAfterLaunch <= 300),
    quickFlippers: quickFlips.size,
    feeRangePct: fees.length ? [feePct(Math.min(...fees)), feePct(Math.max(...fees))] : null,
  };
}

export function launchFindings(rows) {
  const s = summarizeLaunch(rows);
  const out = [];
  const lbBuys = rows.filter((r) => r.sameBlockAsLaunch && r.side === 'buy' && !r.isCreator);
  if (new Set(lbBuys.map((r) => r.wallet)).size >= 3) out.push(F('high', 'bundle', 'Several wallets bought in the launch block',
    'Buying in the same block the pool was created usually needs a bundle: the launch was likely pre-arranged.'));
  else if (lbBuys.length) out.push(F('medium', 'launch-block-buy', 'Someone bought in the launch block', 'Same block as pool creation.'));
  if (s.creatorBoughtEarly) out.push(F('medium', 'creator-buy', 'Pool creator bought in the first 5 minutes', 'The wallet that created the pool also bought early.'));
  if (s.quickFlippers >= 3) out.push(F('medium', 'flips', `${s.quickFlippers} early wallets sold within 10 minutes`, 'Fast in-and-out by early buyers.'));
  if (s.feeRangePct && s.feeRangePct[0] !== s.feeRangePct[1]) out.push(F('info', 'fee-moved',
    `Fee charged moved between ${s.feeRangePct[0]}% and ${s.feeRangePct[1]}%`, 'Taken from the fee field of each Swap event.'));
  return out;
}

/** Launch wallets of a v4 pool: who traded in its first five minutes. */
async function launchWalletsOf(init) {
  const swaps = await earlySwaps(init.poolId, init, 40).catch(() => []);
  return [...new Set(swaps.filter((w) => w.secondsAfterLaunch <= 300).map((w) => w.wallet).filter(Boolean))];
}

/**
 * Deep checks on top of a scan: who can pull each pool's liquidity, and who holds the supply.
 * Slower (many log reads), so the UI loads it after the quick result.
 */
// Pons V2 launch data, when the token came from the Pons factory (never fails the deep check)
async function ponsOf(token) {
  try { return await ponsIntel(token); } catch (e) { return { isPons: null, error: 'Pons launch data could not be read right now.' }; }
}

export async function deepScan(q) {
  q = String(q || '').trim();
  const base = await scan(q);
  if (!base || base.error || base.kind === 'unknown') return base;
  const r = JSON.parse(JSON.stringify(base));
  if (r.kind === 'pool') {
    if (r.v4?.init) { r.lp = await lpOwnership(r.v4.init, r.v4.state); r.findings.push(...lpFindings(r.lp)); }
    const tokenAddr = r.token ?? r.pool?.base?.address;
    if (tokenAddr) {
      r.pons = await ponsOf(tokenAddr);
      if (r.pons?.findings) r.findings.push(...r.pons.findings);
      const launch = r.v4?.init ? await launchWalletsOf(r.v4.init) : [];
      const ex = r.pons?.exempt?.wallets?.map((w) => w.address) ?? [];
      r.holders = await holders(tokenAddr, { pools: isPoolId(r.id) ? [] : [r.id], creator: r.pons?.creator ?? r.v4?.init?.creator ?? null, launchWallets: [...new Set([...launch, ...ex])] });
      r.findings.push(...holderFindings(r.holders));
    }
    r.grade = gradeOf(r.findings);
    r.deep = true; r.checkedAt = Date.now();
    return r;
  }
  // token: LP owners for the two most liquid v4 pools, holders once for the token
  const v4pools = r.pools.filter((p) => p.v4?.init).sort((a, b) => (b.pool.liquidityUsd ?? 0) - (a.pool.liquidityUsd ?? 0));
  for (const p of v4pools.slice(0, 2)) { p.lp = await lpOwnership(p.v4.init, p.v4.state); p.findings.push(...lpFindings(p.lp)); }
  const launchPool = [...v4pools].sort((a, b) => a.v4.init.timestamp - b.v4.init.timestamp)[0];
  const launch = launchPool ? await launchWalletsOf(launchPool.v4.init) : [];
  r.pons = await ponsOf(r.token.address);
  if (r.pons?.findings) r.tokenFindings.push(...r.pons.findings);
  const ex = r.pons?.exempt?.wallets?.map((w) => w.address) ?? [];
  r.holders = await holders(r.token.address, { pools: r.pools.filter((p) => !p.pool.isV4).map((p) => p.pool.address), creator: r.pons?.creator ?? launchPool?.v4.init.creator ?? null, launchWallets: [...new Set([...launch, ...ex])] });
  r.tokenFindings.push(...holderFindings(r.holders));
  for (const p of r.pools) p.grade = gradeOf([...p.findings, ...r.tokenFindings]);
  Object.assign(r, headlineOf(r.pools, r.tokenFindings));
  r.deep = true; r.checkedAt = Date.now();
  return r;
}
