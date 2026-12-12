// Who holds the supply? Rebuilt from Transfer logs + live balanceOf (no indexer needed).
import { parseAbiItem, parseAbi, getAddress } from 'viem';
import { client, logsAdaptive, multicallChunked, tokenInfo } from './chain.js';
import { V4 } from '../config.js';
import { cached } from './db.js';
import { ZERO } from './hooks.js';

const TRANSFER = parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)');
const ERC20 = parseAbi(['function balanceOf(address) view returns (uint256)']);
export const DEAD = new Set([ZERO, '0x000000000000000000000000000000000000dead', '0xdead000000000000000042069420694206942069']);

const pct = (x, total) => (total > 0n ? Number((x * 1_000_000n) / total) / 10_000 : 0);

/** Pure: rank holders by balance and work out concentration. `skip` = pools, PoolManager, the token itself. */
export function concentration(rows, totalSupply, skip = new Set()) {
  const burned = rows.filter((r) => DEAD.has(r.address.toLowerCase())).reduce((s, r) => s + r.balance, 0n);
  const circulating = totalSupply - burned;
  const live = rows.filter((r) => r.balance > 0n && !DEAD.has(r.address.toLowerCase()));
  const inPools = live.filter((r) => skip.has(r.address.toLowerCase())).reduce((s, r) => s + r.balance, 0n);
  const holders = live.filter((r) => !skip.has(r.address.toLowerCase())).sort((a, b) => (b.balance > a.balance ? 1 : b.balance < a.balance ? -1 : 0));
  const top = (n) => holders.slice(0, n).reduce((s, r) => s + r.balance, 0n);
  // how much of the supply we actually found balances for; below ~90% the top-10 figure is only a lower bound
  const found = rows.reduce((s, r) => s + r.balance, 0n);
  return {
    coveragePct: pct(found, totalSupply),
    holdersSeen: holders.length,
    burnedPct: pct(burned, totalSupply),
    inPoolsPct: pct(inPools, circulating),
    top1Pct: pct(top(1), circulating), top10Pct: pct(top(10), circulating),
    top: holders.slice(0, 12).map((r) => ({ address: r.address, kind: r.kind ?? null, pct: pct(r.balance, circulating) })),
  };
}

/** Findings from holder data (pure). */
const r1 = (x) => Math.round(x * 10) / 10;
export function holderFindings(h) {
  if (!h) return [];
  const F = (level, code, title, detail) => ({ level, code, title, detail });
  if (h.error) return [F('low', 'holders-unread', 'Holders not checked', h.error)];
  const out = [];
  const whale = h.top.find((r) => r.kind !== 'contract');
  if (whale && whale.pct >= 20) out.push(F('high', 'whale', `One wallet holds ${r1(whale.pct)}% of the supply`,
    `${whale.address} can move the price on its own. Selling into it is a race you can lose.`));
  const atLeast = h.coveragePct < 90 ? 'at least ' : '';
  if (h.top10Pct >= 50) out.push(F('high', 'top10', `Top 10 holders own ${atLeast}${r1(h.top10Pct)}% of the supply`, 'Pools and burned tokens are left out. Most of the float sits with a few wallets.'));
  else if (h.top10Pct >= 30) out.push(F('medium', 'top10', `Top 10 holders own ${atLeast}${r1(h.top10Pct)}% of the supply`, 'Pools and burned tokens are left out.'));
  if (h.creatorPct !== null && h.creatorPct >= 5) out.push(F(h.creatorPct >= 15 ? 'high' : 'medium', 'creator-holds', `The pool creator still holds ${r1(h.creatorPct)}%`,
    'The wallet that launched the pool kept a large bag. Watch it: a dev sell is the most common exit.'));
  if (h.launchPct !== null && h.launchPct >= 30) out.push(F('high', 'launch-supply', `Launch-minute wallets still hold ${r1(h.launchPct)}%`,
    `${h.launchWallets} wallets that bought in the first minutes still sit on this much. On Robinhood Chain this is the pattern of tax-exempt insider wallets at launch.`));
  else if (h.launchPct !== null && h.launchPct >= 15) out.push(F('medium', 'launch-supply', `Launch-minute wallets still hold ${r1(h.launchPct)}%`,
    `${h.launchWallets} early wallets. Not proof of insiders, but worth watching.`));
  if (h.coveragePct < 90) out.push(F('info', 'holders-partial', `Balances found for ${Math.round(h.coveragePct)}% of the supply`,
    `Built from the first and the latest transfers (${h.transfersRead.toLocaleString('en-US')} read). Holder shares are lower bounds; quiet wallets from the middle of the history may be missing.`));
  return out;
}

