// "Pixel Bloom": a soft band of light that breaks into a pixel mosaic at its edge.
// Two layers per scene: a tiny low-res canvas scaled up and blurred (the glow), and a crisp block mosaic on top.
// Used for the hero (cursor = a scanner that pixelates what is under it; red blocks = pools the radar graded D/F)
// and for quiet strips elsewhere ([data-bloom="horizon"|"corner"]).
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const hash = (n) => { n = Math.imul(n ^ (n >>> 15), 0x2c1b3c6d); n = Math.imul(n ^ (n >>> 12), 0x297a2d39); return ((n ^ (n >>> 15)) >>> 0) / 4294967295; };
const hashS = (s) => { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return (h >>> 0) / 4294967295; };
const mix = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

const DEEP = [10, 26, 110], COB = [40, 98, 255], CYAN = [70, 208, 255], CORE = [228, 244, 255], WARM = [255, 84, 112], AMBER = [255, 150, 80];
// light intensity -> colour, cool ramp
function cool(i) {
  if (i < 0.35) return mix([0, 0, 0], DEEP, i / 0.35);
  if (i < 0.62) return mix(DEEP, COB, (i - 0.35) / 0.27);
  if (i < 0.86) return mix(COB, CYAN, (i - 0.62) / 0.24);
  return mix(CYAN, CORE, (i - 0.86) / 0.14);
}
// the horizon runs a spectrum left to right: cobalt, warm pink, amber
function spectrum(i, u) {
  const hue = u < 0.55 ? mix(COB, WARM, ss(0.25, 0.55, u)) : mix(WARM, AMBER, ss(0.6, 0.9, u));
  if (i < 0.4) return mix([0, 0, 0], mix(DEEP, hue, 0.5), i / 0.4);
  if (i < 0.85) return mix(mix(DEEP, hue, 0.5), hue, (i - 0.4) / 0.45);
  return mix(hue, CORE, (i - 0.85) / 0.15 * 0.6);
}

const SCENES = {
  // hero: a wave that dips across the stage and climbs to the right, a thin warm streak riding its left crest
  hero: {
    field(u, v, t) {
      const c = 0.97 - 0.34 * ss(0.2, 1, u) + 0.06 * Math.sin(u * 4.1 + 0.7 + t * 0.22) + 0.025 * Math.sin(u * 9.2 - t * 0.35);
      const w = 0.085 + 0.035 * Math.sin(u * 2.1 + t * 0.17) + 0.05 * ss(0.6, 1, u);
      const d = (v - c) / w;
      let i = Math.exp(-d * d);
      i += 0.22 * Math.exp(-(((v - 1.02) / 0.12) ** 2)) * ss(0.1, 0.7, u); // haze on the floor
      const warm = Math.exp(-(((v - (c - w * 0.95)) / (w * 0.28)) ** 2)) * (1 - ss(0.35, 0.6, u)) * 0.9;
      return { i: Math.min(1, i), warm, halo: Math.exp(-((d / 2.6) ** 2)) };
    },
    colour(f) { return mix(cool(f.i), WARM, Math.min(0.85, f.warm)); },
    // where blocks appear: mostly the right side, a few at the lower left, always near the light
    mosaic(u, v, f) { return f.halo > 0.12 ? (0.06 + 0.94 * ss(0.55, 0.95, u)) * ss(0.5, 0.66, v) + 0.35 * ss(0.85, 1, v) * (1 - ss(0.1, 0.3, u)) : 0; },
  },
  // footer: a glowing mound on the horizon, pixels rising off its peak
  horizon: {
    field(u, v, t) {
      const peak = Math.exp(-(((u - 0.62 - 0.03 * Math.sin(t * 0.2)) / 0.2) ** 2));
      const c = 0.98 - 0.55 * peak;
      const d = (v - c) / (0.14 + 0.1 * peak);
      const i = v > c ? Math.max(0, 1 - (v - c) * 1.4) : Math.exp(-d * d);
      return { i: Math.min(1, i * (0.45 + 0.55 * peak + 0.25 * Math.exp(-(((v - 0.98) / 0.04) ** 2)))), u, halo: Math.exp(-((d / 2.2) ** 2)) * peak };
    },
    colour(f) { return spectrum(f.i, f.u); },
    mosaic(u, v, f) { return f.halo > 0.15 ? 0.75 * ss(0.3, 0.75, u) * (1 - ss(0.85, 1, u)) : 0; },
  },
  // panel corner: light pooling in the lower right of a box
  corner: {
    field(u, v, t) {
      const r = Math.hypot((u - 1.05) / 0.75, (v - 1.1) / 0.9);
      const i = Math.max(0, 1 - r) ** 1.4 * (0.9 + 0.1 * Math.sin(t * 0.4 + u * 4));
      return { i, u: 0.15 + 0.85 * u * v, halo: i };
    },
    colour(f) { return spectrum(f.i, f.u); },
    mosaic(u, v, f) { return f.halo > 0.04 ? ss(0.35, 0.9, u) : 0; },
  },
};

