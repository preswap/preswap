// Quick answer, in a few seconds: can you sell it back, does the token tax, how much does the creator hold, where is the liquidity.
// Three questions a trader asks first, answered from the chain before the full check finishes. Nothing is signed.
import { getAddress, parseAbi } from 'viem';
import { client, tokenInfo, tokenTransferTest, inspectContract } from './chain.js';
import { tokenPools } from './gecko.js';
import { cached } from './db.js';
import { isAddress, ZERO } from './hooks.js';
import { PONS } from './pons.js';
import { V4 } from '../config.js';

const ABI = parseAbi([
  'function getLaunchedToken(address token) view returns ((address token, address curve, address deployer, address creatorFeeRecipient, address pairToken, uint256 graduationThreshold, uint24 poolFee, int24 tickSpacing, uint16 creatorTaxBps, bool buybackEnabled, uint8 phase, uint256 sweptQuote, uint256 sweptTokens, uint256 sweptAt, bool exists))',
  'function balanceOf(address) view returns (uint256)',
]);
const BURN = new Set([ZERO, '0x000000000000000000000000000000000000dead']);

/** Pure: the three answers from raw reads. Each answer: { state: 'ok' | 'warn' | 'bad' | 'unknown', label, detail }. */
export function quickAnswers({ transfer, creatorPct, creatorKind, topPool }) {
  let sell;
  if (!transfer || transfer.skipped) sell = { state: 'unknown', label: 'Sell: not tested', detail: transfer?.error ?? 'No pool to test against.' };
  else if (!transfer.buy?.ok || !transfer.sell?.ok) sell = { state: 'bad', label: 'Sell: blocked', detail: 'A fresh wallet could not send the token back to the pool in simulation.' };
  else if (transfer.later && Object.values(transfer.later).some((v) => v === false)) sell = { state: 'bad', label: 'Sell: stops later', detail: 'Selling worked now but failed after a time jump (1 hour, 1 day or 7 days) in simulation.' };
  else sell = { state: 'ok', label: 'Sell: works', detail: 'The token let a fresh wallet send it back to the pool, now and after 1 hour, 1 day and 7 days (simulated). The pool\'s hook is checked in the full scan.' };

  let tax;
  if (!transfer || transfer.skipped || !transfer.buy?.ok) tax = { state: 'unknown', label: 'Tax: —', detail: 'Not measured.' };
  else {
    const b = transfer.buy.taxPct, s = transfer.sell?.ok ? transfer.sell.taxPct : null;
    if (b === null || b === undefined || (transfer.sell?.ok && (s === null || s === undefined))) return { sell, tax: { state: 'unknown', label: 'Tax: —', detail: 'Not measured.' }, holder: holderOf(creatorPct, creatorKind), liq: liqOf(topPool) };
    const worst = Math.max(b, s ?? 0);
    const txt = s === null ? `${b}% buy` : b < 0.1 && s < 0.1 ? 'none' : `${b}% buy / ${s}% sell`;
    tax = { state: worst > 10 ? 'bad' : worst > 2 ? 'warn' : 'ok', label: `Tax: ${txt}`, detail: 'Measured inside the token\'s own transfer code, on top of the pool fee.' };
  }

  return { sell, tax, holder: holderOf(creatorPct, creatorKind), liq: liqOf(topPool) };
}
function holderOf(creatorPct, creatorKind) {
  let holder;
  if (creatorPct === null || creatorPct === undefined) holder = { state: 'unknown', label: 'Creator: —', detail: 'No creator or owner wallet could be read.' };
  else holder = { state: creatorPct >= 20 ? 'bad' : creatorPct >= 5 ? 'warn' : 'ok',
    label: `${creatorKind === 'pons' ? 'Creator' : 'Owner'} holds ${creatorPct < 0.01 && creatorPct > 0 ? '<0.01' : Number(creatorPct.toFixed(2))}%`,
    detail: creatorKind === 'pons' ? 'Share of supply in the wallet that launched it on Pons.' : 'Share of supply in the contract owner wallet.' };
  return holder;
}
function liqOf(topPool) {
  return topPool ? { state: (topPool.liquidityUsd ?? 0) < 1000 ? 'warn' : 'ok', label: `Liquidity: $${Math.round(topPool.liquidityUsd ?? 0).toLocaleString('en-US')}`, detail: topPool.name ?? '' } : { state: 'unknown', label: 'Liquidity: —', detail: '' };
}

