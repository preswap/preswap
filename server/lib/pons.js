// Pons V2 launch intel: for tokens launched on the Pons V2 factory (the main meme launchpad on Robinhood Chain).
//  - wallets the creator exempted from the snipe tax at launch, and how much supply they still hold
//  - every other token the same creator launched, and how far each got (still on the curve / graduated)
//  - this token's bonding-curve progress
// Everything comes from the factory's own events and views (factory verified on Sourcify).
import { parseAbi, parseAbiItem, getAddress } from 'viem';
import { client, logsAdaptive, multicallChunked } from './chain.js';
import { cached } from './db.js';
import { ZERO } from './hooks.js';

export const PONS = {
  factory: '0x7ed598bcef8bd9edd8c97a195c6d13f40801ec7e',
  router: '0xe33e9e479df8802cb0866d5d05258bec4cf62948',
  deployBlock: 26_841_846n,
};
const FACTORY = parseAbi([
  'function getLaunchedToken(address token) view returns ((address token, address curve, address deployer, address creatorFeeRecipient, address pairToken, uint256 graduationThreshold, uint24 poolFee, int24 tickSpacing, uint16 creatorTaxBps, bool buybackEnabled, uint8 phase, uint256 sweptQuote, uint256 sweptTokens, uint256 sweptAt, bool exists))',
]);
const ERC20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function totalSupply() view returns (uint256)', 'function symbol() view returns (string)']);
const LAUNCHED = parseAbiItem('event TokenLaunched(address indexed token, address indexed curve, address indexed deployer, address pairToken, uint256 launchConfigId, uint256 graduationThreshold)');
const EXEMPT = parseAbiItem('event SnipeTaxExempted(address indexed wallet)'); // topic0 0xe4b7e48f…a8c7
const EXEMPT_TOPIC = '0xe4b7e48fbd47c2f602bacadee76ad33b16542ddb4997cfc0de04c311adcfa8c7';
// phase 0 = bonding curve, 1 = swept (graduation in progress), 2 = graduated to a locked Uniswap v4 pool
export const PHASE = { 0: 'curve', 1: 'graduating', 2: 'graduated' };

/** Pure: what the launch data says, as findings (same shape as the rest of the engine). */
export function ponsFindings(p) {
  const out = [];
  if (!p?.isPons) return out;
  const ex = p.exempt;
  if (ex?.wallets?.length) {
    const others = ex.wallets.filter((w) => !w.isCreator);
    const pct = ex.holdPct;
    const sev = pct === null ? 'medium' : pct >= 20 ? 'high' : pct >= 5 ? 'medium' : others.length ? 'low' : 'info';
    out.push({ level: sev, code: 'pons-exempt', title: `${ex.wallets.length} wallet${ex.wallets.length > 1 ? 's' : ''} skipped the snipe tax at launch`,
      detail: `The creator exempted ${others.length ? `${others.length} other wallet${others.length > 1 ? 's' : ''}${ex.wallets.length > others.length ? ' and itself' : ''}` : 'only itself'} from the launch snipe tax, so they could buy the first seconds cheaply. ${pct === null ? 'Their current holdings could not be read.' : pct === 0 ? 'None of them holds any of it now (sold, moved, or never bought).' : `Together they hold ${pct.toFixed(2)}% of the supply now.`}` });
  }
  const h = p.creatorHistory;
  if (h && h.total > 1) {
    const prev = h.total - 1;
    const stuck = h.tokens.filter((t) => !t.self && t.phase === 0 && t.ageDays >= 3).length;
    const grad = h.tokens.filter((t) => !t.self && t.phase === 2).length;
    const sev = prev >= 10 && grad === 0 ? 'high' : prev >= 3 && grad / prev < 0.1 ? 'medium' : 'info';
    out.push({ level: sev, code: 'pons-serial', title: `Creator launched ${prev} other token${prev > 1 ? 's' : ''} on Pons`,
      detail: `${grad} graduated to a v4 pool, ${stuck} stalled on the curve for 3+ days${h.partial ? ' (only the most recent launches were checked)' : ''}. Most Pons launches never graduate, but a creator who launches many and finishes none is a pattern worth knowing.` });
  }
  return out;
}

async function launchOf(token) {
  // found with its launch event = immutable → cache 7 days; launch event not found yet → answer but do not cache
  let pending = null;
  const v = await cached(`pons:launch:${token}`, 7 * 86_400_000, async () => {
    const r = await client.readContract({ address: PONS.factory, abi: FACTORY, functionName: 'getLaunchedToken', args: [token] });
    if (!r.exists) return { exists: false };
    const head = await client.getBlockNumber();
    // the launch event gives the launch block (exempt wallets are emitted in the same tx)
    const ev = await logsAdaptive({ address: PONS.factory, event: LAUNCHED, args: { token } }, PONS.deployBlock, head, { cap: 20_000, maxCalls: 20, newestFirst: true });
    const l = ev.logs[0];
    const out = { exists: true, curve: r.curve, deployer: r.deployer, pairToken: r.pairToken, threshold: r.graduationThreshold.toString(),
      creatorTaxBps: r.creatorTaxBps, block: l ? l.blockNumber.toString() : null, tx: l?.transactionHash ?? null };
    if (!l) { pending = out; return undefined; }
    return out;
  });
  return v ?? pending;
}

