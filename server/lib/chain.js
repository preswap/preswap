// On-chain reads for Robinhood Chain (viem over JSON-RPC, batched).
import { createPublicClient, http, defineChain, parseAbi, parseAbiItem, getAddress, decodeAbiParameters, encodeFunctionData } from 'viem';
import { config, CHAIN_ID, V4, MAX_LOG_RANGE, KNOWN_HOOKS } from '../config.js';
import { cached, cacheGet, cacheSet } from './db.js';
import { analyzeBytecode, decodeFlags, ZERO } from './hooks.js';

export const robinhood = defineChain({
  id: CHAIN_ID,
  name: 'Robinhood Chain',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [config.rpcUrl] } },
  contracts: { multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11' } },
});

export const client = createPublicClient({
  chain: robinhood,
  transport: http(config.rpcUrl, { batch: { batchSize: 20, wait: 10 }, retryCount: 6, retryDelay: 700, timeout: 20_000 }),
});

const INITIALIZE = parseAbiItem(
  'event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)');
const SWAP = parseAbiItem(
  'event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)');
const STATE_VIEW = parseAbi([
  'function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)',
  'function getLiquidity(bytes32 poolId) view returns (uint128)',
]);
export const QUOTER = parseAbi([
  'struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }',
  'struct QuoteExactSingleParams { PoolKey poolKey; bool zeroForOne; uint128 exactAmount; bytes hookData; }',
  'function quoteExactInputSingle(QuoteExactSingleParams params) returns (uint256 amountOut, uint256 gasEstimate)',
]);
const ERC20 = parseAbi([
  'function name() view returns (string)', 'function symbol() view returns (string)',
  'function decimals() view returns (uint8)', 'function totalSupply() view returns (uint256)',
  'function owner() view returns (address)',
]);
const SLOT_IMPL = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const SLOT_BEACON = '0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50';

const slotAddr = (v) => (v && BigInt(v) !== 0n ? getAddress('0x' + v.slice(-40)) : null);
const safe = async (p) => { try { return await p; } catch { return null; } };
/**
 * A contract that reverts or has no such function is an answer (null). A node or network failure is not:
 * it throws, so the caller does not cache "no owner / not a proxy" from an outage.
 */
const ANSWER = /ContractFunctionRevertedError|ContractFunctionZeroDataError|AbiDecodingZeroDataError|AbiDecodingDataSizeTooSmallError|PositionOutOfBoundsError/;
export function isAnswer(e) {
  for (let x = e, i = 0; x && i < 8; x = x.cause, i++) if (ANSWER.test(x.name || '')) return true;
  return false;
}
const answerOrThrow = async (p) => { try { return await p; } catch (e) { if (isAnswer(e)) return null; throw e; } };

/** Sourcify verification status (Blockscout API sits behind a bot wall). */
export async function sourcifyStatus(address) {
  const k = `sourcify:${address.toLowerCase()}`;
  const hit = cacheGet(k);
  if (hit !== undefined) return hit;
  let out = { verified: null, match: null };
  try {
    const r = await fetch(`https://sourcify.dev/server/v2/contract/${CHAIN_ID}/${address}`, { signal: AbortSignal.timeout(8000) });
    if (r.status === 404) out = { verified: false, match: null };
    else if (r.ok) { const j = await r.json(); out = { verified: Boolean(j.match), match: j.match ?? null }; }
  } catch { /* unknown */ }
  // definitive answers keep 6h; an outage is retried after a minute instead of reading as "no problem"
  return cacheSet(k, out, out.verified === null ? 60_000 : 6 * 3600_000);
}

