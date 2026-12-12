// HTTP server: JSON API + static site. One process, no framework.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, extname, normalize } from 'node:path';
import { config, ROOT } from './config.js';
import { big, logScan, scanStats, getDb } from './lib/db.js';
import { scan, launchBuyers, deepScan } from './lib/scan.js';
import { sizeCurve } from './lib/sizes.js';
import { prepareAnySwap } from './lib/swap.js';
import { quickCheck } from './lib/quick.js';
import { planLaunch, hookrClaims } from './lib/hookr.js';
import { walletInfo } from './lib/chain.js';
import { isAddress } from './lib/hooks.js';
import { radarList, radarState, startRadar } from './lib/radar.js';
import { BusyError } from './lib/gecko.js';
import { sep } from 'node:path';
import { client } from './lib/chain.js';

const WEB = join(ROOT, 'web');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json', '.jpg': 'image/jpeg', '.xml': 'application/xml; charset=utf-8' };
// the public URL lives only in .env (SITE_URL): pages carry a %SITE_URL% placeholder
const SUBST = new Set(['.html', '.txt', '.xml', '.webmanifest']);
const siteUrl = () => String(config.siteUrl || '').replace(/\/+$/, '');

// per-IP token bucket for the API (chain calls are not free)
const buckets = new Map();
// IPv6 clients rotate inside a /64, so they share one bucket
const bucketKey = (ip) => { const v = String(ip).replace(/^::ffff:/, ''); return v.includes(':') ? v.split(':').slice(0, 4).join(':') + '::/64' : v; };
function allow(rawIp, cost = 1) {
  const ip = bucketKey(rawIp);
  const now = Date.now();
  const b = buckets.get(ip) ?? { t: 30, at: now };
  b.t = Math.min(30, b.t + ((now - b.at) / 1000) * 0.5);
  b.at = now;
  if (b.t < cost) { buckets.set(ip, b); return false; }
  b.t -= cost;
  buckets.set(ip, b);
  return true;
}
setInterval(() => { const cut = Date.now() - 600_000; for (const [k, v] of buckets) if (v.at < cut) buckets.delete(k); }, 300_000).unref();

const SEC = {
  'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin',
  'x-frame-options': 'DENY', 'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'content-security-policy': "default-src 'self'; img-src 'self' data: https:; style-src 'self'; script-src 'self'; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SEC, ...headers });
  res.end(body);
}
const json = (res, status, obj, maxAge = 0, extra = {}) =>
  send(res, status, JSON.stringify(obj, big), { 'content-type': 'application/json; charset=utf-8',
    'cache-control': maxAge ? `public, max-age=${maxAge}` : 'no-store', ...extra });

let health = null;
let heavy = 0; // scans/launch reads running right now, across all users
const MAX_HEAVY = 4;
const PER_IP = 3; // the quick answer, the scan and its deep check may overlap
const perIp = new Map();
const inflight = new Map(); // de-duplicate identical concurrent scans
function once(key, fn) {
  if (!inflight.has(key)) inflight.set(key, fn().finally(() => inflight.delete(key)));
  return inflight.get(key);
}

