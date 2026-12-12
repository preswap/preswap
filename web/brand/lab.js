// Logo lab: vector shapes rasterised onto a pixel grid with ordered dither, so the marks share the hero terrain's language.
const NAVY = '#0b1020', C1 = '#2448d8', C2 = '#5b7cf0', C3 = '#a9baff', FOAM = '#eef2ff', RED = '#e2412a';
const BAYER = [[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]].map((r) => r.map((v) => (v + 0.5) / 16));

// coverage grid of a Path2D (100-unit space) at n×n
function coverage(path, n, ss = 6, rule = 'nonzero') {
  const c = document.createElement('canvas'); c.width = c.height = n * ss;
  const x = c.getContext('2d'); x.scale((n * ss) / 100, (n * ss) / 100); x.fill(new Path2D(path), rule);
  const d = x.getImageData(0, 0, n * ss, n * ss).data;
  const g = [];
  for (let j = 0; j < n; j++) { g[j] = []; for (let i = 0; i < n; i++) { let s = 0; for (let v = 0; v < ss; v++) for (let u = 0; u < ss; u++) s += d[(((j * ss + v) * n * ss) + i * ss + u) * 4 + 3]; g[j][i] = s / (ss * ss * 255); } }
  return g;
}
const rects = (cells) => cells.map(([i, j, f]) => `<rect x="${i}" y="${j}" width="1" height="1" fill="${f}"/>`).join('');
const svg = (n, body, bg) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges">${bg ? `<rect width="${n}" height="${n}" rx="${n * 0.22}" fill="${bg}"/>` : ''}${body}</svg>`;

// A — CURL: a breaking wave whose curl is the hook. Dithered from foam at the crest to deep cobalt at the base.
const CURL = 'M4 94 C6 70 18 44 38 29 C55 16 77 10 91 21 C101 30 101 51 89 60 C80 66 69 62 67 53 C65 45 71 39 78 42 C71 33 57 35 49 45 C41 55 41 70 49 79 C57 87 72 89 96 85 L96 94 Z';
const BACK = 'M40 94 C50 80 62 72 74 72 C84 72 92 78 98 84 L98 94 Z';
function curl(n, bg = NAVY) {
  const g = coverage(CURL, n), b = coverage(BACK, n), out = [];
  // back swell first, darker, so the curl sits in front of a second wave like the hero terrain
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) if (b[j][i] >= 0.5 && g[j][i] < 0.5 && BAYER[j % 4][i % 4] < 0.7) out.push([i, j, '#1d3bb0']);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    if (g[j][i] < 0.5) continue;
    const up = j > 0 ? g[j - 1][i] : 0, t = BAYER[j % 4][i % 4], h = j / n;
    const edge = up < 0.5;
    const col = edge && h < 0.75 ? FOAM : h < 0.35 ? (t < 0.6 ? C3 : C2) : h < 0.6 ? (t < 0.55 ? C2 : C1) : (t < 0.2 ? C2 : C1);
    out.push([i, j, col]);
  }
  // red barb at the tip of the curl (the risk the tool looks for)
  const tip = [Math.round(n * 0.745), Math.round(n * 0.44)];
  out.push([tip[0], tip[1], RED]);
  if (n >= 24) out.push([tip[0] + 1, tip[1], RED], [tip[0], tip[1] + 1, RED], [tip[0] + 1, tip[1] + 1, RED]);
  return svg(n, rects(out), bg);
}

// B — SCANLINES: stacked horizontal lines that swell into a wave, like a scanner reading the terrain
function lines(n, bg = NAVY) {
  const out = [], rows = Math.max(5, Math.round(n / 4.5)), step = n / (rows + 1);
  for (let r = 1; r <= rows; r++) {
    const y0 = Math.round(r * step + n * 0.08);
    for (let i = Math.round(n * 0.12); i < Math.round(n * 0.88); i++) {
      const x = i / n;
      const bump = Math.exp(-((x - 0.42) ** 2) / 0.018) * (0.30 + 0.06 * r) + Math.exp(-((x - 0.74) ** 2) / 0.01) * 0.12;
      const y = Math.round(y0 - bump * n * 0.55 * (1 - r / (rows + 2)));
      const col = r === 1 ? C3 : r < rows / 2 + 1 ? C2 : C1;
      out.push([i, y, col]);
    }
  }
  // red reading on the top crest
  const top = out.filter((c) => c[2] === C3).sort((a, b) => a[1] - b[1])[0];
  out.push([top[0], top[1] - 1 - (n >= 24 ? 1 : 0), RED]);
  if (n >= 24) out.push([top[0] + 1, top[1] - 2, RED], [top[0], top[1] - 1, RED], [top[0] + 1, top[1] - 1, RED]);
  return svg(n, rects(out), bg);
}

