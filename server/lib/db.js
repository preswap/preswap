// Tiny SQLite key/value cache + radar table (node:sqlite, no native deps).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { config } from '../config.js';

let db;
export function getDb(path = config.dbPath) {
  if (db) return db;
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL, exp INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS radar (
      pool TEXT PRIMARY KEY, created_at TEXT, seen_at INTEGER, data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS scans (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, at INTEGER);
    CREATE INDEX IF NOT EXISTS scans_at ON scans(at);
    CREATE INDEX IF NOT EXISTS kv_exp ON kv(exp);
  `);
  // expired cache rows are dead weight: sweep them every 10 minutes
  if (path !== ':memory:') setInterval(() => { try { db.prepare('DELETE FROM kv WHERE exp < ?').run(Date.now()); } catch {} }, 600_000).unref();
  return db;
}

const FOREVER = 8_640_000_000_000;
export function cacheGet(k) {
  const row = getDb().prepare('SELECT v, exp FROM kv WHERE k = ?').get(k);
  if (!row || row.exp < Date.now()) return undefined;
  return JSON.parse(row.v);
}
export function cacheSet(k, v, ttlMs) {
  const exp = ttlMs === Infinity ? FOREVER : Date.now() + ttlMs;
  getDb().prepare('INSERT OR REPLACE INTO kv (k, v, exp) VALUES (?, ?, ?)').run(k, JSON.stringify(v, big), exp);
  return v;
}
export async function cached(k, ttlMs, fn) {
  const hit = cacheGet(k);
  if (hit !== undefined) return hit;
  const v = await fn();
  if (v !== undefined) cacheSet(k, v, ttlMs);
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v, big));
}
// BigInt → string when serialising
export function big(_k, v) { return typeof v === 'bigint' ? v.toString() : v; }

export function logScan(kind) {
  getDb().prepare('INSERT INTO scans (kind, at) VALUES (?, ?)').run(kind, Date.now());
}
let statsCache = null;
export function scanStats() {
  if (statsCache && statsCache.at > Date.now() - 30_000) return statsCache.v;
  const d = getDb();
  const total = d.prepare('SELECT COUNT(*) n FROM scans').get().n;
  const day = d.prepare('SELECT COUNT(*) n FROM scans WHERE at > ?').get(Date.now() - 86_400_000).n;
  const radar = d.prepare('SELECT COUNT(*) n FROM radar').get().n;
  const v = { scansTotal: total, scans24h: day, radarPools: radar };
  statsCache = { at: Date.now(), v };
  return v;
}
