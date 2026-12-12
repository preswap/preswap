// Preswap client: the same checks as https://preswap.cloud, from Node or a terminal.
// Read-only. It sends the address you pass to the Preswap API and nothing else.
export const DEFAULT_API = 'https://preswap.cloud';

const ADDR = /^0x[0-9a-fA-F]{40}$/;
const POOL = /^0x[0-9a-fA-F]{64}$/;

/** Pull a token address or v4 pool id out of an address, a GeckoTerminal / DexScreener / explorer link, or text. */
export function parseTarget(input) {
  const s = String(input ?? '').trim();
  if (ADDR.test(s) || POOL.test(s)) return s;
  const pool = s.match(/0x[0-9a-fA-F]{64}/);
  if (pool) return pool[0];
  const addr = s.match(/0x[0-9a-fA-F]{40}/);
  if (addr) return addr[0];
  throw new Error('Pass a token address (0x + 40 hex), a v4 pool id (0x + 64 hex) or a link that contains one.');
}

async function get(path, q, { api = DEFAULT_API, timeoutMs = 120000, fetchImpl = globalThis.fetch } = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('This needs Node 18 or newer (global fetch).');
  const url = `${api.replace(/\/+$/, '')}${path}?q=${encodeURIComponent(q)}`;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { headers: { accept: 'application/json', 'user-agent': 'preswap-cli' }, signal: ctl.signal });
    let body;
    try { body = await res.json(); } catch { body = null; }
    if (!res.ok) throw new Error(body?.error || `Preswap API answered ${res.status}`);
    return body;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(`No answer within ${Math.round(timeoutMs / 1000)} s.`);
    throw e;
  } finally { clearTimeout(timer); }
}

/** First answers in a few seconds: can you sell it back, tax, owner/creator share, liquidity. Tokens only. */
export const quick = (target, opts) => get('/api/quick', parseTarget(target), opts);
/** The full check: every pool, its hook, a simulated buy and sell, token code switches, and an A–F grade. */
export const check = (target, opts) => get('/api/scan', parseTarget(target), opts);
/** EIP-7702 delegation check for a wallet address. */
export async function wallet(address, opts) {
  const a = String(address ?? '').trim();
  if (!ADDR.test(a)) throw new Error('Pass a wallet address (0x + 40 hex).');
  return get('/api/wallet', a, opts);
}

/** Strip control characters and bidi overrides: token names come from whoever deployed the token. */
export const clean = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '');

const ORDER = ['A', 'B', 'C', 'D', 'F'];
/** true when `letter` is as bad as `threshold` or worse ('?' counts as failing: the check could not finish). */
export function atOrWorse(letter, threshold) {
  if (letter === '?') return true;
  const a = ORDER.indexOf(letter), b = ORDER.indexOf(String(threshold).toUpperCase());
  if (b < 0) throw new Error('Threshold must be one of A, B, C, D, F.');
  return a >= b;
}
