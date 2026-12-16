// 桌面版外壳：启动本地服务，打开一个窗口显示界面
const { app, BrowserWindow, dialog, shell, Menu, Tray, nativeImage } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const os = require('node:os');
const fs = require('node:fs');

// Electron 自己的数据（窗口里的 localStorage、窗口位置等）也放进数据目录：默认是按产品名放在系统目录里的，
// 以后改产品名会换一个新目录、之前的就"丢"了。放这里还能跟着数据目录一起备份、迁移。
try { app.setPath('userData', path.join(process.env.AGENT_DESK_DATA_DIR || path.join(os.homedir(), '.agent-desk'), 'electron')); } catch { /* ignore */ }

// 界面语言：和 server.js 同一个数据目录的 config.json 里的 lang；没选过就跟系统
function uiLang() {
  try {
    const dir = process.env.AGENT_DESK_DATA_DIR || path.join(os.homedir(), '.agent-desk');
    const c = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
    if (c && (c.lang === 'zh' || c.lang === 'en')) return c.lang;
  } catch { /* ignore */ }
  try { return String(app.getLocale() || '').toLowerCase().startsWith('zh') ? 'zh' : 'en'; } catch { return 'zh'; }
}
const T = (zh, en) => (uiLang() === 'en' ? en : zh);

if (!app.requestSingleInstanceLock()) {
  app.quit(); // 已经开着一个了，交给那个窗口
} else {
  let win = null, tray = null, trayMenu = null, quitting = false, hideTold = false;
  process.env.NO_BROWSER = '1';
  const showWin = () => { if (!win) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); };

  globalThis.__wjzsPickFolder = async () => {
    const r = await dialog.showOpenDialog(win, { title: T('选择要处理的文件夹', 'Choose a folder'), properties: ['openDirectory'] });
    return r.canceled || !r.filePaths[0] ? { cancelled: true } : { folder: r.filePaths[0] };
  };
  globalThis.__wjzsOpenPath = (p, reveal) => {
    if (reveal) shell.showItemInFolder(p);
    else shell.openPath(p);
  };

  const ready = new Promise(resolve => { globalThis.__wjzsOnReady = resolve; });

  // 用哪一份程序：自动更新下载的新版（数据目录 app/v<版本>/），没有就用安装版（appver.cjs 里有说明）
  let appRoot = __dirname, appVer = '';
  try {
    const av = require('./appver.cjs');
    const pick = av.pickRoot(__dirname, process.versions.electron);
    if (pick) { appRoot = pick.dir; appVer = pick.version; }
    globalThis.__sacApp = { bundled: __dirname, root: appRoot, version: appVer, electron: process.versions.electron };
  } catch (e) { console.error('选版本失败，用安装版', e); }
  // 重启整个程序（换上新版、回滚时用）
  globalThis.__sacRelaunch = () => { quitting = true; app.relaunch(); app.exit(0); };

  app.on('second-instance', showWin);
  app.on('activate', showWin);   // macOS：点程序坞图标

  app.whenReady().then(async () => {
    // macOS 需要保留菜单，否则复制粘贴快捷键不能用
    if (process.platform !== 'darwin') Menu.setApplicationMenu(null);

    win = new BrowserWindow({
      width: 1180, height: 820, minWidth: 380, minHeight: 500,
      title: require('./package.json').productName, show: false, autoHideMenuBar: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false, spellcheck: false },
    });
    win.once('ready-to-show', () => win.show());
    // 关窗口 = 藏到右下角（macOS 是顶部菜单栏），程序继续运行：手机连接、提醒、后台任务都不断。真正退出要在托盘图标上右键
    win.on('close', e => {
      if (quitting) return;
      e.preventDefault(); win.hide();
      if (!hideTold && process.platform === 'win32' && tray) {
        hideTold = true;
        try { tray.displayBalloon({ title: T('SacShark 还在后台运行', 'SacShark is still running'), content: T('手机连接和提醒都不会断。点右下角图标打开；要退出，右键图标选「退出」。', 'Your phone stays connected and reminders keep working. Click the tray icon to open it; right-click it and choose Quit to exit.') }); } catch { /* ignore */ }
      }
    });
    try {
      let img = nativeImage.createFromPath(path.join(__dirname, 'build', 'icon.png'));
      img = img.resize(process.platform === 'darwin' ? { width: 18, height: 18 } : { width: 16, height: 16 });
      tray = new Tray(img);
      tray.setToolTip(T('SacShark（在后台运行）', 'SacShark (running)'));
      trayMenu = mine => tray.setContextMenu(Menu.buildFromTemplate([
        { label: T('打开 SacShark', 'Open SacShark'), click: showWin },
        ...(mine ? [{ label: T('用官方原版重启（停用我的改动）', 'Restart with the official version (turn off my changes)'), click: () => { mine.setOn(false); globalThis.__sacRelaunch(); } }] : []),
        { type: 'separator' },
        { label: T('退出（手机连接会断开）', 'Quit (phone access stops)'), click: () => { quitting = true; app.quit(); } },
      ]));
      trayMenu(null);
      if (process.platform !== 'darwin') tray.on('click', showWin);   // Windows 左键单击打开，右键出菜单
    } catch (e) { console.error('托盘图标失败', e); }
    // 页面里的外部链接（下载 Python 之类）用系统浏览器打开
    // 右键菜单：程序窗口默认没有，输入框里没法右键粘贴（填 Key 时常用）
    win.webContents.on('context-menu', (_e, p) => {
      const zh = /^zh/i.test(app.getLocale());
      const t = (a, b) => (zh ? a : b);
      const items = p.isEditable
        ? [{ role: 'cut', label: t('剪切', 'Cut') }, { role: 'copy', label: t('复制', 'Copy') }, { role: 'paste', label: t('粘贴', 'Paste') }, { type: 'separator' }, { role: 'selectAll', label: t('全选', 'Select all') }]
        : p.selectionText ? [{ role: 'copy', label: t('复制', 'Copy') }] : [];
      if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
    });
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (e, url) => {
      if (!url.startsWith('http://127.0.0.1:')) { e.preventDefault(); shell.openExternal(url); }
    });

    try {
      await import(pathToFileURL(path.join(appRoot, 'server.js')).href);
      const url = await Promise.race([ready, new Promise((_, rej) => setTimeout(() => rej(new Error(T('启动超时', 'Startup timed out'))), 20000))]);
      try { const av = require('./appver.cjs'); if (appVer) av.markBooted(appVer); av.markShell(av.verOf(__dirname)); } catch { /* ignore */ }
      await win.loadURL(url);
      // 正在跑用户改过的程序：托盘菜单里留一个不依赖页面的退路，页面被改坏了也能切回官方原版
      try { const m = globalThis.__sacMine, s = m && m.state(); if (s && s.on && s.files.length) trayMenu(m); } catch { /* ignore */ }
    } catch (e) {
      // 用的是自动更新下的版本：直接重启，启动次数记着，连续两次失败会自动退回安装版
      if (appVer) { console.error('新版启动失败，重启', e); globalThis.__sacRelaunch(); return; }
      dialog.showErrorBox(T('启动失败', 'Failed to start'), String(e && e.message || e));
      app.quit();
    }
  });

  app.on('before-quit', () => { quitting = true; try { globalThis.__wjzsShutdown?.(); } catch { /* ignore */ } });
  app.on('window-all-closed', () => { if (quitting) app.quit(); });   // 关窗口只是藏起来，不退出
}
