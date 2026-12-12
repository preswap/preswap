import { startBloom } from './bloom.js?v=c8a21d33';
import { startTitle } from './title.js?v=141a34e7';
import { FLAGS, decodeFlags, isAddress, isPoolId } from './hooks.js?v=27645d4e';
import { initWatch, toggle as toggleWatch, watched } from './watch.js?v=eb1610a6';
import { openShare } from './card.js?v=cca3ba69';
import { wallet, connect, onWallet, sendSteps, hasWallet } from './wallet.js?v=475a1848';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const EXPLORER = 'https://robinhoodchain.blockscout.com';
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------- formatting (every API string goes through esc) ----------
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dash = '—';
const short = (a) => (a && a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a ?? dash);
const usd = (n) => (n === null || n === undefined || Number.isNaN(n) ? dash
  : n >= 1e6 ? `$${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(1)}K` : `$${n.toFixed(n < 10 ? 2 : 0)}`);
const pct = (n, d = 2) => (n === null || n === undefined ? dash : `${Number(n).toFixed(d)}%`);
function ago(iso) {
  if (!iso) return dash;
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  return s < 60 ? `${Math.round(s)}s` : s < 3600 ? `${Math.round(s / 60)}m` : s < 86400 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`;
}
const icon = (n, cls = 'ic') => `<svg class="${cls}" aria-hidden="true"><use href="/icons.svg#i-${n}"/></svg>`;
const addrLink = (a, kind = 'address') => `<a class="link-btn" href="${EXPLORER}/${kind}/${esc(a)}" target="_blank" rel="noopener" title="Open in explorer">${esc(short(a))}${icon('arrow-up-right')}</a>`;
const copyBtn = (v) => `<button type="button" class="copy" data-copy="${esc(v)}" aria-label="Copy ${esc(v)}">${icon('copy')}</button>`;
const gradeEl = (g, big = false) => `<span class="grade ${big ? 'big stamp' : ''} g-${esc(g?.letter ?? '?')}" title="${g?.capped ? 'No code risks found in the flags. Radar runs no trade test, so B is its best grade.' : g?.score === null || g?.score === undefined ? 'No grade' : `Score ${g.score}/100`}">${esc(g?.letter ?? '?')}</span>`;

async function api(path, signal) {
  const r = await fetch(path, { headers: { accept: 'application/json' }, signal });
  let body = null;
  try { body = await r.json(); } catch { /* non-JSON */ }
  if (!r.ok) throw new Error(body?.error || `Request failed (${r.status})`);
  return body;
}

// apply layout numbers via CSSOM (the CSP forbids inline style attributes)
function applyDynamic(root = document) {
  $$('[data-w]', root).forEach((el) => { el.style.width = `${Number(el.dataset.w)}%`; el.removeAttribute('data-w'); });
  $$('[data-delay]', root).forEach((el) => { el.style.animationDelay = `${Number(el.dataset.delay)}ms`; el.removeAttribute('data-delay'); });
}
new MutationObserver(() => applyDynamic()).observe(document.body, { childList: true, subtree: true });

// ---------- copy ----------
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-copy]');
  if (!b) return;
  const ok = await copyText(b.dataset.copy);
  b.classList.add(ok ? 'ok' : 'fail'); b.innerHTML = icon(ok ? 'check' : 'copy'); b.setAttribute('aria-label', ok ? 'Copied' : 'Copy failed: select the text instead');
  say(ok ? 'Copied to clipboard' : 'Copy failed. Select the text and copy it by hand.');
  setTimeout(() => { b.classList.remove('ok', 'fail'); b.innerHTML = icon('copy'); b.setAttribute('aria-label', `Copy ${b.dataset.copy}`); }, 1400);
});
// clipboard API first, then the old textarea trick (http, older browsers, blocked permission)
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch { /* fall through */ }
  try {
    const ta = document.createElement('textarea'); ta.value = t; ta.setAttribute('readonly', ''); ta.className = 'sr';
    document.body.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); return ok;
  } catch { return false; }
}
function say(msg) { const s = $('#scan-status'); s.textContent = ''; requestAnimationFrame(() => { s.textContent = msg; }); }

// ---------- reveal on scroll ----------
let pending = $$('.reveal');
function revealCheck() {
  const h = innerHeight * 0.94;
  pending = pending.filter((el) => { const r = el.getBoundingClientRect(); if (r.top < h && r.bottom > 0) { el.classList.add('in'); return false; } return true; });
}
let revealQueued = false;
addEventListener('scroll', () => { if (!revealQueued) { revealQueued = true; requestAnimationFrame(() => { revealQueued = false; revealCheck(); }); } }, { passive: true });
addEventListener('resize', revealCheck);
// layout shifts when data arrives; re-check cheaply until everything is shown
const revealTimer = setInterval(() => { revealCheck(); if (!pending.length) clearInterval(revealTimer); }, 400);
revealCheck();
// safety net: anything still hidden after 4s is shown (content must never stay invisible)
setTimeout(() => { if (pending.some((el) => el.getBoundingClientRect().top < innerHeight)) pending.forEach((el) => el.classList.add('in')); }, 4000);

// ---------- hero terrain ----------
const terrain = startBloom($('#terrain'));
startTitle($('#hero-title'));

// ---------- stats ----------
async function loadStats() {
  try {
    const s = await api('/api/stats');
    $$('[data-stat]').forEach((el) => { const v = s[el.dataset.stat]; el.textContent = typeof v === 'number' ? v.toLocaleString('en-US') : dash; });
  } catch { /* keep dashes */ }
}

// ---------- radar ----------
let radarRows = [];
let radarFilter = 'all';
let radarAll = false;
function hookCell(r) {
  if (!r.pool.isV4) return '<span class="tag">classic</span>';
  if (!r.hook) return dash;
  if (r.hook.none) return '<span class="tag">no hook</span>';
  const takes = r.hook.flags.some((f) => f.endsWith('SwapReturnsDelta'));
  return `<span class="tag ${takes ? 'hi' : 'acc'}">${takes ? 'can take a cut' : 'hook'}</span>${r.hook.label ? `<span class="tag">${esc(r.hook.label.split(' (')[0])}</span>` : ''}${r.hook.proxy ? '<span class="tag hi">upgradeable</span>' : ''}${r.hook.verified === false ? '<span class="tag mid">unverified</span>' : ''}`;
}
function renderRadar() {
  const rows = radarRows.filter((r) => radarFilter === 'all' || (radarFilter === 'hook' && r.hook && !r.hook.none) || (radarFilter === 'risk' && ['D', 'F'].includes(r.grade.letter)));
  const tb = $('#radar-table tbody');
  const shown = radarAll ? rows : rows.slice(0, 10);
  $('#radar-more').hidden = radarAll || rows.length <= 10;
  tb.innerHTML = rows.length ? shown.map((r) => `<tr>
      <td>${gradeEl(r.grade)}</td>
      <td><span class="pool-name">${esc(r.pool.name)}</span><span class="sub">${esc(short(r.pool.base.address))}<span class="age-inline"> · ${ago(r.pool.createdAt)}</span></span></td>
      <td class="mono small col-dex">${esc(r.pool.dex ?? dash)}</td>
      <td class="num col-liq">${usd(r.pool.liquidityUsd)}</td>
      <td>${hookCell(r)}</td>
      <td class="num col-age">${ago(r.pool.createdAt)}</td>
      <td><button type="button" class="link-btn" data-scan="${esc(r.pool.isV4 ? r.pool.address : r.pool.base.address)}"><span class="ck">Check</span>${icon('arrow-right')}</button></td>
    </tr>`).join('') : `<tr><td colspan="7" class="muted">${radarRows.length ? 'No pools match this filter yet.' : 'No new pools above the liquidity floor yet. The radar checks every 90 seconds.'}</td></tr>`;
}
let radarSig = '';
async function loadRadar() {
  if (document.hidden && radarRows.length) return; // no polling in a background tab
  try {
    const j = await api('/api/radar');
    $('#radar-updated').classList.remove('lvl-medium');
    const sig = JSON.stringify(j.pools.map((r) => [r.pool.address, r.grade.letter, r.pool.liquidityUsd]));
    if (sig === radarSig) { $('#radar-updated').textContent = j.updated ? `Updated ${ago(j.updated)} ago · floor $${j.minLiquidityUsd}` : ''; return; }
    radarSig = sig;
    radarRows = j.pools;
    $('#radar-updated').textContent = j.updated ? `Updated ${ago(j.updated)} ago · floor $${j.minLiquidityUsd}` : `Floor $${j.minLiquidityUsd} liquidity`;
    renderRadar();
    terrain.setRisky(radarRows.filter((r) => ['D', 'F'].includes(r.grade.letter)).map((r) => r.pool.address));
    const items = radarRows.slice(0, 14).map((r) => `<a href="?q=${encodeURIComponent(r.pool.isV4 ? r.pool.address : r.pool.base.address)}" data-scan="${esc(r.pool.isV4 ? r.pool.address : r.pool.base.address)}">${gradeEl(r.grade)}<span class="tk-name">${esc(r.pool.name)}</span><span class="muted">${usd(r.pool.liquidityUsd)} · ${ago(r.pool.createdAt)}</span></a>`).join('');
    // the second copy only makes the loop seamless: hidden from screen readers and the tab order
    $('#ticker').innerHTML = items ? `${items}<span class="tk-dup" aria-hidden="true">${items.replaceAll('<a ', '<a tabindex="-1" ')}</span>` : '<span class="muted">Waiting for the first radar pass…</span>';
    // live example chip: newest hooked pool
    const hooked = radarRows.find((r) => r.hook && !r.hook.none);
    $('#example-chips').innerHTML = hooked ? `<button type="button" class="chip" data-q="${esc(hooked.pool.address)}">${esc(String(hooked.pool.name || 'Hooked').split(' ')[0])} pool (has hook)</button>` : '';
  } catch {
    // keep what we already show; just mark it stale
    if (radarRows.length) { $('#radar-updated').textContent = 'Could not refresh. Showing the last list.'; $('#radar-updated').classList.add('lvl-medium'); }
    else $('#radar-table tbody').innerHTML = '<tr><td colspan="7" class="muted">Radar is unavailable right now. Try again in a minute.</td></tr>';
  }
}
$$('.seg-btn').forEach((b) => b.addEventListener('click', () => {
  $$('.seg-btn').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  radarFilter = b.dataset.filter; renderRadar();
}));

// ---------- scan ----------
const STEPS = ['Finding pools', 'Reading hooks', 'Quoting a round trip', 'Grading'];
let stepTimer;
function showSteps(active) {
  $('#steps').innerHTML = STEPS.map((s, i) => `<span class="${i < active ? 'done' : i === active ? 'doing' : ''}">${icon(i < active ? 'check' : i === active ? 'loader-circle' : 'crosshair')}${s}</span>`).join('');
}
function setBusy(btn, busy) { btn.setAttribute('aria-busy', String(busy)); btn.disabled = busy; }

function findingsList(fs) {
  if (!fs?.length) return '<p class="note">No findings.</p>';
  return `<ul class="findings">${fs.map((f) => `<li class="finding"><span class="lvl lvl-${esc(f.level)}">${esc(f.level)}</span><div><strong>${esc(f.title)}</strong><p>${esc(f.detail)}</p></div></li>`).join('')}</ul>`;
}
function miniBits(hook) {
  if (!hook || hook.none) return '';
  const on = new Set(hook.flags.map((f) => f.bit));
  return `<div class="mini-bits" title="Permission bits 13 → 0">${[...Array(14)].map((_, k) => { const bit = 13 - k; const f = FLAGS.find((x) => x[0] === bit); return `<i class="${on.has(bit) ? 'on' : ''} ${f[4] === 'high' ? 'hi' : ''}"></i>`; }).join('')}</div>`;
}
function feeMeter(ft) {
  if (!ft) return '<p class="note">Fee test not run for this pool.</p>';
  if (ft.error) return `<p class="note">Fee test: ${esc(ft.error)}</p>`;
  const max = Math.max(1, ft.listedFeePct * 2, ft.roundTripPct ?? 0) * 1.15;
  const row = (label, v, hi) => `<div class="meter-row"><span>${label}</span><div class="meter-bar"><span class="${hi ? 'hi' : ''}" data-w="${v === null ? 0 : Math.min(100, (v / max) * 100).toFixed(1)}"></span></div><span>${pct(v)}</span></div>`;
  return `<div class="meter">
    ${row('Listed fee', ft.listedFeePct)}
    ${row('Buy cost', ft.buy.ok ? ft.buy.costPct : null, !ft.buy.ok)}
    ${row('Sell cost', ft.sell.ok ? ft.sell.costPct : null, !ft.sell.ok)}
    ${row('Above label', ft.extraPct, ft.extraPct > 0.6)}
    ${ft.stress ? `<p class="note ${ft.stress.sellOk ? '' : 'lvl-high'}">Bigger sell (~$${esc(ft.stress.usd)}): ${ft.stress.sellOk ? 'went through' : 'failed'}.</p>` : ''}
    ${!ft.buy.ok ? `<p class="note ${ft.buy.reason === 'hook' ? 'lvl-high' : 'lvl-medium'}">Buy quote failed: ${esc(ft.buy.error)}</p>` : ''}
    ${ft.buy.ok && !ft.sell.ok ? `<p class="note ${ft.sell.reason === 'hook' ? 'lvl-high' : 'lvl-medium'}">Sell quote failed: ${esc(ft.sell.error)}</p>` : ''}
    <p class="note">Tested with about $${esc(ft.notionalUsd)} of ${esc(ft.quoteSymbol ?? 'quote')}. Price impact at 10× size: ${pct(ft.impactPct)}. ${esc(ft.note)}</p>
  </div>`;
}
function transferBox(t) {
  if (!t) return '';
  if (t.skipped) return `<p class="note">Token transfer test: ${esc(t.error)}</p>`;
  const cell = (leg, side) => !leg.ok ? '<span class="tag hi">blocked</span>' : leg.taxPct === null ? dash : leg.taxPct > 0 ? `<span class="tag ${leg.taxPct > 2 ? 'hi' : 'mid'}">${pct(leg.taxPct)} tax</span>` : '<span class="tag">0% tax</span>';
  return `<div class="xfer"><p class="note"><strong>Token transfer test</strong>: pool → fresh wallet (buy) ${cell(t.buy, 'buy')} · wallet → pool (sell) ${t.buy.ok ? cell(t.sell, 'sell') : dash}</p>
    ${t.later && t.sell?.ok ? `<p class="note"><strong>Sell again later</strong>: ${[['+1h', t.later.h1], ['+1d', t.later.d1], ['+7d', t.later.d7]].map(([k, ok]) => `${k} ${ok === false ? '<span class="tag hi">fails</span>' : ok ? '<span class="tag">passes</span>' : dash}`).join(' · ')}</p>` : ''}
    <p class="note">Runs the token's own transfer code in a simulation, now and with the clock moved forward. Catches blacklists, transfer taxes and sells that switch off later.</p></div>`;
}
// ---------- deep checks ----------
const KIND = { burned: 'burned', hook: 'hook', creator: 'creator', wallet: 'wallet', contract: 'contract', unknown: 'unknown' };
const bar = (v) => `<span class="share"><i data-w="${Math.max(0, Math.min(100, Number(v) || 0)).toFixed(1)}"></i></span>`;
function execBox(x) {
  if (!x) return '';
  if (x.skipped) return `<p class="note">Real-swap check: ${esc(x.error)}</p>`;
  const side = (ok, gap) => !ok ? '<span class="tag hi">reverted</span>' : gap === null || gap === undefined ? dash
    : gap >= 2 ? `<span class="tag hi">${pct(gap)} less than quoted</span>` : gap >= 0.5 ? `<span class="tag mid">${pct(gap)} less</span>` : '<span class="tag">matches quote</span>';
  return `<div class="xfer"><p class="note"><strong>Real swap vs quote</strong>: buy ${side(x.buyOk, x.buyGapPct)} · sell ${x.buyOk ? side(x.sellOk !== false, x.sellGapPct) : dash}</p>
    <p class="note">The same trade sent through the Universal Router in a simulation. A hook that quotes well and executes badly shows up here.</p></div>`;
}
function lpBox(lp) {
  if (!lp) return '';
  if (lp.error) return `<div class="deep-box"><h4>Who can pull the liquidity</h4><p class="note">${esc(lp.error)}</p></div>`;
  if (!lp.holders.length) return `<div class="deep-box"><h4>Who can pull the liquidity</h4><p class="note ${lp.everHadLiquidity && lp.poolLiquidityZero ? 'lvl-high' : ''}">${lp.everHadLiquidity && lp.poolLiquidityZero ? `All liquidity was removed (last change in block ${esc(lp.lastChangeBlock)}).` : 'No liquidity positions.'}</p></div>`;
  return `<div class="deep-box"><h4>Who can pull the liquidity <span class="muted">${esc(lp.holderCount)} owner${lp.holderCount === 1 ? '' : 's'}</span></h4>
    <div class="split mono"><span>Burned ${pct(lp.burnedPct, 1)}</span><span>Contracts ${pct(lp.contractPct, 1)}</span><span>Wallets ${pct(lp.walletPct, 1)}</span>${lp.creatorPct ? `<span class="hi">Creator ${pct(lp.creatorPct, 1)}</span>` : ''}</div>
    <ol class="rank">${lp.holders.filter((h) => h.sharePct >= 0.05).map((h) => `<li><span class="tag ${h.kind === 'creator' ? 'hi' : h.kind === 'wallet' ? 'mid' : ''}">${esc(KIND[h.kind] ?? h.kind)}</span><span class="who">${h.holder ? addrLink(h.holder) : dash}${h.name ? `<span class="nm">${esc(h.name)}</span>` : ''}</span>${bar(h.sharePct)}<span class="mono">${pct(h.sharePct, 1)}</span></li>`).join('')}</ol>
    <p class="note">Share of the liquidity active at the current price, read from every Uniswap v4 position. Wallets can withdraw any time; burned positions never can.${lp.coveragePct < 95 ? ` Owners found for ${pct(lp.coveragePct, 1)} of it.` : ''}</p></div>`;
}
// ---------- Pons launch intel ----------
const PHASE_TXT = { curve: 'On the bonding curve', graduating: 'Graduating', graduated: 'Graduated to Uniswap v4' };
function ponsBox(p) {
  if (!p || p.isPons === false) return '';
  if (p.error) return `<div class="deep-box"><h4>Pons launch</h4><p class="note">${esc(p.error)}</p></div>`;
  const ex = p.exempt;
  const exRows = ex?.wallets?.length ? `<ol class="rank">${ex.wallets.slice(0, 8).map((w) => `<li><span class="tag ${w.isCreator ? 'hi' : 'mid'}">${w.isCreator ? 'creator' : 'exempt'}</span><span class="who">${addrLink(w.address)}</span>${bar(w.pct ?? 0)}<span class="mono">${w.pct === null ? dash : pct(w.pct, 2)}</span></li>`).join('')}</ol>` : '<p class="note">No wallet was exempted from the snipe tax.</p>';
  const h = p.creatorHistory;
  const others = h ? h.tokens.filter((t) => !t.self) : [];
  const grad = others.filter((t) => t.phase === 2).length;
  const hist = !h ? `<p class="note">${dash}</p>` : h.total <= 1 ? '<p class="note">This is the first token this wallet launched on Pons.</p>'
    : `<p class="note"><strong>${h.total - 1}</strong> other launch${h.total > 2 ? 'es' : ''} by this creator${h.partial ? ' (latest 40 checked)' : ''}: <strong>${grad}</strong> graduated.</p>
      <div class="pons-dots" role="img" aria-label="${others.length} recent launches, ${grad} graduated">${others.slice(0, 40).map((t) => `<span class="pd pd-${t.phase === 2 ? 'g' : t.phase === 1 ? 'm' : 'c'}" title="${esc(t.symbol ?? short(t.token))} · ${t.phase === 2 ? 'graduated' : t.phase === 1 ? 'graduating' : 'on curve'}${t.ageDays !== null ? ` · ${t.ageDays}d old` : ''}"></span>`).join('')}</div>`;
  const prog = p.phase === 0 && p.curveProgressPct !== null ? `<div class="meter-row"><span>Curve</span><div class="meter-bar"><span data-w="${Math.max(1, p.curveProgressPct)}"></span></div><span>${pct(p.curveProgressPct, 1)}</span></div>` : '';
  return `<div class="deep-box pons-box"><h4>Pons launch</h4>
    <p class="note">${esc(PHASE_TXT[p.phaseName] ?? 'Pons V2 token')} · creator ${addrLink(p.creator)}${p.creatorTaxBps ? ` · creator tax ${pct(p.creatorTaxBps / 100)}` : ''}${p.launchTx ? ` · ${addrLink(p.launchTx, 'tx')}` : ''}</p>
    ${prog}
    <h5>Skipped the snipe tax${ex?.holdPct !== null && ex?.holdPct !== undefined && ex.wallets.length ? ` · hold ${pct(ex.holdPct)} now` : ''}</h5>${exRows}
    <h5>Creator's other launches</h5>${hist}
  </div>`;
}

