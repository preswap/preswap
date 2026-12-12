// Hookr engine, through the official hookr-sdk (MIT): launch tokens with Hook Blocks, read a Hookr pool's blocks,
// quote and swap through HookrRouter, read and build claims. The SDK only builds call data; the visitor signs in their wallet.
// Every build is simulated from the visitor's own address first, so a call that would revert is never handed out.
import * as hk from 'hookr-sdk';
import { getAddress, parseEther, parseUnits, formatUnits, decodeFunctionResult, toHex, zeroHash, keccak256, toBytes } from 'viem';
import { client, findPoolInit, tokenInfo, gasPrice } from './chain.js';
import { cached } from './db.js';
import { isAddress, isPoolId, ZERO } from './hooks.js';
import { tokenPrice } from './gecko.js';

export const HOOKR = { root: hk.HOOKR_1.contracts.HookrRoot, router: hk.HOOKR_1.contracts.HookrRouter, quoter: hk.HOOKR_1.contracts.HookrQuoter };
export const WETH = '0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73';
const lower = (a) => String(a || '').toLowerCase();
export const isHookrRoot = (hook) => lower(hook) === lower(HOOKR.root);

// release manifest: the SDK checks every contract's runtime code hash on chain before any build
let manifestP = null;
const manifest = () => (manifestP ??= hk.readReleaseManifest(client, hk.HOOKR_1).catch((e) => { manifestP = null; throw e; }));
const pad = hk.defineLaunchpad({ name: 'Preswap', requireRecapture: false });
const launchpad = () => hk.createLaunchpadClient({ client, launchpad: pad });
const ser = (v) => JSON.parse(JSON.stringify(v, (k, x) => (typeof x === 'bigint' ? x.toString() : x)));
const callOut = (c, label, kind) => ({ kind, label, to: getAddress(c.to), data: c.data, value: toHex(c.value ?? 0n) });

async function ethUsd() {
  const p = await tokenPrice(WETH).catch(() => null);
  if (!p || !(p > 100 && p < 100_000)) throw new Error('No live ETH price right now, so the opening price cannot be set. Try again shortly.');
  return p;
}

/** Simulate calls in order from `from` on the live state. Returns the failing step, if any. */
async function simulate(from, calls) {
  const gp = await gasPrice();
  const res = await client.request({ method: 'eth_simulateV1', params: [{ blockStateCalls: [{ calls: calls.map((c) => ({
    from, to: c.to, data: c.data, value: c.value, gas: toHex(30_000_000n), ...(gp ? { gasPrice: toHex(gp) } : {}) })) }], validation: false }, 'latest'] }).catch(() => null);
  if (!res?.[0]?.calls) return { ok: false, error: 'The chain node could not simulate this. Nothing was sent; try again in a moment.' };
  const bad = res[0].calls.findIndex((c) => c.status !== '0x1');
  if (bad >= 0) return { ok: false, step: bad, error: `Step ${bad + 1} (${calls[bad].label}) fails in simulation from your wallet. Nothing was sent.` };
  return { ok: true, gasUsed: res[0].calls.map((c) => BigInt(c.gasUsed).toString()) };
}

// ---------- pool reading ----------