/**
 * Holder picture for a token. `pools` = pool contract addresses (classic pools hold their own tokens),
 * `creator` = pool creator, `launchWallets` = wallets from the launch-buyers check.
 */
export async function holders(token, { pools = [], creator = null, launchWallets = [] } = {}) {
  const T = getAddress(token);
  let failure = null;
  const r = await cached(`holders:${T}:${creator ?? ''}:${[...pools].map((p) => p.toLowerCase()).sort().join(',')}:${[...launchWallets].map((w) => w.toLowerCase()).sort().join(',')}`, 5 * 60_000, async () => {
    const latest = await client.getBlockNumber();
    // launch distribution (oldest) + current activity (newest); one after the other to stay under the RPC rate limit
    const read = (newestFirst) => logsAdaptive({ address: T, event: TRANSFER }, 0n, latest, { cap: 25_000, maxCalls: 30, newestFirst }).catch((e) => { if (process.env.DEBUG_H) console.error(e.shortMessage, e.details); return null; });
    const old = await read(false);
    const recent = old?.partial ? await read(true) : { logs: [], partial: false };
    if (!old || !recent) { failure = { error: 'Could not read transfers right now.' }; return undefined; }
    // creator and launch wallets go first: the 4000-address cap must never drop the wallets the findings are about
    const seen = new Set([...(creator ? [creator.toLowerCase()] : []), ...launchWallets.map((w) => w.toLowerCase())]);
    for (const l of [...old.logs, ...recent.logs]) { seen.add(l.args.to.toLowerCase()); seen.add(l.args.from.toLowerCase()); }
    const addrs = [...seen].slice(0, 4000);
    const bal = await multicallChunked(addrs.map((a) => ({ address: T, abi: ERC20, functionName: 'balanceOf', args: [a] })), { size: 200 });
    if (bal.filter((b) => b.status !== 'success').length > addrs.length * 0.05) { failure = { error: 'Too many balance reads failed. Try again shortly.' }; return undefined; }
    const rows = addrs.map((a, i) => ({ address: getAddress(a), balance: bal[i].status === 'success' ? bal[i].result : 0n }));
    const info = await tokenInfo(T);
    const total = info.totalSupply ? BigInt(info.totalSupply) : rows.reduce((s, r) => s + r.balance, 0n);
    const skip = new Set([V4.poolManager.toLowerCase(), T.toLowerCase(), ...pools.map((p) => p.toLowerCase())]);
    // label the biggest holders: contract (locker, vesting, router...) vs wallet
    const pre = concentration(rows, total, skip);
    const codes = await Promise.all(pre.top.map((t) => client.getCode({ address: t.address }).catch(() => null)));
    const kinds = new Map(pre.top.map((t, i) => [t.address.toLowerCase(), codes[i] && codes[i] !== '0x' && !codes[i].startsWith('0xef0100') ? 'contract' : 'wallet']));
    for (const row of rows) row.kind = kinds.get(row.address.toLowerCase()) ?? null;
    const c = concentration(rows, total, skip);
    const circ = total - rows.filter((x) => DEAD.has(x.address.toLowerCase())).reduce((s, x) => s + x.balance, 0n);
    const sumOf = (list) => rows.filter((x) => list.has(x.address.toLowerCase())).reduce((s, x) => s + x.balance, 0n);
    const lw = new Set(launchWallets.map((w) => w.toLowerCase()).filter((w) => !skip.has(w) && w !== creator?.toLowerCase()));
    return {
      ...c, partial: old.partial || recent.partial, transfersRead: old.logs.length + recent.logs.length,
      creatorPct: creator ? pct(sumOf(new Set([creator.toLowerCase()])), circ) : null,
      launchPct: lw.size ? pct(sumOf(lw), circ) : null, launchWallets: lw.size,
    };
  });
  return r ?? failure ?? { error: 'Holders could not be read.' };
}