function holdersBox(h) {
  if (!h) return '';
  if (h.error) return `<div class="deep-box"><h4>Who holds the supply</h4><p class="note">${esc(h.error)}</p></div>`;
  const lb = h.coveragePct < 90 ? 'at least ' : '';
  // under half the supply traced: say so loudly and drop the bars, which would look reassuring
  const low = h.coveragePct !== null && h.coveragePct < 50;
  const maxPct = Math.max(0.0001, ...h.top.slice(0, 8).map((x) => x.pct));
  const warn = low ? `<p class="note lvl-medium"><strong>We could only trace ${pct(h.coveragePct, 0)} of the supply.</strong> This token has too much history to read without an indexer, so these numbers say little about how spread out it really is.</p>` : '';
  const list = low ? '' : `<ol class="rank">${h.top.slice(0, 8).map((x) => `<li><span class="tag ${x.kind === 'wallet' ? 'mid' : ''}">${esc(x.kind ?? 'wallet')}</span>${addrLink(x.address)}${bar((x.pct / maxPct) * 100)}<span class="mono">${pct(x.pct, 2)}</span></li>`).join('')}</ol>`;
  return `<div class="deep-box"><h4>Who holds the supply <span class="muted">${esc(h.holdersSeen)} holders seen</span></h4>${warn}
    <div class="split mono"><span>Top 1: ${lb}${pct(h.top1Pct, 1)}</span><span>Top 10: ${lb}${pct(h.top10Pct, 1)}</span><span>In pools ${pct(h.inPoolsPct, 1)}</span><span>Burned ${pct(h.burnedPct, 1)}</span>
      ${h.creatorPct !== null ? `<span class="${h.creatorPct >= 5 ? 'hi' : ''}">Pool creator ${pct(h.creatorPct, 1)}</span>` : ''}${h.launchPct !== null ? `<span class="${h.launchPct >= 15 ? 'hi' : ''}">${esc(h.launchWallets)} launch wallets ${pct(h.launchPct, 1)}</span>` : ''}</div>
    ${list}
    <p class="note">Pools, the PoolManager and burned tokens are left out. Built from Transfer logs plus live balances.${h.coveragePct < 90 ? ' Busy token: figures are lower bounds.' : ''}</p></div>`;
}
function switchesBox(c) {
  const sw = c?.switches;
  if (!sw) return '';
  const renounced = c.owner === '0x0000000000000000000000000000000000000000';
  return `<div class="deep-box"><h4>What the owner can still change</h4>${sw.length ? `<ul class="switches">${sw.map((g) => `<li><span class="tag ${renounced ? '' : g.sev === 'high' ? 'hi' : g.sev === 'medium' ? 'mid' : ''}">${esc(g.key)}</span><span>${esc(g.power)}</span><span class="mono muted">${esc(g.functions.map((f) => f.split('(')[0]).join(', '))}</span></li>`).join('')}</ul>`
    : '<p class="note">No known admin switches (tax, blacklist, pause, mint, limits) in the token code.</p>'}
    <p class="note">Owner: ${c.owner ? (renounced ? 'renounced (zero address)' : addrLink(c.owner)) : 'no standard owner()'}. Found by matching the function list in the bytecode.</p></div>`;
}

