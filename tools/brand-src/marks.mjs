// Three logo directions, drawn on a pixel grid so they stay crisp at 16px.
import { writeFileSync } from 'node:fs';
const INK = '#0b1020', ACC = '#2448d8', MID = '#5b7cf0', RED = '#d1361b';
const px = (cells, size, pad = 0) => cells.map(([x, y, c, s = 1]) => {
  const o = (1 - s) / 2;
  return `<rect x="${x + o + pad}" y="${y + o + pad}" width="${s}" height="${s}" fill="${c}"/>`;
}).join('');
const svg = (body, n) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges">${body}</svg>`;

// A — "Scope": viewfinder brackets around a pixel hook; the hook's barb is the red risk pixel
function scope(ink = INK, acc = ACC) {
  const c = [];
  // 2px-thick brackets, 4px long, so they hold up at 16px
  const L = (x, y, dx, dy) => { for (let i = 0; i < 4; i++) for (let t = 0; t < 2; t++) { c.push([x + dx * i, y + dy * t, ink]); c.push([x + dx * t, y + dy * i, ink]); } };
  L(0, 0, 1, 1); L(15, 0, -1, 1); L(0, 15, 1, -1); L(15, 15, -1, -1);
  const sq = (x, y, col) => { c.push([x, y, col]); c.push([x + 1, y, col]); c.push([x, y + 1, col]); c.push([x + 1, y + 1, col]); };
  // 2px hook: shank, belly, rise; red barb sits inside the curve
  for (let y = 3; y <= 9; y += 2) sq(9, y, acc);
  sq(9, 11, acc); sq(7, 11, acc); sq(5, 11, acc); sq(5, 9, acc);
  sq(5, 7, RED);
  return svg(px(c), 16);
}
// B — "Dissolve": a solid block that breaks into dither on the left, like the hero words
function dissolve(ink = INK, acc = ACC) {
  const c = [];
  const B = [[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]];
  for (let y = 0; y < 12; y++) for (let x = 0; x < 12; x++) {
    if (x >= 6) { c.push([x, y, acc]); continue; }
    const t = (x + 1) / 7; // density rises toward the block
    if (B[y % 4][x % 4] / 16 < t * t) c.push([x, y, MID]);
  }
  // the "read" cut: one ink row through the block = the scan line
  for (let x = 6; x < 12; x++) c.push([x, 5, ink]);
  c.push([11, 5, RED]);
  return svg(px(c), 12);
}
// C — "Gate": two pixel arrows (swap) passing through a checkpoint slot
function gate(ink = INK, acc = ACC) {
  const c = [];
  for (let y = 0; y < 12; y++) if (y !== 3 && y !== 8) { c.push([5, y, ink]); c.push([6, y, ink]); }
  // arrow right (row 3), arrow left (row 8)
  for (let x = 0; x <= 10; x++) c.push([x, 3, acc]);
  c.push([10, 2, acc]); c.push([9, 1, acc]); c.push([10, 4, acc]); c.push([9, 5, acc]);
  for (let x = 1; x <= 11; x++) c.push([x, 8, acc]);
  c.push([1, 7, acc]); c.push([2, 6, acc]); c.push([1, 9, acc]); c.push([2, 10, acc]);
  c.push([5, 3, RED]); c.push([6, 3, RED]);
  return svg(px(c), 12);
}
const marks = { scope, dissolve, gate };
for (const [k, f] of Object.entries(marks)) {
  writeFileSync(`web/brand/mark-${k}.svg`, f());
  writeFileSync(`web/brand/mark-${k}-light.svg`, f('#fbfcfe', '#7d97ff'));
}
// preview sheet
const cell = (k, sz, dark) => `<div class="c ${dark ? 'dk' : ''}"><img src="/brand/mark-${k}${dark ? '-light' : ''}.svg" width="${sz}" height="${sz}"><span>${sz}px</span></div>`;
const CSS = `
body{margin:0;padding:32px;font:14px/1.4 Geist,system-ui,sans-serif;background:#fbfcfe;color:#0b1020}
h2{font-weight:500;margin:0 0 4px}.row{display:flex;gap:16px;align-items:end;margin:12px 0 36px;flex-wrap:wrap}
.c{display:grid;place-items:center;gap:6px;padding:14px;border:1px solid #dfe4ef;border-radius:4px;min-width:72px}.c span{font:11px monospace;color:#5f6679}
.dk{background:#0b1020}.dk span{color:#9aa3bd}img{image-rendering:pixelated}
.banner{width:600px;height:200px;background:#0b1020;color:#fbfcfe;display:flex;align-items:center;gap:20px;padding:0 40px;border-radius:4px;box-sizing:border-box}
.banner b{font-size:44px;font-weight:600;letter-spacing:-.03em}.banner i{margin-left:auto;font:12px monospace;color:#9aa3bd;font-style:normal}
p{color:#3b4256;max-width:70ch;margin:0}`;
const html = `<!doctype html><meta charset="utf-8"><title>Logo directions</title><link rel="stylesheet" href="/brand/logos.css">
${[['scope', 'A · Scope', 'Viewfinder brackets around a pixel hook. The barb is the red risk pixel. Says it straight: we put the hook under the lens.'],
   ['dissolve', 'B · Dissolve', 'A solid block that breaks into dither on the left, the same dot pattern as the hero words. One ink scan line cuts through it.'],
   ['gate', 'C · Gate', 'Two swap arrows pass a checkpoint. The red pixel is where the check happens.']].map(([k, t, d]) =>
  `<h2>${t}</h2><p>${d}</p><div class="row">${[16, 32, 64, 128].map((s) => cell(k, s)).join('')}${cell(k, 64, true)}
  <div class="banner"><img src="/brand/mark-${k}-light.svg" width="72" height="72"><b>Preswap</b><i>check the token, then trade it</i></div></div>`).join('')}`;
writeFileSync('web/brand/logos.html', html);
writeFileSync('web/brand/logos.css', CSS);
console.log('ok');