async function api(req, res, url) {
  // trust X-Real-IP only from the local reverse proxy (nginx on the same host)
  const peer = req.socket.remoteAddress;
  const fromProxy = peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1';
  const ip = (config.trustProxy && fromProxy && req.headers['x-real-ip']) || peer;
  const p = url.pathname;
  if (p === '/api/health') {
    if (!health || health.at < Date.now() - 5000) health = { at: Date.now(), block: await client.getBlockNumber().catch(() => null) };
    // raw upstream error text can carry a keyed RPC URL: expose only that something failed
    return json(res, 200, { ok: true, block: health.block?.toString() ?? null, radar: { ...radarState, lastError: radarState.lastError ? 'upstream error' : null } });
  }
  // wallet actions: POST with a small JSON body (the wallet address stays out of URLs and access logs)
  if (p === '/api/swap' || p === '/api/launch-plan' || p === '/api/claims') {
    if (req.method !== 'POST') return json(res, 405, { error: 'Use POST.' }, 0, { allow: 'POST' });
    if (req.headers['sec-fetch-site'] === 'cross-site') return json(res, 403, { error: 'Cross-site requests are not allowed.' });
    if (!/^application\/json/i.test(req.headers['content-type'] || '')) return json(res, 415, { error: 'Send JSON.' });
    if (!allow(ip, 3)) return json(res, 429, { error: 'Slow down a little — try again in a few seconds.' });
    let body;
    try { body = await readJson(req, 4096); } catch (e) { return json(res, e.status || 400, { error: e.message || 'Bad JSON.' }, 0, e.status === 413 ? { connection: 'close' } : {}); }
    const who = bucketKey(ip);
    if ((perIp.get(who) || 0) >= PER_IP) return json(res, 429, { error: 'Your previous request is still running.' }, 0, { 'retry-after': '5' });
    // building a trade runs a full pool check: it shares the global cap with scans
    if (heavy >= MAX_HEAVY) return json(res, 503, { error: 'Busy checking other tokens. Try again in a few seconds.' }, 0, { 'retry-after': '5' });
    heavy++;
    perIp.set(who, (perIp.get(who) || 0) + 1);
    try {
      const out = p === '/api/swap' ? await prepareAnySwap({ poolId: body.poolId, side: body.side, amount: body.amount, from: body.from, slippageBps: Number(body.slippageBps ?? 100) })
        : p === '/api/launch-plan' ? await planLaunch(body)
        : await hookrClaims(body.poolId, body.account);
      return json(res, out?.error && !out.refused ? 422 : 200, out);
    } finally { heavy--; const n = (perIp.get(who) || 1) - 1; if (n > 0) perIp.set(who, n); else perIp.delete(who); }
  }
  if (p === '/api/stats') return json(res, 200, scanStats(), 30);
  if (p === '/api/radar') return json(res, 200, { updated: radarState.lastRun, minLiquidityUsd: config.radarMinLiq, pools: radarList(40) }, 15);
  if (p === '/api/config') return json(res, 200, { siteUrl: config.siteUrl, explorer: config.explorer, chainId: 4663 }, 300);

  const q = (url.searchParams.get('q') || '').trim();
  if (!/^0x[0-9a-fA-F]{40}([0-9a-fA-F]{24})?$/.test(q)) return json(res, 400, { error: 'Paste a 0x address (42 chars) or a v4 pool id (66 chars).' });
  // heavy reads only for our own page: a third-party page cannot make visitors' browsers fire them
  const heavyRoute = p === '/api/scan' || p === '/api/launch' || p === '/api/deep' || p === '/api/sizes' || p === '/api/quick';
  if (heavyRoute && req.headers['sec-fetch-site'] === 'cross-site') return json(res, 403, { error: 'Cross-site requests are not allowed.' });
  if (!allow(ip, p === '/api/deep' ? 6 : p === '/api/scan' || p === '/api/sizes' ? 3 : 2)) return json(res, 429, { error: 'Slow down a little — try again in a few seconds.' });

  if (heavyRoute) {
    // the size simulator also takes one custom dollar size (1 to 1,000,000)
    const usdRaw = p === '/api/sizes' ? url.searchParams.get('usd') : null;
    const usd = usdRaw && /^\d{1,7}(\.\d{1,2})?$/.test(usdRaw) && Number(usdRaw) >= 1 ? Math.min(1_000_000, Number(usdRaw)) : null;
    if (usdRaw && usd === null) return json(res, 400, { error: 'Size must be a dollar amount between 1 and 1,000,000.' });
    const key = `${p}:${q.toLowerCase()}:${usd ?? ''}`;
    const who = bucketKey(ip);
    if (!inflight.has(key) && heavy >= MAX_HEAVY) return json(res, 503, { error: 'Busy checking other tokens. Try again in a few seconds.' }, 0, { 'retry-after': '5' });
    // one visitor cannot hold every slot: at most PER_IP new heavy reads of their own at a time
    if (!inflight.has(key) && (perIp.get(who) || 0) >= PER_IP) return json(res, 429, { error: 'Your previous check is still running. Wait for it to finish.' }, 0, { 'retry-after': '5' });
    if (p === '/api/scan' || p === '/api/launch') logScan(p === '/api/scan' ? 'scan' : 'launch');
    const fn = p === '/api/scan' ? scan : p === '/api/quick' ? quickCheck : p === '/api/deep' ? deepScan : p === '/api/sizes' ? (x) => sizeCurve(x, usd) : launchBuyers;
    const run = () => { heavy++; perIp.set(who, (perIp.get(who) || 0) + 1);
      return fn(q).finally(() => { heavy--; const n = (perIp.get(who) || 1) - 1; if (n > 0) perIp.set(who, n); else perIp.delete(who); }); };
    return json(res, 200, await once(key, run));
  }
  if (p === '/api/wallet') {
    if (!isAddress(q)) return json(res, 400, { error: 'Paste a wallet address (0x… 42 chars).' });
    logScan('wallet');
    return json(res, 200, await walletInfo(q));
  }
  return json(res, 404, { error: 'Not found' });
}