const DEX = { 'uniswap-pools-trade': 'Uniswap v4', 'uniswap-v4-robinhood': 'Uniswap v4', 'uniswap-v3-robinhood': 'Uniswap v3', 'uniswap-v2-robinhood': 'Uniswap v2' };
// ---------- wallet + trade ----------
async function postJson(path, body) {
  const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });
  let j = null; try { j = await r.json(); } catch { /* non-JSON */ }
  if (!r.ok && !j?.refused) throw new Error(j?.error || `Request failed (${r.status})`);
  return j;
}
const shortAddr = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '');
function paintWallet() {
  $$('[data-connect]').forEach((b) => { $('.btn-label', b).textContent = wallet.account ? shortAddr(wallet.account) : 'Connect wallet'; b.classList.toggle('on', Boolean(wallet.account)); });
}
onWallet(paintWallet);
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-connect]');
  if (!b || b.getAttribute('aria-busy') === 'true') return;
  b.setAttribute('aria-busy', 'true');
  try { await connect(); say(`Connected ${shortAddr(wallet.account)}`); } catch (err) { alertBox(String(err.message).slice(0, 160)); } finally { b.removeAttribute('aria-busy'); paintWallet(); }
});
function alertBox(msg) {
  let t = $('#toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; t.className = 'toast'; t.setAttribute('role', 'status'); document.body.appendChild(t); }
  t.textContent = msg; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 4200);
}

function hookrBox(h) {
  if (!h?.onHookr) return '';
  return `<div class="hookr-box"><h4>Launch Blocks <span class="tag">shared hook</span></h4>
    <ul class="charges">${h.charges.map((c) => `<li>${esc(String(c).replace(/Hookr/g, 'the protocol'))}</li>`).join('')}</ul>
    <p class="note">Frozen when the pool opened. The protocol keeps ${pct(h.protocolSharePct, 0)} of block fees.</p></div>`;
}

function tradeForm(id, pool, v4, tokenSymbol) {
  const k = esc(id.slice(2, 10));
  const sym = esc((v4?.hookr?.onHookr ? tokenSymbol : null) ?? pool?.base?.symbol ?? tokenSymbol ?? 'token');
  return `<form class="trade-form" data-trade="${esc(id)}" novalidate>
    <div class="trade-head"><span class="size-label">Trade</span><span class="tag">${v4?.hookr?.onHookr ? 'Launch router' : 'Uniswap router'}</span></div>
    <div class="seg" role="radiogroup" aria-label="Buy or sell">
      <label><input type="radio" name="side" value="buy" checked><span>Buy ${sym}</span></label>
      <label><input type="radio" name="side" value="sell"><span>Sell ${sym}</span></label>
    </div>
    <div class="size-row">
      <label class="sr" for="tr-${k}">Amount</label>
      <input class="input" id="tr-${k}" name="amount" inputmode="decimal" autocomplete="off" placeholder="Amount you pay" maxlength="24">
      <label class="sr" for="sl-${k}">Slippage</label>
      <select class="input slip" id="sl-${k}" name="slip" aria-label="Slippage"><option value="50">0.5%</option><option value="100" selected>1%</option><option value="300">3%</option><option value="500">5%</option></select>
      <button type="submit" class="btn btn-sm"><span class="btn-label">Review</span>${icon('loader-circle', 'ic spin')}</button>
    </div>
    <p class="note">Simulated from your wallet before you sign. The amount is in what you pay: the quote token to buy, ${sym} to sell.</p>
    <div class="trade-out" aria-live="polite"></div>
  </form>`;
}