/** Contract facts: bytecode scan, proxy slots, owner(), Sourcify. */
export async function inspectContract(address) {
  const addr = getAddress(address);
  const base = await cached(`contract:${addr}`, 10 * 60_000, async () => {
    const [code, impl, beacon, owner] = await Promise.all([
      client.getCode({ address: addr }),
      client.getStorageAt({ address: addr, slot: SLOT_IMPL }),
      client.getStorageAt({ address: addr, slot: SLOT_BEACON }),
      answerOrThrow(client.readContract({ address: addr, abi: ERC20, functionName: 'owner' })),
    ]);
    const bc = analyzeBytecode(code);
    return {
      address: addr, hasCode: bc.size > 0, bytecode: bc,
      proxy: slotAddr(impl) ? { type: 'EIP-1967', implementation: slotAddr(impl) }
        : slotAddr(beacon) ? { type: 'EIP-1967 beacon', beacon: slotAddr(beacon) }
        : bc.minimalProxy ? { type: 'EIP-1167 clone', implementation: getAddress(bc.minimalProxy) } : null,
      owner: owner && owner !== ZERO ? owner : owner === ZERO ? ZERO : null,
    };
  });
  const sourcify = base.hasCode ? await sourcifyStatus(addr) : { verified: null, match: null };
  return { ...base, sourcify, label: KNOWN_HOOKS[addr.toLowerCase()] ?? null };
}

/** Everything about a hook contract a trader should see. */
export async function inspectHook(hook) {
  const decoded = decodeFlags(hook);
  if (decoded.none) return { address: ZERO, none: true, ...decoded };
  const c = await inspectContract(hook);
  return { ...c, ...decoded };
}

/** ERC-20 basics (native currency = address 0). */
export async function tokenInfo(address) {
  if (address.toLowerCase() === ZERO) return { address: ZERO, name: 'Ether', symbol: 'ETH', decimals: 18, native: true };
  const addr = getAddress(address);
  let pendingToken = null;
  const v = await cached(`token:${addr}`, 3600_000, async () => {
    const [name, symbol, decimals, totalSupply] = await Promise.all(
      ['name', 'symbol', 'decimals', 'totalSupply'].map((fn) =>
        answerOrThrow(client.readContract({ address: addr, abi: ERC20, functionName: fn })).catch(() => undefined)));
    // an outage on decimals/totalSupply would skew test sizes and holder shares for an hour: answer, but do not cache
    const out = { address: addr, name: name ?? null, symbol: symbol ?? null, decimals: decimals ?? 18, decimalsRead: decimals !== undefined, totalSupply: totalSupply?.toString() ?? null };
    if (decimals === undefined || totalSupply === undefined) { pendingToken = out; return undefined; }
    return out;
  });
  return v ?? pendingToken;
}

/** Rough block number for a unix timestamp (linear estimate, cached chain anchors). */
async function estimateBlock(ts) {
  const latest = await client.getBlock({ blockTag: 'latest' });
  const g = await cached('block:1', Infinity, async () => {
    const b = await client.getBlock({ blockNumber: 1n });
    return { n: 1, ts: Number(b.timestamp) };
  });
  const rate = (Number(latest.number) - g.n) / (Number(latest.timestamp) - g.ts);
  const est = Number(latest.number) - (Number(latest.timestamp) - ts) * rate;
  return { est: BigInt(Math.max(1, Math.round(est))), latest: latest.number };
}