// C — LURE: a hook dropped into a dithered sea; the barb hides under the surface
const SEA2 = 'M0 56 C12 48 22 48 34 55 C46 62 58 62 70 54 C80 47 90 47 100 53 L100 100 L0 100 Z';
const HOOK = 'M47 20 L54 20 L54 66 A9 9 0 0 0 72 66 L72 50 L80 58 L80 66 A16.5 16.5 0 0 1 47 66 Z';
const EYE = 'M50.5 4 A8 8 0 1 0 50.6 4 Z M50.5 8.5 A3.5 3.5 0 1 1 50.4 8.5 Z';
function lure(n, bg = NAVY) {
  const sea = coverage(SEA2, n), hk = coverage(HOOK, n), eye = coverage(EYE, n, 6, 'evenodd'), out = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const t = BAYER[j % 4][i % 4], h = j / n, inSea = sea[j][i] >= 0.5, inHook = hk[j][i] >= 0.5 || eye[j][i] >= 0.5;
    if (inHook && !inSea) out.push([i, j, FOAM]);
    else if (inHook && inSea) out.push([i, j, t < 0.85 ? C3 : C2]);      // the hook seen through the water
    else if (inSea) { const top = j > 0 && sea[j - 1][i] < 0.5; out.push([i, j, top ? FOAM : t < 0.18 ? C2 : h < 0.8 ? C1 : '#1d3bb0']); }
  }
  const bx = Math.round(n * 0.74), by = Math.round(n * 0.52);
  out.push([bx, by, RED]); if (n >= 24) out.push([bx + 1, by, RED], [bx, by + 1, RED], [bx + 1, by + 1, RED]);
  return svg(n, rects(out), bg);
}


// D — BLOOM: the Curl recoloured as light (Pixel Bloom UI): white core on the crest, cyan to cobalt to deep below,
// a warm streak on the rising face, and the back of the wave breaking into loose pixels. Red barb stays: the risk.
const INK = '#050608', B_CORE = '#e8f6ff', B_CYAN = '#46d0ff', B_COB = '#2f6bff', B_DEEP = '#1430a8', B_WARM = '#ff5a78';
const bh = (i, j) => { let n = Math.imul(i * 374761393 + j * 668265263, 1274126177); n ^= n >>> 13; return ((Math.imul(n, 1103515245) >>> 0) % 1000) / 1000; };
function bloom(n, bg = INK) {
  const g = coverage(CURL, n), b = coverage(BACK, n), out = [];
  const top = []; for (let i = 0; i < n; i++) { top[i] = n; for (let j = 0; j < n; j++) if (g[j][i] >= 0.5) { top[i] = j; break; } }
  // loose pixels where the back swell would be: denser low, thinning upward (skipped at favicon size)
  if (n >= 24) for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    if (g[j][i] >= 0.5 || b[j][i] < 0.3) continue;
    const p = 0.25 + 0.6 * (j / n) * b[j][i];
    if (bh(i, j) < p) out.push([i, j, bh(j, i) < 0.35 ? B_CYAN : bh(i + 7, j) < 0.6 ? B_COB : B_DEEP]);
  }
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    if (g[j][i] < 0.5) continue;
    const d = (j - top[i]) / n, t = BAYER[j % 4][i % 4];
    let col = d < 0.05 ? B_CORE : d < 0.12 ? (t < 0.7 ? B_CYAN : B_CORE) : d < 0.24 ? (t < 0.6 ? B_COB : B_CYAN) : d < 0.4 ? (t < 0.75 ? B_COB : B_DEEP) : (t < 0.3 ? B_COB : B_DEEP);
    if (i < n * 0.42 && j > n * 0.38 && d < 0.11) col = d < 0.04 ? B_CORE : B_WARM;
    out.push([i, j, col]);
  }
  const tip = [Math.round(n * 0.745), Math.round(n * 0.44)];
  out.push([tip[0], tip[1], '#ff4d3d']);
  if (n >= 24) out.push([tip[0] + 1, tip[1], '#ff4d3d'], [tip[0], tip[1] + 1, '#ff4d3d'], [tip[0] + 1, tip[1] + 1, '#ff4d3d']);
  return svg(n, rects(out), bg);
}

const MARKS = { bloom: ['D · Bloom', 'The Curl as light: white core on the crest, a warm streak on the face, the back breaking into pixels. Red barb = the risk.', bloom],
  curl: ['A · Curl', 'A breaking wave whose curl is the hook. Foam on the crest, deep cobalt below, red barb at the tip.', curl],
  lines: ['B · Scanlines', 'Stacked scan lines that swell into the terrain wave. A red reading sits on the crest.', lines],
  lure: ['C · Lure', 'A hook dropped into a dithered sea. The barb, in red, hides under the surface: the trap you cannot see from the chart.', lure] };
window.MARKS = MARKS;
const root = document.getElementById('lab');
for (const [k, [t, d, f]] of Object.entries(MARKS)) {
  const sizes = [[16, 16], [32, 32], [64, 32], [128, 32]];
  root.insertAdjacentHTML('beforeend', `<section><h2>${t}</h2><p>${d}</p><div class="row">
    ${sizes.map(([px, grid]) => `<div class="c"><img alt="" width="${px}" height="${px}" src="data:image/svg+xml,${encodeURIComponent(f(px <= 16 ? 16 : grid))}"><span>${px}px</span></div>`).join('')}
    <div class="c lt"><img alt="" width="64" height="64" src="data:image/svg+xml,${encodeURIComponent(f(32))}"><span>on light</span></div>
    <div class="banner"><img alt="" width="96" height="96" src="data:image/svg+xml,${encodeURIComponent(f(32))}"><b>Preswap</b><i>read the hook before you swap</i></div></div></section>`);
}