function reviewBox(r) {
  if (r.refused) return `<div class="size-you hi"><strong>Blocked.</strong> ${esc(r.error)}<ul class="charges">${(r.reasons || []).map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>`;
  const warn = r.warnings?.length ? `<ul class="charges warn">${r.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : '';
  const charges = r.charges?.length ? `<details class="mini"><summary>Launch Blocks on this pool</summary><ul class="charges">${r.charges.map((c) => `<li>${esc(c)}</li>`).join('')}</ul></details>` : '';
  return `<div class="size-you ${r.warnings?.length ? 'mid' : ''}">You pay <strong>${esc(r.tokenIn.amount)} ${esc(r.tokenIn.symbol ?? '')}</strong> and should get about <strong>${esc(Number(r.expectedOut).toPrecision(6))} ${esc(r.tokenOut.symbol ?? '')}</strong>, at least <strong>${esc(Number(r.minOut).toPrecision(6))}</strong> or the trade cancels itself.</div>
    ${warn}${charges}
    <ol class="steps-list">${r.steps.map((s, i) => `<li data-step="${i}"><span class="st">${i + 1}</span><span>${esc(s.label)}</span><span class="sx"></span></li>`).join('')}</ol>
    ${r.needsConfirm ? '<label class="confirm"><input type="checkbox" name="ack"> I read the red flags above and still want to buy.</label>' : ''}
    <button type="button" class="btn btn-solid btn-sm" data-send><span class="btn-label">Sign ${r.steps.length > 1 ? `${r.steps.length} steps` : 'and send'}</span>${icon('loader-circle', 'ic spin')}</button>`;
}

const prepared = new WeakMap(); // form → { r, sig }: the review a Sign click may send
const sending = new Set(); // pool ids with transactions going out right now
const formSig = (form) => [form.elements.side.value, form.elements.amount.value.trim(), form.elements.slip.value, String(wallet.account || '').toLowerCase()].join('|');
function dropReview(form, note) {
  if (sending.has(form.dataset.trade) || !prepared.has(form)) return;
  prepared.delete(form);
  const out = $('.trade-out', form);
  if (out) out.innerHTML = note ? `<p class="note">${esc(note)}</p>` : '';
}
const onTradeEdit = (e) => { const form = e.target.closest?.('[data-trade]'); if (form) dropReview(form, 'Changed. Review again before signing.'); };
document.addEventListener('input', onTradeEdit);
document.addEventListener('change', onTradeEdit);
onWallet(() => $$('[data-trade]').forEach((f) => { if (prepared.has(f) && formSig(f) !== prepared.get(f).sig) dropReview(f, 'Your wallet changed. Review again before signing.'); }));
document.addEventListener('submit', async (e) => {
  const form = e.target.closest('[data-trade]');
  if (!form) return;
  e.preventDefault();
  if (sending.has(form.dataset.trade)) return;
  const out = $('.trade-out', form), btn = $('button[type=submit]', form), input = form.elements.amount;
  const amount = input.value.replace(/[,\s]/g, '');
  if (!/^\d{1,12}(\.\d{1,18})?$/.test(amount) || Number(amount) <= 0) { input.setAttribute('aria-invalid', 'true'); out.innerHTML = '<p class="note err">Enter an amount above zero.</p>'; input.focus(); return; }
  input.removeAttribute('aria-invalid');
  if (!hasWallet()) { out.innerHTML = '<p class="note err">No browser wallet found. Install MetaMask, Rabby or another wallet to trade.</p>'; return; }
  btn.disabled = true; btn.setAttribute('aria-busy', 'true'); out.innerHTML = '<p class="note">Simulating this exact trade from your wallet…</p>';
  prepared.delete(form);
  const seq = (form._seq = (form._seq || 0) + 1);
  try {
    if (!wallet.account) await connect();
    const sig = formSig(form);
    const r = await postJson('/api/swap', { poolId: form.dataset.trade, side: form.elements.side.value, amount, from: wallet.account, slippageBps: Number(form.elements.slip.value) });
    if (form._seq !== seq) return; // a newer review replaced this one
    if (formSig(form) !== sig) { out.innerHTML = '<p class="note">Changed while reviewing. Review again before signing.</p>'; return; }
    if (r?.steps) prepared.set(form, { r, sig });
    out.innerHTML = reviewBox(r);
  } catch (err) { if (form._seq === seq) out.innerHTML = `<p class="note err">${esc(err.message)}</p>`; }
  finally { if (form._seq === seq) { btn.disabled = false; btn.removeAttribute('aria-busy'); } }
});
const txLink = (h) => (h ? ` <a href="${EXPLORER}/tx/${esc(h)}" target="_blank" rel="noopener">tx</a>` : '');
document.addEventListener('click', async (e) => {
  const send = e.target.closest('[data-send]');
  if (!send) return;
  const form = send.closest('[data-trade]');
  const entry = form && prepared.get(form);
  if (!entry || sending.has(form.dataset.trade)) return;
  const { r } = entry;
  if (formSig(form) !== entry.sig) { dropReview(form, 'Changed. Review again before signing.'); return; }
  if (r.needsConfirm && !form.querySelector('[name=ack]')?.checked) { alertBox('Tick the box to confirm you read the red flags.'); return; }
  const box = send.closest('.trade-out');
  const review = $('button[type=submit]', form);
  sending.add(form.dataset.trade); form.dataset.sending = '1';
  send.disabled = true; send.setAttribute('aria-busy', 'true'); review.disabled = true;
  const settle = (html) => { const p = document.createElement('p'); p.className = 'note ok-note'; p.tabIndex = -1; p.innerHTML = html; send.replaceWith(p); p.focus(); };
  try {
    await sendSteps(r.steps, (i, state, info) => {
      const li = $(`[data-step="${i}"]`, box); if (!li) return;
      li.dataset.state = state;
      $('.sx', li).innerHTML = state === 'sign' ? 'Confirm in wallet…' : state === 'pending' ? `Pending${txLink(info?.hash)}`
        : state === 'done' ? `Done${txLink(info?.hash)}` : state === 'stuck' ? `Still pending${txLink(info?.hash)}` : esc(info?.error || 'Failed');
    }, { from: r.from });
    prepared.delete(form);
    settle('Done. Check the result in your wallet or the explorer.');
    say('Transaction confirmed');
  } catch (err) {
    alertBox(err.message);
    if (err.sent > 0) {
      // something is already on chain: never offer the same plan again
      prepared.delete(form);
      settle(`${esc(err.message)} Review again only after checking the explorer.${txLink(err.hash)}`);
    } else if (err.stale) {
      sending.delete(form.dataset.trade); dropReview(form, err.message);
    } else { send.disabled = false; send.removeAttribute('aria-busy'); }
  } finally {
    sending.delete(form.dataset.trade); delete form.dataset.sending; review.disabled = false;
  }
});

// ---------- trade-size simulator ----------
function sizeForm(id) {
  return `<form class="size-form" data-sizes="${esc(id)}" novalidate>
    <label class="size-label" for="sz-${esc(id.slice(2, 10))}">Your trade size</label>
    <div class="size-row"><span class="size-cur" aria-hidden="true">$</span><input class="input" id="sz-${esc(id.slice(2, 10))}" name="usd" inputmode="decimal" autocomplete="off" placeholder="500" maxlength="9" aria-describedby="sz-help-${esc(id.slice(2, 10))}">
    <button type="submit" class="btn btn-sm"><span class="btn-label">Simulate</span>${icon('loader-circle', 'ic spin')}</button></div>
    <p class="note" id="sz-help-${esc(id.slice(2, 10))}">Buy and sell back at your size and at $10 to $50K, quoted by the official V4Quoter.</p>
    <div class="size-out" aria-live="polite"></div>
  </form>`;
}
const impactClass = (x) => (x === null ? '' : x < 1 ? 'ok' : x < 3 ? 'mid' : 'hi');
function sizeTable(r) {
  if (r.error) return `<p class="note err">${esc(r.error)}</p>`;
  const c = r.custom;
  const head = c ? (c.ok
    ? `<div class="size-you ${impactClass(c.impactPct)}"><strong>${usd(c.usd)}</strong> buy costs <strong>${pct(c.buyCostPct)}</strong> (${pct(r.listedFeePct)} fee + ${pct(c.impactPct)} price impact). Selling it straight back: <strong>${c.roundTripPct === null ? (c.sellRpc ? 'not quoted (node busy)' : 'sell did not fill') : '-' + pct(c.roundTripPct)}</strong> round trip.</div>`
    : `<div class="size-you hi"><strong>${usd(c.usd)}</strong>: ${esc(c.error || 'the quote failed')}</div>`) : '';
  const max = r.maxSize || {};
  const lim = (k, l) => `<div><dt>Impact under ${l}</dt><dd>${max[k] === null || max[k] === undefined ? dash : 'up to ' + usd(max[k])}</dd></div>`;
  const rows = r.points.map((p) => `<tr><td>${usd(p.usd)}</td>${p.ok
    ? `<td>${pct(p.buyCostPct)}</td><td class="${impactClass(p.impactPct)}"><span class="bar" data-w="${Math.min(100, Math.max(2, p.impactPct * 2))}"></span>${pct(p.impactPct)}</td><td>${p.roundTripPct === null ? (p.sellRpc ? dash : '<span class="hi">no fill</span>') : '-' + pct(p.roundTripPct)}</td>`
    : p.reason === 'rpc' ? `<td colspan="3">${dash} the chain node did not answer</td>` : `<td colspan="3" class="hi">${esc(p.error || 'quote failed')}</td>`}</tr>`).join('');
  return `${head}<dl class="kv size-max">${lim('p1', '1%')}${lim('p3', '3%')}${lim('p10', '10%')}</dl>
    <div class="table-wrap"><table class="size-table"><caption class="sr">Cost by trade size in ${esc(r.quoteSymbol || 'quote token')}</caption>
    <thead><tr><th scope="col">Size</th><th scope="col">Buy cost</th><th scope="col">Price impact</th><th scope="col">Round trip</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="note">Quotes from the pool's state now; a real trade can differ if the price moves first. Round trip = buy, then sell all of it back.${r.partial ? ' Some sizes were not quoted because the chain node was busy: simulate again for the full table.' : ''}</p>`;
}
document.addEventListener('submit', async (e) => {
  const form = e.target.closest('[data-sizes]');
  if (!form) return;
  e.preventDefault();
  const input = form.elements.usd, out = $('.size-out', form), btn = $('button', form);
  const raw = input.value.replace(/[$,\s]/g, '');
  if (raw && !(/^\d{1,7}(\.\d{1,2})?$/.test(raw) && Number(raw) >= 1 && Number(raw) <= 1e6)) {
    input.setAttribute('aria-invalid', 'true'); out.innerHTML = '<p class="note err">Enter a dollar amount between 1 and 1,000,000.</p>'; input.focus(); return;
  }
  input.removeAttribute('aria-invalid');
  btn.disabled = true; btn.setAttribute('aria-busy', 'true'); out.innerHTML = '<p class="note">Quoting 7 sizes on chain…</p>';
  try {
    const r = await api(`/api/sizes?q=${encodeURIComponent(form.dataset.sizes)}${raw ? `&usd=${raw}` : ''}`);
    out.innerHTML = sizeTable(r);
    say(r.custom?.ok ? `${usd(r.custom.usd)} buy costs ${pct(r.custom.buyCostPct)}` : 'Size table ready');
  } catch (err) {
    out.innerHTML = `<p class="note err">${esc(err.message)}</p>`;
  } finally { btn.disabled = false; btn.removeAttribute('aria-busy'); }
});

