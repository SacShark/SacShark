// 所有页面共用的两件事：外观、手机触屏。
// 一、外观：深色（默认，2026-12-15 用户定）/ 浅色 / 跟随系统。每台设备各自记（localStorage theme = light / dark / auto），所有页面共用，改了马上一起变。
// 放在页面 <head> 最前面、同步执行：先定好颜色再画页面，不会闪一下。
(() => {
  const mq = matchMedia('(prefers-color-scheme: dark)'), root = document.documentElement;
  const get = () => { try { const t = localStorage.getItem('theme'); return t === 'light' || t === 'auto' ? t : 'dark'; } catch { return 'dark'; } };
  const apply = () => {
    const t = get(), dark = t === 'dark' || (t === 'auto' && mq.matches), next = dark ? 'dark' : 'light', was = root.dataset.theme;
    root.dataset.theme = next;
    let m = document.querySelector('meta[name=theme-color]');
    if (!m) { m = document.createElement('meta'); m.name = 'theme-color'; document.head.appendChild(m); }
    m.content = dark ? '#000000' : '#ffffff';
    if (was && was !== next) dispatchEvent(new Event('themechange'));
  };
  window.Theme = { get, dark: () => root.dataset.theme === 'dark', set(t) { try { localStorage.setItem('theme', t); } catch {} apply(); } };
  apply();
  mq.addEventListener('change', apply);
  addEventListener('storage', e => { if (!e.key || e.key === 'theme') apply(); });   // 别的页面（会话、弹窗）改了外观，这边跟着变
})();

// 二、手机触屏
(() => {
  const root = document.documentElement, css = document.createElement('style');
  // 连点不再放大页面（双指放大照常）。按钮、链接再单独写一遍，免得被各自的样式盖掉
  css.textContent = `html,button,a,summary,label,select,input[type=checkbox],[role=button]{touch-action:manipulation}
#pullr{position:fixed;z-index:200;top:calc(env(safe-area-inset-top) - 46px);left:50%;display:flex;align-items:center;gap:9px;height:40px;padding:0 15px 0 11px;border-radius:20px;background:#fff;color:#0b1c3d;box-shadow:0 4px 18px #0b1c3d33;font-size:14px;white-space:nowrap;opacity:0;transform:translate(-50%,0);pointer-events:none}
#pullr i{width:18px;height:18px;box-sizing:border-box;border-radius:50%;border:2.5px solid #1769e0;border-right-color:transparent}
[data-theme=dark] #pullr{background:#25252d;color:#f0f0f5;box-shadow:0 4px 18px #000c}[data-theme=dark] #pullr i{border-color:#4da3ff;border-right-color:transparent}
#pullr.back{transition:transform .22s ease-out,opacity .22s}#pullr.go i{animation:pullr .8s linear infinite}@keyframes pullr{to{transform:rotate(360deg)}}`;
  document.head.appendChild(css);

  // 刷新时没发出去的字先记下，刷新后放回输入框
  const KEY = 'pullDraft', box = () => document.querySelector('#txt,#input');
  addEventListener('load', () => setTimeout(() => {
    let d; try { d = JSON.parse(sessionStorage.getItem(KEY)); sessionStorage.removeItem(KEY); } catch {}
    const b = box(); if (d && b && d.path === location.pathname && !b.value) { b.value = d.text; b.dispatchEvent(new Event('input', { bubbles: true })); }
  }, 600));

  // 下拉刷新：只在 iPhone / iPad 从主屏幕打开时有（那里没有刷新按钮；浏览器里用浏览器自带的）
  if (navigator.standalone !== true || window.top !== window) return;
  const en = () => { try { return EN; } catch { return false; } }, say = (zh, e) => (en() ? e : zh);
  const NEED = 64, MAX = 96;   // 提示球下移到 64 就够了（手指约拉 140）
  let y0 = 0, x0 = 0, state = '', d = 0, el = null, loading = false;
  const ball = () => { if (!el) { el = document.createElement('div'); el.id = 'pullr'; el.setAttribute('role', 'status'); el.innerHTML = '<i></i><span></span>'; document.body.appendChild(el); } return el; };
  const text = t => { const s = ball().lastChild; if (s.textContent !== t) s.textContent = t; };
  const put = v => { ball().style.transform = `translate(-50%,${v}px)`; el.style.opacity = String(Math.min(1, v / 40)); };
  const back = () => { ball().classList.add('back'); el.classList.remove('go'); put(0); };
  // 手指下面的内容都已经到顶才算下拉；弹窗、设置这类盖在上面的不算；输入框、按住说话、滑块留给它们自己
  const atTop = t => {
    if (t.closest('input,textarea,select,#talk,[role=dialog]')) return false;
    for (let e = t; e && e !== root && e !== document.body; e = e.parentElement) { if (e.scrollTop > 0 || getComputedStyle(e).position === 'fixed') return false; }
    return (document.scrollingElement || root).scrollTop <= 0;
  };
  document.addEventListener('touchstart', e => {
    state = ''; d = 0; if (loading || e.touches.length !== 1 || !(e.target instanceof Element) || !atTop(e.target)) return;
    state = 'wait'; y0 = e.touches[0].clientY; x0 = e.touches[0].clientX;
  }, { passive: true });
  document.addEventListener('touchmove', e => {
    if (!state) return;
    if (e.touches.length !== 1) { if (state === 'pull') back(); state = ''; return; }
    const dy = e.touches[0].clientY - y0, dx = e.touches[0].clientX - x0;
    if (state === 'wait') { if (dy < -4 || Math.abs(dx) > 10 && Math.abs(dx) > dy) { state = ''; return; } if (dy < 10) return; state = 'pull'; ball().classList.remove('back', 'go'); }
    if (e.cancelable) e.preventDefault();
    d = MAX * (1 - Math.exp(-Math.max(0, dy - 10) / 120)); put(d);
    el.firstChild.style.transform = `rotate(${d * 5}deg)`; text(d >= NEED ? say('松开刷新', 'Release to refresh') : say('下拉刷新', 'Pull to refresh'));
  }, { passive: false });
  const end = async e => {
    if (state !== 'pull') { state = ''; return; }
    state = ''; if (e.type !== 'touchend' || d < NEED) return back();
    loading = true; el.firstChild.style.transform = ''; el.classList.add('back', 'go'); put(NEED); text(say('正在刷新…', 'Refreshing…'));
    // 先看电脑连不连得上：连不上时刷新，主屏幕 App 会停在一个退不回来的错误页
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), 6000);
    let ok = false; try { ok = (await fetch('/theme.js?t=' + Date.now(), { cache: 'no-store', signal: ac.signal })).ok; } catch {} clearTimeout(t);
    if (!ok) { el.classList.remove('go'); text(say('连不上电脑，稍后再试', "Can't reach your computer. Try again later")); return setTimeout(() => { back(); loading = false; }, 2200); }
    try { const b = box(); if (b && b.value.trim()) sessionStorage.setItem(KEY, JSON.stringify({ path: location.pathname, text: b.value })); } catch {}
    location.reload();
  };
  document.addEventListener('touchend', end); document.addEventListener('touchcancel', end);
})();
