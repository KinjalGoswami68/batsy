// The sky: ASCII bats flying through the smoke, on two full-screen canvases
// (one behind the content, one in front). One requestAnimationFrame loop.
//
// Bats come in three depths:
//   far  - small dark silhouettes, slow, barely there
//   mid  - chrome, some with a cherry-red rim light
//   near - larger chrome bats in the foreground, rare, kept to the top and
//          bottom of the screen so they never cross the text
// and three kinds of flight:
//   cross  - edge to edge on a curve
//   emerge - appear out of the smoke mid-screen and fly off an edge
//   vanish - fly in from an edge and fade into the dark mid-screen
// Speed eases up and down along the way; when a bat slows it glides on level
// wings, when it speeds up it flaps faster.
//
// Also: the hero bat's scroll dissolve (characters scatter, then re-form as
// small bats), a few extra bats while scrolling, a rare pass near the cursor,
// and a small flock when a navigation link is used.
// Nothing runs with reduced motion; slow devices get fewer bats at 30 fps.
(function () {
  'use strict';

  const Art = window.BatsyArt;
  const motion = window.batsyMotion || { reduced: () => false, lowPower: false };
  const back = document.querySelector('[data-sky="back"]');
  const front = document.querySelector('[data-sky="front"]');
  if (!Art || !back || !front || motion.reduced()) return;

  const MONO = "600 {px}px ui-monospace, 'Cascadia Mono', 'SF Mono', Menlo, Consolas, monospace";
  const LOW = motion.lowPower;
  const SMALL = window.innerWidth < 700;
  const TARGET = LOW ? 2 : SMALL ? 3 : 4; // bats in the air behind the content
  const NEAR_EVERY = SMALL ? [14000, 22000] : [9000, 16000];
  const DPR = Math.min(window.devicePixelRatio || 1, LOW ? 1 : 2);

  const layers = { back: { canvas: back, ctx: back.getContext('2d') }, front: { canvas: front, ctx: front.getContext('2d') } };
  let W = 0;
  let H = 0;
  function resize() {
    W = window.innerWidth;
    H = window.innerHeight;
    for (const l of Object.values(layers)) {
      l.canvas.width = Math.round(W * DPR);
      l.canvas.height = Math.round(H * DPR);
      l.ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      l.ctx.textBaseline = 'middle';
    }
  }
  resize();
  window.addEventListener('resize', resize, { passive: true });

  const rand = (a, b) => a + Math.random() * (b - a);
  const pick = (list) => list[(Math.random() * list.length) | 0];
  const widths = new Map();
  function charWidth(ctx, px) {
    if (!widths.has(px)) {
      ctx.font = MONO.replace('{px}', px);
      widths.set(px, ctx.measureText('M').width);
    }
    return widths.get(px);
  }

  // ---------- Materials ----------
  // Chrome: bright top, a dark horizon band, a cool lower reflection.
  function chrome(ctx, y, h, a, rim) {
    const g = ctx.createLinearGradient(0, y, 0, y + h);
    g.addColorStop(0, `rgba(250, 251, 255, ${a})`);
    g.addColorStop(0.38, `rgba(200, 206, 222, ${a})`);
    g.addColorStop(0.5, `rgba(70, 78, 104, ${a})`);
    g.addColorStop(0.62, `rgba(170, 182, 222, ${a})`);
    g.addColorStop(1, rim ? `rgba(196, 46, 80, ${a})` : `rgba(120, 130, 168, ${a})`);
    return g;
  }
  const silhouette = (a) => `rgba(52, 60, 88, ${a})`;

  // ---------- Bats ----------
  const bats = [];
  const bits = []; // dissolve fragments

  const DEPTHS = {
    far: { layer: 'back', art: ['tiny', 'small'], px: [10, 13], speed: [45, 75], alpha: [0.55, 0.85] },
    mid: { layer: 'back', art: ['small', 'medium'], px: [12, 16], speed: [95, 150], alpha: [0.6, 0.85] },
    near: { layer: 'front', art: ['medium'], px: [20, 26], speed: [200, 280], alpha: [0.9, 1] },
  };

  function bezier(p, t) {
    const u = 1 - t;
    return {
      x: u * u * u * p[0].x + 3 * u * u * t * p[1].x + 3 * u * t * t * p[2].x + t * t * t * p[3].x,
      y: u * u * u * p[0].y + 3 * u * u * t * p[1].y + 3 * u * t * t * p[2].y + t * t * t * p[3].y,
    };
  }

  function route(kind, band) {
    const ltr = Math.random() < 0.5;
    const edgeA = ltr ? -140 : W + 140;
    const edgeB = ltr ? W + 140 : -140;
    const y0 = band ? band() : rand(H * 0.1, H * 0.85);
    const y3 = band ? band() : Math.min(H * 0.9, Math.max(H * 0.08, y0 + rand(-0.35, 0.35) * H));
    let a = { x: edgeA, y: y0 };
    let b = { x: edgeB, y: y3 };
    if (kind === 'emerge') a = { x: rand(W * 0.25, W * 0.75), y: rand(H * 0.25, H * 0.7) };
    if (kind === 'vanish') b = { x: rand(W * 0.3, W * 0.7), y: rand(H * 0.2, H * 0.6) };
    const bend = (band ? rand(0.02, 0.06) : rand(0.12, 0.3)) * H * (Math.random() < 0.5 ? -1 : 1);
    return [a, { x: a.x + (b.x - a.x) * 0.33, y: a.y + bend }, { x: a.x + (b.x - a.x) * 0.66, y: b.y - bend * rand(0.4, 1) }, b];
  }

  // Foreground bats stay in the top band (and, on wide screens, the very bottom).
  const nearBand = () => (SMALL || Math.random() < 0.6 ? rand(H * 0.07, H * 0.2) : rand(H * 0.9, H * 0.96));

  function spawn(depth, opts = {}) {
    const d = DEPTHS[depth];
    const kind = opts.kind || (depth === 'near' ? 'cross' : pick(['cross', 'cross', 'emerge', 'vanish']));
    const path = opts.path || route(kind, depth === 'near' ? nearBand : null);
    const length = Math.hypot(path[3].x - path[0].x, path[3].y - path[0].y) * 1.12;
    const art = opts.art || pick(d.art);
    bats.push({
      depth,
      kind,
      layer: d.layer,
      frames: Art[art],
      px: Math.max(9, Math.round((opts.px || rand(d.px[0], d.px[1])) * (SMALL && depth !== 'far' ? 0.75 : 1))),
      alpha: rand(d.alpha[0], d.alpha[1]),
      rim: opts.rim ?? (depth !== 'far' && Math.random() < 0.4),
      path,
      t: 0,
      s: 0,
      duration: opts.duration || (length / rand(d.speed[0], d.speed[1])) * 1000,
      // Speed varies along the path: accelerate, ease off, glide.
      surge: rand(0.25, 0.55),
      phase: rand(0, Math.PI * 2),
      flapAt: 0,
      step: (Math.random() * 4) | 0,
      shiftY: 0,
      parallax: depth === 'far' ? 0.12 : depth === 'mid' ? 0.3 : 0.6,
      x: path[0].x,
      y: path[0].y,
      angle: 0,
    });
  }

  function envelope(b) {
    // Emerging bats fade in from the smoke; vanishing ones fade into the dark.
    const inEdge = b.kind === 'emerge' ? Math.min(1, b.s / 0.3) : Math.min(1, b.s * 10);
    const outEdge = b.kind === 'vanish' ? Math.min(1, (1 - b.s) / 0.4) : Math.min(1, (1 - b.s) * 10);
    return Math.max(0, Math.min(inEdge, outEdge));
  }

  function update(b, now, dt) {
    // Speed factor: 1 + surge * cos(...) -> faster and slower stretches.
    const speed = 1 + b.surge * Math.cos(b.t * Math.PI * 2 + b.phase);
    b.t += dt / b.duration;
    b.s = Math.min(1, b.s + (dt / b.duration) * speed);
    const pos = bezier(b.path, b.s);
    const ahead = bezier(b.path, Math.min(1, b.s + 0.01));
    b.x = pos.x;
    b.y = pos.y;
    const tilt = Math.atan2(ahead.y - pos.y, Math.abs(ahead.x - pos.x) + 0.001) * 0.35;
    b.angle += (tilt - b.angle) * 0.08;
    if (now >= b.flapAt) {
      // Slowing down: hold the wings level and glide. Speeding up: flap faster.
      if (speed < 0.85) {
        b.step = 1;
        b.flapAt = now + 160;
      } else {
        b.step++;
        b.flapAt = now + (b.depth === 'near' ? 85 : 115) / speed;
      }
    }
  }

  function draw(b) {
    const { ctx } = layers[b.layer];
    const frame = b.frames[Art.CYCLE[b.step % Art.CYCLE.length]];
    const cw = charWidth(ctx, b.px);
    const lh = b.px * 1.06;
    const w = frame[0].length * cw;
    const h = frame.length * lh;
    const a = b.alpha * envelope(b);
    if (a <= 0.01) return;
    ctx.save();
    ctx.translate(b.x, b.y + b.shiftY);
    ctx.rotate(b.angle);
    ctx.font = MONO.replace('{px}', b.px);
    ctx.fillStyle = b.depth === 'far' ? silhouette(a) : chrome(ctx, -h / 2, h, a, b.rim);
    for (let i = 0; i < frame.length; i++) ctx.fillText(frame[i], -w / 2, -h / 2 + (i + 0.5) * lh);
    ctx.restore();
  }

  // ---------- The hero dissolve ----------
  window.addEventListener('batsy:dissolve', (e) => {
    const { glyphs, rect } = e.detail;
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    // A sample of the bat's characters scatters outward and fades.
    const sample = glyphs.filter((_, i) => i % (LOW ? 4 : 2) === 0);
    for (const g of sample) {
      const ang = Math.atan2(g.y - cy, g.x - cx) + rand(-0.5, 0.5);
      const sp = rand(60, 240);
      bits.push({ ch: g.ch, x: g.x, y: g.y, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp - 30, life: 0, max: rand(1100, 1800), px: Math.round(rand(11, 16)), rim: Math.random() < 0.15 });
    }
    // ...and re-forms as a few small bats leaving the scene.
    [350, 600, 850].forEach((delay, i) =>
      setTimeout(() => {
        const ltr = i % 2 === 0;
        spawn('mid', {
          art: i === 1 ? 'medium' : 'small',
          rim: i === 1,
          kind: 'emerge',
          duration: rand(2600, 3400),
          path: [
            { x: cx + rand(-60, 60), y: Math.max(60, cy + rand(-30, 30)) },
            { x: cx + (ltr ? 160 : -160), y: cy - 80 },
            { x: cx + (ltr ? 420 : -420), y: cy - 220 },
            { x: ltr ? W + 140 : -140, y: rand(H * 0.05, H * 0.3) },
          ],
        });
      }, delay),
    );
  });

  function drawBits(dt) {
    const { ctx } = layers.back;
    for (let i = bits.length - 1; i >= 0; i--) {
      const p = bits[i];
      p.life += dt;
      if (p.life >= p.max) {
        bits.splice(i, 1);
        continue;
      }
      p.vx *= 0.985;
      p.vy = p.vy * 0.985 + 12 * (dt / 1000);
      p.x += (p.vx * dt) / 1000;
      p.y += (p.vy * dt) / 1000;
      const k = 1 - p.life / p.max;
      ctx.font = MONO.replace('{px}', p.px);
      ctx.fillStyle = p.rim ? `rgba(196, 46, 80, ${k})` : `rgba(220, 226, 240, ${k * 0.9})`;
      ctx.fillText(p.ch, p.x, p.y);
    }
  }

  // ---------- Scheduling ----------
  let nextBack = 0;
  let nextNear = performance.now() + 5000;
  setTimeout(() => spawn('far', { kind: 'cross' }), 600);
  setTimeout(() => spawn('mid', { kind: 'emerge' }), 1800);
  setTimeout(() => spawn('far', { kind: 'vanish' }), 3200);

  let lastScroll = window.scrollY;
  let scrolled = 0;
  window.addEventListener(
    'scroll',
    () => {
      const dy = window.scrollY - lastScroll;
      lastScroll = window.scrollY;
      for (const b of bats) b.shiftY -= dy * b.parallax;
      scrolled += Math.abs(dy);
      if (scrolled > (LOW ? 1200 : 600) && bats.length < TARGET + 3) {
        scrolled = 0;
        spawn(Math.random() < 0.5 ? 'far' : 'mid', { kind: 'cross' });
      }
    },
    { passive: true },
  );

  if (window.matchMedia('(hover: hover) and (pointer: fine)').matches && !LOW) {
    let last = 0;
    window.addEventListener(
      'pointermove',
      (e) => {
        const now = performance.now();
        if (now - last < 20000 || Math.random() > 0.02) return;
        last = now;
        const ltr = e.clientX > W / 2;
        spawn('mid', {
          art: 'small',
          rim: true,
          duration: 2400,
          path: [
            { x: ltr ? e.clientX - 420 : e.clientX + 420, y: e.clientY + 130 },
            { x: e.clientX + (ltr ? -80 : 80), y: e.clientY + 40 },
            { x: e.clientX + (ltr ? 70 : -70), y: e.clientY - 40 },
            { x: ltr ? e.clientX + 480 : e.clientX - 480, y: e.clientY - 170 },
          ],
        });
      },
      { passive: true },
    );
  }

  window.addEventListener('batsy:flock', () => {
    const y = rand(H * 0.2, H * 0.4);
    const ltr = Math.random() < 0.5;
    [0, 140, 280].forEach((delay, i) =>
      setTimeout(() => spawn('mid', { kind: 'cross', art: i === 1 ? 'medium' : 'small', rim: i === 1, duration: 2800, path: route('cross', () => y + i * 28) }), delay),
    );
    void ltr;
  });

  // ---------- Loop ----------
  let last = performance.now();
  let skip = false;
  function loop(now) {
    requestAnimationFrame(loop);
    if (document.hidden) {
      last = now;
      return;
    }
    if (LOW && (skip = !skip)) return;
    const dt = Math.min(64, now - last);
    last = now;

    if (bats.filter((b) => b.layer === 'back').length < TARGET && now >= nextBack) {
      spawn(Math.random() < 0.55 ? 'far' : 'mid');
      nextBack = now + rand(1200, 3200);
    }
    if (!LOW && now >= nextNear) {
      spawn('near');
      nextNear = now + rand(NEAR_EVERY[0], NEAR_EVERY[1]);
    }

    layers.back.ctx.clearRect(0, 0, W, H);
    layers.front.ctx.clearRect(0, 0, W, H);
    for (let i = bats.length - 1; i >= 0; i--) {
      const b = bats[i];
      update(b, now, dt);
      if (b.s >= 1) {
        bats.splice(i, 1);
        continue;
      }
      draw(b);
    }
    drawBits(dt);
  }
  requestAnimationFrame(loop);
})();