/** Hook Blocks of a pool on Hookr's shared hook, in Hookr's own plain words. null when the pool is not on HookrRoot. */
export async function hookrPool(poolId, key) {
  if (!isPoolId(poolId) || !isHookrRoot(key?.hooks)) return null;
  let pendingPool = null;
  const v = await cached(`hookr:pool:${lower(poolId)}`, 10 * 60_000, async () => {
    const cfg = await client.readContract({ address: HOOKR.root, abi: hk.rootAbi, functionName: 'poolConfig', args: [poolId] });
    const [rules, lane] = await Promise.all([
      client.readContract({ address: cfg.rules, abi: hk.rulesAbi, functionName: 'config', args: [poolId] }),
      client.readContract({ address: HOOKR.root, abi: hk.laneRootAbi, functionName: 'laneOf', args: [poolId] }),
    ]);
    const module = Object.entries(hk.HOOKR_1.rulesModules).find(([, m]) => lower(m.rules) === lower(cfg.rules))?.[0] ?? null;
    const q = lower(cfg.quote) === ZERO ? { symbol: 'ETH', decimals: 18 } : await tokenInfo(cfg.quote).catch(() => ({}));
    let charges = [];
    try {
      charges = neutral([...hk.launchCharges({ chainId: 4663, launchFee: 0n, pools: [{ index: 0, rulesModule: module, quote: { symbol: q.symbol, decimals: q.decimals },
        member: { rules, recapture: { on: Boolean(lane[4]) }, config: { baseLpFeePips: cfg.baseLpFeePips } } }] })]);
    } catch { charges = null; }
    // charges that failed to decode must not be cached as "none" for 10 minutes
    if (charges === null) { pendingPool = ser({ onHookr: true, chargesUnread: true, rulesModule: module, rules: cfg.rules, subject: cfg.subject, quote: cfg.quote, quoteSymbol: q.symbol ?? null, liquidityOwner: cfg.liquidityOwner, baseLpFeePct: cfg.baseLpFeePips / 10_000, maxFeePct: rules.maxFeePips / 10_000, protocolSharePct: rules.protocolShareBps / 100, royaltyTo: rules.royaltyTo, integrator: rules.integrator, recaptureOn: Boolean(lane[4]), gasFloor: lane[6], charges: [] }); return undefined; }
    return ser({ onHookr: true, rulesModule: module, rules: cfg.rules, subject: cfg.subject, quote: cfg.quote, quoteSymbol: q.symbol ?? null,
      liquidityOwner: cfg.liquidityOwner, baseLpFeePct: cfg.baseLpFeePips / 10_000, maxFeePct: rules.maxFeePips / 10_000,
      protocolSharePct: rules.protocolShareBps / 100, royaltyTo: rules.royaltyTo, integrator: rules.integrator,
      recaptureOn: Boolean(lane[4]), gasFloor: lane[6], charges });
  });
  return v ?? pendingPool;
}

