import { wallet, connect, onWallet, sendSteps, hasWallet } from './wallet.js?v=475a1848';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const EXPLORER = 'https://robinhoodchain.blockscout.com';
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '');
const form = $('#launch-form');
const out = $('#launch-out');
let plan = null;
let reviewSeq = 0; // bumps on every edit: a late review answer for old values is dropped
let launching = false;

function toast(msg) {
  let t = $('#toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; t.className = 'toast'; t.setAttribute('role', 'status'); document.body.appendChild(t); }
  t.textContent = msg; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 4200);
}
function paintWallet() {
  $$('[data-connect]').forEach((b) => { $('.btn-label', b).textContent = wallet.account ? short(wallet.account) : 'Connect wallet'; b.classList.toggle('on', Boolean(wallet.account)); });
}
onWallet(() => { paintWallet(); if (plan && !launching && String(plan.from || '').toLowerCase() !== String(wallet.account || '').toLowerCase()) { plan = null; out.innerHTML = EMPTY; preview(); } });
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-connect]');
  if (!b || b.getAttribute('aria-busy') === 'true') return;
  b.setAttribute('aria-busy', 'true');
  try { await connect(); } catch (err) { toast(err.message); } finally { b.removeAttribute('aria-busy'); paintWallet(); }
});

// live preview in plain words; the exact list comes from hookr-sdk on Review
const pct = (bps) => `${(bps / 100).toFixed(bps % 100 ? 1 : 0)}%`;
const EMPTY = '<p class="size-label">What your buyers will see</p><ul class="charges" id="preview-charges"></ul><p class="note">Updates as you change the blocks. The exact list comes from the launch SDK when you press Review.</p>';
function preview() {
  const f = form.elements;
  const cut = Number(f.creatorCutBps.value);
  const cap = Number(f.walletCapBps.value);
  $('#l-cut-out').textContent = pct(cut);
  $('#l-cap-out').textContent = cap ? `${pct(cap)} of supply` : 'off';
  f.creatorCutBps.setAttribute('aria-valuetext', pct(cut));
  f.walletCapBps.setAttribute('aria-valuetext', cap ? `${pct(cap)} of supply` : 'off');
  const list = $('#preview-charges');
  if (plan || !list) return;
  const lines = ['Swap fee 0.3%, rising when the price moves fast', 'Anti-Snipe: 10% tax on buys, falling to 0% over 5 minutes'];
  if (cut) lines.push(`Creator cut: ${pct(cut)} of each buy and each sell, paid to the launching wallet`);
  if (f.exitClock.checked) lines.push('Exit Clock: 1% on a sale right after buying, falling to 0% over 24 hours');
  if (f.sandwichGuard.checked) lines.push('Sandwich Guard: up to 10% on a same-block buy and sell, paid to holders');
  if (cap) lines.push(`Wallet Cap: no wallet buys more than ${pct(cap)} of supply during the launch guard`);
  lines.push(f.recapture.checked ? 'Arbitrage recapture on' : 'Arbitrage recapture off');
  list.innerHTML = lines.map((l) => `<li>${esc(l)}</li>`).join('');
}
form.addEventListener('input', () => {
  if (launching) return;
  reviewSeq++;
  if (plan || !$('#preview-charges')) { plan = null; out.innerHTML = EMPTY; }
  preview();
});

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = form.elements;
  const btn = $('button[type=submit]', form);
  for (const el of [f.name, f.symbol]) el.removeAttribute('aria-invalid');
  if (!f.name.value.trim()) { f.name.setAttribute('aria-invalid', 'true'); f.name.focus(); toast('Give the token a name.'); return; }
  if (!/^[A-Za-z0-9]{1,11}$/.test(f.symbol.value)) { f.symbol.setAttribute('aria-invalid', 'true'); f.symbol.focus(); toast('Symbol: 1 to 11 letters or numbers.'); return; }
  if (!hasWallet()) { out.innerHTML = '<p class="note err">No browser wallet found. Install MetaMask, Rabby or another wallet, then reload.</p>'; return; }
  if (launching) return;
  const seq = ++reviewSeq;
  plan = null;
  btn.disabled = true; btn.setAttribute('aria-busy', 'true');
  out.innerHTML = '<p class="note">Building the launch and simulating it from your wallet…</p>';
  try {
    if (!wallet.account) await connect();
    const body = {
      account: wallet.account, name: f.name.value.trim(), symbol: f.symbol.value.trim(), tagline: f.tagline.value.trim(),
      creatorCutBps: Number(f.creatorCutBps.value), walletCapBps: Number(f.walletCapBps.value),
      sandwichGuard: f.sandwichGuard.checked, exitClock: f.exitClock.checked, recapture: f.recapture.checked,
      devBuyEth: f.devBuyEth.value.trim() || '0', marketCapUsd: f.marketCapUsd.value.replace(/[,\s$]/g, ''),
    };
    const r = await fetch('/api/launch-plan', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({ error: `Request failed (${r.status})` }));
    if (seq !== reviewSeq) return; // the form changed while this was building
    if (!r.ok || j.error) throw new Error(j.error || `Request failed (${r.status})`);
    plan = j;
    const dev = Number(j.devBuyEth) ? `, dev buy ${esc(j.devBuyEth)} ETH${j.devBuyTokens ? ` for about ${esc(Number(j.devBuyTokens).toLocaleString('en-US', { maximumFractionDigits: 0 }))} ${esc(j.symbol)}` : ''}` : '';
    out.innerHTML = `<p class="size-label">Ready to sign</p>
      <div class="size-you"><strong>${esc(j.name)} (${esc(j.symbol)})</strong> will be at <span class="mono">${esc(j.tokenAddress)}</span>.
      You send <strong>${esc(j.sendsEth)} ETH</strong> (launch fee ${esc(j.launchFeeEth)} ETH${dev}).</div>
      <p class="size-label">Charges, frozen at launch</p>
      <ul class="charges">${j.charges.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>
      <ol class="steps-list">${j.steps.map((s, i) => `<li data-step="${i}"><span class="st">${i + 1}</span><span>${esc(s.label)}</span><span class="sx"></span></li>`).join('')}</ol>
      <p class="note">Simulated from ${esc(short(wallet.account))} just now: it succeeds. Prices move, so review again if you wait.</p>
      <button type="button" class="btn btn-solid" data-launch-send><span class="btn-label">Sign and launch</span><svg class="ic spin" aria-hidden="true"><use href="/icons.svg#i-loader-circle"/></svg></button>`;
  } catch (err) {
    if (seq === reviewSeq) out.innerHTML = `<p class="note err">${esc(err.message)}</p>`;
  } finally { btn.disabled = false; btn.removeAttribute('aria-busy'); }
});

