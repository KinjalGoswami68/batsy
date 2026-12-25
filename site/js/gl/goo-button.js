/* "Get batsy": a beige pill made of goo. When the mouse comes near, the pill swells toward it
   and strands ooze out and feel about in its direction. Close enough and they lunge and hold on
   to the pointer; pull away and they stretch thin, snap and slump back, and the pill wobbles and
   throws up a few spikes that sink again. The system cursor stays as it is.
   The goo is one WebGL shader: the pill, the swelling and the strands are distance fields joined
   with a smooth minimum, so every join melts, lit like glossy lacquer. The strands are ropes of
   points (verlet) with heavy damping, so they move like something thick.
   A finger works too. On touch screens (opts.touch) an unseen pointer also comes by on its own,
   and the goo lowers its resolution when frames run slow, then gives up if they still do.
   Usage: const goo = GooButton(button, canvas, { touch }); goo.frame(nowMs) every animation frame
   (false means it gave up: show the plain pill), goo.resize() when the layout changes. Returns null without WebGL: the button's own CSS pill
   (beige, black label) is then all there is. The button stays a normal link throughout. */
function GooButton(btn, cv, opts) {
  const touch = !!(opts && opts.touch);
  const gl = cv.getContext('webgl', { premultipliedAlpha: true, antialias: false, alpha: true });
  if (!gl) return null;
  const MS = 7, NP = 12, MSPK = 8;   // strands, points per strand, spikes (limits baked into the shader)
  const VERT = 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}';
  const FRAG = `precision highp float;
uniform vec2 uRes;uniform float uDpr;uniform vec4 uPill;
uniform vec4 uPts[${MS * NP}];uniform vec4 uBox[${MS}];uniform float uCount;
uniform vec4 uSpk[${MSPK}];uniform vec4 uSpkR[${MSPK}];
uniform vec4 uMound;uniform vec2 uMoundR;uniform float uLean;
uniform vec3 uBase;uniform vec3 uShine;uniform float uRim;uniform float uGlint;
vec2 smin(vec2 a,vec2 b,float k){float h=clamp(.5+.5*(b.x-a.x)/k,0.,1.);return vec2(mix(b.x,a.x,h)-k*h*(1.-h),mix(b.y,a.y,h));}
// exact distance to a tapered capsule (radius ra at a, rb at b)
float cone(vec2 p,vec2 a,vec2 b,float ra,float rb,out float r){
  vec2 pb=b-a;p-=a;float h=dot(pb,pb);float t=clamp(dot(p,pb)/(h+1e-4),0.,1.);r=mix(ra,rb,t);
  float bb=ra-rb;
  if(h<=bb*bb+1e-3)return ra>rb?length(p)-ra:length(p-pb)-rb;
  vec2 q=vec2(dot(p,vec2(pb.y,-pb.x)),dot(p,pb))/h;q.x=abs(q.x);
  vec2 c=vec2(sqrt(h-bb*bb),bb);float k=c.x*q.y-c.y*q.x;float m=dot(c,q);float n=dot(q,q);
  if(k<0.)return sqrt(h*n)-ra;
  if(k>c.x)return sqrt(h*(n+1.-2.*q.y))-rb;
  return m-ra;}
// (distance, thickness): the thickness gives each part its own round profile when lit
vec2 field(vec2 p){
  float rr=uPill.w*.5;vec2 c=vec2(uPill.x+uPill.z*.5,uPill.y+rr);float a=max(0.,uPill.z*.5-rr);
  vec2 q=p-c;vec2 body=vec2(length(q-vec2(clamp(q.x,-a,a),0.))-rr,rr);float r;
  if(uMoundR.x>.01){float dm=cone(p,uMound.xy,uMound.zw,uMoundR.x,uMoundR.y,r);body=smin(body,vec2(dm,rr),14.);}
  vec2 st=vec2(1e5,2.);
  for(int s=0;s<${MS};s++){
    if(float(s)>=uCount)break;
    vec4 bx=uBox[s];vec2 ob=max(max(bx.xy-p,p-bx.zw),0.);
    if(dot(ob,ob)>400.)continue;   // a strand 20 px away changes nothing drawn here
    vec2 one=vec2(1e5,2.);
    for(int i=0;i<${NP - 1};i++){
      vec4 A=uPts[s*${NP}+i];vec4 B=uPts[s*${NP}+i+1];
      if(length(p-(A.xy+B.xy)*.5)-.5*length(B.xy-A.xy)-max(A.z,B.z)>one.x)continue;
      float d=cone(p,A.xy,B.xy,A.z,B.z,r);if(d<one.x)one=vec2(d,r+.3);}
    st=smin(st,one,3.5);}
  for(int k=0;k<${MSPK};k++){
    if(uSpkR[k].y<.5)continue;
    float d=cone(p,uSpk[k].xy,uSpk[k].zw,uSpkR[k].x,.35,r);st=smin(st,vec2(d,r+1.),3.);}
  vec2 res=smin(body,st,11.);
  res.y=max(res.y,body.y*clamp(-body.x/6.,0.,1.));
  return res;}
float dist(vec2 p){return field(p).x;}
// a simple studio for the lacquer to reflect: a softbox above, a window left, a pale floor
float env(vec3 R){
  R.x+=uLean*.18;float up=-R.y;float e=.015;
  e+=smoothstep(.3,.5,up)*smoothstep(.75,.55,up)*smoothstep(.8,.5,abs(R.x))*2.6;
  e+=smoothstep(.8,.95,up)*.6;
  e+=smoothstep(-.5,-.7,R.x)*smoothstep(.5,.25,abs(R.y))*1.1;
  e+=smoothstep(.6,.85,R.x)*smoothstep(.6,.2,abs(R.y))*.5;
  e+=smoothstep(.25,.7,R.y)*1.25;
  return e;}
void main(){
  vec2 p=vec2(gl_FragCoord.x,uRes.y-gl_FragCoord.y)/uDpr;
  vec2 f=field(p);float d=f.x;float aa=clamp(.5-d*uDpr,0.,1.);
  if(aa<=0.){gl_FragColor=vec4(0.);return;}
  float B=max(f.y,.8);float s=clamp(-d,0.,B);float z=sqrt(max(1e-3,s*(2.*B-s)));
  float slope=min((B-s)/z,6.);
  vec2 g=vec2(dist(p+vec2(.5,0.))-d,dist(p+vec2(0.,.5))-d);g=length(g)>1e-6?normalize(g):vec2(0.);
  vec3 n=normalize(vec3(g*slope,1.));vec3 R=reflect(vec3(0.,0.,-1.),n);
  float fres=.05+.95*pow(1.-max(n.z,0.),3.);
  vec3 col=uBase+min(env(R)*fres*uRim,1.)*uShine;
  col+=pow(max(dot(R,normalize(vec3(-.35,-.75,.56))),0.),70.)*1.2*uGlint;
  col+=pow(max(dot(R,normalize(vec3(.55,-.35,.76))),0.),140.)*.55*uGlint;
  gl_FragColor=vec4(min(col,1.)*aa,aa);}`;
  const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); return o; };
  const prog = gl.createProgram();
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT));
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAG));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
  gl.useProgram(prog);
  const U = {};
  for (const k of ['uRes', 'uDpr', 'uPill', 'uPts', 'uBox', 'uCount', 'uSpk', 'uSpkR', 'uMound', 'uMoundR', 'uLean', 'uBase', 'uShine', 'uRim', 'uGlint']) {
    U[k] = gl.getUniformLocation(prog, k);
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  const aLoc = gl.getAttribLocation(prog, 'a');
  gl.enableVertexAttribArray(aLoc);
  gl.vertexAttribPointer(aLoc, 2, gl.FLOAT, false, 0, 0);
  const quad = new Float32Array(8), pts = new Float32Array(MS * NP * 4), box = new Float32Array(MS * 4);
  const spk = new Float32Array(MSPK * 4), spkR = new Float32Array(MSPK * 4);

  // Beige lacquer: the page's paper beige, a touch darker so the shine can show on it.
  const BASE = [0.86, 0.835, 0.79], SHINE = [0.14, 0.135, 0.125], RIM = 1, GLINT = 0.55;
  // Distances in CSS px: notice the pointer, grab it, let go. The rest is the tuned feel.
  const SENSE = 290, REACH = 140, RELEASE = 215;
  // With the system pointer there is no hand, so the strands gather round its tip.
  const GRIPS = [[0, 0], [5, 7], [-4, 6], [8, 13], [-2, 12], [3, 3], [6, 18], [0, 16]];

  let w = 0, h = 0, dpr = 1, lastKey = '';
  // The pill in canvas px, measured every frame (it shrinks a little while pressed).
  const pill = { x: 0, y: 0, w: 0, h: 0, r: 0, ls: 0, P: 1 };
  let pressed = false, press = 1, pressV = 0;
  function measure() {
    const b = btn.getBoundingClientRect(), c = cv.getBoundingClientRect();
    const bw = btn.offsetWidth, bh = btn.offsetHeight;
    pill.w = bw * press; pill.h = bh * press;
    pill.x = b.left + b.width / 2 - c.left - pill.w / 2; pill.y = b.top + b.height / 2 - c.top - pill.h / 2;
    pill.r = pill.h / 2; pill.ls = Math.max(0, pill.w - pill.h);
    pill.P = 2 * pill.ls + 2 * Math.PI * pill.r || 1;
  }
  // A point on the pill's outline at distance s along it (clockwise from the top left), with its outward normal.
  function at(s) {
    const { x, y, w: W, h: H, r, ls, P } = pill;
    s = ((s % P) + P) % P;
    if (s < ls) return { x: x + r + s, y, nx: 0, ny: -1 };
    s -= ls;
    if (s < Math.PI * r) { const a = -Math.PI / 2 + s / r; return { x: x + W - r + Math.cos(a) * r, y: y + r + Math.sin(a) * r, nx: Math.cos(a), ny: Math.sin(a) }; }
    s -= Math.PI * r;
    if (s < ls) return { x: x + W - r - s, y: y + H, nx: 0, ny: 1 };
    s -= ls;
    const a = Math.PI / 2 + s / r;
    return { x: x + r + Math.cos(a) * r, y: y + r + Math.sin(a) * r, nx: Math.cos(a), ny: Math.sin(a) };
  }
  // The nearest point of the outline to (qx, qy): where along it, and how far outside.
  function nearest(qx, qy) {
    const { x, w: W, r, ls } = pill, cy = pill.y + r;
    const cx = Math.max(x + r, Math.min(x + W - r, qx));
    const dist = Math.hypot(qx - cx, qy - cy) - r;
    let s;
    if (qx > x + W - r) s = ls + (Math.atan2(qy - cy, qx - cx) + Math.PI / 2) * r;
    else if (qx < x + r) {
      let a = Math.atan2(qy - cy, qx - cx);
      if (a < -Math.PI / 2) a += Math.PI * 2;
      s = 2 * ls + Math.PI * r + (a - Math.PI / 2) * r;
    } else s = qy < cy ? qx - (x + r) : ls + Math.PI * r + (x + W - r - qx);
    return { s, dist };
  }
  const loopDiff = (a, b) => { let d = (b - a) % pill.P; if (d > pill.P / 2) d -= pill.P; if (d < -pill.P / 2) d += pill.P; return d; };

  // Resolution as a share of the screen's. On touch screens it steps down by a quarter while moving
  // frames average over 38 ms (never below 0.8 px per CSS px); still slow after that, it gives up.
  let res = 1, slowMs = 16, slowN = 0;
  function resize() {
    dpr = Math.min(2, devicePixelRatio || 1);
    w = cv.clientWidth; h = cv.clientHeight;
    cv.width = Math.max(1, Math.round(w * dpr * res)); cv.height = Math.max(1, Math.round(h * dpr * res));
    gl.viewport(0, 0, cv.width, cv.height);
    lastKey = '';
  }

  // The pointer in window px (made canvas px each frame, as the canvas scrolls with the page).
  // A finger comes through passive touch events, which keep arriving while the page scrolls, so
  // the goo follows the finger and the page still scrolls. It lets go a moment after the lift.
  const ptr = { x: -999, y: -999, on: false, down: false, upAt: -1 };
  addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    ptr.x = e.clientX; ptr.y = e.clientY; ptr.on = true;
  }, { passive: true });
  const finger = (e) => { const f = e.touches[0]; if (f) { ptr.x = f.clientX; ptr.y = f.clientY; ptr.on = ptr.down = true; } };
  const lift = (e) => { if (!e.touches.length && ptr.down) { ptr.down = false; ptr.upAt = performance.now(); } };
  addEventListener('touchstart', finger, { passive: true });
  addEventListener('touchmove', finger, { passive: true });
  addEventListener('touchend', lift, { passive: true });
  addEventListener('touchcancel', lift, { passive: true });
  document.documentElement.addEventListener('mouseleave', () => { ptr.on = false; });

  // Nobody hovers on a phone, so every few seconds an unseen pointer drifts in from above or below,
  // the strands grab it, it pulls away and they let go. It only moves while frame() is called
  // (the hero on screen), and a finger takes over at once. Times in seconds into each visit.
  let visit = -1.5, from = null, to = null, away = null;
  const ease = (k) => k * k * (3 - 2 * k);
  const mix = (a, b, k) => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k });
  function visitor(dt) {
    visit += dt;
    if (visit > 5) { visit = -2.5; from = null; }
    if (visit < 0 || visit > 3.9) return null;
    if (!from) {
      const b = btn.getBoundingClientRect(), cx = b.left + b.width / 2, cy = b.top + b.height / 2;
      const side = Math.random() < 0.5 ? -1 : 1, up = Math.random() < 0.5 ? -1 : 1;
      const inside = (x) => Math.max(12, Math.min(innerWidth - 12, x));
      from = { x: inside(cx + side * (b.width / 2 + 150)), y: cy + up * 205 };
      to = { x: inside(cx + side * (b.width * 0.3 + 30)), y: cy + up * (b.height / 2 + 60) };
      away = { x: from.x, y: cy + up * 340 };
    }
    if (visit < 1.6) return mix(from, to, ease(visit / 1.6));
    if (visit < 3.2) return { x: to.x + Math.sin(visit * 2.3) * 12, y: to.y + Math.cos(visit * 1.7) * 8 };
    return mix(to, away, ease((visit - 3.2) / 0.7));
  }
  btn.addEventListener('pointerdown', () => { pressed = true; });
  addEventListener('pointerup', () => { pressed = false; });
  btn.addEventListener('keydown', (e) => { if (e.key === 'Enter') pressed = true; });
  btn.addEventListener('keyup', () => { pressed = false; });
  btn.addEventListener('blur', () => { pressed = false; });

  // idle -> seek (strands feel toward the pointer) -> grow (they lunge) -> hold -> snap (back in)
  let mode = 'idle', violent = false, grow = 0, seekF = 0, stretch = 0, lean = 0;
  let list = [];
  const spikes = [];
  let near = { s: 0, dist: 999 };
  let mound = 0, moundV = 0, moundS = 0, moundDir = { x: 0, y: 1 };

  function spawn() {
    list = [];
    const root = at(near.s);
    for (let k = 0; k < MS; k++) {
      list.push({
        x: new Float32Array(NP).fill(root.x), y: new Float32Array(NP).fill(root.y),
        px: new Float32Array(NP).fill(root.x), py: new Float32Array(NP).fill(root.y),
        spread: (k / (MS - 1)) * 2 - 1 + (Math.random() - 0.5) * 0.15, s: near.s,
        slack: 1.02 + Math.random() * 0.12, width: 0.8 + Math.random() * 0.45, grip: GRIPS[k],
        reachK: 0.55 + Math.random() * 0.4, ex: root.x, ey: root.y, follow: 9 + Math.random() * 8,
        seg: 0, phase: Math.random() * 10,
      });
    }
    grow = 0;
    mode = 'seek';
  }
  function snap(hard) {
    if (mode === 'idle' || mode === 'snap') return;
    mode = 'snap';
    violent = hard;
    if (!hard) return;
    moundV -= 90;                                // the body recoils
    const seen = new Set();
    for (const st of list) {
      const key = Math.round(st.s / 8);
      if (seen.has(key) || spikes.length >= MSPK) continue;
      seen.add(key);
      spikes.push({ s: st.s, tilt: (Math.random() - 0.5) * 0.8, len: 10 + Math.random() * 16, age: 0, life: 1.1 + Math.random() * 0.6 });
    }
  }

  let prev = -1, t0 = -1;
  function frame(now) {
    // dt capped at 1/30 s, the step the ropes were tuned for; 0 on the first frame
    const raw = prev < 0 ? 16 : now - prev;
    const dt = prev < 0 ? 0 : Math.min(0.033, raw / 1000);
    prev = now;
    if (t0 < 0) t0 = now;
    if (!w || !h) return;
    const time = (now - t0) / 1000;
    // the press: a stiff, lightly damped spring, so the pill gives a little and bounces back
    const pressTo = pressed ? 0.96 : 1;
    for (let i = 0; i < 4; i++) { pressV += (420 * (pressTo - press) - 18 * pressV) * dt / 4; press += pressV * dt / 4; }
    if (Math.abs(press - 1) < 1e-4 && Math.abs(pressV) < 1e-3) { press = 1; pressV = 0; }
    const transform = press === 1 ? '' : `scale(${press})`;
    if (btn.style.transform !== transform) btn.style.transform = transform;
    measure();

    if (!ptr.down && ptr.upAt > 0 && now - ptr.upAt > 450) { ptr.on = false; ptr.upAt = -1; }
    let px = ptr.x, py = ptr.y, on = ptr.on;
    if (touch && !on) { const v = visitor(dt); if (v) { px = v.x; py = v.y; on = true; } }
    else if (touch) { visit = -2.5; from = null; }
    const c = cv.getBoundingClientRect(), hand = { x: px - c.left, y: py - c.top };
    const present = on && hand.x >= 0 && hand.y >= 0 && hand.x <= w && hand.y <= h;
    near = nearest(hand.x, hand.y);
    const D = Math.max(0, near.dist), cx = pill.x + pill.w / 2;
    lean += ((present ? Math.max(-1, Math.min(1, (hand.x - cx) / (pill.w * 1.5))) : 0) - lean) * Math.min(1, dt * 4);
    if (mode === 'idle' && present && D < SENSE) spawn();
    else if (mode === 'snap' && !violent && present && D < SENSE) mode = 'seek';   // changed its mind
    else if (mode === 'seek' && (!present || D > SENSE + 25)) snap(false);
    else if (mode === 'seek' && D < REACH) { mode = 'grow'; grow = 0; }
    else if ((mode === 'grow' || mode === 'hold') && (!present || D > RELEASE)) snap(true);
    const holding = mode === 'hold' || mode === 'grow', seeking = mode === 'seek';
    // how hard it reaches: nothing at the edge of its senses, everything at grabbing range
    const fT = seeking ? Math.max(0, Math.min(1, (SENSE - D) / (SENSE - REACH))) : holding ? 1 : 0;
    seekF += (fT - seekF) * Math.min(1, dt * 5);
    stretch = holding ? Math.min(1, D / RELEASE) : 0;
    if (mode === 'grow') { grow = Math.min(1, grow + dt / 0.3); if (grow >= 1) mode = 'hold'; }

    // ---- the strands ----
    const spreadPx = Math.max(14, Math.min(pill.w * 0.3, D * 0.4 + 14)) * (seeking ? 0.65 : 1);
    let alive = 0;
    for (const st of list) {
      st.s += loopDiff(st.s, near.s + st.spread * spreadPx) * Math.min(1, dt * (mode === 'snap' ? 1.5 : 6));
      const root = at(st.s), rx = root.x - root.nx * 3, ry = root.y - root.ny * 3;
      const gp = { x: hand.x + st.grip[0], y: hand.y + st.grip[1] };
      let pin = false;
      if (seeking) {
        // part of the way there, feeling about: it hesitates, darts a little further, draws back
        const vx = gp.x - rx, vy = gp.y - ry, vl = Math.hypot(vx, vy) || 1;
        const ease = seekF * seekF * (3 - 2 * seekF);
        const dart = Math.pow(Math.max(0, Math.sin(time * 1.9 + st.phase * 3.1)), 10) * 0.28;
        const len = Math.max(3, vl * st.reachK * 0.85 * ease * (1 + dart));
        const sway = Math.sin(time * 2.7 + st.phase) * (3 + 9 * ease) + Math.sin(time * 5.3 + st.phase * 2) * 2 * ease;
        const k = 1 - Math.exp(-dt * 6);
        st.ex += (rx + (vx / vl) * len - (vy / vl) * sway - st.ex) * k;
        st.ey += (ry + (vy / vl) * len + (vx / vl) * sway - st.ey) * k;
        pin = true;
        st.seg = (Math.hypot(st.ex - rx, st.ey - ry) * (st.slack + 0.06)) / (NP - 1);
      } else if (holding) {
        // lunge for the pointer and coil in round it, then hold on and trail it like syrup
        let gx = gp.x, gy = gp.y;
        if (mode === 'grow') {
          const coil = Math.pow(1 - grow, 1.6) * 13, a = st.phase + grow * (468 * Math.PI / 180);
          gx += Math.cos(a) * coil; gy += Math.sin(a) * coil * 0.8;
        }
        const k = 1 - Math.exp(-dt * (mode === 'grow' ? 20 + st.follow : st.follow * 1.4));
        st.ex += (gx - st.ex) * k; st.ey += (gy - st.ey) * k;
        pin = true;
        st.seg = (Math.hypot(st.ex - rx, st.ey - ry) * st.slack) / (NP - 1);
      } else {
        st.seg *= Math.exp(-dt * 5.5);           // reel back in, slowly, like something heavy
        if (st.seg * (NP - 1) > 1.5) alive++;
      }
      const damp = mode === 'snap' ? 0.86 : 0.92;
      for (let i = 1; i < NP; i++) {
        const vx = (st.x[i] - st.px[i]) * damp, vy = (st.y[i] - st.py[i]) * damp;
        st.px[i] = st.x[i]; st.py[i] = st.y[i];
        const mid = Math.sin((i / (NP - 1)) * Math.PI);
        st.x[i] += vx + Math.sin(time * 1.6 + st.phase + i * 0.55) * 14 * mid * dt * dt;
        st.y[i] += vy + (260 + Math.cos(time * 1.3 + st.phase * 1.3 + i * 0.45) * 14 * mid) * dt * dt;
      }
      st.x[0] = st.px[0] = rx; st.y[0] = st.py[0] = ry;
      if (pin) { st.x[NP - 1] = st.ex; st.y[NP - 1] = st.ey; }
      const len = Math.max(0.01, st.seg);
      for (let it = 0; it < 14; it++) {
        for (let i = 0; i < NP - 1; i++) {
          const dx = st.x[i + 1] - st.x[i], dy = st.y[i + 1] - st.y[i], d = Math.hypot(dx, dy) || 1e-4, diff = (d - len) / d;
          const a = i === 0 ? 0 : 0.5, b = pin && i + 1 === NP - 1 ? 0 : i === 0 ? 1 : 0.5, m = a + b || 1;
          st.x[i] += dx * diff * (a / m); st.y[i] += dy * diff * (a / m);
          st.x[i + 1] -= dx * diff * (b / m); st.y[i + 1] -= dy * diff * (b / m);
        }
      }
      // a little bending stiffness, so a strand curves like goo instead of folding into kinks
      for (let pass = 0; pass < 2; pass++) {
        for (let i = 1; i < NP - 1; i++) {
          st.x[i] += ((st.x[i - 1] + st.x[i + 1]) / 2 - st.x[i]) * 0.22;
          st.y[i] += ((st.y[i - 1] + st.y[i + 1]) / 2 - st.y[i]) * 0.22;
        }
      }
      if (!Number.isFinite(st.x[NP - 1])) { st.x.fill(rx); st.y.fill(ry); st.px.fill(rx); st.py.fill(ry); }
    }
    if (mode === 'snap' && alive === 0) { mode = 'idle'; list = []; }

    // the swelling toward the pointer is a damped spring, so it wobbles when the strands let go
    moundV += (((holding ? 5 + 16 * stretch : seeking ? 3 + 9 * seekF : 0) - mound) * 150 - moundV * 9) * dt;
    mound += moundV * dt;
    if (holding || seeking) {
      moundS += loopDiff(moundS, near.s) * Math.min(1, dt * 6);
      const e = at(moundS), tx = hand.x - e.x, ty = hand.y - e.y, tl = Math.hypot(tx, ty) || 1;
      moundDir = { x: e.nx * 0.55 + (tx / tl) * 0.45, y: e.ny * 0.55 + (ty / tl) * 0.45 };
    }
    for (let k = spikes.length - 1; k >= 0; k--) { spikes[k].age += dt; if (spikes[k].age > spikes[k].life) spikes.splice(k, 1); }

    // ---- to the shader ----
    const thin = 1 - 0.5 * stretch, grow2 = seeking ? 0.55 + 0.45 * seekF : 1;
    let minX = pill.x, minY = pill.y, maxX = pill.x + pill.w, maxY = pill.y + pill.h;
    list.forEach((st, si) => {
      let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
      for (let i = 0; i < NP; i++) {
        const f = i / (NP - 1);
        let r = st.width * (3.0 - 1.9 * f) * thin * grow2;   // thick at the body, a thread at the pointer
        if (holding) r *= 1 + 0.24 * Math.sin(f * 9 - time * 6 + st.phase) * Math.sin(f * Math.PI);   // a slow pulse
        if (mode === 'snap') r *= 1.15;
        const o = (si * NP + i) * 4, rr = Math.max(0.55, r);
        pts[o] = st.x[i]; pts[o + 1] = st.y[i]; pts[o + 2] = rr; pts[o + 3] = 1;
        bx0 = Math.min(bx0, st.x[i] - rr); bx1 = Math.max(bx1, st.x[i] + rr);
        by0 = Math.min(by0, st.y[i] - rr); by1 = Math.max(by1, st.y[i] + rr);
      }
      box.set([bx0, by0, bx1, by1], si * 4);
      minX = Math.min(minX, bx0); maxX = Math.max(maxX, bx1); minY = Math.min(minY, by0); maxY = Math.max(maxY, by1);
    });
    spk.fill(0); spkR.fill(0);
    spikes.forEach((sp, k) => {
      const p = sp.age / sp.life;
      const up = p < 0.15 ? 1 - Math.pow(1 - p / 0.15, 3) : p > 0.45 ? Math.max(0, 1 - (p - 0.45) / 0.55) : 1;
      const len = sp.len * (p > 0.45 ? up * up * (3 - 2 * up) : up), b = at(sp.s);
      const ang = Math.atan2(b.ny, b.nx) + sp.tilt + Math.sin(sp.age * 14) * Math.exp(-sp.age * 3) * 0.35;
      const tx = b.x + Math.cos(ang) * len, ty = b.y + Math.sin(ang) * len;
      spk.set([b.x - b.nx * 2, b.y - b.ny * 2, tx, ty], k * 4);
      spkR[k * 4] = 2.6 * Math.min(1, up + 0.2); spkR[k * 4 + 1] = len > 0.6 ? 1 : 0;
      minX = Math.min(minX, tx); maxX = Math.max(maxX, tx); minY = Math.min(minY, ty); maxY = Math.max(maxY, ty);
    });
    const me = at(moundS), mr = mound > 0.3 ? (9 + spreadPx * 0.32) * Math.min(1, mound / 6) : 0;
    const mtx = me.x + moundDir.x * Math.max(0, mound), mty = me.y + moundDir.y * Math.max(0, mound);

    // At rest the goo is a still pill: drawn once, then left alone until something changes.
    const still = mode === 'idle' && spikes.length === 0 && mr === 0;
    const key = still ? [w, h, pill.x, pill.y, pill.w, pill.h, lean.toFixed(3)].join('|') : '';
    if (still && key === lastKey) return;
    if (touch && !still && raw < 250) {
      slowMs += (raw - slowMs) * 0.08;
      if (++slowN > 45 && slowMs > 38) {
        slowN = 0; slowMs = 16;
        if (dpr * res * 0.75 < 0.8) return false;
        res *= 0.75; resize();
      }
    }
    lastKey = key;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(U.uRes, cv.width, cv.height); gl.uniform1f(U.uDpr, dpr * res);
    gl.uniform4f(U.uPill, pill.x, pill.y, pill.w, pill.h);
    gl.uniform4fv(U.uPts, pts); gl.uniform4fv(U.uBox, box); gl.uniform1f(U.uCount, list.length);
    gl.uniform4fv(U.uSpk, spk); gl.uniform4fv(U.uSpkR, spkR);
    gl.uniform4f(U.uMound, me.x - me.nx * 6, me.y - me.ny * 6, mtx, mty); gl.uniform2f(U.uMoundR, mr, mr * 0.45);
    gl.uniform1f(U.uLean, lean); gl.uniform3fv(U.uBase, BASE); gl.uniform3fv(U.uShine, SHINE);
    gl.uniform1f(U.uRim, RIM); gl.uniform1f(U.uGlint, GLINT);
    // only shade the box round the goo
    const x0 = Math.max(0, minX - 24), x1 = Math.min(w, maxX + 24), y0 = Math.max(0, minY - 24), y1 = Math.min(h, maxY + 24);
    const X = (v) => (v / w) * 2 - 1, Y = (v) => 1 - (v / h) * 2;
    quad.set([X(x0), Y(y0), X(x1), Y(y0), X(x0), Y(y1), X(x1), Y(y1)]);
    gl.bufferData(gl.ARRAY_BUFFER, quad, gl.DYNAMIC_DRAW);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  resize();
  return { frame, resize };
}
