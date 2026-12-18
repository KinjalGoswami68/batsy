/* Rotating 3D chrome bat on a slow liquid chrome background.
   Colours: black, silver and warm champagne beige, the same palette as the page below.
   Same rotation and dissolve as before. Two things changed: the shape is now cut from
   the real outline of the bat, with sloped faces that meet in ridges, and the surroundings it
   reflects are brighter, so the metal shows from every angle.
   Usage: const bg = LiquidChrome(canvas, () => ({ x, y, w, S, D }));
     x,y = bat centre in CSS px from top-left, w = bat width in CSS px,
     S = extra rotation (add scroll progress here), D = dissolve 0..1.4 (0 = solid, 1.4 = gone)
   Call bg.draw(timeInSeconds) every frame, bg.resize() on window resize. Returns null without WebGL2. */
function LiquidChrome(cv, state) {
  const gl = cv.getContext('webgl2', { antialias: false });
  if (!gl) return null;
  const VS = `#version 300 es
void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0,1);}`;
  const FS = `#version 300 es
precision highp float;
uniform vec2 R;uniform float T,S,D;uniform vec4 B;uniform sampler2D sdf;out vec4 o;
float hs(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(hs(i),hs(i+vec2(1,0)),f.x),mix(hs(i+vec2(0,1)),hs(i+1.),f.x),f.y);}
mat2 rot(float a){float c=cos(a),s=sin(a);return mat2(c,-s,s,c);}
float A;
float map(vec3 p){
 p.xz*=rot(A);
 float d=texture(sdf,vec2(p.x*.5+.5,.5-p.y)).r;
 float th=.02+.85*min(max(-d,0.),.15);
 vec2 w=vec2(d,abs(p.z)-th)+.012;
 return min(max(w.x,w.y),0.)+length(max(w,0.))-.012;}
vec3 nrm(vec3 p){vec2 e=vec2(.003,-.003);return normalize(e.xyy*map(p+e.xyy)+e.yyx*map(p+e.yyx)+e.yxy*map(p+e.yxy)+e.xxx*map(p+e.xxx));}
vec3 env(vec3 r){
 vec3 c=vec3(.03,.03,.032)+vec3(.27,.26,.245)*smoothstep(-.5,1.,r.y);   // gunmetal above, black below
 c+=vec3(.9,.9,.9)*pow(max(dot(r,normalize(vec3(.15,.55,.8))),0.),5.)*.75;
 c+=vec3(1.,1.,1.)*pow(max(dot(r,normalize(vec3(-.7,.55,.45))),0.),14.)*1.6;
 c+=vec3(1.3,1.1,.82)*pow(max(dot(r,normalize(vec3(.85,-.1,.45))),0.),12.)*1.3;
 c+=vec3(.55,.55,.56)*pow(max(dot(r,normalize(vec3(.05,.95,-.3))),0.),12.)*1.1;
 c+=vec3(.72,.72,.72)*smoothstep(.02,0.,abs(r.y-.3-.12*sin(r.x*3.)))*.8;
 c+=vec3(.95,.82,.62)*smoothstep(.03,0.,abs(r.y+.45+.15*sin(r.x*2.5+1.)))*.9;
 return c;}
// Liquid chrome background. hg() is the height of a slowly moving liquid surface at a point.
// The colour comes from what that surface reflects, the same surroundings the bat reflects.
float hg(vec2 p){vec2 q=p*1.5;float t=T*.1;
 for(int i=1;i<5;i++){float f=float(i);q+=vec2(sin(q.y*f*1.2+t+f*2.1),cos(q.x*f*1.1-t*.8+f))*.5/f;}
 return .5*sin(q.x*1.3+q.y)+.25*sin(q.y*2.1-q.x*.7);}
vec3 back(vec2 p,vec2 gc){
 vec3 base=vec3(.006,.006,.006)+vec3(.035,.035,.035)*exp(-2.5*dot(p,p))+vec3(.04,.034,.026)*exp(-5.*dot(gc-vec2(.88,.1),gc-vec2(.88,.1)));
 float e=.004,h=hg(p);
 vec3 nn=normalize(vec3((h-hg(p+vec2(e,0)))/e*.42,(h-hg(p+vec2(0,e)))/e*.42,1.));
 vec3 c=env(reflect(vec3(0,0,-1),nn));
 float calm=mix(.3,1.,smoothstep(.12,.62,gc.y));      // quieter behind the headline and button
 return base+c*.3*calm;}
void main(){
 vec2 gc=gl_FragCoord.xy/R,p=(gl_FragCoord.xy-.5*R)/R.y;
 vec3 col=back(p,gc);
 A=T*.55+S*4.;
 vec2 tu=(gl_FragCoord.xy-B.xy)/B.zw+.5;
 if(tu.x>0.&&tu.x<1.&&tu.y>0.&&tu.y<1.){
  vec3 ro=vec3((tu.x-.5)*2.,tu.y-.5,1.4),rd=vec3(0,0,-1);
  float t=0.,d;bool hit=false;
  for(int i=0;i<96;i++){d=map(ro+rd*t);if(d<.0012){hit=true;break;}t+=d*.7;if(t>2.8)break;}
  vec3 q=ro+rd*t;
  if(hit&&n(q.xy*18.)+.3>=D){
   vec3 nw=nrm(q),r=reflect(rd,nw);
   float f=pow(1.-abs(dot(nw,-rd)),3.);
   col=env(r)*(.6+f)*1.3;
  }
 }
 col*=1.-.5*pow(length(gc-.5)*1.3,2.);
 col=col/(1.+col*.5);
 o=vec4(pow(col,vec3(.95)),1);}`;
  const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); return o; };
  const prog = gl.createProgram();
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
  gl.useProgram(prog);
  const U = {};
  ['R', 'T', 'S', 'D', 'B'].forEach(k => U[k] = gl.getUniformLocation(prog, k));

  // The bat outline (half drawn, then mirrored). For every pixel of a small grid we work out
  // how far it is from the outline (negative = inside). The shader turns that into a 3D shape.
  const HALF = [[0,-12],[5,-28],[9,-14],[18,-8],[40,-22],[70,-40],[100,-50],[82,-12],[78,22],[62,4],[48,36],[34,16],[20,38],[8,22],[0,40]];
  const P = HALF.slice();
  for (let i = HALF.length - 2; i > 0; i--) P.push([-HALF[i][0], HALF[i][1]]);
  const GW = 512, GH = 256, K = 2.3, field = new Float32Array(GW * GH);   // K = grid pixels per outline unit
  for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) {
    const px = (x + .5 - GW / 2) / K, py = (y + .5 - GH / 2) / K;
    let best = 1e9, inside = false;
    for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
      const ax = P[j][0], ay = P[j][1], ex = P[i][0] - ax, ey = P[i][1] - ay, qx = px - ax, qy = py - ay;
      const h = Math.max(0, Math.min(1, (qx * ex + qy * ey) / (ex * ex + ey * ey)));
      const dx = qx - ex * h, dy = qy - ey * h;
      best = Math.min(best, dx * dx + dy * dy);
      if ((P[i][1] > py) !== (ay > py) && px < ex * (py - ay) / ey + ax) inside = !inside;
    }
    field[y * GW + x] = (inside ? -1 : 1) * Math.sqrt(best) * K * 2 / GW;   // in shader units
  }
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, GW, GH, 0, gl.RED, gl.FLOAT, field);
  [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
   [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]
    .forEach(a => gl.texParameteri(gl.TEXTURE_2D, a[0], a[1]));
  gl.uniform1i(gl.getUniformLocation(prog, 'sdf'), 0);

  let sc = 1, W = 0, H = 0;
  function resize() {
    sc = Math.min(devicePixelRatio || 1, 1.5) * 1;
    cv.width = innerWidth * sc; cv.height = innerHeight * sc; W = cv.width; H = cv.height;
    gl.viewport(0, 0, W, H);
  }
  function draw(t) {
    const s = state();
    gl.uniform2f(U.R, W, H); gl.uniform1f(U.T, t); gl.uniform1f(U.S, s.S); gl.uniform1f(U.D, s.D);
    gl.uniform4f(U.B, s.x * sc, H - s.y * sc, s.w * sc, s.w / 2 * sc);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  resize();
  return { resize, draw };
}