function scene(host, kind, opts = {}) {
  const S = SCENES[kind];
  const soft = document.createElement('canvas'); soft.className = 'bloom-soft';
  const blocks = opts.canvas || document.createElement('canvas'); blocks.classList.add('bloom-blocks');
  host.prepend(soft); if (!opts.canvas) host.append(blocks);
  const sx = soft.getContext('2d'), bx = blocks.getContext('2d');
  const SW = 96, SH = 48;
  soft.width = SW; soft.height = SH;
  const simg = sx.createImageData(SW, SH);
  let cols = 1, rows = 1, bimg, cell = 28, risky = [], raf = 0, last = 0;
  const ptr = { tx: -9, ty: -9, x: -9, y: -9, on: 0, target: 0, t: performance.now() };

  function resize() {
    const r = host.getBoundingClientRect();
    cell = opts.cell ? opts.cell(r.width) : Math.max(18, Math.min(34, r.width / 46));
    cols = Math.max(1, Math.ceil(r.width / cell)); rows = Math.max(1, Math.ceil(r.height / cell));
    blocks.width = cols; blocks.height = rows;
    blocks.style.width = `${cols * cell}px`; blocks.style.height = `${rows * cell}px`;
    bimg = bx.createImageData(cols, rows);
    draw(performance.now());
  }

  function draw(now) {
    const t = reduce ? 4 : now / 1000;
    // pointer (only the hero listens)
    const dt = Math.min(0.05, (now - ptr.t) / 1000); ptr.t = now;
    ptr.x += (ptr.tx - ptr.x) * (1 - Math.exp(-dt * 10)); ptr.y += (ptr.ty - ptr.y) * (1 - Math.exp(-dt * 10));
    ptr.on += (ptr.target - ptr.on) * (1 - Math.exp(-dt * 5));
    // glow layer
    const sd = simg.data;
    for (let y = 0; y < SH; y++) for (let x = 0; x < SW; x++) {
      const f = S.field(x / (SW - 1), y / (SH - 1), t); const c = S.colour(f); const k = (y * SW + x) * 4;
      sd[k] = c[0]; sd[k + 1] = c[1]; sd[k + 2] = c[2]; sd[k + 3] = 255;
    }
    sx.putImageData(simg, 0, 0);
    // mosaic layer: each block samples the same light, shows if its dice roll beats the local chance
    const bd = bimg.data; bd.fill(0);
    const slot = Math.floor(t * 0.6);
    const lensR = 4.2;
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
      const u = (x + 0.5) / cols, v = (y + 0.5) / rows, f = S.field(u, v, t);
      const id = y * 4096 + x;
      let p = S.mosaic(u, v, f);
      const twinkle = hash(id * 31 + Math.floor(slot + hash(id) * 7));
      let lens = 0;
      if (ptr.on > 0.02) { const dd = Math.hypot(x + 0.5 - ptr.x, y + 0.5 - ptr.y) / lensR; if (dd < 1) { lens = (1 - dd * dd) * ptr.on; p = Math.max(p, lens * 1.2); } }
      if (!(hash(id * 7 + 3) * 0.75 + twinkle * 0.25 < p)) continue;
      // blocks are quantised: brighter steps than the glow, so the edge reads as pixels
      const q = Math.round(Math.min(1, f.i * 1.25 + 0.12 + lens * 0.35) * 5) / 5;
      const c = S.colour({ ...f, i: q });
      const k = (y * cols + x) * 4;
      bd[k] = c[0]; bd[k + 1] = c[1]; bd[k + 2] = c[2]; bd[k + 3] = Math.round(255 * Math.min(1, 0.35 + q));
    }
    for (const r of risky) {
      const x = Math.min(cols - 1, Math.floor((0.55 + 0.43 * r.h) * cols)), y = Math.min(rows - 1, Math.max(0, Math.floor((0.35 + 0.55 * r.h2) * rows)));
      if (!reduce && Math.sin(t * 3 + r.h * 20) < -0.3) continue;
      const k = (y * cols + x) * 4; bd[k] = 255; bd[k + 1] = 77; bd[k + 2] = 61; bd[k + 3] = 255;
    }
    bx.putImageData(bimg, 0, 0);
  }

  const onScreen = () => { const r = host.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && !document.hidden; };
  const gap = opts.fps ? 1000 / opts.fps : 33;
  function loop(now) {
    raf = 0;
    if (!onScreen()) return;
    if (now - last >= (ptr.on > 0.02 ? 33 : gap)) { last = now; draw(now); }
    raf = requestAnimationFrame(loop);
  }
  const wake = () => { if (!reduce && !raf && onScreen()) raf = requestAnimationFrame(loop); };
  addEventListener('scroll', wake, { passive: true }); document.addEventListener('visibilitychange', wake);
  if (opts.pointer && !reduce) {
    const zone = host.closest('section') || host;
    zone.addEventListener('pointermove', (e) => {
      const r = blocks.getBoundingClientRect();
      ptr.tx = (e.clientX - r.left) / cell; ptr.ty = (e.clientY - r.top) / cell;
      if (ptr.x < -8) { ptr.x = ptr.tx; ptr.y = ptr.ty; }
      ptr.target = 1; wake();
    }, { passive: true });
    zone.addEventListener('pointerleave', () => { ptr.target = 0; });
  }
  new ResizeObserver(resize).observe(host);
  resize(); wake();
  return { setRisky(ids) { risky = ids.slice(0, 24).map((id) => ({ h: hashS(id), h2: hashS(`${id}y`) })); if (reduce) draw(0); } };
}

export function startBloom(canvas) {
  for (const el of document.querySelectorAll('[data-bloom]')) scene(el, el.dataset.bloom, { fps: 12, cell: (w) => Math.max(14, Math.min(26, w / 40)) });
  return canvas ? scene(canvas.parentElement, 'hero', { canvas, pointer: true, fps: 24 }) : null;
}