function poolCard(p, i, floor = null) {
  const pool = p.pool;
  const v4 = p.v4;
  const hook = v4?.hook;
  // which pools the headline grade looks at (the biggest always counts, smaller ones need real liquidity)
  const counts = floor === null ? '' : i === 0 || (pool?.liquidityUsd ?? 0) >= floor
    ? '<span class="tag">counts toward headline</span>' : `<span class="tag" title="Below ${usd(floor)} liquidity">too small to count</span>`;
  return `<article class="card pool-card" data-delay="${i * 70}">
    <h3>${gradeEl(p.grade)} ${esc(pool?.name ?? 'Pool')} <span class="tag">${esc(DEX[pool?.dex] ?? pool?.dex ?? 'Uniswap v4')}</span>${counts}</h3>
    <dl class="kv">
      <div><dt>Liquidity</dt><dd>${usd(pool?.liquidityUsd)}</dd></div>
      <div><dt>Volume 24h</dt><dd>${usd(pool?.volume24h)}</dd></div>
      <div><dt>24h change</dt><dd>${pct(pool?.change?.h24, 1)}</dd></div>
      <div><dt>Created</dt><dd>${pool?.createdAt ? `${ago(pool.createdAt)} ago` : dash}</dd></div>
    </dl>
    <div class="pool-grid">
      <div>
        ${pool?.isV4 || v4 ? `<p class="note">Hook ${hook?.none ? '— none' : hook ? `${addrLink(hook.address)} ${copyBtn(hook.address)} <span class="mono">${esc(hook.hex)}</span>` : dash}</p>${miniBits(hook)}` : ''}
        ${findingsList(p.findings)}
        ${lpBox(p.lp)}
      </div>
      <div>
        ${v4 ? feeMeter(v4.feeTest) : '<p class="note">Classic pool: no v4 quoter test.</p>'}
        ${transferBox(p.transfer)}
        ${v4?.feeTest ? execBox(v4.feeTest.exec) : ''}
        ${hookrBox(v4?.hookr)}
        ${v4?.init?.poolId ? tradeForm(v4.init.poolId, pool, v4, p.tokenSymbol) : ''}
        ${v4?.init?.poolId ? sizeForm(v4.init.poolId) : ''}
        ${pool?.isV4 || v4 ? `<button type="button" class="btn btn-sm" data-launch="${esc(pool?.address ?? v4?.init?.poolId)}"><span class="btn-label">Who bought first?</span>${icon('loader-circle', 'ic spin')}</button><div class="launch-out" aria-live="polite"></div>` : ''}
        <p class="note">${pool?.address ? `Pool ${esc(short(pool.address))} ${copyBtn(pool.address)}` : ''} ${v4?.init ? `· created in block ${esc(v4.init.block)} by ${addrLink(v4.init.creator)}` : ''}</p>
      </div>
    </div>
  </article>`;
}

// One plain sentence per grade, so nobody has to guess what a letter means.
const VERDICT = {
  A: 'Nothing unusual found in the code or the test trade.',
  B: 'Minor flags. Read them before you trade.',
  C: 'Real risks found. Trade small, if at all.',
  D: 'Serious red flags. Most traders should stay away.',
  F: 'Severe red flags. Avoid unless you fully understand every finding below.',
  '?': 'We could not finish the check. Treat this as unknown, not as safe.',
};
const verdict = (g) => `<p class="verdict g-${esc(g?.letter ?? '?')}">${esc(VERDICT[g?.letter] ?? VERDICT['?'])}</p>`;

let deepState = 'idle'; // idle | loading | done | error
function deepBar(r) {
  const when = r.checkedAt ? `Checked ${ago(new Date(r.checkedAt).toISOString())} ago.` : '';
  if (deepState === 'loading') return `<div class="span-all deep-bar loading" role="status"><span class="pulse"></span><div><strong>Deep check running</strong><p class="note">Reading every LP position, the holder list and a real router swap. Takes up to a minute on busy tokens.</p></div></div>`;
  if (deepState === 'error') return `<div class="span-all deep-bar err"><div><strong>Deep check did not finish.</strong><p class="note">The quick result above still stands.</p></div><button type="button" class="btn btn-sm" data-deep>Retry deep check</button></div>`;
  if (r.deep) return `<div class="span-all deep-bar ok"><div><strong>Deep check done.</strong> <span class="note">${when}</span></div><button type="button" class="btn btn-sm" data-recheck>Check again</button></div>`;
  return '';
}

