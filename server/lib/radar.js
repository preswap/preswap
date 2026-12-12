// Launch Radar: polls new Robinhood Chain pools, drops junk, tags each v4 pool's hook.
import { getDb } from './db.js';
import { newPools } from './gecko.js';
import { analyzeV4, gradeOf, failed } from './scan.js';
import { config } from '../config.js';

let running = false;
const capRadar = (g) => (g.letter === 'A' ? { ...g, letter: 'B', capped: true } : g);

export const radarState = { lastRun: null, lastError: null, lastAdded: 0 };

export async function radarTick() {
  if (running) return;
  running = true;
  try {
    const pools = await newPools();
    const db = getDb();
    const exists = db.prepare('SELECT 1 FROM radar WHERE pool = ?');
    const ins = db.prepare('INSERT OR REPLACE INTO radar (pool, created_at, seen_at, data) VALUES (?, ?, ?, ?)');
    let added = 0;
    for (const p of pools) {
      if (p.liquidityUsd === null || p.liquidityUsd < config.radarMinLiq) continue; // spoof / dust pools
      if (exists.get(p.address)) continue;
      let v4 = null;
      if (p.isV4) v4 = await analyzeV4(p.address, p, { withFeeTest: false }).catch((e) => { console.error('[radar]', e?.shortMessage || e?.message); return { error: 'read failed', findings: [failed('A chain read failed.')] }; });
      if (v4?.error) continue; // retry on the next tick instead of storing a half result
      const findings = (v4?.findings ?? []);
      const row = {
        // the radar runs no trade test, so it never hands out an A: the best it can say is "no code risks found"
        pool: p, grade: capRadar(gradeOf(findings)), flagsOnly: true, findings: findings.map(({ level, code, title }) => ({ level, code, title })),
        hook: v4?.hook ? { address: v4.hook.address, none: Boolean(v4.hook.none), flags: v4.hook.flags?.map((f) => f.key) ?? [],
          label: v4.hook.label ?? null, verified: v4.hook.sourcify?.verified ?? null, proxy: Boolean(v4.hook.proxy) } : null,
        fee: v4?.init?.key?.fee ?? null,
      };
      ins.run(p.address, p.createdAt, Date.now(), JSON.stringify(row));
      added++;
    }
    radarState.lastRun = new Date().toISOString();
    db.prepare('DELETE FROM radar WHERE seen_at < ?').run(Date.now() - 3 * 86_400_000);
    radarState.lastError = null;
    radarState.lastAdded = added;
  } catch (e) {
    radarState.lastError = e.message;
  } finally {
    running = false;
  }
}

export function radarList(limit = 40) {
  return getDb().prepare('SELECT data FROM radar ORDER BY created_at DESC LIMIT ?').all(limit).map((r) => { const d = JSON.parse(r.data); return { ...d, grade: capRadar(d.grade), flagsOnly: true }; });
}

export function startRadar() {
  radarTick();
  return setInterval(radarTick, config.radarInterval * 1000);
}
