// Smoke and light: a full-screen WebGL layer behind everything.
//
// Three layers of domain-warped noise drift at different speeds and depths,
// and move at different rates when the page scrolls (parallax). They're lit
// by three slow-moving lights: cold blue from the upper left, deep cherry
// from the lower right, and a soft violet that leans towards the cursor.
// The base is near-black charcoal into midnight navy with a burgundy undertone.
//
// Cheap on purpose: it renders at a fraction of screen resolution (smoke is
// soft, so upscaling is invisible) and at ~30 fps. With reduced motion it
// draws one still frame. Without WebGL the CSS background shows instead.
(function () {
  'use strict';

  const canvas = document.querySelector('[data-smoke]');
  if (!canvas) return;
  const motion = window.batsyMotion || { reduced: () => false, lowPower: false };
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, powerPreference: 'low-power' });
  if (!gl) return;

  const VERT = 'attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }';
  const FRAG = `
    precision mediump float;
    uniform vec2 u_res;
    uniform float u_time;
    uniform float u_scroll;
    uniform vec2 u_mouse;

    float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
    float noise(vec2 p) {
      vec2 i = floor(p), f = fract(p);
      vec2 u = f * f * (3.0 - 2.0 * f);
      return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
    }
    float fbm(vec2 p) {
      float v = 0.0, a = 0.5;
      for (int i = 0; i < 4; i++) { v += a * noise(p); p = p * 2.03 + vec2(17.1, 9.2); a *= 0.5; }
      return v;
    }
    // Domain warping turns plain noise into curling wisps.
    float smoke(vec2 p, float t) {
      vec2 q = vec2(fbm(p + vec2(0.0, t)), fbm(p + vec2(5.2, 1.3 - t)));
      vec2 r = vec2(fbm(p + 3.0 * q + vec2(1.7, 9.2) + 0.6 * t), fbm(p + 3.0 * q + vec2(8.3, 2.8) - 0.5 * t));
      return fbm(p + 3.2 * r);
    }

    void main() {
      vec2 uv = gl_FragCoord.xy / u_res;
      float aspect = u_res.x / u_res.y;
      vec2 p = vec2(uv.x * aspect, uv.y);
      float t = u_time;

      // Three depths: far and slow, middle, near and faster. Scroll moves them
      // at different rates, which reads as depth.
      float far  = smoke(p * 1.3 + vec2(t * 0.012, u_scroll * 0.10), t * 0.010);
      float mid  = smoke(p * 2.1 + vec2(4.0 - t * 0.018, u_scroll * 0.25), t * 0.016);
      float near = smoke(p * 3.2 + vec2(9.0 + t * 0.026, u_scroll * 0.45), t * 0.024);
      // Wisps, not fog: only the denser parts of each layer show, leaving black space.
      float dens = smoothstep(0.5, 0.95, far) * 0.5 + smoothstep(0.55, 0.97, mid) * 0.32 + smoothstep(0.6, 1.0, near) * 0.18;

      // Lights drift very slowly; the violet one leans towards the cursor.
      vec2 lBlue = vec2(aspect * (0.16 + 0.05 * sin(t * 0.05)), 0.92 + 0.04 * cos(t * 0.04));
      vec2 lCherry = vec2(aspect * (0.88 + 0.04 * cos(t * 0.045)), 0.16 + 0.06 * sin(t * 0.06) + u_scroll * 0.08);
      vec2 lViolet = vec2(aspect * (0.5 + (u_mouse.x - 0.5) * 0.2), 0.55 + (u_mouse.y - 0.5) * 0.2 + 0.08 * sin(t * 0.03));
      float fBlue = exp(-pow(distance(p, lBlue) * 1.15, 2.0));
      float fCherry = exp(-pow(distance(p, lCherry) * 1.5, 2.0));
      float fViolet = exp(-pow(distance(p, lViolet) * 1.6, 2.0));

      vec3 blue = vec3(0.14, 0.24, 0.58);
      vec3 cherry = vec3(0.56, 0.07, 0.18);
      vec3 violet = vec3(0.26, 0.21, 0.52);
      vec3 light = blue * fBlue + cherry * fCherry * 0.8 + violet * fViolet * 0.28;

      // Near-black charcoal to midnight navy, with a burgundy undertone low down.
      vec3 base = vec3(0.016, 0.018, 0.030) + vec3(0.018, 0.026, 0.060) * uv.y + vec3(0.030, 0.004, 0.012) * (1.0 - uv.y) * (0.4 + fCherry);
      // Light lands mostly where there is smoke to catch it.
      vec3 col = base + light * 0.045 + light * dens * 0.9 + vec3(0.02, 0.022, 0.032) * dens;
      gl_FragColor = vec4(col, 1.0);
    }`;

  function shader(type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }

  let program;
  try {
    program = gl.createProgram();
    gl.attachShader(program, shader(gl.VERTEX_SHADER, VERT));
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  } catch {
    return; // CSS background stays
  }
  gl.useProgram(program);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(program, 'p');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const u = {
    res: gl.getUniformLocation(program, 'u_res'),
    time: gl.getUniformLocation(program, 'u_time'),
    scroll: gl.getUniformLocation(program, 'u_scroll'),
    mouse: gl.getUniformLocation(program, 'u_mouse'),
  };

  // A fraction of screen resolution: smoke is soft, so nobody can tell.
  const SCALE = motion.lowPower ? 0.22 : 0.4;
  function resize() {
    canvas.width = Math.max(64, Math.round(window.innerWidth * SCALE));
    canvas.height = Math.max(64, Math.round(window.innerHeight * SCALE));
    gl.viewport(0, 0, canvas.width, canvas.height);
  }
  resize();
  window.addEventListener('resize', resize, { passive: true });

  let mouse = [0.5, 0.5];
  let target = [0.5, 0.5];
  window.addEventListener('pointermove', (e) => (target = [e.clientX / window.innerWidth, 1 - e.clientY / window.innerHeight]), { passive: true });
  const scrollRatio = () => window.scrollY / Math.max(1, window.innerHeight);

  // Start the clock somewhere interesting rather than at a uniform t = 0.
  const t0 = performance.now() - 40000;
  function draw(now) {
    mouse = [mouse[0] + (target[0] - mouse[0]) * 0.03, mouse[1] + (target[1] - mouse[1]) * 0.03];
    gl.uniform2f(u.res, canvas.width, canvas.height);
    gl.uniform1f(u.time, (now - t0) / 1000);
    gl.uniform1f(u.scroll, scrollRatio());
    gl.uniform2f(u.mouse, mouse[0], mouse[1]);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  canvas.classList.add('is-on');
  if (motion.reduced()) {
    draw(performance.now());
    window.addEventListener('resize', () => draw(performance.now()), { passive: true });
    return;
  }
  // ~30 fps is plenty for something this slow.
  let skip = false;
  function loop(now) {
    requestAnimationFrame(loop);
    if (document.hidden || (skip = !skip)) return;
    draw(now);
  }
  requestAnimationFrame(loop);
})();
