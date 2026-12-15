// 程序代码的「版本层」：自动更新下载的新版程序文件放在 <数据目录>/app/v<版本>/，启动时优先用它；
// 安装包装进去的那一份（下面叫「安装版」）从来不改，坏了随时能退回。
//
// 为什么这样做：
//   - 只下载有变化的文件（按内容的 sha256 比对），一次更新通常只有几 MB；
//   - 不改安装目录：Mac 上改了 .app 里的文件签名就失效了，放数据目录两边都没问题；
//   - 旧版本整份留着，可以随时回滚；新版本连续两次没能启动，自动退回上一个能用的版本。
// 三种更新（update.js 里的 modeOf）：
//   files  只有程序文件变了：这一层的 node_modules 直接指向安装版的；
//   deps   第三方依赖也变了、Electron 没变：这一层自带完整的 node_modules（没变的文件用硬链接，不多占空间）；
//   big    Electron 变了：换版本层不够，要装完整安装包（big.js 自动下载、静默安装、起不来就还原）。
//
// 这个文件 main.cjs（启动时选版本）和 update.js（下载、切换、回滚）都用：只用 Node 自带模块。
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const DATA = process.env.AGENT_DESK_DATA_DIR || path.join(os.homedir(), '.agent-desk');
const ROOT = path.join(DATA, 'app');
const STATE = path.join(ROOT, 'state.json');
const BOOTED = path.join(ROOT, 'booted.json');   // 安装版每次起来都写一下自己的版本号：大版本更新的脚本靠它判断新版能不能用

const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const loadState = () => readJson(STATE) || {};
function saveState(s) {
  fs.mkdirSync(ROOT, { recursive: true });
  const tmp = STATE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
  fs.renameSync(tmp, STATE);
}
const verOf = dir => String((readJson(path.join(dir, 'package.json')) || {}).version || '');
const dirOf = v => path.join(ROOT, 'v' + v);

// 比版本号：1.2.10 > 1.2.9；前缀 v 和 -beta 之类的后缀忽略
function newer(a, b) {
  const p = v => String(v || '').replace(/^v/i, '').split(/[-+]/)[0].split('.').map(n => parseInt(n, 10) || 0);
  const x = p(a), y = p(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

// 兼容标记：Electron 版本 + 每个依赖实际装的版本。一样才能只换程序文件，不一样要装完整安装包
function compatKey(appDir, electronVer) {
  const pkg = readJson(path.join(appDir, 'package.json')) || {};
  const deps = Object.keys(pkg.dependencies || {}).sort()
    .map(n => `${n}@${(readJson(path.join(appDir, 'node_modules', n, 'package.json')) || {}).version || '?'}`);
  return crypto.createHash('sha256').update(`electron@${electronVer}\n${deps.join('\n')}`).digest('hex').slice(0, 16);
}

// 程序文件清单：除了 node_modules 和以点开头的文件，全部算（相对路径用 /）
function listFiles(appDir) {
  const out = [];
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith('.') || (!rel && e.name === 'node_modules')) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), r);
      else if (e.isFile()) out.push(r);
    }
  };
  walk(appDir, '');
  return out.sort();
}
// 第三方依赖的文件清单（自动更新用）：不要 .bin 里的快捷方式和 npm 自己的记录
function listDeps(appDir) {
  const out = [];
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === '.bin' || e.name === '.package-lock.json' || e.name === '.DS_Store') continue;
      if (e.isDirectory()) walk(path.join(d, e.name), `${rel}/${e.name}`);
      else if (e.isFile()) out.push(`${rel}/${e.name}`);
    }
  };
  walk(path.join(appDir, 'node_modules'), 'node_modules');
  return out.sort();
}
const sha256File = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

// 启动时选用哪一份程序：返回 { dir, version } 或 null（用安装版）
// 已下载好、还没换上的新版（ready）在启动时直接换上：反正正在启动，不会打断任何事
function pickRoot(bundledDir, electronVer) {
  let s = loadState();
  const bundledVer = verOf(bundledDir);
  const ok = v => v && fs.existsSync(path.join(dirOf(v), 'server.js')) && fs.existsSync(path.join(dirOf(v), '.manifest.json'))
    && verOf(dirOf(v)) === v && newer(v, bundledVer) && !(s.bad || []).includes(v)
    && (!s.compat || !s.compat[v] || s.compat[v] === compatKey(bundledDir, electronVer))
    && (!s.electron || !s.electron[v] || s.electron[v] === electronVer);   // 自带依赖的版本层不记 compat，只要求 Electron 一样
  if (s.ready && s.ready.v && !(s.hold && !newer(s.ready.v, s.hold)) && ok(s.ready.v)) {
    s.event = { type: 'updated', from: s.active || bundledVer, to: s.ready.v, at: Date.now(), modified: s.ready.modified || [] };
    s.prev = s.active || null; s.active = s.ready.v; s.ready = null; s.boot = null;
    saveState(s);
  }
  const v = s.active;
  if (!v) return null;
  if (!ok(v)) {   // 装了更新的完整安装包、文件不全、被标记为坏了……都退回安装版
    s.active = null; s.boot = null; saveState(s);
    return null;
  }
  const boot = s.boot && s.boot.v === v ? s.boot : { v, tries: 0 };
  if (boot.tries >= 2) {   // 连续两次没起来：标记为坏，退回上一个
    s.bad = [...new Set([...(s.bad || []), v])];
    const back = s.prev && s.prev !== v && ok(s.prev) ? s.prev : null;
    s.event = { type: 'fallback', from: v, to: back || bundledVer, at: Date.now() };
    s.active = back; s.boot = null; saveState(s);
    return back ? { dir: dirOf(back), version: back } : null;
  }
  s.boot = { v, tries: boot.tries + 1 };
  saveState(s);
  return { dir: dirOf(v), version: v };
}
// 服务起来了：这一份算能用
function markBooted(v) {
  if (!v) return;
  const s = loadState();
  if (s.boot && s.boot.v === v) { s.boot = { v, tries: 0, ok: Date.now() }; saveState(s); }
}

function markShell(v) { try { fs.mkdirSync(ROOT, { recursive: true }); fs.writeFileSync(BOOTED, JSON.stringify({ v, at: Date.now() })); } catch { /* 写不了就算了 */ } }

module.exports = { DATA, ROOT, STATE, BOOTED, listDeps, markShell, loadState, saveState, readJson, verOf, dirOf, newer, compatKey, listFiles, sha256File, pickRoot, markBooted };
