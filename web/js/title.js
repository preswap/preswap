// Hero title: every line is sized to fill the box edge to edge, and letters shy away from the cursor.
export function startTitle(h1) {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const lines = [...h1.querySelectorAll('.line')];

  // 1) split each line's text into letter spans (keeps the .dither wrapper styling per letter)
  const letters = [];
  for (const line of lines) {
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const node of nodes) {
      const frag = document.createDocumentFragment();
      for (const ch of node.textContent) {
        const s = document.createElement('span');
        s.className = ch === ' ' ? 'ch sp' : 'ch';
        s.textContent = ch === ' ' ? ' ' : ch;
        frag.appendChild(s);
        if (ch !== ' ') letters.push({ el: s, x: 0, y: 0, r: 0, cx: 0, cy: 0 });
      }
      node.replaceWith(frag);
    }
  }

  // 2) fit: measure each line at a known size, then scale so it spans the title's full width
  function fit() {
    // the title runs edge to edge of the viewport (scrollbar excluded)
    document.documentElement.style.setProperty('--vw', `${document.documentElement.clientWidth}px`);
    const target = h1.clientWidth;
    if (!target) return;
    const ctx = (fit.c ??= document.createElement('canvas').getContext('2d'));
    for (const line of lines) {
      line.style.fontSize = '100px';
      line.style.marginLeft = '0px';
      const chs = [...line.querySelectorAll('.ch:not(.sp)')];
      for (const c of chs) c.style.transform = '';
      if (!chs.length) continue;
      // fit the INK, not the glyph boxes: side bearings of the first/last letter would leave a gap at each edge
      const cs = getComputedStyle(chs[0]);
      ctx.font = `${cs.fontWeight} 100px ${cs.fontFamily}`;
      const first = ctx.measureText(chs[0].textContent), last = ctx.measureText(chs[chs.length - 1].textContent);
      const a = chs[0].getBoundingClientRect(), b = chs[chs.length - 1].getBoundingClientRect();
      const inkLeft = a.left - first.actualBoundingBoxLeft;           // where the first letter's ink starts
      const inkRight = b.left + last.actualBoundingBoxRight;          // where the last letter's ink ends
      const w = inkRight - inkLeft;
      if (w <= 0) continue;
      const scale = target / w;
      line.style.fontSize = `${Math.floor(100 * scale * 1000) / 1000}px`;
      line.style.marginLeft = `${(-(inkLeft - line.getBoundingClientRect().left) * scale).toFixed(2)}px`;
    }
    for (const l of letters) { l.x = 0; l.y = 0; l.r = 0; }
    measure();
  }
  function measure() {
    for (const l of letters) {
      const r = l.el.getBoundingClientRect();
      l.cx = r.left + r.width / 2 - l.x + scrollX; // rest position (minus current offset), page coords
      l.cy = r.top + r.height / 2 - l.y + scrollY;
      l.size = r.height;
    }
  }
  new ResizeObserver(fit).observe(h1);
  new ResizeObserver(fit).observe(document.documentElement);
  document.fonts?.ready.then(fit);
  fit();
  h1.classList.add('fitted');
  if (reduce) return;

  // 3) cursor repulsion with a time-based spring
  const ptr = { x: -1e4, y: -1e4, active: false };
  const host = h1.closest('section') || document.body;
  host.addEventListener('pointermove', (e) => { ptr.x = e.clientX + scrollX; ptr.y = e.clientY + scrollY; ptr.active = true; wake(); }, { passive: true });
  host.addEventListener('pointerleave', () => { ptr.active = false; wake(); });

  let raf = 0, last = 0;
  function wake() { if (!raf) { last = performance.now(); raf = requestAnimationFrame(tick); } }
  function tick(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    const k = 1 - Math.exp(-dt * 10);
    let moving = false;
    for (const l of letters) {
      let tx = 0, ty = 0, tr = 0;
      if (ptr.active) {
        const dx = l.cx - ptr.x, dy = l.cy - ptr.y;
        const R = l.size * 1.6;
        const d = Math.hypot(dx, dy);
        if (d < R && d > 0.01) {
          const f = (1 - d / R) ** 2;
          const push = l.size * 0.45 * f;
          tx = (dx / d) * push; ty = (dy / d) * push; tr = (dx / d) * 14 * f;
        }
      }
      l.x += (tx - l.x) * k; l.y += (ty - l.y) * k; l.r += (tr - l.r) * k;
      if (Math.abs(l.x) > 0.05 || Math.abs(l.y) > 0.05 || Math.abs(tx) > 0) moving = true;
      l.el.style.transform = Math.abs(l.x) + Math.abs(l.y) < 0.05 ? '' : `translate(${l.x.toFixed(2)}px, ${l.y.toFixed(2)}px) rotate(${l.r.toFixed(2)}deg)`;
    }
    raf = moving || ptr.active ? requestAnimationFrame(tick) : 0;
  }
}
