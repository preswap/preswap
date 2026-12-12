// Who can pull a Uniswap v4 pool's liquidity? Reads every ModifyLiquidity, resolves PositionManager NFTs to owners.
import { parseAbiItem, parseAbi, getAddress } from 'viem';
import { client, logsAdaptive, multicallChunked } from './chain.js';
import { V4 } from '../config.js';
import { cached } from './db.js';
import { ZERO } from './hooks.js';

const MODIFY = parseAbiItem('event ModifyLiquidity(bytes32 indexed id, address indexed sender, int24 tickLower, int24 tickUpper, int256 liquidityDelta, bytes32 salt)');
const ERC721 = parseAbi(['function ownerOf(uint256) view returns (address)']);
const STATE_VIEW = parseAbi(['function getPositionInfo(bytes32 poolId, address owner, int24 tickLower, int24 tickUpper, bytes32 salt) view returns (uint128 liquidity, uint256 feeGrowthInside0LastX128, uint256 feeGrowthInside1LastX128)']);
// run async work with a small concurrency limit (the public RPC drops big bursts)
async function pool(items, n, fn) { const q = [...items]; await Promise.all([...Array(Math.min(n, q.length))].map(async () => { while (q.length) await fn(q.shift()); })); }
export const POSITION_MANAGER = '0x58daec3116aae6d93017baaea7749052e8a04fa7';
const DEAD = new Set([ZERO, '0x000000000000000000000000000000000000dead', '0xdead000000000000000042069420694206942069']);

/** Contract name from Sourcify (verified contracts only). */
export async function contractName(address) {
  return cached(`sname:${address.toLowerCase()}`, 24 * 3600_000, async () => {
    try {
      const r = await fetch(`https://sourcify.dev/server/v2/contract/4663/${address}?fields=compilation`, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) return null;
      const j = await r.json();
      return j?.compilation?.name ?? null;
    } catch { return undefined; } // undefined = not cached, try again later
  }) ?? null;
}

/** Pure: unique positions seen in the logs, newest first (their live liquidity is read from StateView). */
export function candidatePositions(logs) {
  const m = new Map();
  for (const l of logs) {
    const { sender, tickLower, tickUpper, salt } = l.args;
    const k = `${sender.toLowerCase()}|${tickLower}|${tickUpper}|${salt}`;
    if (!m.has(k)) m.set(k, { sender: getAddress(sender), tickLower: Number(tickLower), tickUpper: Number(tickUpper), salt, block: Number(l.blockNumber) });
  }
  return [...m.values()].sort((a, b) => b.block - a.block);
}

/** Pure: sum deltas per position, keep the live ones. */
export function livePositions(logs) {
  const m = new Map();
  for (const l of logs) {
    const { sender, tickLower, tickUpper, liquidityDelta, salt } = l.args;
    const k = `${sender.toLowerCase()}|${tickLower}|${tickUpper}|${salt}`;
    const p = m.get(k) ?? { sender: getAddress(sender), tickLower: Number(tickLower), tickUpper: Number(tickUpper), salt, liquidity: 0n };
    p.liquidity += BigInt(liquidityDelta);
    m.set(k, p);
  }
  return [...m.values()].filter((p) => p.liquidity > 0n);
}

/** Pure: group live positions by holder class, as shares of in-range and total liquidity. */
export function summarizeHolders(positions, tick) {
  const inRange = (p) => p.tickLower <= tick && tick < p.tickUpper;
  const totIn = positions.reduce((s, p) => s + (inRange(p) ? p.liquidity : 0n), 0n);
  const tot = positions.reduce((s, p) => s + p.liquidity, 0n);
  const by = new Map();
  for (const p of positions) {
    const k = p.holder.toLowerCase();
    const h = by.get(k) ?? { holder: p.holder, kind: p.kind, name: p.name ?? null, positions: 0, liqIn: 0n, liq: 0n };
    h.positions++; h.liq += p.liquidity; if (inRange(p)) h.liqIn += p.liquidity;
    by.set(k, h);
  }
  const share = (x, t) => (t > 0n ? Number((x * 10_000n) / t) / 100 : 0);
  // nothing in range (price outside every position): shares of all liquidity are the only honest picture
  const holders = [...by.values()].map((h) => ({ ...h, sharePct: totIn > 0n ? share(h.liqIn, totIn) : share(h.liq, tot), shareAllPct: share(h.liq, tot), liqIn: undefined, liq: undefined }))
    .sort((a, b) => b.sharePct - a.sharePct || b.shareAllPct - a.shareAllPct);
  const sum = (kinds) => Math.round(holders.filter((h) => kinds.includes(h.kind)).reduce((s, h) => s + h.sharePct, 0) * 100) / 100;
  return {
    positions: positions.length, holders,
    burnedPct: sum(['burned']), walletPct: sum(['wallet', 'creator']), creatorPct: sum(['creator']),
    contractPct: sum(['contract', 'hook']),
  };
}

