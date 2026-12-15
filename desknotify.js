// 电脑系统通知（桌面版）：窗口没在前台时，任务完成、待确认、出错、主动提醒都弹一条系统通知，点一下打开窗口。
// 由程序自己弹，不经过任何推送服务器，没有外网也能用。和手机推送（push.js / webpush.js）是两回事：
// 那边是"人不在电脑前"才发，这边是"窗口没在看"就弹。
//
// server.js 在桌面版里就跑在 Electron 主进程中，所以这里能直接用 Electron 的接口。特意不写在 main.cjs：
// 自动更新只换程序文件、不换安装目录里的外壳，写在外壳里的话，老用户要重新装一次才有。
// 浏览器版（node core.js）没有 Electron：available=false，什么都不做，那边用网页通知。
// Windows 和 macOS 都能用。macOS 第一次会问用户允不允许。注意：我们的 Mac 版没有正式签名，Electron 38 上实测能发（macOS 26.3），
// 但新版 Electron 的文档说没签名的程序发不出（会收到 failed 事件）——升级 Electron 后要在 Mac 上重新试。关掉：config.deskNotify=false
import { createRequire } from 'node:module';

const APP_ID = 'app.prekassa.desktop';   // 和 package.json 的 build.appId 一致（安装包把它写在开始菜单的快捷方式上，Windows 靠它认程序）；改产品名也不能改

// 通知里只放一小段纯文字
export function brief(s, n = 180) {
  const t = String(s || '').replace(/```[\s\S]*?```/g, ' ').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[#>*`|]/g, '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
}

function loadElectron() {
  if (!process.versions.electron || process.type !== 'browser' || !['win32', 'darwin'].includes(process.platform)) return null;
  try { return createRequire(import.meta.url)('electron'); } catch { return null; }
}

export function createDeskNotify({ loadConfig, baseUrl = '', log = () => {}, electron = loadElectron() }) {
  let ready = false;
  // 先设标识再碰 Notification：Electron 第一次用到它时就记住当时的标识，晚了通知上的名字会变成 electron.app.…
  try { if (electron) { electron.app.setAppUserModelId?.(APP_ID); ready = electron.Notification.isSupported(); } } catch (e) { ready = false; log(`系统通知用不了：${e.message}`); }
  const live = new Set();   // 留着引用：被回收了点通知就没反应
  const win = () => electron.BrowserWindow.getAllWindows().find(w => !w.isDestroyed()) || null;
  const looking = () => { const w = win(); return !!w && w.isVisible() && !w.isMinimized() && w.isFocused(); };

  function open(link) {
    const w = win(); if (!w) return;
    if (w.isMinimized()) w.restore();
    w.show(); w.focus(); if (process.platform === 'darwin') electron.app.focus({ steal: true });
    if (!link || !baseUrl) return;
    const url = new URL(link, baseUrl);
    if (url.origin === new URL(baseUrl).origin) w.loadURL(url.href).catch(() => {});   // 只打开自己的页面
  }
  // link：点了之后打开哪一页（比如某个会话），不给就只把窗口拿到前面。返回 true = 交给系统了
  function show({ title, body = '', urgent = false, link = '', force = false }) {
    if (!ready || (!force && (loadConfig().deskNotify === false || looking()))) return Promise.resolve(false);
    return new Promise(resolve => {
      try {
        const n = new electron.Notification({ title: brief(title, 80), body: brief(body), silent: !urgent && !force });   // 回复本来就会念出来，普通通知不再响一声
        live.add(n); if (live.size > 30) live.delete(live.values().next().value);
        n.on('click', () => { live.delete(n); open(link); });
        n.on('show', () => resolve(true));
        n.on('failed', (_e, err) => { live.delete(n); log(`系统通知没弹出来：${err}`); resolve(false); });
        n.show();
        setTimeout(() => resolve(false), 5000).unref?.();
      } catch (e) { log(`系统通知出错：${e.message}`); resolve(false); }
    });
  }
  return { available: () => ready, on: () => loadConfig().deskNotify !== false, show };
}