async function exemptWallets(launch) {
  if (!launch.block) return null;
  const b = BigInt(launch.block);
  // only the launch tx itself: exemptions are declared when the token is created
  const logs = await client.getLogs({ address: launch.curve, event: EXEMPT, fromBlock: b, toBlock: b });
  return [...new Set(logs.filter((l) => l.topics[0] === EXEMPT_TOPIC && l.topics[1] && (!launch.tx || l.transactionHash === launch.tx))
    .map((l) => getAddress('0x' + l.topics[1].slice(26))))];
}

async function creatorHistory(deployer, selfToken) {
  return cached(`pons:creator:${deployer.toLowerCase()}`, 10 * 60_000, async () => {
    const head = await client.getBlockNumber();
    const ev = await logsAdaptive({ address: PONS.factory, event: LAUNCHED, args: { deployer } }, PONS.deployBlock, head, { cap: 20_000, maxCalls: 20, newestFirst: true });
    const logs = ev.logs.sort((a, b) => Number(b.blockNumber - a.blockNumber)).slice(0, 40);
    const infos = await multicallChunked(logs.map((l) => ({ address: PONS.factory, abi: FACTORY, functionName: 'getLaunchedToken', args: [l.args.token] })));
    const syms = await multicallChunked(logs.map((l) => ({ address: l.args.token, abi: ERC20, functionName: 'symbol' })));
    const blocks = [...new Set(logs.map((l) => l.blockNumber))];
    const times = new Map(await Promise.all(blocks.slice(0, 40).map(async (n) => [n, Number((await client.getBlock({ blockNumber: n })).timestamp)])));
    const now = Date.now() / 1000;
    const tokens = logs.map((l, i) => {
      const t = times.get(l.blockNumber);
      return { token: l.args.token, symbol: syms[i].status === 'success' ? String(syms[i].result).slice(0, 16) : null,
        phase: infos[i].status === 'success' ? Number(infos[i].result.phase) : null, launchedAt: t ? t * 1000 : null,
        ageDays: t ? Math.round(((now - t) / 86400) * 10) / 10 : null, self: l.args.token.toLowerCase() === selfToken.toLowerCase() };
    });
    return { total: ev.logs.length, partial: ev.partial || ev.logs.length > 40, tokens };
  });
}

async function curveProgress(launch) {
  const thr = BigInt(launch.threshold);
  if (thr === 0n) return null;
  const bal = launch.pairToken.toLowerCase() === ZERO
    ? await client.getBalance({ address: launch.curve })
    : await client.readContract({ address: launch.pairToken, abi: ERC20, functionName: 'balanceOf', args: [launch.curve] });
  return Math.min(100, Math.round(Number((bal * 10_000n) / thr)) / 100);
}

/** Full Pons view for a token, or { isPons: false }. */
export async function ponsIntel(token) {
  const T = getAddress(token);
  const launch = await launchOf(T);
  if (!launch.exists) return { isPons: false };
  const [exempt, history, info] = await Promise.all([
    exemptWallets(launch).catch(() => null),
    creatorHistory(launch.deployer, T).catch(() => null),
    client.readContract({ address: PONS.factory, abi: FACTORY, functionName: 'getLaunchedToken', args: [T] }).catch(() => null),
  ]);
  const phase = info ? Number(info.phase) : null;
  let exemptOut = null;
  if (exempt) {
    const calls = [{ address: T, abi: ERC20, functionName: 'totalSupply' }, ...exempt.map((a) => ({ address: T, abi: ERC20, functionName: 'balanceOf', args: [a] }))];
    const res = exempt.length ? await multicallChunked(calls) : [];
    const supply = res[0]?.status === 'success' ? res[0].result : null;
    const wallets = exempt.map((a, i) => {
      const b = res[i + 1]?.status === 'success' ? res[i + 1].result : null;
      return { address: a, isCreator: a.toLowerCase() === launch.deployer.toLowerCase(),
        pct: b === null || !supply ? null : Math.round(Number((b * 1_000_000n) / supply)) / 10_000 };
    }).sort((a, b) => (b.pct ?? -1) - (a.pct ?? -1));
    const holdPct = !exempt.length ? 0 : wallets.some((w) => w.pct === null) ? null : Math.round(wallets.reduce((s, w) => s + w.pct, 0) * 100) / 100;
    exemptOut = { wallets, holdPct };
  }
  const out = {
    isPons: true, factory: PONS.factory, curve: launch.curve, creator: launch.deployer, launchTx: launch.tx, launchBlock: launch.block,
    pairToken: launch.pairToken, phase, phaseName: PHASE[phase] ?? null, creatorTaxBps: launch.creatorTaxBps,
    curveProgressPct: phase === 0 ? await curveProgress(launch).catch(() => null) : null,
    exempt: exemptOut, creatorHistory: history,
  };
  out.findings = ponsFindings(out);
  return out;
}