/** Find the Initialize event of a v4 pool → its PoolKey, block and tx. Found = immutable → cached forever. */
export async function findPoolInit(poolId, createdAtIso) {
  const key = `init:${poolId.toLowerCase()}`;
  return (await cached(key, Infinity, async () => {
    const query = (fromBlock, toBlock) => client.getLogs({
      address: V4.poolManager, event: INITIALIZE, args: { id: poolId }, fromBlock, toBlock,
    });
    let logs = [];
    let latest;
    if (createdAtIso) {
      const ts = Math.floor(new Date(createdAtIso).getTime() / 1000);
      const e = await estimateBlock(ts);
      latest = e.latest;
      const span = 3_000_000n;
      const from = e.est > span ? e.est - span : 0n;
      const to = e.est + span < latest ? e.est + span : latest;
      logs = await query(from, to);
    }
    if (!logs.length) {
      latest ??= await client.getBlockNumber();
      for (let to = latest; to > 0n && !logs.length; to -= MAX_LOG_RANGE + 1n) {
        const from = to > MAX_LOG_RANGE ? to - MAX_LOG_RANGE : 0n;
        logs = await query(from, to);
      }
    }
    if (!logs.length) return undefined; // not cached: a pool may simply not be indexed yet
    const l = logs[0];
    const block = await client.getBlock({ blockNumber: l.blockNumber });
    const tx = await client.getTransaction({ hash: l.transactionHash });
    return {
      poolId, block: Number(l.blockNumber), timestamp: Number(block.timestamp), tx: l.transactionHash,
      creator: tx.from,
      key: {
        currency0: l.args.currency0, currency1: l.args.currency1, fee: Number(l.args.fee),
        tickSpacing: Number(l.args.tickSpacing), hooks: l.args.hooks,
      },
    };
  })) ?? null;
}

/** Live pool state from StateView. */
export async function poolState(poolId) {
  const [slot0, liquidity] = await Promise.all([
    client.readContract({ address: V4.stateView, abi: STATE_VIEW, functionName: 'getSlot0', args: [poolId] }),
    client.readContract({ address: V4.stateView, abi: STATE_VIEW, functionName: 'getLiquidity', args: [poolId] }),
  ]);
  const [sqrtPriceX96, tick, protocolFee, lpFee] = slot0;
  return { sqrtPriceX96: sqrtPriceX96.toString(), tick: Number(tick), protocolFee: Number(protocolFee),
    lpFee: Number(lpFee), liquidity: liquidity.toString() };
}

function hasRevert(e) { for (let x = e; x; x = x.cause) if (x.name === 'ContractFunctionRevertedError' || /execution reverted/i.test(x.details || '')) return true; return false; }
/** Find the innermost revert data in a viem error chain. */
function revertData(e) {
  for (let x = e; x; x = x.cause) { const d = x.raw || (typeof x.data === 'string' ? x.data : null); if (d && d.startsWith('0x')) return d; }
  return null;
}
/**
 * Classify a quoter revert. V4Quoter wraps inner errors in UnexpectedRevertBytes(bytes).
 * kind: 'no-liquidity' (pool cannot fill — not a block), 'hook' (the hook itself reverted), 'revert' (anything else).
 */
export function classifyRevert(data) {
  if (!data) return { kind: 'revert', selector: null };
  let d = data.toLowerCase();
  if (d.startsWith('0x6190b2b0')) { // UnexpectedRevertBytes(bytes): unwrap
    try { d = decodeAbiParameters([{ type: 'bytes' }], '0x' + d.slice(10))[0].toLowerCase(); } catch { /* keep outer */ }
  }
  const sel = d.slice(0, 10);
  if (sel === '0x7a5ed734') return { kind: 'no-liquidity', selector: sel };           // NotEnoughLiquidity(bytes32)
  if (sel === '0x90bfb865') {                                                          // WrappedError(address,bytes4,bytes,bytes)
    try { const [target, inner] = decodeAbiParameters([{ type: 'address' }, { type: 'bytes4' }, { type: 'bytes' }, { type: 'bytes' }], '0x' + d.slice(10));
      return { kind: 'hook', selector: sel, target, hookCall: inner }; } catch { return { kind: 'hook', selector: sel }; }
  }
  return { kind: 'revert', selector: sel.length === 10 ? sel : null };
}

// gas for the fake caller exists only inside the eth_call (state override)
function callerOpts(opts) {
  const account = opts.account ?? randomEoa();
  return { account, ...(opts.gasPrice ? { gasPrice: opts.gasPrice } : {}), stateOverride: [{ address: account, balance: 10n ** 20n }] };
}