async function staticFile(req, res, url) {
  // the browser shares the pure hook decoder with the server (single source of truth)
  if (url.pathname === '/js/hooks.js') {
    return send(res, 200, await readFile(join(ROOT, 'server/lib/hooks.js')), { 'content-type': TYPES['.js'], 'cache-control': 'public, max-age=300' });
  }
  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch { return send(res, 400, 'Bad request'); }
  if (rel.endsWith('/')) rel += 'index.html';
  const file = normalize(join(WEB, rel));
  if (file !== WEB && !file.startsWith(WEB + sep)) return send(res, 403, 'Forbidden');
  try {
    let f = file;
    let s = await stat(f).catch(() => null);
    if (!s && !extname(f)) { f += '.html'; s = await stat(f).catch(() => null); }
    if (!s || !s.isFile()) {
      const nf = await readFile(join(WEB, '404.html')).catch(() => 'Not found');
      return send(res, 404, nf, { 'content-type': TYPES['.html'] });
    }
    const ext = extname(f);
    const versioned = url.searchParams.has('v');
    let body = await readFile(f);
    if (SUBST.has(ext)) body = body.toString('utf8').split('%SITE_URL%').join(siteUrl());
    send(res, 200, body, { 'content-type': TYPES[ext] || 'application/octet-stream',
      'cache-control': ext === '.html' ? 'no-cache' : versioned || ext === '.woff2' ? 'public, max-age=31536000, immutable' : 'public, max-age=300' });
  } catch {
    send(res, 500, 'Server error');
  }
}

export function createApp() {
  return createServer(async (req, res) => {
    let url;
    try { url = new URL(req.url, 'http://local'); } catch { return send(res, 400, 'Bad request'); }
    try {
      const POSTS = new Set(['/api/swap', '/api/launch-plan', '/api/claims']);
      if (req.method !== 'GET' && req.method !== 'HEAD' && !(req.method === 'POST' && POSTS.has(url.pathname))) return send(res, 405, 'Method not allowed');
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      return await staticFile(req, res, url);
    } catch (e) {
      if (e instanceof BusyError) { if (!res.headersSent) json(res, 503, { error: 'Busy right now. Try again in a few seconds.' }, 0, { 'retry-after': '5' }); return; }
      console.error(new Date().toISOString(), url.pathname, e?.shortMessage || e?.message);
      if (!res.headersSent) json(res, 502, { error: 'Upstream data source failed. Try again shortly.' });
    }
  });
}

// a stray rejection must never take the whole site down
process.on('unhandledRejection', (e) => console.error(new Date().toISOString(), 'unhandled', e?.shortMessage || e?.message || e));

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('index.js')) {
  getDb();
  createApp().listen(config.port, config.host, () => {
    console.log(`ready on http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}`);
    if (process.env.RADAR !== 'off') startRadar();
  });
}

/** Read a small JSON body (POST). Rejects bodies over `max` bytes. */
function readJson(req, max) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    let over = false;
    req.on('data', (c) => { if (over) return; size += c.length; if (size > max) { over = true; chunks.length = 0; reject(Object.assign(new Error('Request too large.'), { status: 413 })); } else chunks.push(c); });
    req.on('end', () => { if (over) return; try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(); resolve(v); } catch { reject(Object.assign(new Error('Bad JSON.'), { status: 400 })); } });
    req.on('error', reject);
  });
}