/** Findings from the LP picture (pure). */
export function lpFindings(lp) {
  const F = (level, code, title, detail) => ({ level, code, title, detail });
  if (!lp) return [];
  if (lp.error) return [F('low', 'lp-unread', 'LP ownership not checked', lp.error)];
  const out = [];
  if (!lp.holders.length) {
    if (lp.everHadLiquidity && !lp.partial && lp.poolLiquidityZero) return [F('high', 'lp-removed', 'All liquidity was removed from this pool',
      `Every LP position was closed (last change in block ${lp.lastChangeBlock}). Tokens bought here cannot be sold back into this pool. This is what a liquidity pull looks like.`)];
    if (lp.poolLiquidityZero === false) return [F('low', 'lp-unread', 'LP ownership not checked', 'The pool has liquidity but its positions could not be matched.')];
    return [F('medium', 'lp-none', 'No liquidity positions found', 'Nothing to trade against in this pool right now.')];
  }
  const top = lp.holders[0];
  if (lp.creatorPct >= 20) out.push(F('high', 'lp-creator', `The pool creator can pull ${lp.creatorPct}% of the liquidity`,
    'The wallet that created the pool holds the LP position itself. Nothing stops it from removing liquidity after you buy.'));
  if (top.kind === 'wallet' && top.sharePct >= 50) out.push(F('high', 'lp-one-wallet', `One wallet can pull ${top.sharePct}% of the liquidity`,
    `${top.holder} owns the LP position directly, not through a lock. It can remove it in one transaction.`));
  else {
    // what matters is concentration: many independent LPs are normal, a few wallets are an exit door
    const top3 = lp.holders.filter((h) => h.kind === 'wallet' || h.kind === 'creator').slice(0, 3).reduce((s, h) => s + h.sharePct, 0);
    if (top3 >= 75 && lp.creatorPct < 20) out.push(F('medium', 'lp-few-wallets', `3 wallets can pull ${Math.round(top3)}% of the liquidity`,
      'A handful of wallets own most of the LP directly. If they leave together, the pool empties.'));
    else if (lp.walletPct >= 50 && lp.creatorPct < 20 && top.sharePct < 50) out.push(F('info', 'lp-spread', `Liquidity is spread across ${lp.holderCount} LP owners`,
      `${lp.walletPct}% sits in plain wallets that can withdraw any time, but no single one controls the pool.`));
  }
  const unverifiedLocker = lp.holders.find((h) => h.kind === 'contract' && h.sharePct >= 50 && !h.name);
  if (unverifiedLocker) out.push(F('medium', 'lp-unverified-holder', `${unverifiedLocker.sharePct}% of the liquidity is held by an unverified contract`,
    'It may be a lock, or a contract its owner can drain. Without source code nobody can tell.'));
  if (lp.burnedPct >= 90) out.push(F('info', 'lp-burned', `${lp.burnedPct}% of the liquidity is locked forever`, 'The LP position belongs to a dead address. It cannot be withdrawn.'));
  else if (lp.contractPct >= 90 && !unverifiedLocker) out.push(F('info', 'lp-contract', `${lp.contractPct}% of the liquidity is held by contracts`,
    `Top holder: ${top.name ?? top.holder}. Check what that contract allows before you rely on it as a lock.`));
  if (lp.coveragePct !== null && lp.coveragePct < 95) out.push(F('info', 'lp-partial', `Found the owners of ${lp.coveragePct}% of the active liquidity`, 'The pool has a very long history; shares are of what was found.'));
  return out;
}

