// Hero: a dithered "liquidity terrain" drawn on a low-res buffer and scaled up crisp.
// Red cells mark new pools the radar graded D/F (positions hashed from pool ids).
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);

function css(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
function rgb(hex) { const n = parseInt(hex.replace('#', ''), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
function hash(s) { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return (h >>> 0) / 4294967295; }

function ridgeAt(u, t, H, narrow = false) {
  const s = u * u * (3 - 2 * u);
  const rise = narrow ? 0.62 + 0.38 * s : 0.28 + 0.72 * s; // mountain climbs to the right, like a survey profile
  const wave = 0.62 + 0.2 * Math.sin(u * 6.1 + t * 0.12) + 0.1 * Math.sin(u * 15.7 - t * 0.09) + 0.05 * Math.sin(u * 37 + 1.3 + t * 0.05);
  return H * rise * wave;
}

export function startTerrain(canvas) {
  // the canvas is exactly one pixel per cell; CSS scales it up with image-rendering: pixelated
  const ctx = canvas.getContext('2d');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const CELL = 5;
  let W = 0, H = 0, img, running = true, risky = [], cols, phase, raf = 0, lastDraw = 0;
  const C = { paper: rgb(css('--paper')), soft: rgb(css('--accent-soft')), acc: rgb(css('--accent')), hi: rgb(css('--risk-high')),
    ink: rgb(css('--ink')) };

  // cursor: target position in cell units, smoothed every frame (time-based)
  const ptr = { tx: -999, ty: -999, x: -999, y: -999, on: 0, target: 0, last: performance.now() };
  const host = canvas.closest('section') || canvas.parentElement;
  if (!reduce) {
    host.addEventListener('pointermove', (e) => {
      const r = canvas.getBoundingClientRect();
      ptr.tx = (e.clientX - r.left) / CELL; ptr.ty = (e.clientY - r.top) / CELL;
      if (ptr.x < -900) { ptr.x = ptr.tx; ptr.y = ptr.ty; }
      ptr.target = 1;
    }, { passive: true });
    host.addEventListener('pointerleave', () => { ptr.target = 0; });
  }
  function stepPointer(now) {
    const dt = Math.min(0.05, (now - ptr.last) / 1000);
    ptr.last = now;
    const k = 1 - Math.exp(-dt * 9);   // follow speed
    const kp = 1 - Math.exp(-dt * 4);  // fade in/out
    ptr.x += (ptr.tx - ptr.x) * k; ptr.y += (ptr.ty - ptr.y) * k;
    ptr.on += (ptr.target - ptr.on) * kp;
  }
  // the terrain swells toward the cursor (gaussian bump under it)
  function ridgeWithCursor(x, u, t) {
    let r = ridgeAt(u, t, H, W < 110);
    if (ptr.on > 0.01) {
      const dx = x - ptr.x;
      const want = Math.max(0, (H - ptr.y) - r); // how far the cursor sits above the ridge
      const sigma = Math.max(8, W * 0.06);
      r += (want * 0.85 + H * 0.08) * ptr.on * Math.exp(-(dx * dx) / (2 * sigma * sigma));
    }
    return r;
  }

  function resize() {
    const r = canvas.getBoundingClientRect();
    W = Math.max(1, Math.ceil(r.width / CELL)); H = Math.max(1, Math.ceil(r.height / CELL));
    canvas.width = W; canvas.height = H; img = ctx.createImageData(W, H);
    cols = new Float32Array(W); phase = new Float32Array(W);
    if (!running || reduce) draw(performance.now());
  }

  function draw(now) {
    const t = now / 1000;
    const d = img.data;
    if (!reduce) stepPointer(now);
    const R = Math.max(6, Math.min(W, H) * 0.16); // scanner ring radius (cells)
    const box = R * 1.4, scan = ptr.on > 0.05;
    const ringR = R * (0.92 + 0.08 * Math.sin(t * 4));
    // per-column terms once per frame, not per cell
    for (let x = 0; x < W; x++) { const u = x / W; cols[x] = ridgeWithCursor(x, u, t); phase[x] = 2.4 * Math.sin(u * 5 + t * 0.22); }
    for (let x = 0; x < W; x++) {
      const u = x / W;
      const ridge = cols[x];
      const nearX = scan && Math.abs(x - ptr.x) < box;
      for (let y = 0; y < H; y++) {
        const yb = H - y; // height from the bottom
        const i = (y * W + x) * 4;
        let col = C.paper;
        if (yb < ridge) {
          const depth = ridge - yb;
          const th = BAYER[(y & 3) * 4 + (x & 3)];
          // white flow lines that follow the slope
          const line = Math.abs(Math.sin(depth * 0.16 + phase[x] + y * 0.015));
          const rim = Math.min(1, depth / 6);
          const v = (0.38 + 0.5 * (1 - depth / ridge)) * rim;
          if (line < 0.1 && depth > 3) col = C.paper;
          else if (v > th) col = v > 0.74 || line > 0.985 ? C.acc : C.soft;
        }
        // scanner reticle: a dithered ring + crosshair ticks around the cursor
        if (nearX && Math.abs(y - ptr.y) < box) {
          const dx = x - ptr.x, dy = y - ptr.y;
          const dist = Math.sqrt(dx * dx + dy * dy);
          const ring = Math.abs(dist - ringR);
          const tick = (Math.abs(dx) < 0.6 && Math.abs(Math.abs(dy) - R) < R * 0.35) || (Math.abs(dy) < 0.6 && Math.abs(Math.abs(dx) - R) < R * 0.35);
          if ((ring < 0.7 && BAYER[(y & 3) * 4 + (x & 3)] < ptr.on) || (tick && ptr.on > 0.5)) col = C.ink;
          else if (dist < R * 0.92 && yb < ridge && col === C.soft && BAYER[(y & 3) * 4 + (x & 3)] < 0.5 * ptr.on) col = C.acc; // lens: denser inside
        }
        d[i] = col[0]; d[i + 1] = col[1]; d[i + 2] = col[2]; d[i + 3] = 255;
      }
    }
    // risky pools: blink at a stable spot on the slope
    for (const r of risky) {
      const x = Math.floor((0.35 + 0.63 * r.h) * (W - 4)) + 2;
      const ridge = cols[x];
      const y = Math.min(H - 2, Math.max(1, Math.round(H - ridge * (0.35 + 0.5 * r.h2))));
      const on = reduce || Math.sin(t * 3 + r.h * 20) > -0.3;
      if (!on) continue;
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const i = ((y + dy) * W + (x + dx)) * 4;
        if (i >= 0 && i < d.length - 3) { d[i] = C.hi[0]; d[i + 1] = C.hi[1]; d[i + 2] = C.hi[2]; }
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  // ~30 fps while the cursor is in play, ~15 fps when idle (the waves move slowly); stops entirely off screen
  function onScreen() { const r = canvas.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && !document.hidden; }
  function loop(now) {
    raf = 0;
    if (!running || !onScreen()) return; // woken again by scroll / visibilitychange
    const gap = ptr.on > 0.02 || ptr.target ? 33 : 66;
    if (now - lastDraw >= gap) { lastDraw = now; draw(now); }
    raf = requestAnimationFrame(loop);
  }
  const wake = () => { if (running && !raf && onScreen()) raf = requestAnimationFrame(loop); };
  addEventListener('scroll', wake, { passive: true });
  document.addEventListener('visibilitychange', wake);
  host.addEventListener('pointermove', wake, { passive: true });

  new ResizeObserver(resize).observe(canvas);
  resize();
  if (reduce) { running = false; draw(0); } else wake();

  return {
    setRisky(ids) {
      risky = ids.slice(0, 24).map((id) => ({ h: hash(id), h2: hash(id + 'y') }));
      if (!running) draw(0);
    },
  };
}
