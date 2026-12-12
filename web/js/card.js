// Share card: a 1200x675 PNG drawn in the browser from the real result (no server, no tracking).
// The visitor downloads or copies it and posts it themselves; the X button opens a prefilled post they can edit.
const W = 1200, H = 675;
const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const STATE = { ok: '--ok', warn: '--risk-mid', bad: '--risk-high', unknown: '--ink-3' };
const GRADE = { A: '--ok', B: '--ok', C: '--risk-mid', D: '--risk-high', F: '--risk-high', '?': '--ink-3' };

function dither(ctx, x0, y0, w, h, color, seed = 7) {
  // the hero's pixel terrain, small: a falling dither field along the bottom edge
  ctx.fillStyle = color;
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const px = 10;
  for (let x = x0; x < x0 + w; x += px) {
    const crest = h * (0.45 + 0.35 * Math.sin((x - x0) / 140) * Math.cos((x - x0) / 63));
    for (let y = y0 + h - crest; y < y0 + h; y += px) {
      const depth = (y - (y0 + h - crest)) / crest;
      if (rnd() < 0.25 + depth * 0.75) ctx.fillRect(x, y, px - 2, px - 2);
    }
  }
}

/** Draw the card. data: { symbol, name, token, grade, verdict, reason: {level,title}, answers: [{state,label}], site } */
export async function drawCard(data) {
  await document.fonts?.ready;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  const font = css('--font') || 'sans-serif', mono = css('--mono') || 'monospace';
  ctx.fillStyle = css('--paper'); ctx.fillRect(0, 0, W, H);
  // grid + corner crosses (the site's survey grid)
  ctx.strokeStyle = css('--rule'); ctx.lineWidth = 1;
  for (let x = 0; x <= W; x += 60) { ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, H); ctx.stroke(); }
  for (let y = 0; y <= H; y += 60) { ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(W, y + 0.5); ctx.stroke(); }
  dither(ctx, 0, H - 170, W, 170, css('--accent-soft'));
  ctx.globalAlpha = 0.9; ctx.fillStyle = css('--paper'); ctx.fillRect(48, 48, W - 96, H - 200); ctx.globalAlpha = 1;
  ctx.strokeStyle = css('--rule-2'); ctx.strokeRect(48.5, 48.5, W - 97, H - 201);

  // brand
  const mark = new Image(); mark.src = '/brand/mark-bloom-clear.svg';
  await mark.decode().catch(() => {});
  if (mark.complete && mark.naturalWidth) ctx.drawImage(mark, 80, 80, 44, 44);
  ctx.fillStyle = css('--ink'); ctx.font = `600 30px ${font}`; ctx.textBaseline = 'middle';
  ctx.fillText('Preswap', 136, 103);
  ctx.font = `500 18px ${mono}`; ctx.fillStyle = css('--ink-3'); ctx.textAlign = 'right';
  ctx.fillText('PRE-TRADE CHECK · ROBINHOOD CHAIN', W - 80, 103); ctx.textAlign = 'left';

  // grade stamp
  const g = data.grade ?? '?';
  ctx.strokeStyle = css(GRADE[g] ?? '--ink-3'); ctx.lineWidth = 6;
  ctx.strokeRect(80, 160, 200, 200);
  ctx.fillStyle = css(GRADE[g] ?? '--ink-3'); ctx.font = `700 150px ${font}`; ctx.textAlign = 'center';
  ctx.fillText(g, 180, 268); ctx.textAlign = 'left';

  // token + verdict
  ctx.fillStyle = css('--ink'); ctx.font = `700 64px ${font}`;
  const sym = String(data.symbol ?? 'Token').slice(0, 14);
  ctx.fillText(sym, 320, 190);
  ctx.font = `500 20px ${mono}`; ctx.fillStyle = css('--ink-3');
  ctx.fillText(`${data.token.slice(0, 10)}…${data.token.slice(-8)}`, 320, 240);
  ctx.font = `500 26px ${font}`; ctx.fillStyle = css(GRADE[g] ?? '--ink-2');
  const words = String(data.verdict ?? '').split(' ');
  let line = '', y = 290;
  for (const w of words) { const t = line ? `${line} ${w}` : w; if (ctx.measureText(t).width > 780) { ctx.fillText(line, 320, y); line = w; y += 34; } else line = t; }
  if (line) ctx.fillText(line, 320, y);
  // the main reason, so a red grade next to green answers still makes sense
  if (data.reason?.title) {
    const lv = data.reason.level === 'high' ? '--risk-high' : data.reason.level === 'medium' ? '--risk-mid' : '--ink-2';
    ctx.font = `600 22px ${mono}`; ctx.fillStyle = css(lv);
    const tag = `${String(data.reason.level).toUpperCase()}  `;
    ctx.fillText(tag, 320, y + 46);
    ctx.font = `500 24px ${font}`; ctx.fillStyle = css('--ink');
    let t = String(data.reason.title);
    const room = 780 - ctx.measureText(tag).width - 20;
    while (ctx.measureText(t).width > room && t.length > 4) t = t.slice(0, -2);
    if (t !== String(data.reason.title)) t = t.trimEnd() + '…';
    ctx.font = `600 22px ${mono}`; const tw = ctx.measureText(tag).width;
    ctx.font = `500 24px ${font}`; ctx.fillText(t, 320 + tw + 8, y + 46);
  }

  // the quick answers as pills
  let x = 80; const py = 410;
  ctx.font = `600 22px ${mono}`;
  for (const a of (data.answers ?? []).slice(0, 4)) {
    const t = a.label;
    const w = ctx.measureText(t).width + 48;
    if (x + w > W - 80) break;
    ctx.fillStyle = css('--paper'); ctx.fillRect(x, py, w, 52);
    ctx.strokeStyle = css(STATE[a.state] ?? '--ink-3'); ctx.lineWidth = 2; ctx.strokeRect(x + 1, py + 1, w - 2, 50);
    ctx.fillStyle = css(STATE[a.state] ?? '--ink-3'); ctx.fillRect(x + 16, py + 22, 10, 10);
    ctx.fillStyle = css('--ink'); ctx.fillText(t, x + 34, py + 27);
    x += w + 14;
  }

  // footer: domain bottom right, disclaimer bottom left
  ctx.fillStyle = css('--paper-2'); ctx.fillRect(0, H - 56, W, 56);
  ctx.strokeStyle = css('--rule-2'); ctx.beginPath(); ctx.moveTo(0, H - 55.5); ctx.lineTo(W, H - 55.5); ctx.stroke();
  ctx.fillStyle = css('--ink'); ctx.font = `600 24px ${mono}`; ctx.textAlign = 'right';
  ctx.fillText(data.site.replace(/^https?:\/\//, ''), W - 40, H - 28);
  ctx.textAlign = 'left'; ctx.font = `500 16px ${mono}`; ctx.fillStyle = css('--ink-3');
  ctx.fillText(`Checked ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC · simulated, nothing signed · not financial advice`, 40, H - 28);
  return c;
}

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Open the share dialog for a result. */
export async function openShare(data) {
  const canvas = await drawCard(data);
  const url = `${data.site}/?q=${data.token}`;
  const safeSym = String(data.symbol ?? '').replace(/[^\w$.-]/g, '').slice(0, 16) || 'This token';
  const text = `${safeSym} on Preswap: grade ${data.grade ?? '?'}. ${(data.answers ?? []).slice(0, 3).map((a) => a.label).join(' · ')}. Checked with @preswapcloud. Not financial advice.`;
  let dlg = document.getElementById('share-dlg');
  if (!dlg) { dlg = document.createElement('dialog'); dlg.id = 'share-dlg'; dlg.className = 'share-dlg'; dlg.setAttribute('aria-labelledby', 'share-title'); document.body.appendChild(dlg); }
  const png = canvas.toDataURL('image/png');
  dlg.innerHTML = `<form method="dialog" class="share-inner">
      <div class="share-head"><strong id="share-title">Share card</strong><button class="btn btn-sm btn-ghost" value="close" aria-label="Close">Close</button></div>
      <img src="${png}" width="1200" height="675" alt="Preswap card: ${esc(data.symbol)} graded ${esc(data.grade)}">
      <div class="share-actions">
        <a class="btn btn-sm" download="preswap-${esc(String(data.symbol ?? 'token').replace(/[^\w-]/g, ''))}.png" href="${png}">Download PNG</a>
        <button type="button" class="btn btn-sm" data-copy-card>Copy image</button>
        <a class="btn btn-solid btn-sm" target="_blank" rel="noopener" href="https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}">Post on X</a>
      </div>
      <p class="note">X does not take images from a link: download or copy the card, then attach it to your post.</p>
    </form>`;
  dlg.querySelector('[data-copy-card]').addEventListener('click', async (e) => {
    const b = e.currentTarget;
    try {
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      b.textContent = 'Copied ✓';
    } catch { b.textContent = 'Copy not supported here'; }
    setTimeout(() => { b.textContent = 'Copy image'; }, 1600);
  });
  dlg.showModal();
}