out.addEventListener('click', async (e) => {
  const send = e.target.closest('[data-launch-send]');
  const p = plan;
  if (!send || !p || launching) return;
  launching = true; form.inert = true;
  send.disabled = true; send.setAttribute('aria-busy', 'true');
  const settle = (html) => { const n = document.createElement('p'); n.className = 'note ok-note'; n.tabIndex = -1; n.innerHTML = html; send.replaceWith(n); n.focus(); };
  const txa = (h, t = 'tx') => (h ? `<a href="${EXPLORER}/tx/${esc(h)}" target="_blank" rel="noopener">${t}</a>` : '');
  try {
    const hashes = await sendSteps(p.steps, (i, state, info) => {
      const li = $(`[data-step="${i}"]`, out);
      if (!li) return;
      li.dataset.state = state;
      $('.sx', li).innerHTML = state === 'sign' ? 'Confirm in wallet…' : state === 'pending' ? `Pending ${txa(info?.hash)}`
        : state === 'done' ? `Done ${txa(info?.hash)}` : state === 'stuck' ? `Still pending ${txa(info?.hash)}` : esc(info?.error || 'Failed');
    }, { from: p.from });
    settle(`Launched. <a href="/?q=${esc(p.tokenAddress)}">Check ${esc(p.symbol)} on Preswap</a> · ${txa(hashes.at(-1), 'transaction')}`);
    plan = null;
  } catch (err) {
    toast(err.message);
    if (err.sent > 0) { plan = null; settle(`${esc(err.message)} Check the explorer before launching again. ${txa(err.hash)}`); }
    else if (err.stale) { plan = null; out.innerHTML = EMPTY; preview(); }
    else { send.disabled = false; send.removeAttribute('aria-busy'); }
  } finally { launching = false; form.inert = false; }
});

preview();
paintWallet();
