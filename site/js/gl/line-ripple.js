/* The hero background: a field of short faint beige lines on black. Each line turns with a slow
   noise flow, and lines near the mouse bend round it and get pushed a little.
   Usage: const field = LineRipple(canvas, { phone });
     field.frame(nowMs) every animation frame, field.resize() when the window changes size.
   With reduced motion, call field.frame(0) once after each resize: the lines then stay still.
   A 2D canvas, not SVG: one path redrawn per frame is cheaper than rewriting a path string. */
function LineRipple(cv, opts) {
  const ctx = cv.getContext('2d');
  if (!ctx) return null;
  const STROKE = 'rgba(239, 233, 222, 0.14)';   // test/site.test.js checks text contrast over this
  const CURL = 3, MOVEMENT = 24, FORCE = 4, HALF = 13;

  // 2D simplex noise with a fixed seed, so the field looks the same on every visit.
  const perm = new Uint8Array(512), pm12 = new Uint8Array(512), p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  const rnd = (i) => { const x = Math.sin(i * 12.9898 + 0.5 * 78.233) * 43758.5453; return x - Math.floor(x); };
  for (let i = 255; i > 0; i--) { const n = Math.floor((i + 1) * rnd(i)); const q = p[i]; p[i] = p[n]; p[n] = q; }
  for (let i = 0; i < 512; i++) { perm[i] = p[i & 255]; pm12[i] = perm[i] % 12; }
  const G = [1, 1, -1, 1, 1, -1, -1, -1, 1, 0, -1, 0, 1, 0, -1, 0, 0, 1, 0, -1, 0, 1, 0, -1];
  const F2 = 0.5 * (Math.sqrt(3) - 1), G2 = (3 - Math.sqrt(3)) / 6;
  function corner(gi, x, y) {
    let t = 0.5 - x * x - y * y;
    if (t < 0) return 0;
    t *= t;
    return t * t * (G[gi * 2] * x + G[gi * 2 + 1] * y);
  }
  function noise(x, y) {
    const s = (x + y) * F2, i = Math.floor(x + s), j = Math.floor(y + s), t = (i + j) * G2;
    const x0 = x - (i - t), y0 = y - (j - t), i1 = x0 > y0 ? 1 : 0, j1 = 1 - i1;
    const ii = i & 255, jj = j & 255;
    return 70 * (corner(pm12[ii + perm[jj]], x0, y0) +
      corner(pm12[ii + i1 + perm[jj + j1]], x0 - i1 + G2, y0 - j1 + G2) +
      corner(pm12[ii + 1 + perm[jj + 1]], x0 - 1 + 2 * G2, y0 - 1 + 2 * G2));
  }

  let W = 0, H = 0, pts = [];
  // The mouse, smoothed (sx, sy) and its speed (vs), as in the original.
  const m = { x: -9999, y: -9999, lx: 0, ly: 0, sx: -9999, sy: -9999, vs: 0, set: false };
  function resize() {
    const sc = Math.min(devicePixelRatio || 1, 2);
    W = innerWidth; H = innerHeight;
    cv.width = Math.round(W * sc); cv.height = Math.round(H * sc);
    ctx.setTransform(sc, 0, 0, sc, 0, 0);
    // Phones get fewer, wider-spaced lines: cheaper, and calmer behind small text.
    const gap = opts && opts.phone ? 60 : 44;
    const cols = Math.ceil((W + gap) / gap), rows = Math.ceil((H + gap) / gap);
    const x0 = (W - gap * (cols - 1)) / 2, y0 = (H - gap * (rows - 1)) / 2;
    pts = [];
    for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
      pts.push({ x: x0 + gap * i, y: y0 + gap * j, a: 0, cx: 0, cy: 0, vx: 0, vy: 0 });
    }
  }
  // The canvas is fixed to the window, so window coordinates are canvas coordinates.
  addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;      // a finger scrolls the page; it never drags the lines
    m.x = e.clientX; m.y = e.clientY;
    if (!m.set) { m.sx = m.lx = m.x; m.sy = m.ly = m.y; m.set = true; }
  }, { passive: true });

  function frame(now) {
    m.sx += (m.x - m.sx) * 0.1; m.sy += (m.y - m.sy) * 0.1;
    const d0 = Math.hypot(m.x - m.lx, m.y - m.ly);
    m.vs = Math.min(100, m.vs + (d0 - m.vs) * 0.1);
    m.lx = m.x; m.ly = m.y;
    const drift = now * MOVEMENT * 8e-6, reach = Math.max(175, m.vs);
    ctx.clearRect(0, 0, W, H);
    ctx.beginPath();
    for (const q of pts) {
      const target = noise(q.x * 0.004 - drift, q.y * 0.004) * Math.PI * CURL;
      const dx = q.x - m.sx, dy = q.y - m.sy, d = Math.hypot(dx, dy);
      let bend = 0;
      if (d < reach) {
        // near the mouse a line turns to run round it, and is pushed away the faster it moves
        const s = 1 - d / reach, away = Math.atan2(dy, dx);
        bend = (away + Math.PI / 2 - target) * s * (0.4 + m.vs * (FORCE / 10) * 0.02);
        const f = Math.cos(d * 0.001) * s * reach * m.vs * (FORCE / 10) * 7e-4;
        q.vx += Math.cos(away) * f; q.vy += Math.sin(away) * f;
      }
      let diff = target + bend - q.a;
      while (diff > Math.PI) diff -= 2 * Math.PI;
      while (diff < -Math.PI) diff += 2 * Math.PI;
      q.a += diff * (now ? 0.12 : 1);           // the still frame (now = 0) lands on its angle at once
      q.vx = (q.vx - q.cx * 0.01) * 0.95; q.vy = (q.vy - q.cy * 0.01) * 0.95;
      q.cx = Math.max(-50, Math.min(50, q.cx + q.vx)); q.cy = Math.max(-50, Math.min(50, q.cy + q.vy));
      const ux = Math.cos(q.a) * HALF, uy = Math.sin(q.a) * HALF, cx = q.x + q.cx, cy = q.y + q.cy;
      ctx.moveTo(cx - ux, cy - uy); ctx.lineTo(cx + ux, cy + uy);
    }
    ctx.strokeStyle = STROKE; ctx.lineWidth = 1.5; ctx.lineCap = 'round';
    ctx.stroke();
  }
  resize();
  return { frame, resize };
}
