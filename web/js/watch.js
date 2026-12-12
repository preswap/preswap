// Watchlist: tokens kept in this browser (localStorage), re-checked with the quick check while a Preswap tab is open.
// Alerts compare each check with the previous one, so each change fires once.
const KEY = 'preswap.watch.v1';
const EVERY_MS = 5 * 60_000;
const MAX = 20;
const $ = (s, r = document) => r.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (n) => (n === null || n === undefined || !Number.isFinite(Number(n)) ? null : Number(n));
const usd = (n) => (num(n) === null ? '—' : `$${Math.round(num(n)).toLocaleString('en-US')}`);
const pct = (n) => (num(n) === null ? '—' : `${Number(num(n).toFixed(2))}%`);
const ago = (t) => { if (!t) return 'never'; const s = Math.round((Date.now() - t) / 1000); return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`; };

// stored data is only trusted after its shape is checked: a bad entry is dropped, never allowed to break the page
const okAlert = (a) => a && Number.isFinite(a.at) && Array.isArray(a.lines) && a.lines.every((l) => typeof l === 'string');
function load() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '[]');
    if (!Array.isArray(v)) return [];
    return v.filter((x) => x && typeof x === 'object' && /^0x[0-9a-fA-F]{40}$/.test(x.token)).slice(0, MAX).map((x) => ({
      ...x, symbol: typeof x.symbol === 'string' ? x.symbol.slice(0, 24) : null, grade: /^[A-F?]$/.test(x.grade) ? x.grade : null,
      last: x.last && typeof x.last === 'object' ? x.last : null, alerts: Array.isArray(x.alerts) ? x.alerts.filter(okAlert).slice(0, 5) : [],
      checked: Number.isFinite(x.checked) ? x.checked : null }));
  } catch { return []; }
}
function save(list) { try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX))); } catch { /* storage full or blocked */ } }
export const watched = (token) => load().some((x) => x.token.toLowerCase() === String(token).toLowerCase());
export const count = () => load().length;

/** Pure: what changed between two quick checks (raw numbers). Each alert is one plain sentence. */
// Compares the last known values with a new check. A value that was not measured (null) is never compared,
// so a busy data source can neither hide a change nor invent one.
export function compareRaw(prev, now) {
  if (!prev || !now) return [];
  const out = [];
  const known = (v) => v !== null && v !== undefined && Number.isFinite(Number(v));
  if (prev.sellOk === true && now.sellOk === false) out.push('Selling stopped working in the simulation.');
  const tax = (r) => (known(r.buyTax) && (known(r.sellTax) || r.sellOk === false) ? Math.max(Number(r.buyTax), known(r.sellTax) ? Number(r.sellTax) : 0) : null);
  const tp = tax(prev), tn = tax(now);
  if (tp !== null && tn !== null && tn - tp >= 1) out.push(`Tax went up from ${pct(tp)} to ${pct(tn)}.`);
  const samePool = !prev.pool || !now.pool || prev.pool === now.pool;
  if (samePool && known(prev.liquidityUsd) && prev.liquidityUsd > 0 && known(now.liquidityUsd) && now.liquidityUsd <= prev.liquidityUsd * 0.5) out.push(`Liquidity fell from ${usd(prev.liquidityUsd)} to ${usd(now.liquidityUsd)}.`);
  const sameCreator = !prev.creator || !now.creator || prev.creator === now.creator;
  if (sameCreator && known(prev.creatorPct) && known(now.creatorPct) && prev.creatorPct - now.creatorPct >= 1 && now.creatorPct <= prev.creatorPct * 0.8) out.push(`The creator sold: ${pct(prev.creatorPct)} → ${pct(now.creatorPct)} of supply.`);
  return out;
}
/** Pure: keep the last known value of each field; a new check only overwrites what it actually measured. */
export function mergeRaw(prev, now) {
  const m = { ...(prev ?? {}) };
  for (const [k, v] of Object.entries(now ?? {})) if (v !== null && v !== undefined) m[k] = v;
  // a different pool or creator starts a new baseline for its numbers
  if (now?.pool && prev?.pool && now.pool !== prev.pool) m.liquidityUsd = now.liquidityUsd ?? null;
  if (now?.creator && prev?.creator && now.creator !== prev.creator) m.creatorPct = now.creatorPct ?? null;
  return m;
}

let fetchQuick = null;
let timer = null;
let running = false;

export function toggle({ token, symbol, raw, grade }) {
  const list = load();
  const i = list.findIndex((x) => x.token.toLowerCase() === token.toLowerCase());
  if (i >= 0) list.splice(i, 1);
  else {
    if (list.length >= MAX) return { full: true };
    list.unshift({ token, symbol: symbol ?? null, grade: grade ?? null, added: Date.now(), last: raw ?? null, base: raw ?? null, checked: raw ? Date.now() : null, alerts: [] });
  }
  save(list); render();
  return { on: i < 0 };
}

function notify(item, lines) {
  document.title = `(!) ${document.title.replace(/^\(!\) /, '')}`;
  if ('Notification' in window && Notification.permission === 'granted') {
    try { new Notification(`${item.symbol ?? 'Token'} changed`, { body: lines.join(' '), icon: '/icon-512.png', tag: item.token }); } catch { /* some browsers need a service worker */ }
  }
}

export async function checkAll({ dueOnly = false } = {}) {
  if (running || !fetchQuick) return;
  running = true;
  const btn = $('#watch-refresh');
  btn?.setAttribute('aria-busy', 'true');
  try {
    for (const item of load()) {
      if (dueOnly && item.checked && Date.now() - item.checked <= EVERY_MS) continue;
      const r = await fetchQuick(item.token).catch(() => null);
      const list = load();
      const cur = list.find((x) => x.token === item.token);
      if (!cur) continue;
      if (r?.raw) {
        const lines = compareRaw(cur.last, r.raw);
        if (lines.length) { cur.alerts = [{ at: Date.now(), lines }, ...(cur.alerts ?? [])].slice(0, 5); notify(cur, lines); }
        cur.last = mergeRaw(cur.last, r.raw); cur.base ??= r.raw; cur.checked = Date.now(); cur.symbol ??= r.symbol; cur.error = null;
      } else cur.error = 'Check failed, will retry.';
      save(list); render();
      await new Promise((res) => setTimeout(res, 2500)); // stay well under the rate limit
    }
  } finally { running = false; btn?.removeAttribute('aria-busy'); render(); }
}

export function render() {
  const box = $('#watch-list');
  const list = load();
  const c = $('#watch-count');
  if (c) c.textContent = list.length ? `(${list.length})` : '';
  document.dispatchEvent(new CustomEvent('watch:change'));
  if (!box) return;
  if (!list.length) { box.innerHTML = '<p class="empty-note mono muted">Nothing watched yet. Check a token, then press <strong>Watch</strong>.</p>'; return; }
  box.innerHTML = `<table class="table watch-tbl"><thead><tr><th scope="col">Token</th><th scope="col">Sell</th><th scope="col">Tax</th><th scope="col">Creator</th><th scope="col">Liquidity</th><th scope="col">Checked</th><th scope="col"><span class="sr">Actions</span></th></tr></thead><tbody>${list.map((x) => {
    const r = x.last ?? {};
    const tax = r.sellOk === null || r.sellOk === undefined ? '—' : `${pct(r.buyTax ?? 0)} / ${r.sellTax === null ? '—' : pct(r.sellTax)}`;
    const alert = x.alerts?.[0];
    return `<tr class="${alert ? 'has-alert' : ''}"><td><a href="/?q=${esc(x.token)}" data-scan="${esc(x.token)}"><strong>${esc(x.symbol ?? x.token.slice(0, 8))}</strong></a>${x.grade ? ` <span class="grade g-${esc(x.grade)}">${esc(x.grade)}</span>` : ''}</td>
      <td class="${r.sellOk === false ? 'bad' : r.sellOk ? 'okc' : ''}">${r.sellOk === false ? 'Blocked' : r.sellOk ? 'Works' : '—'}</td>
      <td>${esc(tax)}</td><td>${esc(pct(r.creatorPct ?? null))}</td><td>${esc(usd(r.liquidityUsd ?? null))}</td><td class="mono small">${esc(x.error ?? ago(x.checked))}</td>
      <td><button type="button" class="btn btn-sm btn-ghost" data-unwatch="${esc(x.token)}" aria-label="Stop watching ${esc(x.symbol ?? x.token)}">Remove</button></td></tr>
      ${alert ? `<tr class="alert-row"><td colspan="7"><svg class="ic" aria-hidden="true"><use href="/icons.svg#i-triangle-alert"/></svg> ${esc(alert.lines.join(' '))} <span class="muted mono small">${esc(ago(alert.at))}</span> <button type="button" class="btn btn-sm btn-ghost" data-dismiss="${esc(x.token)}">Dismiss</button></td></tr>` : ''}`;
  }).join('')}</tbody></table>`;
}

export function initWatch(quick) {
  fetchQuick = quick;
  render();
  document.addEventListener('click', (e) => {
    const u = e.target.closest('[data-unwatch]');
    if (u) { toggle({ token: u.dataset.unwatch }); return; }
    const d = e.target.closest('[data-dismiss]');
    if (d) { const list = load(); const it = list.find((x) => x.token === d.dataset.dismiss); if (it) { it.alerts = []; save(list); render(); } }
  });
  const al = $('#watch-alerts');
  const paintAlerts = () => {
    if (!al) return;
    const p = 'Notification' in window ? Notification.permission : 'unsupported';
    $('.btn-label', al).textContent = p === 'granted' ? 'Browser alerts on' : p === 'denied' ? 'Alerts blocked in browser settings' : p === 'unsupported' ? 'Browser alerts not supported' : 'Turn on browser alerts';
    al.disabled = p !== 'default';
  };
  paintAlerts();
  al?.addEventListener('click', async () => { try { await Notification.requestPermission(); } catch { /* ignore */ } paintAlerts(); });
  $('#watch-refresh')?.addEventListener('click', () => checkAll());
  addEventListener('focus', () => { document.title = document.title.replace(/^\(!\) /, ''); });
  const tick = () => {
    const next = $('#watch-next');
    if (next) next.textContent = count() ? 'Re-checks every 5 minutes while this tab is open, also in the background.' : '';
    const due = load().some((x) => !x.checked || Date.now() - x.checked > EVERY_MS);
    if (due) checkAll({ dueOnly: true });
  };
  clearInterval(timer);
  timer = setInterval(tick, 60_000);
  setTimeout(tick, 20_000); // after the visitor's own first scan, not racing it for the rate limit
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
}