/** Full LP ownership picture for one v4 pool. */
export async function lpOwnership(init, state) {
  if (!init) return { error: 'Pool creation not found.' };
  let failure = null; // failures are not cached
  const r = await cached(`lp:${init.poolId.toLowerCase()}`, 5 * 60_000, async () => {
    const latest = await client.getBlockNumber();
    const { logs, partial, calls } = await logsAdaptive({ address: V4.poolManager, event: MODIFY, args: { id: init.poolId } }, BigInt(init.block), latest, { newestFirst: true });
    // the live amount of every position comes straight from StateView, so a cut-off history can only MISS old positions, never miscount
    const cands = candidatePositions(logs).slice(0, 600);
    const res = await multicallChunked(cands.map((p) => ({ address: V4.stateView, abi: STATE_VIEW, functionName: 'getPositionInfo', args: [init.poolId, p.sender, p.tickLower, p.tickUpper, p.salt] })));
    cands.forEach((p, i) => { const r = res?.[i]; p.liquidity = r?.status === 'success' ? r.result[0] : null; });
    const unread = cands.filter((p) => p.liquidity === null).length;
    // when the last position closed: the block of the newest ModifyLiquidity
    const lastChange = logs.reduce((m, x) => (Number(x.blockNumber) > m ? Number(x.blockNumber) : m), 0);
    const live = cands.filter((p) => p.liquidity > 0n);
    const pm = POSITION_MANAGER.toLowerCase();
    const hook = init.key.hooks.toLowerCase();
    // resolve the real owner behind every position
    const viaPm = live.filter((p) => p.sender.toLowerCase() === pm);
    const own = await multicallChunked(viaPm.map((p) => ({ address: POSITION_MANAGER, abi: ERC721, functionName: 'ownerOf', args: [BigInt(p.salt)] })));
    // a failed lookup is "unknown" — never read as a dead address (that would fake a lock)
    viaPm.forEach((p, i) => { p.tokenId = BigInt(p.salt).toString(); p.holder = own?.[i]?.status === 'success' ? own[i].result : null; });
    for (const p of live) if (p.sender.toLowerCase() !== pm) p.holder = p.sender;
    for (const p of live) if (!p.holder) { p.holder = `unknown:${p.tokenId}`; p.kind = 'unknown'; }
    const owners = [...new Set(live.filter((p) => p.kind !== 'unknown').map((p) => p.holder.toLowerCase()))];
    const info = new Map();
    await pool(owners, 6, async (o) => {
      if (DEAD.has(o)) return info.set(o, { kind: 'burned' });
      if (o === hook) return info.set(o, { kind: 'hook', name: await contractName(o) });
      const code = await client.getCode({ address: o }).catch(() => null);
      const isContract = code && code !== '0x' && !code.startsWith('0xef0100'); // 7702 wallets are still wallets
      if (!isContract) return info.set(o, { kind: o === init.creator.toLowerCase() ? 'creator' : 'wallet' });
      info.set(o, { kind: 'contract', name: await contractName(o) });
    });
    for (const p of live) if (p.kind !== 'unknown') Object.assign(p, info.get(p.holder.toLowerCase()));
    if (!state) { failure = { error: 'Could not read the pool state right now. Try again shortly.' }; return undefined; }
    const tick = state.tick;
    const sum = summarizeHolders(live, tick);
    const unknownPct = sum.holders.filter((h) => h.kind === 'unknown').reduce((s, h) => s + h.sharePct, 0);
    if (unread || unknownPct > 10) { if (process.env.DEBUG_LP) console.error("lp unread", unread, "of", cands.length, "unknown%", unknownPct); failure = { error: 'Could not read every LP position right now. Try again shortly.' }; return undefined; }
    // in-range shares must add up to the pool's live liquidity; if they don't, older positions were not read
    const inRangeL = live.filter((p) => p.tickLower <= (state?.tick ?? 0) && (state?.tick ?? 0) < p.tickUpper).reduce((s, p) => s + p.liquidity, 0n);
    const coveragePct = state && BigInt(state.liquidity) > 0n ? Math.min(100, Number((inRangeL * 10_000n) / BigInt(state.liquidity)) / 100) : null;
    return { ...sum, holders: sum.holders.slice(0, 8), holderCount: sum.holders.length, partial, coveragePct, logsRead: logs.length, calls,
      everHadLiquidity: cands.length > 0, lastChangeBlock: lastChange || null,
      poolLiquidityZero: state ? BigInt(state.liquidity) === 0n : null };
  });
  return r ?? failure ?? { error: 'LP ownership could not be read.' };
}