/** Simulated exact-input quote through the official V4Quoter (eth_call, nothing is signed). */
export async function quoteSingle(key, zeroForOne, amountIn, opts = {}) {
  try {
    // a realistic caller (random EOA, real gas price) so a hook cannot spot an obvious "from = 0x0" simulation
    const { result } = await client.simulateContract({
      address: V4.quoter, abi: QUOTER, functionName: 'quoteExactInputSingle',
      args: [{ poolKey: key, zeroForOne, exactAmount: BigInt(amountIn), hookData: '0x' }],
      ...callerOpts(opts),
    });
    return { ok: true, amountOut: result[0], gas: result[1] };
  } catch (e) {
    const data = revertData(e);
    // no revert data and not a revert: the RPC refused the call (fees, limits, timeouts). That says nothing about the pool.
    if (!data && !hasRevert(e)) return { ok: false, reason: 'rpc', selector: null, error: 'The chain node did not answer the quote.' };
    const why = classifyRevert(data);
    const msg = why.kind === 'no-liquidity' ? 'Not enough liquidity on this side of the price to fill the trade.'
      : why.kind === 'hook' ? `The hook reverted the swap${why.target ? ` (${why.target})` : ''}.`
      : `Quote reverted${why.selector ? ` (error ${why.selector})` : ''}.`;
    return { ok: false, reason: why.kind, selector: why.selector, error: msg };
  }
}

/** First swaps after pool creation, with the real wallet (tx.from) behind each one. */
export async function earlySwaps(poolId, init, limit = 30) {
  return cached(`early:${poolId.toLowerCase()}:${limit}`, 10 * 60_000, async () => {
    const from = BigInt(init.block);
    const latest = await client.getBlockNumber();
    // first ~2h of blocks is plenty for "launch" swaps; widen if empty
    let logs = [];
    for (const width of [50_000n, 2_000_000n]) {
      const to = from + width < latest ? from + width : latest;
      logs = await client.getLogs({ address: V4.poolManager, event: SWAP, args: { id: poolId }, fromBlock: from, toBlock: to });
      if (logs.length) break;
    }
    logs = logs.slice(0, limit);
    const blocks = new Map();
    await Promise.all([...new Set(logs.map((l) => l.blockNumber))].map(async (n) => {
      blocks.set(n, Number((await client.getBlock({ blockNumber: n })).timestamp));
    }));
    const txs = new Map();
    await Promise.all([...new Set(logs.map((l) => l.transactionHash))].map(async (h) => {
      txs.set(h, (await client.getTransaction({ hash: h })).from);
    }));
    return logs.map((l) => ({
      block: Number(l.blockNumber), tx: l.transactionHash, wallet: txs.get(l.transactionHash),
      secondsAfterLaunch: blocks.get(l.blockNumber) - init.timestamp,
      sameBlockAsLaunch: Number(l.blockNumber) === init.block,
      amount0: l.args.amount0.toString(), amount1: l.args.amount1.toString(), fee: Number(l.args.fee),
    }));
  });
}

/** EIP-7702 delegation + basics for a wallet. */
export async function walletInfo(address) {
  const addr = getAddress(address);
  const [code, balance, nonce] = await Promise.all([
    client.getCode({ address: addr }), client.getBalance({ address: addr }), client.getTransactionCount({ address: addr }),
  ]);
  const bc = analyzeBytecode(code);
  let delegate = null;
  if (bc.eip7702) {
    const target = getAddress(bc.eip7702);
    const c = await inspectContract(target);
    delegate = { address: target, verified: c.sourcify.verified, hasCode: c.hasCode, bytecode: c.bytecode };
  }
  return { address: addr, isContract: bc.size > 0 && !bc.eip7702, eip7702: Boolean(bc.eip7702), delegate,
    balanceWei: balance.toString(), nonce };
}