// name the pool that set the grade, and the liquidity a pool needs to count
function headlineNote(r) {
  const hp = r.headlinePool && r.pools.find((p) => p.pool?.address === r.headlinePool);
  const set = hp ? `Set by <strong>${esc(hp.pool.name)}</strong>${r.headlinePool !== r.headlineMain ? ' (a risk in this pool, not its fee)' : ', the deepest pool'}. ` : '';
  return `${set}The headline follows the deepest pool, where most swaps go. Any other pool with at least ${usd(r.headlineFloorUsd ?? 1000)} liquidity pulls it down if its safety grade is worse, so a trap cannot hide next to a clean pool. A high fee only grades its own pool: it is a cost you can see, not a trap.`;
}
// ---------- quick answers, watch, share ----------
let quickNow = null; // { token, symbol, answers, raw } for the token on screen
const QORDER = ['sell', 'tax', 'holder', 'liq'];
function renderQuick(q) {
  const box = $('#quick');
  if (!q || q.error || !q.answers) { box.hidden = true; box.innerHTML = ''; return; }
  box.hidden = false;
  box.innerHTML = `<p class="size-label">First answers in ${esc((q.ms / 1000).toFixed(1))}s${q.symbol ? ` · ${esc(q.symbol)}` : ''}</p>
    <ul class="qa">${QORDER.map((k) => q.answers[k]).filter(Boolean).map((a) => `<li class="qa-${esc(a.state)}" title="${esc(a.detail)}"><span class="qa-dot" aria-hidden="true"></span>${esc(a.label)}</li>`).join('')}</ul>
    <p class="note">From a simulation and live reads. The full check below adds the pool's hook, a real swap test and who bought first.</p>`;
}
function resultActions(token, symbol, grade) {
  const ok = token && isAddress(token);
  if (!ok) return '<button type="button" class="btn btn-sm" data-share>Copy link</button>';
  const on = watched(token);
  return `<button type="button" class="btn btn-sm" data-share>Copy link</button>
    <button type="button" class="btn btn-sm${on ? ' on' : ''}" data-watch="${esc(token)}" data-sym="${esc(symbol ?? '')}" data-grade="${esc(grade?.letter ?? '')}" aria-pressed="${on}">${icon('bell')}<span>${on ? 'Watching' : 'Watch'}</span></button>
    <button type="button" class="btn btn-sm" data-card="${esc(token)}" data-sym="${esc(symbol ?? '')}" data-grade="${esc(grade?.letter ?? '?')}">${icon('share-2')}<span>Share card</span></button>`;
}
async function quickFor(token) {
  if (quickNow?.token?.toLowerCase() === token.toLowerCase()) return quickNow;
  return api(`/api/quick?q=${encodeURIComponent(token)}`).catch(() => null);
}
document.addEventListener('click', async (e) => {
  const w = e.target.closest('[data-watch]');
  if (w) {
    if (w.getAttribute('aria-busy') === 'true') return;
    const token = w.dataset.watch;
    w.setAttribute('aria-busy', 'true');
    const q = watched(token) ? null : await quickFor(token);
    const res = toggleWatch({ token, symbol: w.dataset.sym || q?.symbol, raw: q?.raw ?? null, grade: w.dataset.grade || null });
    w.removeAttribute('aria-busy');
    if (res.full) { alertBox('Your watchlist is full (20). Remove one first.'); return; }
    w.classList.toggle('on', res.on); w.setAttribute('aria-pressed', String(res.on));
    $('span', w).textContent = res.on ? 'Watching' : 'Watch';
    alertBox(res.on ? 'Added to your watchlist. Preswap re-checks it every 5 minutes while this tab is open.' : 'Removed from your watchlist.');
    return;
  }
  const c = e.target.closest('[data-card]');
  if (c) {
    if (c.getAttribute('aria-busy') === 'true') return;
    c.setAttribute('aria-busy', 'true');
    try {
      const token = c.dataset.card;
      const q = await quickFor(token);
      const letter = c.dataset.grade || '?';
      await openShare({ token, symbol: c.dataset.sym || q?.symbol, grade: letter, verdict: VERDICT[letter] ?? VERDICT['?'], reason: lastReason,
        answers: q?.answers ? QORDER.map((k) => q.answers[k]).filter(Boolean) : [], site: location.origin });
    } catch (err) { alertBox(err.message || 'Could not draw the card.'); }
    finally { c.removeAttribute('aria-busy'); }
  }
});
initWatch((token) => api(`/api/quick?q=${encodeURIComponent(token)}`, AbortSignal.timeout?.(60_000)));

// the reason behind the grade, for the share card: the worst finding from the token or its headline pool
let lastReason = null;
function topReason(r) {
  const rank = { high: 3, medium: 2, low: 1 };
  const pools = r.kind === 'pool' ? [r] : (r.pools || []).filter((p) => p.pool?.address === r.headlinePool);
  const all = [...(r.tokenFindings || []), ...(r.findings || []), ...pools.flatMap((p) => p.findings || [])].filter((f) => rank[f.level]);
  all.sort((x, y) => rank[y.level] - rank[x.level]);
  return all[0] ? { level: all[0].level, title: all[0].title } : null;
}
function renderScan(r) {
  lastReason = topReason(r);
  const body = $('#result-body');
  if (r.error && !r.kind) { body.innerHTML = `<div class="card err-box"><strong>Couldn't check that.</strong><p>${esc(r.error)}</p></div>`; return; }
  if (r.kind === 'unknown') { body.innerHTML = `<div class="card empty-state"><strong>No pools found for ${esc(short(r.address))}.</strong><p>${esc(r.error)}</p></div>`; return; }
  if (r.kind === 'token') {
    const t = r.token, c = r.contract;
    body.innerHTML = `<div class="card res-head">
        ${gradeEl(r.grade, true)}
        <div><h2>${esc(t.name ?? dash)} <span class="muted">${esc(t.symbol ?? '')}</span></h2>
          ${verdict(r.grade)}
          <div class="addr">${esc(t.address)} ${copyBtn(t.address)} ${addrLink(t.address, 'token')}</div></div>
        <div class="actions">${resultActions(t.address, t.symbol, r.grade)}</div>
        <dl class="kv span-all">
          <div><dt>Pools found</dt><dd>${esc(r.poolCount)}</dd></div>
          <div><dt>Checked</dt><dd>${esc(r.pools.length)} biggest</dd></div>
          <div><dt>Source</dt><dd>${c.sourcify?.verified === true ? 'Verified' : c.sourcify?.verified === false ? 'Not verified' : dash}</dd></div>
          <div><dt>Upgradeable</dt><dd>${c.proxy ? 'Yes' : 'No'}</dd></div>
        </dl>
        <div class="span-all">${r.tokenFindings.length ? findingsList(r.tokenFindings) : ''}
          <p class="note">${headlineNote(r)} Not financial advice.</p></div>
        <div class="span-all deep-grid">${switchesBox(c)}${r.deep ? holdersBox(r.holders) + ponsBox(r.pons) : ''}</div>
        ${deepBar(r)}
      </div>${r.pools.map((p, i) => poolCard(p, i, r.headlineFloorUsd ?? null)).join('')}`;
    updateTrip(r.pools.find((p) => p.v4?.feeTest?.roundTripPct !== undefined && p.v4?.feeTest?.roundTripPct !== null));
  } else {
    body.innerHTML = `<div class="card res-head">${gradeEl(r.grade, true)}<div><h2>${esc(r.pool?.name ?? 'Pool')}</h2>${verdict(r.grade)}<div class="addr">${esc(r.id)} ${copyBtn(r.id)}</div></div>
      <div class="actions">${resultActions(r.token ?? r.pool?.base?.address, r.tokenSymbol ?? r.pool?.base?.symbol, r.grade)}</div>${r.deep ? `<div class="span-all deep-grid">${holdersBox(r.holders)}${ponsBox(r.pons)}</div>` : ''}${deepBar(r)}</div>${poolCard({ pool: r.pool, v4: r.v4, findings: r.findings, grade: r.grade, lp: r.lp, tokenSymbol: r.tokenSymbol }, 0)}`;
    if (r.v4?.feeTest) updateTrip({ v4: r.v4, pool: r.pool });
  }
}

// People paste links (GeckoTerminal, DexScreener, explorers), not bare addresses: pull the id out.
export function extractQuery(raw) {
  const s = String(raw || '').trim();
  if (/\/tx\/0x[0-9a-f]{64}/i.test(s)) return { error: 'That is a transaction link. Paste a token address or a pool link instead.' };
  const pool = s.match(/0x[0-9a-fA-F]{64}(?![0-9a-fA-F])/);
  if (pool) return { q: pool[0] };
  const addr = s.match(/0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/);
  if (addr) return { q: addr[0] };
  return { error: 'No address found. Paste a token address (0x + 40 characters), a v4 pool id, or a GeckoTerminal / DexScreener / explorer link.' };
}