// the site does not name the launch protocol: its SDK's own wording says "Hookr", the page says "the protocol"
export const neutral = (list) => list.map((c) => String(c).replace(/^Hookr/, 'The protocol').replace(/Hookr's/g, "the protocol's").replace(/Hookr/g, 'the protocol'));

/** Pure: findings for the page from a Hookr pool's frozen blocks. */
export function hookrFindings(h) {
  if (!h?.onHookr) return [];
  const out = [{ level: 'info', code: 'hookr-pool', title: 'Shared launch hook: the Launch Blocks are frozen at launch',
    detail: `This pool runs on a shared launch hook (rules module "${h.rulesModule ?? 'unknown'}"). Its charges below were set when it opened and nobody can change them, the protocol included.` }];
  const first = (rx) => { for (const c of h.charges ?? []) { const m = c.match(rx); if (m) return { pct: Number(m[1]), line: c }; } return null; };
  const cut = first(/^Creator cut:\s*([\d.]+)%/i);
  if (cut && cut.pct >= 5) out.push({ level: 'medium', code: 'hookr-creator-cut', title: 'High creator cut on every trade', detail: cut.line });
  const exit = first(/^Exit Clock:\s*([\d.]+)%/i);
  if (exit && exit.pct >= 10) out.push({ level: 'medium', code: 'hookr-exit-clock', title: `Selling soon after buying costs up to ${exit.pct}%`, detail: exit.line });
  const lock = (h.charges ?? []).find((c) => /sells?\b[^.]*\block/i.test(c));
  if (lock) out.push({ level: 'medium', code: 'hookr-sell-lock', title: 'Sells are locked for a while after launch', detail: lock });
  return out;
}

// ---------- launch ----------

const NAME_RX = /^[\p{L}\p{N} .'&!?-]{1,32}$/u;
const SYMBOL_RX = /^[A-Za-z0-9]{1,11}$/;

/** Plan a new token launch with Hook Blocks for `account`, simulate it, and return the calls to sign plus every charge. */
export async function planLaunch(input) {
  const { account, name, symbol, tagline = '', devBuyEth = '0', creatorCutBps = 0, walletCapBps = 0, sandwichGuard = true, exitClock = true, recapture = true, marketCapUsd } = input || {};
  if (!isAddress(account)) return { error: 'Connect a wallet first.' };
  if (!NAME_RX.test(String(name || '').trim())) return { error: 'Name: 1 to 32 letters, numbers or spaces.' };
  if (!SYMBOL_RX.test(String(symbol || ''))) return { error: 'Symbol: 1 to 11 letters or numbers.' };
  if (Buffer.byteLength(String(tagline)) > 160) return { error: 'Tagline: at most 160 bytes.' };
  const cut = Number(creatorCutBps), cap = Number(walletCapBps);
  if (!Number.isInteger(cut) || cut < 0 || cut > 500 || cut % 10) return { error: 'Creator cut: 0% to 5%, in 0.1% steps.' };
  if (!Number.isInteger(cap) || (cap !== 0 && (cap < 10 || cap > 1000 || cap % 10))) return { error: 'Wallet cap: off, or 0.1% to 10% of supply in 0.1% steps.' };
  let devBuy;
  try { devBuy = parseEther(String(devBuyEth || '0')); } catch { return { error: 'Dev buy: enter an ETH amount.' }; }
  if (devBuy < 0n || devBuy > parseEther('5')) return { error: 'Dev buy: 0 to 5 ETH.' };
  const mc = marketCapUsd === undefined || marketCapUsd === '' ? undefined : Number(marketCapUsd);
  if (mc !== undefined && !(mc >= 5_000 && mc <= 10_000_000)) return { error: 'Starting market cap: $5,000 to $10,000,000.' };

  const user = getAddress(account);
  const quoteUsd = await ethUsd().catch(() => null);
  if (!quoteUsd) return { error: 'No live ETH price right now, so the opening price cannot be set. Try again shortly.' };
  const coreBlocks = {};
  if (!sandwichGuard) coreBlocks.sandwichGuard = null;
  if (!exitClock) coreBlocks.exitClock = null;
  const req = {
    account: user, name: String(name).trim(), symbol: String(symbol).toUpperCase(), quoteUsd, ...(mc ? { marketCapUsd: mc } : {}),
    ...(tagline ? { tagline: String(tagline) } : {}),
    // a fresh salt per wallet+name+10 minutes: planning twice gives the same address, a later relaunch gets its own
    salt: keccak256(toBytes(`${lower(user)}:${name}:${symbol}:${Math.floor(Date.now() / 600_000)}`)),
    recapture: Boolean(recapture), coreBlocks,
    // the creator's cut goes straight to the creator's wallet (default would be the launcher contract as liquidity owner)
    ...(cut ? { creatorCut: { buyBps: cut, sellBps: cut, recipient: user } } : {}),
    ...(cap ? { walletCapBps: cap } : {}),
    ...(devBuy > 0n ? { devBuy: { quoteIn: devBuy } } : {}),
  };
  let planned;
  try { planned = await launchpad().plan(req); } catch (e) {
    if (e instanceof hk.LaunchApprovalsRequiredError) return { error: 'This launch needs token approvals first, which this page does not handle yet.' };
    // SDK validation text helps the creator fix the form; strip URLs and anything past the first line (RPC errors can carry endpoints)
    const msg = String(e?.shortMessage || e?.message || '').split('\n')[0].replace(/https?:\/\/\S+/g, '[url]').slice(0, 200);
    console.error(new Date().toISOString(), 'launch-plan', msg);
    return { error: /^[\w\s.,:;'()%/<>=-]+$/.test(msg) && msg ? `The launch contract refused this launch: ${msg}` : 'The launch contract refused this launch. Check the settings and try again.' };
  }
  const bal = await client.getBalance({ address: user });
  const need = planned.launch.value ?? 0n;
  if (bal < need) return { error: `Not enough ETH: the launch sends ${formatUnits(need, 18)} ETH and you have ${formatUnits(bal, 18)}.` };
  const calls = [...planned.approvals.map((a, i) => callOut(a, `Approval ${i + 1}`, 'approve')), callOut(planned.launch, 'Launch the token and open its pool', 'launch')];
  const sim = await simulate(user, calls);
  if (!sim.ok) return { error: sim.error };
  return {
    ok: true, chainId: 4663, from: user, tokenAddress: planned.tokenAddress, name: req.name, symbol: req.symbol,
    launchFeeEth: formatUnits(planned.launchFee ?? 0n, 18), sendsEth: formatUnits(need, 18), devBuyEth: formatUnits(devBuy, 18),
    devBuyTokens: planned.devBuySubjectOut ? formatUnits(planned.devBuySubjectOut, 18) : null,
    ethUsd: quoteUsd, charges: neutral([...hk.launchCharges(planned)]), steps: calls, gasUsed: sim.gasUsed,
  };
}

// ---------- swap on a Hookr pool ----------

/** Pure: seconds in a "sells lock for …" rule, or null when no duration can be read (then nothing is excused). */
export function lockSeconds(text) {
  const m = String(text ?? '').match(/(\d+(?:\.\d+)?)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d)\b/i);
  if (!m) return null;
  const u = m[2].toLowerCase()[0];
  return Math.round(Number(m[1]) * (u === 'd' ? 86400 : u === 'h' ? 3600 : u === 'm' ? 60 : 1));
}
/** Pure: is a failed sell-back explained by a lock that is still running? */
export function lockStillOn(text, poolCreatedSec, nowSec) {
  const s = lockSeconds(text);
  return s != null && Number.isFinite(poolCreatedSec) && nowSec < poolCreatedSec + s;
}

/** Quote and build a swap through HookrRouter (exact input), simulated from the visitor's wallet. */
export async function prepareHookrSwap({ poolId, side, amount, from, slippageBps = 100, tokenAddr }) {
  if (!isPoolId(poolId)) return { error: 'Not a v4 pool id.' };
  if (!isAddress(from)) return { error: 'Connect a wallet first.' };
  const init = await findPoolInit(poolId);
  if (!init || !isHookrRoot(init.key.hooks)) return { error: 'This pool is not on the shared launch hook.' };
  const key = init.key;
  const info = await hookrPool(poolId, key);
  const token = lower(info?.subject ?? tokenAddr);
  if (token !== lower(key.currency0) && token !== lower(key.currency1)) return { error: 'Could not tell which side of this pool is the token. Nothing was built.' };
  const quote = token === lower(key.currency0) ? key.currency1 : key.currency0;
  const tin = side === 'buy' ? quote : (token === lower(key.currency0) ? key.currency0 : key.currency1);
  const tout = side === 'buy' ? (token === lower(key.currency0) ? key.currency0 : key.currency1) : quote;
  const zeroForOne = lower(tin) === lower(key.currency0);
  const nativeIn = lower(tin) === ZERO, nativeOut = lower(tout) === ZERO;
  const [iin, iout] = await Promise.all([nativeIn ? { decimals: 18, symbol: 'ETH' } : tokenInfo(tin), nativeOut ? { decimals: 18, symbol: 'ETH' } : tokenInfo(tout)]);
  if (iin.decimals === undefined || iout.decimals === undefined || iin.decimalsRead === false || iout.decimalsRead === false) return { error: 'Could not read token decimals right now.' };
  let amountIn;
  try { amountIn = parseUnits(String(amount), iin.decimals); } catch { return { error: 'Enter a valid amount.' }; }
  if (amountIn <= 0n) return { error: 'Enter an amount above zero.' };
  const user = getAddress(from);
  const m = await manifest();
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
  const base = { key, zeroForOne, amountSpecified: -amountIn, amountBound: 1n,
    sqrtPriceLimitX96: zeroForOne ? hk.MIN_SQRT_PRICE_LIMIT : hk.MAX_SQRT_PRICE_LIMIT, recipient: user, deadline };
  const qc = hk.buildQuote(m, base, user);
  let out;
  try {
    const { data } = await client.call({ account: user, to: qc.to, data: qc.data, value: qc.value });
    out = decodeFunctionResult({ abi: hk.quoterAbi, functionName: 'quote', data }).outputAmount;
  } catch { return { error: 'The pool\'s quoter refused this trade from your wallet. Nothing was sent.' }; }
  if (!out || out <= 0n) return { error: 'The quote returned nothing for this amount.' };
  const minOut = (out * BigInt(10_000 - slippageBps)) / 10_000n;
  const steps = [];
  const allow = hk.swapAllowance(m, base);
  if (allow) {
    const cur = await client.readContract({ address: allow.token, abi: [{ type: 'function', name: 'allowance', stateMutability: 'view', inputs: [{ type: 'address' }, { type: 'address' }], outputs: [{ type: 'uint256' }] }], functionName: 'allowance', args: [user, allow.spender] });
    if (cur < allow.amount) for (const a of hk.buildApprovals(m, allow, cur)) steps.push(callOut(a, `Allow the launch router to spend ${formatUnits(allow.amount, iin.decimals)} ${iin.symbol ?? ''}`.trim(), 'approve'));
  }
  steps.push(callOut(hk.buildSwap(m, { ...base, amountBound: minOut }), `${side === 'buy' ? 'Buy' : 'Sell'} through the launch router`, 'swap'));
  const sim = await simulate(user, steps);
  if (!sim.ok) return { error: sim.error };
  // a buy must be sellable from this wallet too: sell the minimum it receives straight back, in the same simulated state
  let sellBack = null;
  if (side === 'buy' && !nativeOut) {
    const back = { key, zeroForOne: !zeroForOne, amountSpecified: -minOut, amountBound: 1n,
      sqrtPriceLimitX96: !zeroForOne ? hk.MIN_SQRT_PRICE_LIMIT : hk.MAX_SQRT_PRICE_LIMIT, recipient: user, deadline };
    const backSteps = [];
    const ba = hk.swapAllowance(m, back);
    if (ba) for (const a of hk.buildApprovals(m, ba, 0n)) backSteps.push(callOut(a, 'Approve the sell-back (simulation only)', 'approve'));
    backSteps.push(callOut(hk.buildSwap(m, back), 'Sell it back (simulation only)', 'swap'));
    const sb = await simulate(user, [...steps, ...backSteps]);
    if (!sb.ok && sb.step === undefined) return { error: sb.error };
    if (!sb.ok) {
      // a pool that locks sells for a while is told apart from one that never lets you out
      const lock = (info?.charges ?? []).find((c) => /sells?\b[^.]*\block/i.test(c));
      // the lock only explains the failure while it is still running; after that it is a pool you cannot leave
      if (!lock || !lockStillOn(lock, init.timestamp, Math.floor(Date.now() / 1000))) return { refused: true, error: 'Preswap will not route this buy: selling it back failed in a simulation from your wallet.', reasons: ['Selling right after buying reverted in a simulation from your wallet.'] };
      sellBack = `Selling right after buying fails in simulation. This pool's rules say: ${lock}`;
    }
  }
  // pools with arbitrage recapture must carry the lane's gas floor plus their own: estimate + a sixth (SDK rule)
  const swapGas = BigInt(sim.gasUsed.at(-1));
  // the lane's gas floor is read fresh at build time (it can be raised): a stale floor reverts with InsufficientLaneGas
  const lane = await client.readContract({ address: HOOKR.root, abi: hk.laneRootAbi, functionName: 'laneOf', args: [poolId] }).catch(() => null);
  const floor = BigInt(lane?.[6] ?? info?.gasFloor ?? 0);
  steps.at(-1).gas = toHex(hk.sendGasLimit(swapGas + swapGas / 6n > floor ? swapGas + swapGas / 6n : floor + swapGas / 6n, floor, 4663));
  return { ok: true, engine: 'hookr', chainId: 4663, from: user, side, poolId, router: HOOKR.router,
    tokenIn: { symbol: iin.symbol, amount: formatUnits(amountIn, iin.decimals) }, tokenOut: { symbol: iout.symbol },
    expectedOut: formatUnits(out, iout.decimals), minOut: formatUnits(minOut, iout.decimals), slippageBps, charges: info?.charges ?? [], sellBack, steps };
}

// ---------- claims ----------

/** Fees a wallet can claim on a Hookr pool's rules (creator royalty, integrator share, recapture rebate). */
export async function hookrClaims(poolId, account) {
  if (!isAddress(account) || !isPoolId(poolId)) return { error: 'Need a pool id and a wallet.' };
  const init = await findPoolInit(poolId);
  if (!init || !isHookrRoot(init.key.hooks)) return { error: 'This pool is not on the shared launch hook.' };
  const cfg = await client.readContract({ address: HOOKR.root, abi: hk.rootAbi, functionName: 'poolConfig', args: [poolId] });
  const user = getAddress(account);
  const currencies = [...new Set([init.key.currency0, init.key.currency1].map(getAddress))];
  const owed = await Promise.all(currencies.map((c) => client.readContract({ address: cfg.rules, abi: hk.rulesAbi, functionName: 'claimable', args: [c, user] }).catch(() => 0n)));
  const rows = await Promise.all(currencies.map(async (c, i) => {
    const t = lower(c) === ZERO ? { symbol: 'ETH', decimals: 18 } : await tokenInfo(c).catch(() => ({ symbol: null, decimals: 18 }));
    return { currency: c, symbol: t.symbol, amount: formatUnits(owed[i], t.decimals ?? 18), raw: owed[i].toString(),
      call: owed[i] > 0n ? { kind: 'claim', label: `Claim ${t.symbol ?? 'fees'}`, to: getAddress(cfg.rules), value: '0x0',
        data: (await import('viem')).encodeFunctionData({ abi: hk.rulesAbi, functionName: 'claim', args: [c] }) } : null };
  }));
  return { ok: true, rules: cfg.rules, claims: rows };
}
