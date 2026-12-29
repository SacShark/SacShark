// 官网节日装扮，日子（按访客自己的时间，每年固定）：12 月 21 到 26 日帽子 + 彩灯 + 小雪，27 日到 1 月 7 日摘帽子，1 月 8 日起自动收起（和烟花拼年份的日子一致；软件的装扮只到 1 月 1 日。宣传视频里写了 1 月 8 日下线，改日期前先想到它）。
// 只装扮首页。烟花（fireworks.js）点按钮才加载；跨年零点页面正开着时自动放一次，别的时候不自动盖住页面。网址加 ?xmas=1 可以提前看。
(() => {
  const root = document.documentElement, zh = root.classList.contains('zh'), T = window.SITE_T || {}, L = (a, b) => (zh ? a : T[b] || b), box = document.getElementById('auto'); if (!box) return;
  const get = k => { try { return localStorage.getItem(k); } catch { return null; } }, set = (k, v) => { try { localStorage.setItem(k, v); } catch { /* 存不了就只管这次 */ } };
  const calm = matchMedia('(prefers-reduced-motion:reduce)').matches, d = new Date(), m = d.getMonth() + 1, n = d.getDate();
  const look = /[?&]xmas=1/.test(location.search) ? 'xmas' : m === 12 && n >= 21 ? (n <= 26 ? 'xmas' : 'newyear') : m === 1 && n <= 7 ? 'newyear' : '';
  if (!look) return;
  const st = document.createElement('style');
  st.textContent = `.fes .langsw{top:32px}
.xhat{position:absolute;left:39%;top:0;width:53%;height:auto;pointer-events:none;z-index:2;transform:rotate(4deg)}
.pal:has(.xhat) img{clip-path:polygon(0 0,69% 0,69% 19%,77% 23.5%,100% 23.5%,100% 100%,0 100%)}
#xl{position:absolute;left:0;right:0;top:0;height:28px;overflow:hidden;pointer-events:none}
#xl svg{position:absolute;left:0;top:0;width:100%;height:13px}#xl path{fill:none;stroke:var(--dim);stroke-opacity:.55;vector-effect:non-scaling-stroke}
#xl i{position:absolute;top:9px;width:8px;height:12px;margin-left:-4px;border-radius:45% 45% 50% 50%;background:var(--c);opacity:.35;transition:opacity .5s,box-shadow .5s}#xl i.lit{opacity:1;box-shadow:0 0 10px 2px var(--c)}
#xs{position:absolute;left:0;top:0;width:100%;pointer-events:none;z-index:0}.fes main{position:relative;z-index:1}.fes .langsw,#xb{z-index:2}
#xb{position:absolute;top:32px;left:22px;display:flex;gap:4px;font-size:13px}#xb button{background:transparent;color:var(--dim);border:1px solid var(--pill);border-radius:999px;padding:3px 12px;cursor:pointer;font:inherit}#xb button:hover,#xb a:hover{color:var(--fg);border-color:var(--acc)}#xb a{color:var(--dim);border:1px solid var(--pill);border-radius:999px;padding:3px 12px;text-decoration:none;white-space:nowrap}#xb [hidden]{display:none}#xb{align-items:center;gap:8px}
#xb [data-f]:not([hidden]){position:relative;isolation:isolate;overflow:hidden;border:0;padding:8px 28px;color:#fff;font-size:15px;font-weight:700;line-height:22px;letter-spacing:.5px;background:linear-gradient(180deg,#0b1a3c,#050a1a);box-shadow:0 0 0 1.5px #ffc96a,0 3px 18px #ffb84a40;transition:transform .15s,box-shadow .15s}#xb [data-f]:hover{color:#fff;transform:translateY(-1px);box-shadow:0 0 0 1.5px #ffd98f,0 4px 24px #ffb84a73}
#xb [data-f] span{position:relative;z-index:1;pointer-events:none;text-shadow:0 0 3px #04081a,0 0 7px #04081a,0 1px 2px #04081a}#xb .spk{position:absolute;inset:0;width:100%;height:100%;z-index:0;pointer-events:none}
#xb .ix{display:none}@media(max-width:480px){#xb{left:12px;gap:5px;flex-wrap:wrap;max-width:calc(100vw - 98px)}#xb .tx:has(+.ix){display:none}#xb .ix{display:inline}#xb button,#xb a{padding:3px 9px}#xb [data-f]:not([hidden]){padding:5px 18px;font-size:14px}.fes .langsw{right:12px}.fes main{padding-top:76px}}`;
  document.head.append(st);
  const COL = ['#ff4a42', '#2fd47a', '#ffc53d'], bar = document.createElement('div'), cv = document.createElement('canvas'), ui = document.createElement('div'), x = cv.getContext('2d');
  bar.id = 'xl'; cv.id = 'xs'; ui.id = 'xb'; bar.setAttribute('aria-hidden', 'true'); cv.setAttribute('aria-hidden', 'true');
  ui.innerHTML = `<button type="button" data-f><span>${L('放烟花', 'Fireworks')}</span></button><a data-g href="${zh ? '/zh/fireworks' : (window.SITE_LANG && window.SITE_LANG !== 'en' ? '/' + ({ ja: 'jp', ko: 'kr' }[window.SITE_LANG] || window.SITE_LANG) : '') + '/fireworks'}">${L('送烟花', 'Send fireworks')}</a><button type="button" data-t></button>`;
  let on = get('festive') !== 'off', seen = true, bulbs = [], tick = 0, F = [], W = 0, H = 0, last = 0, raf = 0;
  // 灯串：小鲨鱼歇着时隔几颗亮着；干活时轮流亮，亮几颗就是几档（低 1 中 2 高 3，Fable 全亮）
  function hang() {
    const k = Math.max(7, Math.round(innerWidth / 58)); let p = 'M0 1'; for (let i = 0; i < k; i++) p += ` Q${(i + .5) * 100 / k} 19 ${(i + 1) * 100 / k} 1`;
    bar.innerHTML = `<svg viewBox="0 0 100 13" preserveAspectRatio="none"><path d="${p}"/></svg>` + Array.from({ length: k }, (_, i) => `<i style="left:${(i + .5) * 100 / k}%;--c:${COL[i % 3]}"></i>`).join(''); bulbs = [...bar.querySelectorAll('i')]; light();
  }
  function light() { const work = box.classList.contains('on') && !calm, s = { low: 1, medium: 2, high: 3, top: 3 }[box.dataset.t] || 1; if (work) tick++; bulbs.forEach((e, i) => e.classList.toggle('lit', calm || (work ? (i + tick) % 3 < s : i % 3 === 0))); }
  // 雪只下在首屏，往下淡掉；划走、切走就停
  const flake = y => ({ x: Math.random() * W, y: y ?? -6, r: 1 + Math.random() * 1.9, v: 16 + Math.random() * 24, p: Math.random() * 6.3 });
  function fit() { const q = Math.min(devicePixelRatio || 1, 1.5); W = root.clientWidth; H = Math.min(innerHeight, 900); cv.style.height = H + 'px'; cv.width = W * q; cv.height = H * q; x.setTransform(q, 0, 0, q, 0, 0); F = Array.from({ length: Math.round(W * H / 13000) }, () => flake(Math.random() * H)); }
  const dark = () => (root.dataset.theme || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')) === 'dark';
  function fall(t) {
    if (!on || !seen || document.hidden || calm) { raf = 0; return; }
    raf = requestAnimationFrame(fall); if (t - last < 28) return; const dt = Math.min(.05, (t - last) / 1000); last = t;
    x.clearRect(0, 0, W, H); const dk = dark(); x.fillStyle = dk ? '#fff' : '#7fa8e0';
    for (const f of F) { f.y += f.v * dt; f.x += Math.sin(t / 900 + f.p) * 10 * dt; if (f.y > H) Object.assign(f, flake()); x.globalAlpha = (dk ? .55 : .6) * Math.min(1, (H - f.y) / (H * .35)); x.beginPath(); x.arc(f.x, f.y, f.r, 0, 6.3); x.fill(); }
  }
  const wake = () => { if (!raf) raf = requestAnimationFrame(fall); };
  const HAT = '<svg class="xhat" viewBox="462 -10 520 290" aria-hidden="true"><g stroke="#00195c" stroke-width="26" stroke-linejoin="round" stroke-linecap="round"><path fill="#e5322d" d="M508 196C545 60 660 5 790 22C850 42 893 92 908 150C868 128 838 130 812 146C822 184 822 214 812 252Z"/><circle cx="912" cy="176" r="46" fill="#fff"/><rect x="478" y="172" width="366" height="84" rx="42" fill="#fff" transform="rotate(10 660 214)"/></g></svg>';
  function apply() {
    root.classList.toggle('fes', on); ui.querySelector('[data-f]').hidden = ui.querySelector('[data-g]').hidden = !on; { const t = ui.querySelector('[data-t]'), x = on ? L('关闭装扮', 'Turn off') : L('节日装扮', 'Holiday look'); t.setAttribute('aria-label', x); t.innerHTML = `<span class="tx">${x}</span>${on ? '<span class="ix" aria-hidden="true">✕</span>' : ''}`; }
    box.querySelector('.xhat')?.remove(); if (!on) { bar.remove(); cv.remove(); return; }
    if (look === 'xmas') box.querySelector('.pal')?.insertAdjacentHTML('beforeend', HAT);
    document.body.prepend(cv, bar); fit(); hang(); wake();
  }
  // ---- 按钮里的小烟花：HDR 屏用 WebGPU 画出超过普通白色的亮度（PEAK 倍），不支持就用普通画布；看不见、放大烟花时停，减少动态效果时只画一帧 ----
  const sparkBtn=(()=>{
const PEAK=3.6,COL=[[1,.3,.26],[1,.76,.3],[.36,.68,1],[.36,.92,.76],[1,.5,.78]],N=20,hsh=(j,s)=>{const v=Math.sin(j*12.9898+s*78.233)*43758.5453;return v-Math.floor(v)};
const WG=`struct U{r:vec4f,b:array<vec4f,8>}
@group(0)@binding(0) var<uniform> u:U;
fn h(j:f32,s:f32)->f32{return fract(sin(j*12.9898+s*78.233)*43758.5453);}
@vertex fn vs(@builtin(vertex_index) i:u32)->@builtin(position) vec4f{return vec4f(f32(i32(i&1u)*4-1),f32(i32(i>>1u)*4-1),0,1);}
fn at(c:vec2f,d:vec2f,R:f32,a:f32)->vec2f{return c+d*R*(1.-exp(-2.9*a))+vec2f(0,R*.45*a*a);}
@fragment fn fs(@builtin(position) q:vec4f)->@location(0) vec4f{
  let p=q.xy/u.r.z;var o=vec3f(0);
  for(var i=0;i<4;i++){let A=u.b[i*2];let C=u.b[i*2+1];let a=A.z;if(a<=0.||a>=1.){continue;}
    let f=pow(1.-a,1.25);let q0=p-A.xy;o+=C.rgb*exp(-dot(q0,q0)/(A.w*A.w*.05))*exp(-a*14.)*.9;
    for(var k=0;k<${N};k++){let j=f32(k);let g=6.2831853*(j+h(j,C.w)*.7)/${N}.;let s=(.8+.32*h(j+40.,C.w))*select(1.,.55,k%3==0);let d=vec2f(cos(g),sin(g))*s;
      let e=at(A.xy,d,A.w,a);let b=at(A.xy,d,A.w,max(0.,a-.24*(1.-.5*a)));let ab=b-e;let t=clamp(dot(p-e,ab)/max(dot(ab,ab),.001),0.,1.);let v=p-e-ab*t;let dd=dot(v,v);
      let w=1.-t;let tw=.7+.3*sin(a*60.+j*9.);
      o+=(C.rgb*(exp(-dd/.8)*1.35*w+exp(-dd/7.)*.2*w)+vec3f(1.,.95,.85)*exp(-dot(p-e,p-e)/.55)*.8)*f*tw;}}
  o=min(o,vec3f(1.));let m=max(o.r,max(o.g,o.b));
  return vec4f(o*mix(1.,u.r.w,smoothstep(.25,1.,m)),min(1.,m*1.1));}`;
let gpu=null;const dev=()=>gpu=gpu||(async()=>{try{const a=await navigator.gpu?.requestAdapter(),d=a&&await a.requestDevice();if(!d)return null;const m=d.createShaderModule({code:WG});
  const pl=await d.createRenderPipelineAsync({layout:'auto',vertex:{module:m,entryPoint:'vs'},fragment:{module:m,entryPoint:'fs',targets:[{format:'rgba16float'}]},primitive:{topology:'triangle-list'}});return {d,pl}}catch(e){return null}})();
return async btn=>{
  const calm=matchMedia('(prefers-reduced-motion:reduce)').matches,hdr=matchMedia('(dynamic-range: high)');let cv=document.createElement('canvas');cv.className='spk';cv.setAttribute('aria-hidden','true');btn.prepend(cv);
  const g=await dev();let ctx=null,x=null,ub,bg,W=0,H=0,D=1;
  const conf=()=>{ctx.configure({device:g.d,format:'rgba16float',alphaMode:'premultiplied',toneMapping:{mode:hdr.matches?'extended':'standard'}})};
  let dead=false;if(g){g.d.lost.then(()=>{dead=true;cv.remove()});ctx=cv.getContext('webgpu');conf();hdr.addEventListener('change',conf);ub=g.d.createBuffer({size:144,usage:72});bg=g.d.createBindGroup({layout:g.pl.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:ub}}]})}else x=cv.getContext('2d');
  const fit=()=>{D=Math.min(3,Math.max(1.5,devicePixelRatio||1));W=cv.clientWidth;H=cv.clientHeight;cv.width=Math.round(W*D);cv.height=Math.round(H*D)};
  const B=Array.from({length:4},(_,i)=>({t:0,n:i}));let ci=0;
  const born=(b,t)=>{b.t=t;b.s=Math.random()*50;b.c=COL[ci++%5];b.life=R(2.2,1.7);
    b.x=W*((b.n+.5)/4+R(.09,-.09));b.y=H*R(.66,.3);b.r=R(27,21)};
  const R=(a,b=0)=>b+Math.random()*(a-b),U=new Float32Array(36);let last=0,seen=true;fit();new ResizeObserver(fit).observe(cv);new IntersectionObserver(e=>{seen=e[e.length-1].isIntersecting}).observe(btn);
  B.forEach((b,i)=>{born(b,performance.now()/1000+i*.5)});
  const draw=ms=>{const t=ms/1000;U.fill(0);U.set([W,H,D,g&&hdr.matches?PEAK:1]);B.forEach((b,i)=>{let a=(t-b.t)/b.life;if(a>1){born(b,t+R(.35,.05));a=-1}U.set([b.x,b.y,calm?.3:a,b.r,...b.c,b.s],4+i*8)});
    if(g){g.d.queue.writeBuffer(ub,0,U);const e=g.d.createCommandEncoder(),r=e.beginRenderPass({colorAttachments:[{view:ctx.getCurrentTexture().createView(),loadOp:'clear',storeOp:'store',clearValue:[0,0,0,0]}]});r.setPipeline(g.pl);r.setBindGroup(0,bg);r.draw(3);r.end();g.d.queue.submit([e.finish()]);return}
    x.setTransform(D,0,0,D,0,0);x.clearRect(0,0,W,H);x.globalCompositeOperation='lighter';x.lineCap='round';
    for(let i=0;i<B.length;i++){const [cx,cy,a,r,cr,cg,cb,s]=U.subarray(4+i*8,12+i*8);if(a<=0||a>=1)continue;const P=(j,q)=>{const k=6.2831853*(j+hsh(j,s)*.7)/N,v=(.8+.32*hsh(j+40,s))*(j%3?1:.55)*r*(1-Math.exp(-2.9*q));return [cx+Math.cos(k)*v,cy+Math.sin(k)*v+r*.45*q*q]};
      for(let j=0;j<N;j++){const e=P(j,a),b=P(j,Math.max(0,a-.24*(1-.5*a))),f=(1-a)**1.25,rgb=`${cr*255|0},${cg*255|0},${cb*255|0}`;x.strokeStyle=`rgba(${rgb},${f*.75})`;x.lineWidth=1.3;x.beginPath();x.moveTo(...b);x.lineTo(...e);x.stroke();x.fillStyle=`rgba(255,245,225,${f})`;x.beginPath();x.arc(e[0],e[1],.8,0,6.3);x.fill()}}};
  const loop=ms=>{if(dead)return;requestAnimationFrame(loop);if(!seen||!W||document.hidden||ms-last<30||window.fireworks?.on?.())return;last=ms;draw(ms)};
  if(calm){draw(500)}else requestAnimationFrame(loop);
  return g?(hdr.matches?'hdr':'gpu'):'2d'}})();
  // ---- 烟花 ----
  let loading = null, firing = false;
  const load = () => (loading = loading || new Promise((ok, no) => { root.dataset.lang = zh ? 'zh' : 'en'; const s = document.createElement('script'); s.src = 'fireworks.js'; s.onload = ok; s.onerror = () => { loading = null; s.remove(); no(new Error('load')); }; document.head.append(s); }));
  async function fire(o) { if (firing) return; firing = true; try { await load(); await window.fireworks(o); } catch { /* 没加载上，再点一次就行 */ } finally { firing = false; } }
  ui.onclick = e => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.f !== undefined) { b.blur(); if (firing) return; const AC = window.AudioContext || window.webkitAudioContext; let audio = null; try { audio = AC && new AC(); } catch { /* 没声音也照放 */ } fire({ sound: true, audio }); } else if (b.dataset.t !== undefined) { on = !on; set('festive', on ? 'on' : 'off'); apply(); } };
  document.body.append(ui); apply(); sparkBtn(ui.querySelector('[data-f]')).catch(() => {});
  let wide = innerWidth; addEventListener('resize', () => { if (on && innerWidth !== wide) { wide = innerWidth; fit(); hang(); } });   // 手机上收起地址栏也会触发，只认宽度变化
  document.addEventListener('visibilitychange', wake);
  if (window.IntersectionObserver) new IntersectionObserver(e => { seen = e[e.length - 1].isIntersecting; if (seen) wake(); }).observe(document.querySelector('main > header'));
  let done = false;
  setInterval(() => {
    if (document.hidden || !on) return; if (seen) light();
    const t = new Date(); if (!done && !calm && !document.querySelector('dialog[open]') && t.getMonth() === 11 && t.getDate() === 31 && t.getHours() === 23 && t.getMinutes() === 59 && t.getSeconds() >= 45 && t.getSeconds() < 56) { done = true; fire({ at: new Date(t.getFullYear() + 1, 0, 1).getTime(), sound: true }); }
  }, 600);
})();