let scanSeq = 0, scanCtl = null, lastQuick = null;
async function runScan(raw, { push = true } = {}) {
  const input = $('#q'), field = input.closest('.field'), err = $('#q-err');
  const { q, error } = extractQuery(raw);
  if (error) {
    field.classList.add('err'); err.textContent = error; err.hidden = false; input.setAttribute('aria-invalid', 'true');
    input.focus(); return;
  }
  input.value = q;
  field.classList.remove('err'); err.hidden = true; input.removeAttribute('aria-invalid');
  const btn = $('#scan-btn');
  const my = ++scanSeq;               // only the newest scan may touch the result
  scanCtl?.abort(); scanCtl = new AbortController();
  setBusy(btn, true);
  say('Checking…');
  const res = $('#result');
  res.hidden = false;
  $('#result-body').innerHTML = '';
  let step = 0; showSteps(0);
  clearInterval(stepTimer);
  stepTimer = setInterval(() => { if (step < STEPS.length - 1) showSteps(++step); }, 2200);
  res.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  const url = `?q=${encodeURIComponent(q)}#result`;
  if (push && new URLSearchParams(location.search).get('q') !== q) history.pushState({ q }, '', url); else history.replaceState({ q }, '', url);
  // the three first answers arrive in a few seconds, before the full check
  quickNow = null; renderQuick(null);
  // the quick check goes first on its own: run side by side with the full scan, both queue on the same public RPC and the "first answers" stop being first
  let quickDone = Promise.resolve();
  if (isAddress(q)) {
    quickDone = api(`/api/quick?q=${encodeURIComponent(q)}`, scanCtl.signal).then((x) => {
      if (my !== scanSeq || !x?.answers) return;
      quickNow = x; renderQuick(x);
      say(`${x.answers.sell.label}. ${x.answers.tax.label}. ${x.answers.holder.label}.`);
    }).catch(() => {});
  }
  try {
    await Promise.race([quickDone, new Promise((ok) => setTimeout(ok, 8000))]);
    if (my !== scanSeq) return;
    const r = await api(`/api/scan?q=${encodeURIComponent(q)}`, scanCtl.signal);
    if (my !== scanSeq) return;
    clearInterval(stepTimer); showSteps(STEPS.length);
    renderScan(r);
    const n = (r.pools ? r.pools.flatMap((p) => p.findings) : r.findings ?? []).filter((f) => f.level !== 'info').length;
    say(r.grade ? `Grade ${r.grade.letter}. ${n} finding${n === 1 ? '' : 's'}.` : 'Check finished.');
    $('#result-body h2')?.setAttribute('tabindex', '-1'); $('#result-body h2')?.focus({ preventScroll: true });
    loadStats();
    if (r.kind === 'token' || r.kind === 'pool') { lastQuick = { q, r }; runDeep(q, r, my); }
  } catch (e) {
    if (my !== scanSeq || e.name === 'AbortError') return;
    clearInterval(stepTimer); $('#steps').innerHTML = '';
    say('Check failed.');
    $('#result-body').innerHTML = `<div class="card err-box"><strong>Check failed.</strong><p>${esc(e.message)}</p><button type="button" class="btn btn-sm" data-scan="${esc(q)}">Try again</button></div>`;
  } finally { if (my === scanSeq) setBusy(btn, false); }
}
async function runDeep(q, quick, my) {
  deepState = 'loading';
  $('#result-body .deep-bar')?.remove();
  $('#result-body .res-head')?.insertAdjacentHTML('beforeend', deepBar(quick));
  $('#result-body .deep-bar')?.setAttribute('tabindex', '-1');
  try {
    const r = await api(`/api/deep?q=${encodeURIComponent(q)}`, scanCtl.signal);
    if (my !== scanSeq) return;
    deepState = r.deep ? 'done' : 'error';
    rerender(r.deep ? r : quick);
    const n = (r.pools ? [...r.tokenFindings, ...r.pools.flatMap((p) => p.findings)] : r.findings ?? []).filter((f) => f.level !== 'info').length;
    say(r.deep ? `Deep check done. Grade ${r.grade.letter}. ${n} finding${n === 1 ? '' : 's'}.` : 'Deep check did not finish. The quick result still stands.');
  } catch (e) {
    if (my !== scanSeq || e.name === 'AbortError') return;
    deepState = 'error'; rerender(quick);
    say('Deep check did not finish. The quick result still stands.');
  }
}
/**
 * Swap in a new result without moving what the reader is looking at: keep open "Who bought first?" tables,
 * keep the first visible pool card at the same place on screen, and give focus back to the same control.
 */
function rerender(r) {
  const body = $('#result-body');
  const launches = new Map($$('[data-launch]', body).filter((b) => b.nextElementSibling?.innerHTML).map((b) => [b.dataset.launch, b.nextElementSibling.innerHTML]));
  const cards = $$('.pool-card', body);
  const anchor = cards.find((el) => el.getBoundingClientRect().bottom > 80);
  const idx = anchor ? cards.indexOf(anchor) : -1;
  const top = anchor ? anchor.getBoundingClientRect().top : 0;
  const act = document.activeElement;
  const fKey = act && body.contains(act) ? ['data-launch', 'data-copy', 'data-share', 'data-recheck', 'data-deep'].find((k) => act.hasAttribute(k)) : null;
  const fVal = fKey ? act.getAttribute(fKey) : null;
  // trade and size forms hold typed amounts, reviews and in-flight sends: move the live nodes into the new render
  const fkey = (f) => (f.dataset.trade ? 't:' + f.dataset.trade : 's:' + f.dataset.sizes);
  const keep = new Map($$('form[data-trade], form[data-sizes]', body).map((f) => [fkey(f), f]));
  renderScan(r); applyDynamic(body);
  for (const f of $$('form[data-trade], form[data-sizes]', body)) { const old = keep.get(fkey(f)); if (old) f.replaceWith(old); }
  for (const b of $$('[data-launch]', body)) if (launches.has(b.dataset.launch)) b.nextElementSibling.innerHTML = launches.get(b.dataset.launch);
  const now = idx >= 0 ? $$('.pool-card', body)[idx] : null;
  if (now) scrollBy({ top: now.getBoundingClientRect().top - top, behavior: 'instant' });
  const back = fKey && $$(`[${fKey}]`, body).find((el) => el.getAttribute(fKey) === fVal);
  if (back) back.focus({ preventScroll: true });
  else if (deepState === 'error') $('[data-deep]', body)?.focus({ preventScroll: true });
}
addEventListener('popstate', () => {
  const q = new URLSearchParams(location.search).get('q');
  if (q && !$('#result').hidden && lastQuick?.q === q) return;
  if (q) { runScan(q, { push: false }); return; }
  // back to the plain home page: drop the old result
  scanSeq++; scanCtl?.abort(); clearInterval(stepTimer);
  $('#result').hidden = true; $('#result-body').innerHTML = ''; $('#q').value = ''; setBusy($('#scan-btn'), false);
});
$('#scan-form').addEventListener('submit', (e) => { e.preventDefault(); runScan($('#q').value); });
$('#q').addEventListener('input', () => { $('#q').closest('.field').classList.remove('err'); $('#q-err').hidden = true; });
document.addEventListener('click', (e) => {
  const chip = e.target.closest('[data-q]');
  if (chip) { runScan(chip.dataset.q); return; }
  const sc = e.target.closest('[data-scan]');
  if (sc) { e.preventDefault(); runScan(sc.dataset.scan); return; }
  const sh = e.target.closest('[data-share]');
  if (sh) { copyText(location.href).then((ok) => { sh.textContent = ok ? 'Link copied ✓' : 'Copy failed'; say(ok ? 'Link copied' : 'Could not copy the link'); setTimeout(() => { sh.textContent = 'Copy link'; }, 1400); }); return; }
  // retry only the deep part: the quick result stays on screen
  if (e.target.closest('[data-deep]') && lastQuick) { runDeep(lastQuick.q, lastQuick.r, scanSeq); $('#result-body .deep-bar')?.focus?.(); return; }
  if (e.target.closest('[data-deep]') || e.target.closest('[data-recheck]')) { runScan($('#q').value, { push: false }); return; }
  const lb = e.target.closest('[data-launch]');
  if (lb) runLaunch(lb);
});

// ---------- launch buyers ----------
async function runLaunch(btn) {
  const out = btn.nextElementSibling;
  setBusy(btn, true);
  out.innerHTML = '<p class="note">Reading the first swaps after the pool was created…</p>';
  try {
    const r = await api(`/api/launch?q=${encodeURIComponent(btn.dataset.launch)}`);
    if (r.error) { out.innerHTML = `<p class="note">${esc(r.error)}</p>`; return; }
    const s = r.summary;
    out.innerHTML = `<dl class="kv">
        <div><dt>Buyers, 1st min</dt><dd>${esc(s.firstMinuteBuyers)}</dd></div>
        <div><dt>Launch-block swaps</dt><dd>${esc(s.launchBlockSwaps)}</dd></div>
        <div><dt>Flipped &lt;10 min</dt><dd>${esc(s.quickFlippers)}</dd></div>
        <div><dt>LP fee in swaps</dt><dd>${s.feeRangePct ? s.feeRangePct[0] === s.feeRangePct[1] ? pct(s.feeRangePct[0]) : `${pct(s.feeRangePct[0])}–${pct(s.feeRangePct[1])}` : dash}</dd></div>
      </dl>
      ${findingsList(r.findings)}
      <div class="table-wrap mt-12"><table class="table swaps-table"><thead><tr><th>+time</th><th>Side</th><th>Wallet</th><th>Tx</th><th></th></tr></thead><tbody>
      ${r.swaps.slice(0, 15).map((w) => `<tr><td class="num">+${esc(w.secondsAfterLaunch)}s</td><td><span class="tag ${w.side === 'sell' ? 'mid' : 'acc'}">${esc(w.side)}</span></td><td>${addrLink(w.wallet)}</td><td>${addrLink(w.tx, 'tx')}</td><td>${w.sameBlockAsLaunch ? '<span class="tag hi">launch block</span>' : ''}${w.isCreator ? '<span class="tag hi">creator</span>' : ''}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No swaps yet.</td></tr>'}
      </tbody></table></div>
      <p class="note">First ${esc(s.swapsLoaded)} swaps after creation (block ${esc(r.init.block)}). Wallet = the account that sent each transaction. LP fee comes from each Swap event; a hook's own cut is not part of it.</p>`;
  } catch (e) { out.innerHTML = `<p class="note lvl-high">${esc(e.message)}</p>`; }
  finally { setBusy(btn, false); }
}

