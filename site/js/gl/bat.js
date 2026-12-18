/* The rotating 3D chrome bat, on its own small see-through canvas.
   Colours: silver and warm champagne beige on black, the same palette as the page.
   The shape is cut from the real outline of the bat, with sloped faces that meet in ridges.
   Usage: const bat = ChromeBat(canvas); then bat.draw(timeInSeconds, dissolve) every frame
   (dissolve 0 = solid, 1.4 = gone) and bat.resize() when the canvas changes size.
   Returns null without WebGL2. */
function ChromeBat(cv) {
  const gl = cv.getContext('webgl2', { antialias: false, premultipliedAlpha: true, alpha: true });
  if (!gl) return null;
  const VS = `#version 300 es
void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0,1);}`;
  const FS = `#version 300 es
precision highp float;
uniform vec2 R;uniform float T,D;uniform sampler2D sdf;out vec4 o;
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
void main(){
 A=T*.55;
 vec2 tu=gl_FragCoord.xy/R;
 vec3 ro=vec3((tu.x-.5)*2.,tu.y-.5,1.4),rd=vec3(0,0,-1);
 float t=0.,d;bool hit=false;
 for(int i=0;i<96;i++){d=map(ro+rd*t);if(d<.0012){hit=true;break;}t+=d*.7;if(t>2.8)break;}
 vec3 q=ro+rd*t;
 // Outside the bat the canvas stays see-through, so the lines show behind it.
 if(!hit||n(q.xy*18.)+.3<D){o=vec4(0);return;}
 vec3 nw=nrm(q),r=reflect(rd,nw);
 float f=pow(1.-abs(dot(nw,-rd)),3.);
 vec3 col=env(r)*(.6+f)*1.3;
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
  ['R', 'T', 'D'].forEach(k => U[k] = gl.getUniformLocation(prog, k));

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

  // The canvas is small now, so a sharper buffer costs little.
  function resize() {
    const sc = Math.min(devicePixelRatio || 1, 2);
    cv.width = Math.max(1, Math.round(cv.clientWidth * sc));
    cv.height = Math.max(1, Math.round(cv.clientHeight * sc));
    gl.viewport(0, 0, cv.width, cv.height);
  }
  function draw(t, dissolve) {
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(U.R, cv.width, cv.height); gl.uniform1f(U.T, t); gl.uniform1f(U.D, dissolve);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  resize();
  return { resize, draw };
}
