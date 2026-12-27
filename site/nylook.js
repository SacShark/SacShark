(() => {
const NS = 'http://www.w3.org/2000/svg', calm = () => matchMedia('(prefers-reduced-motion:reduce)').matches;
const st = document.createElement('style');
st.textContent = `.nyf{position:absolute;inset:-26.2%;pointer-events:none;z-index:2;--g:#ffce54;--p:#ff7a96;--c:#6edcff}
:root:not([data-theme=dark]) .nyf{--g:#e8a200;--p:#f0486d;--c:#12a5d6}
.nyf svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible;will-change:transform,opacity;transition:opacity .2s,transform .2s}
.nyf circle{fill:none;stroke:var(--g);stroke-width:1.3}.nyf line{stroke-width:1.7;stroke-linecap:round}
:root[data-theme=dark] .nyf svg{filter:drop-shadow(0 0 1.6px #ffb84066)}
.nyf .out{position:absolute;inset:0;transition:transform .15s ease-out}body.auto .nyf .out{transform:scale(1.18)}`;
document.head.append(st);
const N = 20, COL = ['g', 'p', 'g', 'c'];
function frame(host) {
const w = document.createElement('span'); w.className = 'nyf'; w.setAttribute('aria-hidden', 'true');
const svg = (cls, inner) => `<svg class="${cls}" viewBox="0 0 64 64">${inner}</svg>`;
const ray = i => { const q = 2 * Math.PI * (i + .5) / N, long = i % 2 === 0, a = 25.6, b = long ? 31 : 28.6; return `<line x1="${(32 + a * Math.cos(q)).toFixed(2)}" y1="${(32 + a * Math.sin(q)).toFixed(2)}" x2="${(32 + b * Math.cos(q)).toFixed(2)}" y2="${(32 + b * Math.sin(q)).toFixed(2)}" stroke="var(--${COL[i % 4]})"/>`; };
const R = [...Array(N).keys()].map(ray);
w.innerHTML = svg('', '<circle cx="32" cy="32" r="22.6"/>') + '<span class="out">' + svg('ray', R.filter((_, i) => i % 2 === 0).join('')) + svg('ray', R.filter((_, i) => i % 2).join('')) + '</span>';
host.append(w);
const rays = [...w.querySelectorAll('.ray')], pop = [{ transform: 'scale(.78)', opacity: 0 }, { transform: 'scale(.95)', opacity: 1, offset: .22 }, { transform: 'scale(1.02)', opacity: 1, offset: .5 }, { transform: 'scale(1.09)', opacity: 0, offset: .82 }, { transform: 'scale(1.09)', opacity: 0 }];
const inn = [{ transform: 'scale(.78)', opacity: 0 }, { transform: 'scale(1.05)', opacity: 1, offset: .7 }, { transform: 'scale(1)', opacity: 1 }];
let run = [], cur = 0;
const show = () => { if (!calm()) rays.forEach((r, i) => r.animate(inn, { duration: 520, delay: i * 90, easing: 'ease-out', fill: 'backwards' })); };
show();
return {
el: w,
work(ms) {
if (calm() || ms === cur) return; const was = cur; cur = ms;
if (ms && was) { run.forEach(a => a.updatePlaybackRate(1500 / ms)); return; }
if (ms) { run.forEach(a => a.cancel()); run = rays.map((r, i) => { const a = r.animate(pop, { duration: 1500, iterations: Infinity, iterationStart: i * .5, easing: 'linear' }); a.updatePlaybackRate(1500 / ms); return a; }); return; }
run.forEach((a, i) => { const p = a.effect.getComputedTiming(); a.effect.updateTiming({ iterations: Math.max(.001, (p.currentIteration ?? 0) + 1 - i * .5) }); a.finished.then(() => { if (!cur) rays[i].animate(inn, { duration: 420, easing: 'ease-out' }); }).catch(() => {}); });
},
remove() { w.remove(); },
};
}
const BURST = `
fn at(k:i32,i:i32,t:f32,q:f32)->vec2f{
let f=f32(i);
if(k==1){let a=6.2831853*(f+q)/14.;let v=.4*(1.-exp(-t*2.6))*vec2f(cos(a),sin(a)*.4);let z=(q-.5)*1.3;return vec2f(v.x*cos(z)-v.y*sin(z),v.x*sin(z)+v.y*cos(z)+.03*t*t);}
if(k==2){let a=6.2831853*(f+q)/11.;return vec2f(cos(a),sin(a)*.85-.25)*(.31-.07*f32(i%3))*(1.-exp(-t*2.8))+vec2f(0.,.15*t*t);}
if(k==3){let o=i<10;let a=6.2831853*(f+select(q+.5,q,o))/select(6.,10.,o);return vec2f(cos(a),sin(a))*select(.17,.38,o)*(1.-exp(-t*2.6))+vec2f(0.,.03*t*t);}
if(k==4){let m=i/3;let a=6.2831853*(f32(m)+q)/6.;let d=vec2f(cos(a),sin(a));let u=min(t,.42);let w=max(0.,t-.42);let b=a+f32(i%3-1)*.95;return d*.25*(1.-exp(-u*4.))+vec2f(cos(b),sin(b))*.17*(1.-exp(-w*3.6))+vec2f(0.,.04*t*t);}
let a=6.2831853*(f+q)/12.;return vec2f(cos(a),sin(a))*select(.36,.26,(i&1)==1)*(1.-exp(-t*2.7))+vec2f(0.,.045*t*t);}
fn sd(p:vec2f,a:vec2f,b:vec2f)->vec2f{let v=b-a;let h=clamp(dot(p-a,v)/max(dot(v,v),1e-7),0.,1.);let e=p-a-v*h;return vec2f(dot(e,e),h);}
fn burst(p0:vec2f,t:f32,q:f32,s:f32,col:vec3f,k:i32)->vec4f{
let p=p0/s;let gold=vec3f(1.,.74,.3);let n=array(12,14,11,16,18)[k];let life=select(1.4,1.75,k==2);let del=select(.13+.56*t,.3+.45*t,k==2);let w=.0155*(1.-.3*t);var c=vec3f(0.);var hot=0.;
for(var i=0;i<n;i++){var b=at(k,i,t,q);var tc=col;var hc=col;
if(k==0&&(i&1)==1){tc=gold;hc=gold;}if(k==2){tc=gold;}if(k==3&&i>=10){tc=gold;hc=gold;}if(k==4&&t<.42){tc=gold;hc=gold;}
for(var j=0;j<4;j++){let a=at(k,i,max(0.,t-del*f32(j+1)*.25),q);let d=sd(p,b,a);let l=1.-(f32(j)+d.y)*.25;let v=exp(-d.x/(w*w))*1.6+exp(-d.x/(w*w*9.))*.3;c=max(c,mix(tc,hc,smoothstep(.55,.95,l))*v*mix(.12+.88*l,.5+.5*l,min(1.,t*1.1)));hot=max(hot,exp(-d.x/(w*w*.5))*smoothstep(.7,1.,l)*.6);b=a;}}
let fade=pow(max(0.,1.-t/life),.85);let fl=exp(-t*11.);let r=dot(p,p);let core=exp(-r/(.0016+.004*fl))*fl;
return vec4f(c*fade*smoothstep(0.,.06,t)+col*(exp(-r/.02)*.5*fl+core),hot*fade+core*.9);}
`;
function orb(cv) {
const COLS = { low: [.302, .639, 1], medium: [.506, .847, .816], high: [1, .1, .13], flag: [.95, .68, .2] }, EVERY = { low: 1.1, medium: .92, high: .7, flag: .85 };
const RISES = { low: 1.1, medium: .85, high: .6, flag: .85 }, LIFE = 1.8, OUT = .5, cl = x => Math.min(1, Math.max(0, x));
let mode = 'off', raf = 0, last = 0, tt = 0, tA = 0, onOut = null, nextB = 0, n = 0, rise = 1, steady = false, gpu = null, c2 = null, ready = null, B = [];
const level = () => { const b = document.body; return COLS[cv.dataset.level] ? cv.dataset.level : b.classList.contains('working') && b.dataset.flag === '1' ? 'flag' : b.classList.contains('working') && COLS[b.dataset.effort] ? b.dataset.effort : 'low'; };
const SPOT = [[0, -.02], [-.09, .04], [.09, -.03], [.02, .06], [-.07, -.05]];
let kind = 0; const next = () => { const f = cv.dataset.kind; if (f) return +f; let k; do k = Math.floor(Math.random() * 5); while (k === kind); return k; };
function state() {
const e = tt - tA, L = level(); let up = [0, 0, 0], a = 1;
if (mode === 'in' && e < rise) { const r = e / rise; kind = 0, up = [0, .4 * (1 - (1 - (1 - r) ** 2)) - .02, .55 + .3 * Math.sin(tt * 47) * (1 - r)]; }
else if (mode !== 'out') {
if (tt >= nextB) { if (n || cv.dataset.kind) kind = next(); const s = SPOT[n % SPOT.length]; B.push({ k: kind, x: s[0], y: s[1], t: tt, q: (n * .37) % 1, c: COLS[L], s: n ? .8 + .2 * ((n * .618) % 1) : 1 }); n++; nextB = tt + EVERY[L]; if (B.length > 3) B.shift(); }
if (!steady && e > rise + .55) { steady = true; mode = 'on'; cv.dispatchEvent(new Event('orbsteady')); }
} else a = 1 - cl(e / OUT);
B = B.filter(b => tt - b.t < LIFE);
return { a, up, B, col: COLS[L], done: mode === 'out' && e >= OUT };
}
const at = (k, i, t, q) => { const T = 2 * Math.PI, X = Math.cos, Y = Math.sin, E = (u, z) => 1 - Math.exp(-u * z);
if (k === 1) { const a = T * (i + q) / 14, d = .4 * E(t, 2.6), x = d * X(a), y = d * Y(a) * .4, z = (q - .5) * 1.3; return [x * X(z) - y * Y(z), x * Y(z) + y * X(z) + .03 * t * t]; }
if (k === 2) { const a = T * (i + q) / 11, d = (.31 - .07 * (i % 3)) * E(t, 2.8); return [X(a) * d, (Y(a) * .85 - .25) * d + .15 * t * t]; }
if (k === 3) { const o = i < 10, a = T * (i + (o ? q : q + .5)) / (o ? 10 : 6), d = (o ? .38 : .17) * E(t, 2.6); return [X(a) * d, Y(a) * d + .03 * t * t]; }
if (k === 4) { const a = T * (Math.floor(i / 3) + q) / 6, b = a + (i % 3 - 1) * .95, d = .25 * E(Math.min(t, .42), 4), e = .17 * E(Math.max(0, t - .42), 3.6); return [X(a) * d + X(b) * e, Y(a) * d + Y(b) * e + .04 * t * t]; }
const a = T * (i + q) / 12, d = (i % 2 ? .26 : .36) * E(t, 2.7); return [X(a) * d, Y(a) * d + .045 * t * t]; };
const WGSL = `struct U{res:vec2f,a:f32,peak:f32,up:vec4f,col:vec4f,P:array<vec4f,3>,C:array<vec4f,3>,K:array<vec4f,3>};
@group(0) @binding(0) var<uniform> u:U;
@vertex fn vs(@builtin(vertex_index) i:u32)->@builtin(position) vec4f{let p=array(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));return vec4f(p[i],0,1);}
${BURST}@fragment fn fs(@builtin(position) fc:vec4f)->@location(0) vec4f{
let o=(fc.xy-.5*u.res)/u.res.y;var c=vec3f(0.);
let v=o-u.up.xy;let d=length(v);let tl=exp(-v.x*v.x/.00016)*smoothstep(.16,0.,v.y)*step(0.,v.y);
c+=(u.col.rgb*(exp(-d*d/.0016)+.3*exp(-d*d/.012)+.6*tl)+vec3f(1.)*exp(-d*d/.0003)*.7*u.peak)*u.up.z;
for(var i=0;i<3;i++){let P=u.P[i];if(P.z<0.){continue;}let b=burst(o-P.xy,P.z,P.w,u.C[i].w,u.C[i].rgb,i32(u.K[i].x));c+=b.rgb*(1.+.35*(u.peak-1.))+vec3f(1.)*b.w*.5*u.peak;}
c*=u.a*(1.-smoothstep(.42,.5,length(o)));return vec4f(c,clamp(max(c.r,max(c.g,c.b)),0.,1.));}`;
async function initGPU() {
const dev = await (window.ThinkOrb ? ThinkOrb.device() : (async () => { const a = await navigator.gpu?.requestAdapter(); return a ? a.requestDevice() : null; })()); if (!dev) return false;
const ctx = cv.getContext('webgpu'); if (!ctx) return false;
try { ctx.configure({ device: dev, format: 'rgba16float', alphaMode: 'premultiplied', toneMapping: { mode: 'extended' }, colorSpace: 'srgb' }); } catch { return false; }
const mod = () => { const m = dev.createShaderModule({ code: WGSL }); return dev.createRenderPipelineAsync({ layout: 'auto', vertex: { module: m, entryPoint: 'vs' }, fragment: { module: m, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] }, primitive: { topology: 'triangle-list' } }); };
const pipe = await (window.ThinkOrb ? ThinkOrb.pipe(dev, WGSL) : mod()), buf = dev.createBuffer({ size: 192, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
gpu = { dev, ctx, pipe, buf, bg: dev.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: buf } }] }), peak: matchMedia('(dynamic-range: high)').matches ? 3.6 : 1.4 }; return true;
}
function draw(s) {
if (gpu) {
const { dev, ctx, pipe, buf, bg, peak } = gpu, P = [], C = [], K = []; for (let i = 0; i < 3; i++) { const b = s.B[i]; P.push(b ? b.x : 0, b ? b.y : 0, b ? tt - b.t : -1, b ? b.q : 0); C.push(...(b ? b.c : [0, 0, 0]), b ? b.s : 1); K.push(b ? b.k : 0, 0, 0, 0); }
dev.queue.writeBuffer(buf, 0, new Float32Array([cv.width, cv.height, s.a, peak, ...s.up, 0, ...s.col, 1, ...P, ...C, ...K]));
const enc = dev.createCommandEncoder(), ps = enc.beginRenderPass({ colorAttachments: [{ view: ctx.getCurrentTexture().createView(), loadOp: 'clear', clearValue: { r: 0, g: 0, b: 0, a: 0 }, storeOp: 'store' }] });
ps.setPipeline(pipe); ps.setBindGroup(0, bg); ps.draw(3); ps.end(); dev.queue.submit([enc.finish()]); return;
}
if (!c2) return; const W = cv.width, H = cv.height, g = c2; g.clearRect(0, 0, W, H); if (s.a <= 0) return; g.globalAlpha = s.a; g.lineCap = 'round';
const css = (c, a) => `rgba(${c.map(v => Math.round(Math.min(1, v) * 255)).join(',')},${a})`;
if (s.up[2] > 0) { g.fillStyle = css(s.col, s.up[2]); g.beginPath(); g.arc(W / 2 + s.up[0] * H, H / 2 + s.up[1] * H, H * .035, 0, 7); g.fill(); }
for (const b of s.B) { const t = tt - b.t, f = Math.pow(Math.max(0, 1 - t / (b.k === 2 ? 1.75 : 1.4)), .85), x = W / 2 + b.x * H, y = H / 2 + b.y * H, del = b.k === 2 ? .3 + .45 * t : .13 + .56 * t; g.lineWidth = H * .03 * (1 - .3 * t);
for (let i = 0; i < [12, 14, 11, 16, 18][b.k]; i++) { const gold = b.k === 2 || b.k === 0 && i % 2 || b.k === 3 && i >= 10 || b.k === 4 && t < .42; g.strokeStyle = css(gold ? [1, .74, .3] : b.c.map(v => v + .2), f); g.beginPath();
for (let j = 0; j < 5; j++) { const v = at(b.k, i, Math.max(0, t - del * j / 4), b.q); g[j ? 'lineTo' : 'moveTo'](x + v[0] * H * b.s, y + v[1] * H * b.s); } g.stroke(); } }
g.globalAlpha = 1;
}
const size = () => { const d = devicePixelRatio || 1, S = cv.clientWidth || 44; cv.width = cv.height = Math.round(S * d); };
function step(ts) {
raf = requestAnimationFrame(step); const dt = Math.min(.1, (ts - last) / 1000); last = ts; tt += dt; const s = state(); draw(s);
if (s.done) { cancelAnimationFrame(raf); raf = 0; mode = 'off'; draw({ a: 0, up: [0, 0, 0], col: [0, 0, 0], B: [] }); const cb = onOut; onOut = null; cb && cb(); }
}
return {
start() {
if (mode === 'in' || mode === 'on') return; ready = ready || (async () => { if (!(await initGPU().catch(() => false))) c2 = cv.getContext('2d'); })();
if (mode === 'off') { tt = 0; cv.parentElement?.classList.remove('steady'); ready.then(() => { if (!raf && mode !== 'off') { size(); last = performance.now(); raf = requestAnimationFrame(step); } }); }
rise = RISES[level()]; steady = false; mode = 'in'; tA = tt; nextB = tt + rise; n = 0; B = []; onOut = null;
},
stop(cb) { if (mode === 'off') { cb && cb(); return; } onOut = cb || onOut; if (mode !== 'out') { mode = 'out'; tA = tt; } },
};
}
const badge = () => { const r = (x, y, R, n, c, w) => [...Array(n).keys()].map(i => { const q = 2 * Math.PI * (i + .5) / n, e = i % 2 ? R * .76 : R; return `<line x1="${(x + R * .3 * Math.cos(q)).toFixed(1)}" y1="${(y + R * .3 * Math.sin(q)).toFixed(1)}" x2="${(x + e * Math.cos(q)).toFixed(1)}" y2="${(y + e * Math.sin(q)).toFixed(1)}" stroke="${c}" stroke-width="${w}"/>`; }).join('');
return `<svg viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="47" fill="#141a4a" stroke="#ffce54" stroke-width="5"/><g stroke-linecap="round">${r(50, 36, 23, 12, '#ffce54', 3.6)}${r(23, 47, 10, 8, '#ff7a96', 3)}${r(77, 47, 10, 8, '#6edcff', 3)}</g><text x="50" y="82" text-anchor="middle" font-family="system-ui,sans-serif" font-weight="800" font-size="23" fill="#fff">2027</text></svg>`; };
window.NYLook = { frame, orb, badge, BURST, PACE: { low: 1700, medium: 1350, high: 1000, flag: 1200 } };
})();