// ---------- wallet ----------
$('#wallet-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('#w'), field = input.closest('.field'), out = $('#wallet-result');
  const q = input.value.trim();
  if (!isAddress(q)) { field.classList.add('err'); out.innerHTML = '<p class="note lvl-high">Paste a wallet address: 0x followed by 40 characters.</p>'; return; }
  field.classList.remove('err');
  const btn = e.submitter || $('#wallet-form button');
  setBusy(btn, true); out.innerHTML = '';
  try {
    const w = await api(`/api/wallet?q=${encodeURIComponent(q)}`);
    const eth = w.balanceWei ? (Number(BigInt(w.balanceWei)) / 1e18).toFixed(5) : dash;
    let verdict, cls = '';
    if (w.eip7702 && w.delegate?.verified !== true) { verdict = `<strong class="lvl-high">Delegated to an unverified contract.</strong><p>This wallet's code points to ${addrLink(w.delegate.address)}. If you did not set this up, treat the wallet as compromised: move funds out with a fresh wallet and do not send more in.</p>`; cls = 'err-box'; }
    else if (w.eip7702) verdict = `<strong>Delegated (EIP-7702) to a verified contract.</strong><p>Code points to ${addrLink(w.delegate.address)}. Smart-wallet features use this. Make sure you recognise it.</p>`;
    else if (w.isContract) verdict = '<strong>This address is a contract, not a wallet.</strong>';
    else verdict = '<strong class="lvl-low">No delegation found.</strong><p>This is a plain wallet with no EIP-7702 code attached.</p>';
    out.innerHTML = `<div class="card ${cls}">${verdict}<dl class="kv"><div><dt>Balance</dt><dd>${esc(eth)} ETH</dd></div><div><dt>Transactions sent</dt><dd>${esc(w.nonce)}</dd></div><div><dt>Address</dt><dd>${addrLink(w.address)}</dd></div></dl></div>`;
  } catch (err) { out.innerHTML = `<div class="card err-box"><p>${esc(err.message)}</p></div>`; }
  finally { setBusy(btn, false); }
});
$('#w').addEventListener('input', () => $('#w').closest('.field').classList.remove('err'));

// ---------- hook bit decoder ----------
let bits = 0;
const bitsEl = $('#bits');
bitsEl.innerHTML = [...Array(14)].map((_, k) => {
  const [bit, , label, , sev] = FLAGS.find((f) => f[0] === 13 - k);
  return `<button type="button" class="bit sev-${sev}" data-bit="${bit}" aria-pressed="false" aria-label="Bit ${bit}: ${label}" title="${label}"><b>0</b><small>${bit}</small></button>`;
}).join('');
function renderBits() {
  $$('.bit', bitsEl).forEach((b) => { const on = (bits >> Number(b.dataset.bit)) & 1; b.setAttribute('aria-pressed', String(Boolean(on))); b.querySelector('b').textContent = on; });
  $('#hook-hex').textContent = `0x${bits.toString(16).padStart(4, '0')}`;
  const on = FLAGS.filter(([bit]) => (bits >> bit) & 1);
  $('#bit-notes').innerHTML = on.length ? on.map(([bit, , label, plain, sev]) => `<li><span class="k">${bit}</span><span><strong class="${sev === 'high' ? 'lvl-high' : ''}">${label}</strong> — ${plain}</span></li>`).join('')
    : '<li class="empty">No permissions: this hook cannot run code on swaps or liquidity.</li>';
}
bitsEl.addEventListener('click', (e) => {
  const b = e.target.closest('.bit'); if (!b) return;
  bits ^= 1 << Number(b.dataset.bit);
  $('#hook-in').value = ''; $('#hook-in').classList.remove('err'); $('#hook-in').setAttribute('aria-invalid', 'false'); $('#hook-err').hidden = true;
  renderBits();
});
$('#hook-in').addEventListener('input', (e) => {
  const v = e.target.value.trim();
  const bad = v.length > 0 && !isAddress(v);
  if (!bad && v) { bits = decodeFlags(v).bits; renderBits(); }
  e.target.classList.toggle('err', bad); e.target.setAttribute('aria-invalid', String(bad)); $('#hook-err').hidden = !bad;
});
bits = decodeFlags($('#hook-in').value).bits; renderBits();

// ---------- round-trip diagram ----------
const TRIP = [
  'We ask the official Uniswap V4Quoter what a tiny buy returns. It runs the pool and its hook in a simulation — nothing is signed, nothing is sent.',
  'Then we quote selling exactly what that buy returned. A pool that blocks sells fails right here.',
  'We repeat at ten times the size. Price impact grows with size; a fixed cut does not. That separates thin liquidity from a hidden take.',
  'Finally we compare the round trip with the fee the pool lists (LP fee + protocol fee, both ways). The gap is what the label didn\'t tell you.',
];
let tripStep = 0, lastTrip = null;
function setTrip(i) {
  tripStep = i;
  $$('#trip button').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.step) === i)));
  let text = TRIP[i];
  if (i === 3 && lastTrip) text += ` Your last check (${lastTrip.name}): listed ${pct(lastTrip.listed)} each way, round trip ${pct(lastTrip.round)}, above label ${pct(lastTrip.extra)}.`;
  $('#trip-copy').textContent = text;
}
$$('#trip button').forEach((b) => b.addEventListener('click', () => setTrip(Number(b.dataset.step))));
function updateTrip(p) {
  const ft = p?.v4?.feeTest;
  if (!ft || ft.error) return;
  lastTrip = { name: p.pool?.name ?? 'pool', listed: ft.listedFeePct, round: ft.roundTripPct, extra: ft.extraPct };
  $('#trip-in').textContent = `$${ft.notionalUsd} ${ft.quoteSymbol ?? ''}`;
  $('#trip-fee').textContent = `listed ${pct(ft.listedFeePct)}`;
  $('#trip-out').textContent = `−${pct(ft.roundTripPct)}`;
  setTrip(tripStep);
}
(function animatePacket() {
  const pk = $('#packet');
  if (reduce) { pk.setAttribute('cx', 320); pk.setAttribute('cy', 85); return; }
  const svg = $('.trip-svg');
  pk.setAttribute('cx', 0); pk.setAttribute('cy', 85); pk.setAttribute('r', 5);
  let raf = 0;
  const seen = () => { const r = svg.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && !document.hidden; };
  const frame = (now) => {
    raf = 0;
    if (!seen()) return; // restarted by scroll
    const t = ((now / 2600) % 1);
    const x = 158 + t * (482 - 158);
    // a transform repaints without layout; setting cx/r re-laid out the SVG every frame
    pk.style.transform = `translate(${x.toFixed(1)}px, 0) scale(${x > 245 && x < 395 ? 0.6 : 1})`;
    raf = requestAnimationFrame(frame);
  };
  const wake = () => { if (!raf && seen()) raf = requestAnimationFrame(frame); };
  addEventListener('scroll', wake, { passive: true }); document.addEventListener('visibilitychange', wake); wake();
})();

// ---------- boot ----------
loadStats();
loadRadar();
setInterval(loadRadar, 60_000);
const q0 = new URLSearchParams(location.search).get('q');
if (q0) runScan(q0, { push: false });
$('#radar-more').addEventListener('click', () => {
  radarAll = true; renderRadar();
  // the button hides itself: hand focus to the first newly shown row instead of dropping it on <body>
  $$('#radar-table tbody tr')[10]?.querySelector('button, a')?.focus();
});

// ---------- pause ambient animation that is off screen (CSS animations otherwise keep painting) ----------
(function idleOffscreen() {
  const els = $$('.fx, .ticker, .hero');
  let queued = false;
  const check = () => {
    queued = false;
    for (const el of els) { const r = el.getBoundingClientRect(); el.classList.toggle('idle', document.hidden || r.bottom < 0 || r.top > innerHeight); }
  };
  const ask = () => { if (!queued) { queued = true; requestAnimationFrame(check); } };
  addEventListener('scroll', ask, { passive: true }); addEventListener('resize', ask); document.addEventListener('visibilitychange', ask); check();
})();

// ---------- section atmospheres follow the cursor ----------
if (!reduce) {
  let fxRaf = 0, fxEv = null;
  document.addEventListener('pointermove', (e) => {
    fxEv = e;
    if (fxRaf) return;
    fxRaf = requestAnimationFrame(() => {
      fxRaf = 0;
      const sec = fxEv.target.closest?.('.fx');
      if (!sec) return;
      const r = sec.getBoundingClientRect();
      sec.style.setProperty('--mx', `${(((fxEv.clientX - r.left) / r.width) * 100).toFixed(1)}%`);
      sec.style.setProperty('--my', `${(((fxEv.clientY - r.top) / r.height) * 100).toFixed(1)}%`);
      // grid sections: light the cell under the cursor (snapped to the 48px grid)
      if (sec.classList.contains('fx-grid')) {
        sec.style.setProperty('--cx', `${Math.floor((fxEv.clientX - r.left) / 48) * 48}px`);
        sec.style.setProperty('--cy', `${Math.floor((fxEv.clientY - r.top) / 48) * 48}px`);
      }
    });
  }, { passive: true });
}
