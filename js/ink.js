/**
 * 笔墨渲染（WebGL2）。
 * 每个字是两张场纹理（见 analyze.js），片元着色器按当前时刻决定哪里已经着墨、
 * 墨有多浓、哪里露白、湿墨向纸里洇开多少。
 */
import { BOX } from './analyze.js';

const VS = `#version 300 es
in vec2 p; out vec2 uv;
void main(){ uv = p*.5+.5; uv.y = 1.-uv.y; gl_Position = vec4(p,0,1); }`;

const FS = `#version 300 es
precision highp float; precision highp int;
in vec2 uv; out vec4 o;
uniform highp sampler2D A; uniform highp sampler2D B;
uniform float n, box, now, seed, px;
uniform float weight, rough, dry, wet, tone, press;
uniform vec3 ink; uniform int mode, lead, debug;
uniform vec4 load; // x: 字首含墨 y: 字尾含墨 z: 总时长

float h21(vec2 p){ vec3 q=fract(vec3(p.xyx)*.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
float vn(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x),f.y); }
float fbm(vec2 p){ float a=0.,w=.5; for(int i=0;i<4;i++){ a+=w*vn(p); p=p*2.03+17.7; w*=.5; } return a/.9375; }

float sdfAt(vec2 q){ // 手动双线性
  vec2 t=q*n-.5, i=floor(t), f=t-i; ivec2 a=ivec2(i), m=ivec2(int(n)-1);
  float c00=texelFetch(A,clamp(a,ivec2(0),m),0).x, c10=texelFetch(A,clamp(a+ivec2(1,0),ivec2(0),m),0).x;
  float c01=texelFetch(A,clamp(a+ivec2(0,1),ivec2(0),m),0).x, c11=texelFetch(A,clamp(a+ivec2(1,1),ivec2(0),m),0).x;
  return mix(mix(c00,c10,f.x),mix(c01,c11,f.x),f.y);
}

void main(){
  ivec2 ti = clamp(ivec2(uv*n), ivec2(0), ivec2(int(n)-1));
  vec4 a = texelFetch(A,ti,0), b = texelFetch(B,ti,0);
  if(a.y>5e4){ o=vec4(0); return; }
  float sk = floor(b.x*255.+.5), vel=b.y*255./160., rad=b.z*255./1600., prog=b.w;
  vec2 em = uv*box;
  vec2 sd = vec2(seed*7.13, seed*3.71);
  float d = sdfAt(uv);

  // 笔画轮廓：低频起伏 + 纤维毛边
  float w = weight + (int(sk)==lead ? .006 : 0.);
  float lo = fbm(em*9.+sd)-.5, hi = fbm(em*46.+sd)-.5;
  float edge = d + w + (lo*.010 + hi*.016)*rough*1.6;

  // 着墨前沿：笔毫参差
  float bristle = vn(vec2(a.w*7.+sk*13.1, a.z*5.+seed));
  float t = a.y + (bristle-.5)*.05/max(vel,.35);
  float on = smoothstep(t-.012, t+.03, now);
  if(on<=0. ){ o=vec4(0); return; }
  float age = now - t;

  // 含墨：随书写时间耗减，行笔快、笔画尾更枯
  float life = clamp(a.y/max(load.z,.01),0.,1.);
  float charge = mix(load.x, load.y, life);
  float D = dry*(1.25-charge) + max(0.,vel-.8)*.30*dry + smoothstep(.45,1.,prog)*.22*dry;
  D = clamp(D + max(0.,.55-charge)*.75, 0., 1.);
  // 飞白：笔毫分叉留下的长丝。横向频率随笔宽定，纵向拉得很长，再让纸纹咬断
  float far = smoothstep(.0035,.011,px);                      // 字很小时收起细颗粒，免得发毛
  float av = abs(a.w), nb = clamp(rad/(1.4*px), 1.1, 5.+rad*150.); // 丝不细于屏幕像素
  float wob = (vn(vec2(a.z*3.,sk*5.+seed))-.5)*.25;
  float hair = vn(vec2((a.w+wob)*nb+sk*31.7+seed*3., a.z*1.7+sk*3.)) *.62
             + vn(vec2((a.w+wob)*nb*2.3+sk*17.3, a.z*3.6+seed*2.)) *.38*(1.-far) + .19*far;
  float grain = mix(fbm(em*vec2(62.,54.)+sd.yx), .5, far);
  float patchy = fbm(em*6.5+sd*2.3);
  float hold = hair*.66 + grain*.20 + patchy*.14;
  float zone = mix(.25,1.,smoothstep(.02,.30,prog));          // 起笔墨足
  zone *= mix(1.,.72,smoothstep(.012,.0,rad));                // 极细的牵丝不断
  float cut = .16 - far*.05 + D*zone*(.40+.16*smoothstep(.3,1.,av));
  float white = smoothstep(cut-.045, cut+.055, hold);
  white = mix(1., white, smoothstep(.12,.34,D*zone));

  float aa = px*.75;
  float body = smoothstep(-aa, aa, edge);

  // 浓淡：边缘积墨、体内微晕、湿墨先深后浅
  float pool = smoothstep(.030,.0,edge)*.10;
  float cloud = (fbm(em*5.+sd*1.7)-.5);
  float body0 = mix(.42,1.,tone);
  float dens = body0*(.965 + pool + cloud*mix(.16,.34,1.-tone) - (1.-charge)*.10);
  float fresh = exp(-max(age,0.)*1.7);
  dens += fresh*.10;
  float k = body*white*clamp(dens,0.,1.);

  // 洇：湿墨渗进纸纤维，随时间扩开
  float grow = 1.-exp(-max(age,0.)*1.1);
  float reach = .034*wet*charge*(.5+.5*rad/.05);
  float fib = fbm(em*30.+sd)*.7 + fbm(em*vec2(70.,24.)+sd)*.5;
  float halo = smoothstep(reach*grow*fib*1.9+.0004, 0., -edge) * (1.-body);
  k = max(k, halo*wet*charge*.55*tone);
  k *= on;

  vec3 col = ink;
  if(mode==0){ col = mix(ink*.55, ink, clamp(.55+cloud,0.,1.)); }
  if(mode==1){ // 泥金
    float sp = vn(em*150.+sd), sh = fbm(em*7.+sd);
    col = ink*(.72+.5*sh) + vec3(1.,.9,.62)*smoothstep(.80,.97,sp)*.42;
    col += vec3(.25,.18,.05)*fresh;
  }
  if(mode==2){ // 碑拓：字口剥蚀
    float er = fbm(em*22.+sd)*.6+fbm(em*64.+sd)*.4;
    k = body*on*smoothstep(.30,.46,er+edge*3.5)*(.86+.14*grain);
    col = ink*(.88+.18*sh_dummy(grain));
  }
  // 新墨的水光
  if(mode==0){ col += vec3(.16,.17,.19)*fresh*smoothstep(.010,.034,edge)*smoothstep(.35,.75,fbm(em*11.+sd)); }
  if(debug==1){ col = .5+.5*cos(6.283*(sk*.137+vec3(0.,.33,.67))); k = body*(.35+.65*prog); }
  o = vec4(col*k, k);
}`.replace('sh_dummy(grain)', 'grain');

