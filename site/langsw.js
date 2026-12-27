// 右上角的语言菜单。加一种语言：在 L 里加一行（代码、本族语名字、字标），再跑 node scripts/site-lang.mjs。英文是不带代码的网址，其它语言（含中文）是 /<代码>、/<代码>/ios 这样的独立网址。
// 条款和隐私政策（window.SITE_LANGS 列出有哪些语言）所有语言在同一个网址，用 ?lang= 切换；法文只有条款有，不当成全站的语言。
// 按钮上用地球：看不懂当前语言的人也认得出这是换语言的；字标只放在展开的列表里。
(function () {
  var L = [['en', 'English', 'A'], ['fr', 'Français', 'F'], ['zh', '简体中文', '简'], ['tw', '繁體中文', '繁'], ['ja', '日本語', 'あ'], ['ko', '한국어', '한'], ['es', 'Español', 'Ñ']], here = window.SITE_LANGS, box = document.querySelector('.langsw'), own = window.SITE_LANG;
  L = L.filter(function (x) { return here ? here.indexOf(x[0]) >= 0 : x[0] !== 'fr'; });
  // 用户自己的语言排第一：按浏览器的语言偏好（默认跟随系统）找第一个我们有的，其余顺序不变
  (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || '']).some(function (t) { var c = String(t).toLowerCase().replace(/^zh-(hant|tw|hk|mo).*/, 'tw').split('-')[0], i = L.findIndex(function (x) { return x[0] === c; }); if (i > 0) L.unshift(L.splice(i, 1)[0]); return i >= 0; });
  var now = own || (here ? document.documentElement.className.split(' ').filter(function (c) { return here.indexOf(c) >= 0; })[0] : document.documentElement.classList.contains('zh') ? 'zh' : 'en') || 'en';
  var st = document.createElement('style'), w = document.createElement('div'), b = document.createElement('button'), m = document.createElement('div'), rows = [];
  st.textContent = '.langsw{align-items:center;z-index:20}.langsw .theme.theme{display:grid;place-items:center;width:34px;height:34px;padding:0;margin-right:4px}.lgs{position:relative}.lgs svg{display:block;fill:none;stroke:currentColor;stroke-linecap:round;stroke-linejoin:round}'
    + '.langsw .lgs-b{display:flex;align-items:center;gap:8px;height:34px;padding:0 12px 0 4px;color:var(--fg);background:var(--acc-soft);white-space:nowrap;transition:border-color .18s}.langsw .lgs-b:hover,.langsw .lgs-b[aria-expanded=true]{border-color:var(--acc-text)}'
    + '.lgs-i{flex:none;width:26px;height:26px;border-radius:50%;display:grid;place-items:center;font-size:13px;font-weight:700;line-height:1;color:#fff;background:linear-gradient(145deg,#4a9ff0,#2463c9);box-shadow:inset 0 1px 0 rgba(255,255,255,.35)}.lgs-i svg{width:17px;height:17px;stroke-width:1.9}.lgs-c{width:12px;height:12px;stroke-width:2.4;opacity:.65;transition:transform .2s}[aria-expanded=true]>.lgs-c{transform:rotate(180deg)}'
    + '.lgs-m{position:absolute;top:42px;right:0;min-width:172px;max-height:calc(100vh - 100px);overflow-y:auto;padding:6px;border-radius:16px;background:var(--card);background:color-mix(in srgb,var(--card) 90%,transparent);-webkit-backdrop-filter:blur(18px);backdrop-filter:blur(18px);border:1px solid var(--pill);box-shadow:0 18px 48px rgba(0,10,30,.32);visibility:hidden;opacity:0;transform:translateY(-6px) scale(.97);transform-origin:100% 0;transition:opacity .16s,transform .16s,visibility .16s}.lgs-m.open{visibility:visible;opacity:1;transform:none}'
    + '.langsw .lgs-m button{display:flex;align-items:center;gap:10px;width:100%;height:44px;padding:0 12px 0 8px;border:0;border-radius:11px;color:var(--fg);font-size:14.5px;text-align:left}.langsw .lgs-m button:hover,.langsw .lgs-m button:focus-visible{background:var(--acc-soft)}.langsw .lgs-m [aria-checked=true]{font-weight:650}.lgs-m [aria-checked=false] .lgs-i{background:var(--acc-soft);color:var(--acc-text);box-shadow:none}.lgs-k{margin-left:auto;width:16px;height:16px;stroke-width:2.6;color:var(--acc-text)}.lgs-m [aria-checked=false] .lgs-k{visibility:hidden}'
    + '.langsw.mini .lgs-b{padding:0 3px}.mini .lgs-n,.mini .lgs-c{display:none}'
    + '.langsw .lgs button:focus-visible{outline:2px solid var(--acc-text);outline-offset:1px}.langsw .lgs-m button:focus-visible{outline-offset:-2px}@media(prefers-reduced-motion:reduce){.lgs-m,.lgs-c{transition:none}}';
  document.head.appendChild(st); w.className = 'lgs'; b.className = 'lgs-b'; b.type = 'button'; m.className = 'lgs-m';
  b.setAttribute('aria-label', 'Language'); b.setAttribute('aria-haspopup', 'menu'); b.setAttribute('aria-expanded', 'false'); m.setAttribute('role', 'menu'); m.setAttribute('aria-label', 'Language');
  b.innerHTML = '<span class="lgs-i"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3.6 6 3.6 9s-.6 6-3.6 9c-3-3-3.6-6-3.6-9S9 6 12 3z"/></svg></span><span class="lgs-n"></span><svg class="lgs-c" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
  L.forEach(function (x) {
    var o = document.createElement('button'), on = x[0] === now; o.type = 'button'; o.lang = x[0] === 'zh' ? 'zh-CN' : x[0] === 'tw' ? 'zh-Hant' : x[0]; o.tabIndex = -1; o.setAttribute('role', 'menuitemradio'); o.setAttribute('aria-checked', String(on));
    o.innerHTML = '<span class="lgs-i" aria-hidden="true">' + x[2] + '</span><span>' + x[1] + '</span><svg class="lgs-k" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
    if (on) { var n = b.querySelector('.lgs-n'); n.textContent = x[1]; n.lang = o.lang; }
    o.onclick = function () { open(false); b.focus(); if (!on) go(x[0]); }; rows.push(o); m.appendChild(o);
  });
  w.appendChild(b); w.appendChild(m); box.appendChild(w);
  function open(v, i) { m.classList.toggle('open', v); b.setAttribute('aria-expanded', String(v)); if (v && i != null) setTimeout(function () { rows[i].focus(); }, 30); }
  function isOpen() { return m.classList.contains('open'); }
  function cur() { return Math.max(0, L.findIndex(function (x) { return x[0] === now; })); }
  b.onclick = function (e) { open(!isOpen(), e.detail ? null : cur()); };   // 键盘按下的（detail 为 0）才把焦点移进列表
  w.addEventListener('keydown', function (e) {
    var k = e.key, i = rows.indexOf(document.activeElement);
    if (k === 'Escape' && isOpen()) { open(false); b.focus(); } else if (k === 'Tab') open(false);
    else if (k === 'ArrowDown' || k === 'ArrowUp') { e.preventDefault(); if (!isOpen()) open(true, cur()); else rows[i < 0 ? cur() : (i + (k === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length].focus(); }
    else if (isOpen() && (k === 'Home' || k === 'End')) { e.preventDefault(); rows[k === 'Home' ? 0 : rows.length - 1].focus(); }
  });
  document.addEventListener('pointerdown', function (e) { if (isOpen() && !w.contains(e.target)) open(false); });
  // 窄手机上左边有「放烟花」那排按钮：放不下时只留地球
  function fit() { var x = document.getElementById('xb'); box.classList.remove('mini'); if (x && x.offsetWidth && x.getBoundingClientRect().right + 6 > box.getBoundingClientRect().left) box.classList.add('mini'); }
  if (window.MutationObserver) { var seen = null; new MutationObserver(function () { var x = document.getElementById('xb'); if (x && x !== seen) { seen = x; if (window.ResizeObserver) new ResizeObserver(fit).observe(x); fit(); } }).observe(document.body, { childList: true }); }
  addEventListener('resize', fit); addEventListener('load', fit); fit();
  function go(v) {
    if (here) { if (v !== 'fr') localStorage.setItem('lang', v); location.href = location.pathname + '?lang=' + v; return; }
    var p = location.pathname; var P = { ja: 'jp', ko: 'kr' }, ES = /^\/(ios|android)?$/; if (own) p = p.replace(new RegExp('^/' + (P[own] || own) + '(?=/|$)'), '') || '/';   // 日文、韩文的网址用国家代码
    localStorage.setItem('lang', v); if (v === 'es' && !ES.test(p)) p = '/';   // 西语只有首页和两个手机安装页，别的页回西语首页
    var to = v === 'en' ? p : '/' + (P[v] || v) + (p === '/' ? '' : p);
    if (to === location.pathname) location.reload(); else location.href = to + location.hash;
  }
})();
