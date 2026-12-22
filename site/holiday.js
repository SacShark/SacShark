// 官网节日装扮，日子和软件一样（按访客自己的时间，每年固定）：12 月 21 到 26 日帽子 + 彩灯 + 小雪，27 日到 1 月 1 日摘帽子，1 月 2 日起自动收起。
// 只装扮首页。烟花（fireworks.js）点按钮才加载；跨年零点页面正开着时自动放一次，别的时候不自动盖住页面。网址加 ?xmas=1 可以提前看。
(() => {
  const root = document.documentElement, zh = root.classList.contains('zh'), L = (a, b) => (zh ? a : b), box = document.getElementById('auto'); if (!box) return;
  const get = k => { try { return localStorage.getItem(k); } catch { return null; } }, set = (k, v) => { try { localStorage.setItem(k, v); } catch { /* 存不了就只管这次 */ } };
  const calm = matchMedia('(prefers-reduced-motion:reduce)').matches, d = new Date(), m = d.getMonth() + 1, n = d.getDate();
  const look = /[?&]xmas=1/.test(location.search) ? 'xmas' : m === 12 && n >= 21 ? (n <= 26 ? 'xmas' : 'newyear') : m === 1 && n === 1 ? 'newyear' : '';
  if (!look) return;
  const st = document.createElement('style');
  st.textContent = `.fes .langsw{top:32px}
.xhat{position:absolute;left:39%;top:0;width:53%;height:auto;pointer-events:none;z-index:2;transform:rotate(4deg)}
.pal:has(.xhat) img{clip-path:polygon(0 0,69% 0,69% 19%,77% 23.5%,100% 23.5%,100% 100%,0 100%)}
#xl{position:absolute;left:0;right:0;top:0;height:28px;overflow:hidden;pointer-events:none}
#xl svg{position:absolute;left:0;top:0;width:100%;height:13px}#xl path{fill:none;stroke:var(--dim);stroke-opacity:.55;vector-effect:non-scaling-stroke}
#xl i{position:absolute;top:9px;width:8px;height:12px;margin-left:-4px;border-radius:45% 45% 50% 50%;background:var(--c);opacity:.35;transition:opacity .5s,box-shadow .5s}#xl i.lit{opacity:1;box-shadow:0 0 10px 2px var(--c)}
#xs{position:absolute;left:0;top:0;width:100%;pointer-events:none;z-index:0}.fes main{position:relative;z-index:1}.fes .langsw,#xb{z-index:2}
#xb{position:absolute;top:32px;left:22px;display:flex;gap:4px;font-size:13px}#xb button{background:transparent;color:var(--dim);border:1px solid var(--pill);border-radius:999px;padding:3px 12px;cursor:pointer;font:inherit}#xb button:hover{color:var(--fg);border-color:var(--acc)}
@media(max-width:480px){#xb{left:12px}#xb button{padding:3px 10px}.fes .langsw{right:12px}.fes main{padding-top:76px}}`;
  document.head.append(st);
  const COL = ['#ff4a42', '#2fd47a', '#ffc53d'], bar = document.createElement('div'), cv = document.createElement('canvas'), ui = document.createElement('div'), x = cv.getContext('2d');
  bar.id = 'xl'; cv.id = 'xs'; ui.id = 'xb'; bar.setAttribute('aria-hidden', 'true'); cv.setAttribute('aria-hidden', 'true');
  ui.innerHTML = `<button type="button" data-f>${L('放烟花', 'Fireworks')}</button><button type="button" data-t></button>`;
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
    root.classList.toggle('fes', on); ui.querySelector('[data-f]').hidden = !on; ui.querySelector('[data-t]').textContent = on ? L('关闭装扮', 'Turn off') : L('节日装扮', 'Holiday look');
    box.querySelector('.xhat')?.remove(); if (!on) { bar.remove(); cv.remove(); return; }
    if (look === 'xmas') box.querySelector('.pal')?.insertAdjacentHTML('beforeend', HAT);
    document.body.prepend(cv, bar); fit(); hang(); wake();
  }
  // ---- 烟花 ----
  let loading = null, firing = false;
  const load = () => (loading = loading || new Promise((ok, no) => { root.dataset.lang = zh ? 'zh' : 'en'; const s = document.createElement('script'); s.src = 'fireworks.js'; s.onload = ok; s.onerror = () => { loading = null; s.remove(); no(new Error('load')); }; document.head.append(s); }));
  async function fire(o) { if (firing) return; firing = true; try { await load(); await window.fireworks(o); } catch { /* 没加载上，再点一次就行 */ } finally { firing = false; } }
  ui.onclick = e => { const b = e.target; if (b.dataset.f !== undefined) { b.blur(); fire({}); } else if (b.dataset.t !== undefined) { on = !on; set('festive', on ? 'on' : 'off'); apply(); } };
  document.body.append(ui); apply();
  let wide = innerWidth; addEventListener('resize', () => { if (on && innerWidth !== wide) { wide = innerWidth; fit(); hang(); } });   // 手机上收起地址栏也会触发，只认宽度变化
  document.addEventListener('visibilitychange', wake);
  if (window.IntersectionObserver) new IntersectionObserver(e => { seen = e[e.length - 1].isIntersecting; if (seen) wake(); }).observe(document.querySelector('main > header'));
  let done = false;
  setInterval(() => {
    if (document.hidden || !on) return; if (seen) light();
    const t = new Date(); if (!done && !calm && !document.querySelector('dialog[open]') && t.getMonth() === 11 && t.getDate() === 31 && t.getHours() === 23 && t.getMinutes() === 59 && t.getSeconds() >= 45 && t.getSeconds() < 56) { done = true; fire({ at: new Date(t.getFullYear() + 1, 0, 1).getTime() }); }
  }, 600);
})();
