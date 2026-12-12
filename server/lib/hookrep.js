// Hook reputation: how widely a v4 hook is used on Robinhood Chain.
// A background indexer reads every PoolManager Initialize event once (≈200k pools), keeps only one summary row per hook
// (pool count, first and last block), then follows new blocks. Reads are 0 RPC calls.
// Wide use is context, not a safety stamp: a launchpad hook on thousands of pools can still take a cut.
import { parseAbiItem } from 'viem';
import { client } from './chain.js';
import { V4 } from '../config.js';
import { getDb } from './db.js';
import { ZERO } from './hooks.js';

const INITIALIZE = parseAbiItem('event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)');
export const hookIndex = { cursor: null, head: null, running: false, lastError: null, hooks: 0, pools: 0 };

function table() {
  const db = getDb();
  db.exec(`CREATE TABLE IF NOT EXISTS hook_stats (hook TEXT PRIMARY KEY, pools INTEGER NOT NULL, first_block INTEGER NOT NULL, last_block INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS hook_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);`);
  return db;
}

/** Pure: fold a batch of Initialize logs into per-hook rows. */
export function foldLogs(logs) {
  const m = new Map();
  for (const l of logs) {
    const h = String(l.args?.hooks ?? '').toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(h)) continue;
    const b = Number(l.blockNumber);
    const r = m.get(h);
    if (r) { r.pools++; r.first = Math.min(r.first, b); r.last = Math.max(r.last, b); } else m.set(h, { pools: 1, first: b, last: b });
  }
  return m;
}

function save(db, folded, cursor) {
  const up = db.prepare(`INSERT INTO hook_stats (hook, pools, first_block, last_block) VALUES (?, ?, ?, ?)
    ON CONFLICT(hook) DO UPDATE SET pools = pools + excluded.pools, first_block = MIN(first_block, excluded.first_block), last_block = MAX(last_block, excluded.last_block)`);
  db.exec('BEGIN');
  try {
    for (const [h, r] of folded) up.run(h, r.pools, r.first, r.last);
    db.prepare('INSERT OR REPLACE INTO hook_meta (k, v) VALUES (?, ?)').run('cursor', String(cursor));
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

/** Read new Initialize events from the cursor to the head, in windows that shrink on "too many logs" and grow back. */
export async function syncHooks({ maxCalls = 400 } = {}) {
  if (hookIndex.running) return;
  hookIndex.running = true;
  const db = table();
  try {
    let from = BigInt(db.prepare("SELECT v FROM hook_meta WHERE k = 'cursor'").get()?.v ?? '0');
    const head = await client.getBlockNumber();
    hookIndex.head = head.toString();
    let span = 2_000_000n;
    for (let calls = 0; from <= head && calls < maxCalls; calls++) {
      const to = from + span - 1n > head ? head : from + span - 1n;
      let logs;
      try {
        logs = await client.getLogs({ address: V4.poolManager, event: INITIALIZE, fromBlock: from, toBlock: to });
      } catch (e) {
        const msg = `${e?.details || ''} ${e?.message || ''}`;
        if (/exceeds limit|too many|response size/i.test(msg) && span > 1_000n) { span /= 4n; continue; }
        if (/Too Many|429|rate/i.test(msg)) { await new Promise((r) => setTimeout(r, 3000)); continue; }
        throw e;
      }
      save(db, foldLogs(logs), to + 1n);
      from = to + 1n;
      hookIndex.cursor = from.toString();
      // dense ranges come back near the cap: keep the window there; sparse ranges grow it (max 10M, the RPC range limit)
      span = logs.length > 6_000 ? span : logs.length < 1_500 && span < 10_000_000n ? span * 2n : span;
      logs = null;
    }
    const s = db.prepare('SELECT COUNT(*) AS hooks, COALESCE(SUM(pools), 0) AS pools FROM hook_stats').get();
    hookIndex.hooks = Number(s.hooks); hookIndex.pools = Number(s.pools); hookIndex.lastError = null;
  } catch (e) {
    hookIndex.lastError = 'upstream error';
  } finally { hookIndex.running = false; }
}

export function startHookIndex(everyMs = 5 * 60_000) {
  syncHooks().catch(() => {});
  setInterval(() => { syncHooks().catch(() => {}); }, everyMs).unref();
}

/** Is the index caught up enough to answer? (within ~1 day of the head on an L2 with 4 blocks/s ≈ 350k blocks) */
const ready = () => hookIndex.cursor !== null && hookIndex.head !== null && BigInt(hookIndex.head) - BigInt(hookIndex.cursor) < 400_000n;

/** Reputation of one hook (no RPC). */
export function hookReputation(hook) {
  const h = String(hook || '').toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(h) || h === ZERO) return null;
  const db = table();
  if (hookIndex.cursor === null) {
    const c = db.prepare("SELECT v FROM hook_meta WHERE k = 'cursor'").get()?.v;
    if (c) hookIndex.cursor = c;
  }
  if (!ready()) return { indexing: true, cursor: hookIndex.cursor, head: hookIndex.head };
  const row = db.prepare('SELECT pools, first_block, last_block FROM hook_stats WHERE hook = ?').get(h);
  const rank = row ? Number(db.prepare('SELECT COUNT(*) AS n FROM hook_stats WHERE pools > ?').get(row.pools).n) + 1 : null;
  const total = Number(db.prepare('SELECT COUNT(*) AS n FROM hook_stats').get().n);
  return { hook: h, pools: row ? Number(row.pools) : 0, firstBlock: row ? Number(row.first_block) : null, lastBlock: row ? Number(row.last_block) : null,
    rank, totalHooks: total, indexing: false };
}

/** Pure: findings from the reputation. One-off hooks that can change swap amounts deserve a closer look. */
export function reputationFindings(rep, { canChangeAmounts = false } = {}) {
  if (!rep || rep.indexing) return [];
  if (rep.pools <= 1) {
    return [{ level: canChangeAmounts ? 'medium' : 'low', code: 'hook-one-off', title: 'This hook is used by this pool only',
      detail: `No other pool on Robinhood Chain uses this hook${canChangeAmounts ? ', and it can change swap amounts' : ''}. Custom, single-use hooks have no track record, so read its code and the test trades carefully.` }];
  }
  if (rep.pools >= 100) {
    return [{ level: 'info', code: 'hook-widely-used', title: `Shared hook: used by ${rep.pools.toLocaleString('en-US')} pools`,
      detail: 'Usually a launchpad or protocol hook. Wide use is context, not proof of safety — the same hook takes the same cut everywhere.' }];
  }
  return [];
}