export const randomEoa = () => getAddress('0x' + [...crypto.getRandomValues(new Uint8Array(20))].map((b) => b.toString(16).padStart(2, '0')).join(''));
// 2× the current price: a real, non-zero gas price that stays above the base fee while it is cached
export const gasPrice = () => cached('gasprice', 30_000, async () => ((await client.getGasPrice()) * 2n).toString()).then(BigInt).catch(() => null);

const ERC20_RW = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function transfer(address to, uint256 amount) returns (bool)',
]);
/**
 * Token-level honeypot test: the pool (holder) sends tokens to a fresh wallet (a buy), then that wallet sends half back (a sell).
 * Runs in eth_simulateV1, nothing is signed. Catches transfer blocks and transfer taxes that a quoter never touches.
 */
export async function tokenTransferTest(token, holder) {
  const T = getAddress(token), H = getAddress(holder);
  const bal = await client.readContract({ address: T, abi: ERC20_RW, functionName: 'balanceOf', args: [H] }).catch(() => null);
  if (bal === null) return { ok: false, skipped: true, error: 'Could not read the pool balance of this token.' };
  if (bal < 1000n) return { ok: false, skipped: true, error: 'The pool holds almost none of this token.' };
  const x = bal / 10_000n > 0n ? bal / 10_000n : 1n; // 0.01% of what the pool holds
  // sell a quarter, keep the rest for the later sells: even a 70% buy tax leaves enough balance, so a later failure is not just "ran out"
  const s = x / 4n > 0n ? x / 4n : 1n;
  const U = randomEoa();
  const call = (from, fn, args) => ({ from, to: T, data: encodeFunctionData({ abi: ERC20_RW, functionName: fn, args }) });
  const calls = [
    call(H, 'transfer', [U, x]),          // 0 buy-side delivery
    call(U, 'balanceOf', [U]),            // 1 received
    call(U, 'balanceOf', [H]),            // 2 holder after buy
    call(U, 'transfer', [H, s]),          // 3 sell-side transfer
    call(U, 'balanceOf', [H]),            // 4 holder after sell
  ];
  let res;
  try {
    const gp = await gasPrice();
    const eth = { balance: '0x56bc75e2d63100000' }; // 100 ETH for gas, in the simulation only
    const g = (k) => ({ ...k, gas: '0x7a120', ...(gp ? { gasPrice: '0x' + gp.toString(16) } : {}) });
    // the node rejects a first block that is not after the head, so start from the head's own clock
    const head = await client.getBlock({ blockTag: 'latest' }).catch(() => null);
    const now = Math.max(Math.floor(Date.now() / 1000), head ? Number(head.timestamp) + 2 : 0);
    const later = x / 64n > 0n ? x / 64n : 1n;
    // the same wallet sells a little more after 1 hour, 1 day and 7 days: catches sells that switch off later
    const jump = (sec) => ({ blockOverrides: { time: '0x' + (now + sec).toString(16) }, calls: [g(call(U, 'transfer', [H, later]))] });
    res = await client.request({ method: 'eth_simulateV1', params: [{ blockStateCalls: [
      { stateOverrides: { [U]: eth, [H]: eth }, blockOverrides: { time: '0x' + now.toString(16) }, calls: calls.map(g) },
      jump(3600), jump(86_400), jump(7 * 86_400),
    ], validation: false }, 'latest'] });
  } catch (e) { if (process.env.DEBUG_SIM) console.error(e.details, JSON.stringify(e.cause?.cause?.data ?? "")); return { ok: false, skipped: true, error: "The RPC could not run the transfer simulation." }; }
  const r = res?.[0]?.calls;
  const laterOk = [1, 2, 3].map((b) => res?.[b]?.calls?.[0]?.status === '0x1');
  if (!r || r.length !== 5) return { ok: false, skipped: true, error: 'Unexpected simulation result.' };
  const ok = (i) => r[i].status === '0x1';
  const num = (i) => (ok(i) && r[i].returnData && r[i].returnData !== '0x' ? BigInt(r[i].returnData.slice(0, 66)) : null);
  const falsy = (i) => ok(i) && r[i].returnData && r[i].returnData.length >= 66 && BigInt(r[i].returnData.slice(0, 66)) === 0n;
  const buyOk = ok(0) && !falsy(0);
  if (!buyOk) return { ok: true, amount: x.toString(), buy: { ok: false }, sell: { ok: false, skipped: true } };
  const got = num(1);
  const buyTaxPct = got === null ? null : Math.max(0, Number(10_000n - (got * 10_000n) / x) / 100);
  const sellOk = ok(3) && !falsy(3);
  const h1 = num(2), h2 = num(4);
  const back = sellOk && h1 !== null && h2 !== null ? h2 - h1 : null;
  const sellTaxPct = back === null ? null : Math.max(0, Number(10_000n - (back * 10_000n) / s) / 100);
  return { ok: true, amount: x.toString(), buy: { ok: true, taxPct: buyTaxPct }, sell: { ok: sellOk, taxPct: sellTaxPct },
    later: sellOk ? { h1: laterOk[0], d1: laterOk[1], d7: laterOk[2] } : null };
}

