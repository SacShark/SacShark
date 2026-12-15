// 外观：浅色（默认）/ 深色 / 跟随系统。每台设备各自记（localStorage theme = light / dark / auto），所有页面共用，改了马上一起变。
// 放在页面 <head> 最前面、同步执行：先定好颜色再画页面，不会闪一下。
(() => {
  const mq = matchMedia('(prefers-color-scheme: dark)'), root = document.documentElement;
  const get = () => { try { const t = localStorage.getItem('theme'); return t === 'dark' || t === 'auto' ? t : 'light'; } catch { return 'light'; } };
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
