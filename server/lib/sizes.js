// Trade-size simulator: what a buy and the sell back cost at the size YOU trade, read from the official V4Quoter.
// The quick check tests a few cents; a $5,000 buy in a thin pool is a different trade.
import { findPoolInit, poolState, quoteSingle, tokenInfo, gasPrice, randomEoa } from './chain.js';
import { feePct, ZERO, isPoolId } from './hooks.js';
import { poolById } from './gecko.js';
import { cached } from './db.js';

export const LADDER = [10, 100, 500, 1_000, 5_000, 10_000, 50_000];

/** Pure: largest size whose price impact stays under each limit, interpolated on the ladder (null = even the smallest is over). */
export function maxSizeUnder(points, limits = [1, 3, 10]) {
  const ok = points.filter((p) => p.impactPct !== null).sort((a, b) => a.usd - b.usd);
  const out = {};
  for (const lim of limits) {
    let best = null;
    for (let i = 0; i < ok.length; i++) {
      const p = ok[i];
      if (p.impactPct <= lim) { best = p.usd; continue; }
      const prev = ok[i - 1];
      // linear between the last size under the limit and the first one over it
      if (prev && prev.impactPct <= lim) best = Math.round(prev.usd + ((lim - prev.impactPct) / (p.impactPct - prev.impactPct)) * (p.usd - prev.usd));
      break;
    }
    out[`p${lim}`] = best;
  }
  return out;
}

/** One size: buy with `usd` of the quote token, then sell everything received back. */
async function point(ctx, usd) {
  const { key, buyZeroForOne, qPrice, dq, P, listed, caller } = ctx;
  const amountIn = BigInt(Math.max(1, Math.round((usd / qPrice) * 10 ** dq)));
  const buy = await quoteSingle(key, buyZeroForOne, amountIn, caller);
  if (!buy.ok) return { usd, ok: false, reason: buy.reason, error: buy.error, buyCostPct: null, impactPct: null, roundTripPct: null };
  const ideal = buyZeroForOne ? Number(amountIn) * P : Number(amountIn) / P;
  const buyCost = 1 - Number(buy.amountOut) / ideal;
  const sell = await quoteSingle(key, !buyZeroForOne, buy.amountOut, caller);
  const round = sell.ok ? 1 - Number(sell.amountOut) / Number(amountIn) : null;
  const r2 = (x) => Math.round(x * 10_000) / 100;
  return {
    usd, ok: true,
    buyCostPct: r2(buyCost),
    // what the size itself costs, on top of the listed fee
    impactPct: Math.max(0, Math.round((buyCost * 100 - listed) * 100) / 100),
    roundTripPct: round === null ? null : r2(round),
    sellOk: sell.ok, sellError: sell.ok ? null : sell.error, sellRpc: !sell.ok && sell.reason === 'rpc',
  };
}

async function context(poolId, gt) {
  const init = await findPoolInit(poolId, gt?.createdAt);
  if (!init) return { error: 'Pool creation event not found.' };
  const state = await poolState(poolId).catch(() => null);
  if (!state) return { error: 'Could not read the pool state right now.' };
  if (BigInt(state.liquidity) === 0n) return { error: 'The pool has no active liquidity.' };
  const key = init.key;
  const base = gt?.base?.address?.toLowerCase();
  const tokenIs0 = base ? base === key.currency0.toLowerCase() : false;
  const quote = tokenIs0 ? key.currency1 : key.currency0;
  const qi = await tokenInfo(quote);
  if (qi.decimalsRead === false) return { error: 'Could not read the quote token decimals right now. Try again in a moment.' };
  const qPrice = gt?.quotePriceUsd ?? null;
  if (!qPrice) return { error: 'No USD price for the quote token yet, so sizes in dollars cannot be set.' };
  const s = Number(BigInt(state.sqrtPriceX96)) / 2 ** 96;
  const buyZeroForOne = !tokenIs0;
  const pf = Number(state.protocolFee);
  const listed = feePct(state.lpFee) + feePct(buyZeroForOne ? pf & 0xfff : pf >> 12);
  return { key, buyZeroForOne, qPrice, dq: qi.decimals, quoteSymbol: qi.symbol ?? (quote.toLowerCase() === ZERO ? 'ETH' : '?'), P: s * s, listed,
    caller: { account: randomEoa(), gasPrice: await gasPrice() }, liquidityUsd: gt?.liquidityUsd ?? null };
}

/** Cost curve for a v4 pool, plus one custom size. */
export async function sizeCurve(poolId, customUsd = null) {
  if (!isPoolId(poolId)) return { error: 'The size simulator works on Uniswap v4 pools (66-char pool id).' };
  const gt = await poolById(poolId).catch(() => null);
  let pending = null;
  const kept = await cached(`sizes:${poolId.toLowerCase()}`, 60_000, async () => {
    const ctx = await context(poolId, gt);
    if (ctx.error) { pending = ctx; return undefined; }
    const points = [];
    for (const usd of LADDER) {
      const p = await point(ctx, usd);
      points.push(p);
      // only a real no-fill stops the ladder; a node that did not answer says nothing about bigger sizes
      if (!p.ok && p.reason !== 'rpc') break;
    }
    const out = { poolId, quoteSymbol: ctx.quoteSymbol, listedFeePct: Math.round(ctx.listed * 10_000) / 10_000, liquidityUsd: ctx.liquidityUsd,
      points, maxSize: maxSizeUnder(points), partial: points.some((p) => p.reason === 'rpc' || p.sellRpc), checkedAt: Date.now() };
    if (out.partial) { pending = out; return undefined; } // a curve with holes is shown once, never kept
    return out;
  });
  const curve = kept ?? pending;
  if (curve.error || !customUsd) return curve;
  const usd = Math.max(1, Math.min(1_000_000, Math.round(Number(customUsd))));
  const ctx = await context(poolId, gt);
  if (ctx.error) return { ...curve, custom: { usd, ok: false, error: ctx.error } };
  return { ...curve, custom: await point(ctx, usd) };
}