/**
 * getLogs over a block range that splits itself when the node says "exceeds limit of 10000".
 * Stops at `cap` logs and reports partial=true, so one huge token cannot pin the server.
 */
export async function logsAdaptive(params, fromBlock, toBlock, { cap = 40_000, maxCalls = 80, newestFirst = false } = {}) {
  const out = [];
  let calls = 0, partial = false;
  const stack = [[BigInt(fromBlock), BigInt(toBlock)]];
  while (stack.length) {
    const [a, b] = stack.pop();
    if (a > b) continue;
    const split = (lo, hi) => (newestFirst ? stack.push(lo, hi) : stack.push(hi, lo)); // the last pushed is read first
    if (b - a > MAX_LOG_RANGE) { const mid = b - MAX_LOG_RANGE; split([a, mid - 1n], [mid, b]); continue; }
    // one call can return 10k logs: stop before it, so the cap is a real ceiling on memory
    if (++calls > maxCalls || out.length + 10_000 > cap) { partial = true; break; }
    try {
      out.push(...(await client.getLogs({ ...params, fromBlock: a, toBlock: b })));
    } catch (e) {
      const msg = `${e?.details || ''} ${e?.message || ''}`;
      if (/Too Many|429|rate limit/i.test(msg) && (stack.retries = (stack.retries ?? 0) + 1) <= 6) { await new Promise((r) => setTimeout(r, 1500 * stack.retries)); stack.push([a, b]); calls--; continue; }
      if (/exceeds limit|too many|response size/i.test(msg) && b > a) { const mid = a + (b - a) / 2n; split([a, mid], [mid + 1n, b]); continue; }
      throw e;
    }
  }
  let lowest = null; if (partial && stack.length) lowest = stack.reduce((m, [x, y]) => (m === null || y > m ? y : m), null);
  return { logs: out, partial, calls, unreadUpTo: lowest?.toString() ?? null };
}

/** Multicall in sequential chunks with backoff: the public RPC answers 429 to bursts. */
export async function multicallChunked(contracts, { size = 150 } = {}) {
  const out = [];
  for (let i = 0; i < contracts.length; i += size) {
    const part = contracts.slice(i, i + size);
    let res = null;
    for (let attempt = 0; attempt < 5 && !res; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, 1200 * attempt));
      res = await client.multicall({ contracts: part, batchSize: 0 }).catch(() => null);
      // a whole-chunk rate limit comes back as every call failing with the same transport error
      if (res && res.every((x) => x.status === 'failure' && /Too Many|429|rate/i.test(String(x.error?.details || x.error?.message)))) res = null;
    }
    out.push(...(res ?? part.map(() => ({ status: 'failure' }))));
  }
  return out;
}