export class Ink {
  constructor() {
    const c = this.canvas = document.createElement('canvas');
    const gl = this.gl = c.getContext('webgl2', { premultipliedAlpha: true, alpha: true, antialias: false, preserveDrawingBuffer: true });
    if (!gl) throw new Error('这个浏览器不支持 WebGL2，无法渲染笔墨。请换用新版 Chrome / Edge / Safari。');
    this.tex = new Map();
    this.setup();
    c.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lost = true; });
    c.addEventListener('webglcontextrestored', () => { this.lost = false; this.tex.clear(); this.setup(); this.onrestore?.(); });
  }
  setup() {
    const gl = this.gl;
    const sh = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(x)); return x; };
    const p = this.prog = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(p);
    gl.useProgram(p);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const l = gl.getAttribLocation(p, 'p'); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, 2, gl.FLOAT, false, 0, 0);
    this.u = {};
    for (let i = 0, m = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < m; i++) { const a = gl.getActiveUniform(p, i); this.u[a.name] = gl.getUniformLocation(p, a.name); }
    gl.uniform1i(this.u.A, 0); gl.uniform1i(this.u.B, 1);
  }
  textures(g) {
    const gl = this.gl;
    let t = this.tex.get(g);
    if (t) { this.tex.delete(g); this.tex.set(g, t); return t; }
    const mk = (unit, ifmt, fmt, type, data) => {
      const x = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, x);
      gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, g.n, g.n, 0, fmt, type, data);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      return x;
    };
    t = [mk(0, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, g.f1), mk(1, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, g.f2)];
    this.tex.set(g, t);
    if (this.tex.size > 12) { const [k, v] = this.tex.entries().next().value; v.forEach((x) => gl.deleteTexture(x)); this.tex.delete(k); }
    return t;
  }
  /** 渲染一个字到内部画布，返回该画布（下一次调用前有效） */
  render(g, size, o) {
    const gl = this.gl, u = this.u;
    size = Math.max(8, Math.min(2048, Math.round(size)));
    if (this.canvas.width !== size) this.canvas.width = this.canvas.height = size;
    gl.viewport(0, 0, size, size);
    const t = this.textures(g);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t[0]);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, t[1]);
    gl.uniform1f(u.n, g.n); gl.uniform1f(u.box, BOX); gl.uniform1f(u.px, BOX / size);
    gl.uniform1f(u.now, o.now); gl.uniform1f(u.seed, o.seed || 0);
    gl.uniform1f(u.weight, o.weight || 0); gl.uniform1f(u.rough, o.rough ?? 0.1);
    gl.uniform1f(u.dry, o.dry ?? 0.2); gl.uniform1f(u.wet, o.wet ?? 0.3); gl.uniform1f(u.tone, o.tone ?? 1);
    gl.uniform3f(u.ink, o.ink[0] / 255, o.ink[1] / 255, o.ink[2] / 255);
    gl.uniform1i(u.mode, o.mode || 0); gl.uniform1i(u.lead, o.lead ?? -1); gl.uniform1i(u.debug, o.debug ? 1 : 0);
    gl.uniform4f(u.load, o.load?.[0] ?? 1, o.load?.[1] ?? 0.7, g.duration, 0);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return this.canvas;
  }
}
