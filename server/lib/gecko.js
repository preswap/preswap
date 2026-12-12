// GeckoTerminal public API (network "robinhood") with cache + gentle rate limiting.
import { config } from '../config.js';
import { cached } from './db.js';

const MIN_GAP_MS = 2200; // public API: stay well under ~30 calls/min
let last = 0;
let chain = Promise.resolve();
let waiting = 0;
const MAX_WAITING = 12; // ~26 s of queue at most; beyond that answer "busy" instead of hanging everyone
export class BusyError extends Error {}

function throttle() {
  if (waiting >= MAX_WAITING) return Promise.reject(new BusyError('busy'));
  waiting++;
  chain = chain.then(async () => {
    waiting--;
    const wait = last + MIN_GAP_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    last = Date.now();
  });
  return chain;
}

export async function gecko(path, ttlMs = 60_000) {
  return cached(`gt:${path}`, ttlMs, async () => {
    await throttle();
    const url = `${config.geckoBase}/networks/${config.geckoNetwork}${path}`;
    const r = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
    if (r.status === 404) return { data: null };
    if (!r.ok) throw new Error(`GeckoTerminal ${r.status}`);
    return r.json();
  });
}

// GeckoTerminal returns some names HTML-escaped ("R&amp;M"); store plain text, the UI escapes once.
const ENT = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&#x27;': "'" };
export const unescapeHtml = (s) => (typeof s === 'string' ? s.replace(/&(amp|lt|gt|quot|#39|#x27);/g, (m) => ENT[m]) : s);
const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

/** Flatten a GeckoTerminal pool + included tokens into what the UI needs. */
export function normalizePool(p, included = []) {
  const inc = new Map(included.map((i) => [i.id, i.attributes]));
  const a = p.attributes;
  const rel = p.relationships || {};
  const tok = (r) => {
    const id = r?.data?.id;
    const t = id ? inc.get(id) : null;
    const address = id ? id.split('_').slice(1).join('_') : null;
    return { address, symbol: unescapeHtml(t?.symbol) ?? null, name: unescapeHtml(t?.name) ?? null, image: t?.image_url && !/missing/.test(t.image_url) ? t.image_url : null };
  };
  const dex = rel.dex?.data?.id ?? null;
  return {
    address: a.address,
    name: unescapeHtml(a.name),
    dex,
    isV4: typeof a.address === 'string' && a.address.length === 66,
    createdAt: a.pool_created_at,
    priceUsd: num(a.base_token_price_usd),
    quotePriceUsd: num(a.quote_token_price_usd),
    fdvUsd: num(a.fdv_usd),
    mcapUsd: num(a.market_cap_usd),
    liquidityUsd: num(a.reserve_in_usd),
    volume24h: num(a.volume_usd?.h24),
    change: { m5: num(a.price_change_percentage?.m5), h1: num(a.price_change_percentage?.h1), h24: num(a.price_change_percentage?.h24) },
    tx24h: a.transactions?.h24 ?? null,
    base: tok(rel.base_token),
    quote: tok(rel.quote_token),
  };
}

export async function tokenPools(token) {
  const j = await gecko(`/tokens/${token.toLowerCase()}/pools?include=base_token,quote_token,dex&page=1`, 120_000);
  if (!j.data) return null;
  return j.data.map((p) => normalizePool(p, j.included));
}

export async function poolById(id) {
  const j = await gecko(`/pools/${id.toLowerCase()}?include=base_token,quote_token,dex`, 60_000);
  if (!j.data) return null;
  return normalizePool(j.data, j.included);
}

export async function newPools() {
  const j = await gecko('/new_pools?include=base_token,quote_token,dex&page=1', 45_000);
  return (j.data || []).map((p) => normalizePool(p, j.included));
}

export async function trendingPools() {
  const j = await gecko('/trending_pools?include=base_token,quote_token,dex&page=1', 120_000);
  return (j.data || []).map((p) => normalizePool(p, j.included));
}

/** USD price of one token (GeckoTerminal), or null. */
export async function tokenPrice(token) {
  const j = await gecko(`/tokens/${token.toLowerCase()}`, 120_000);
  const p = Number(j?.data?.attributes?.price_usd);
  return Number.isFinite(p) && p > 0 ? p : null;
}