async function creatorShare(token, supply, owner) {
  const t = getAddress(token);
  const launched = await client.readContract({ address: PONS.factory, abi: ABI, functionName: 'getLaunchedToken', args: [t] }).catch(() => null);
  // if the launchpad read failed, do not fall back to the owner: switching wallets between checks would look like the creator sold
  if (launched === null) return { creatorPct: null, creatorKind: null, creator: null };
  const who = launched?.exists ? launched.deployer : owner && !BURN.has(owner.toLowerCase()) ? owner : null;
  if (!who || !supply || BigInt(supply) === 0n) return { creatorPct: null, creatorKind: null, creator: null };
  const bal = await client.readContract({ address: t, abi: ABI, functionName: 'balanceOf', args: [who] }).catch(() => null);
  if (bal === null) return { creatorPct: null, creatorKind: null, creator: who };
  return { creatorPct: Number((bal * 1_000_000n) / BigInt(supply)) / 10_000, creatorKind: launched?.exists ? 'pons' : 'owner', creator: who };
}

export async function quickCheck(q) {
  if (!isAddress(q)) return { error: 'Quick check takes a token address.' };
  const token = getAddress(q);
  let pending;
  const v = await cached(`quick:${token}`, 30_000, async () => {
    const t0 = Date.now();
    // GeckoTerminal is rate-limited: when it is busy, still test the token from the v4 PoolManager (where most new pools live)
    let geckoBusy = false;
    const pools = await tokenPools(token).catch(() => { geckoBusy = true; return null; });
    if (!geckoBusy && !pools?.length) return { token, error: 'No pools found for this token.' };
    const top = [...(pools ?? [])].sort((a, b) => (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0));
    const best = top[0] ?? null;
    const holder = !best || top.slice(0, 5).some((p) => p.isV4) ? V4.poolManager : best.address;
    let [info, contract, transfer] = await Promise.all([
      tokenInfo(token).catch(() => ({})),
      inspectContract(token).catch(() => null),
      tokenTransferTest(token, holder).catch(() => ({ skipped: true, error: 'The transfer test failed to run.' })),
    ]);
    // the PoolManager can hold only dust of a token whose liquidity sits in a v2/v3 pool: retry from the biggest pool
    if (transfer?.skipped && best?.address && holder !== best.address && !best.isV4) transfer = await tokenTransferTest(token, best.address).catch(() => transfer);
    // a busy public RPC (429) fails the simulation now and then: try once more before answering "not tested"
    if (transfer?.skipped && /rpc|failed to run/i.test(transfer.error ?? '')) {
      await new Promise((ok) => setTimeout(ok, 1200));
      transfer = await tokenTransferTest(token, holder).catch(() => transfer);
    }
    const cs = await creatorShare(token, info.totalSupply, contract?.owner ?? null);
    // raw numbers let the watchlist compare one check with the next
    const laterBad = transfer?.later && Object.values(transfer.later).some((v) => v === false);
    const raw = { sellOk: transfer?.skipped ? null : Boolean(transfer?.buy?.ok && transfer?.sell?.ok && !laterBad),
      buyTax: transfer?.buy?.taxPct ?? null, sellTax: transfer?.sell?.ok ? (transfer.sell.taxPct ?? null) : null,
      creatorPct: cs.creatorPct, creator: cs.creator ? String(cs.creator).toLowerCase() : null, liquidityUsd: best?.liquidityUsd ?? null, pool: best?.address ? String(best.address).toLowerCase() : null };
    const out = { token, symbol: info.symbol ?? null, name: info.name ?? null, answers: quickAnswers({ transfer, ...cs, topPool: best }), raw,
      creator: cs.creator, pools: pools?.length ?? null, geckoBusy, ms: Date.now() - t0, checkedAt: Date.now() };
    // an answer missing because a read failed is not kept: the next visitor gets a fresh try
    if (transfer?.skipped || geckoBusy || (cs.creator && cs.creatorPct === null)) { pending = out; return undefined; }
    return out;
  });
  return v ?? pending;
}
