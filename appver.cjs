// 程序代码的「版本层」：自动更新下载的新版程序文件放在 <数据目录>/app/v<版本>/，启动时优先用它；
// 安装包装进去的那一份（下面叫「安装版」）从来不改，坏了随时能退回。
//
// 为什么这样做：
//   - 只下载有变化的文件（按内容的 sha256 比对），一次更新通常只有几 MB；
//   - 不改安装目录：Mac 上改了 .app 里的文件签名就失效了，放数据目录两边都没问题；
//   - 旧版本整份留着，可以随时回滚；新版本连续两次没能启动，自动退回上一个能用的版本。
// Electron 版本和第三方依赖（node_modules）变了的更新做不了，只能下载完整安装包（compatKey 不一致）。
//
// 这个文件 main.cjs（启动时选版本）和 update.js（下载、切换、回滚）都用：只用 Node 自带模块。
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const DATA = process.env.AGENT_DESK_DATA_DIR || path.join(os.homedir(), '.agent-desk');
const ROOT = path.join(DATA, 'app');
const STATE = path.join(ROOT, 'state.json');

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
const sha256File = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

// 启动时选用哪一份程序：返回 { dir, version } 或 null（用安装版）
// 已下载好、还没换上的新版（ready）在启动时直接换上：反正正在启动，不会打断任何事
function pickRoot(bundledDir, electronVer) {
  let s = loadState();
  const bundledVer = verOf(bundledDir);
  const ok = v => v && fs.existsSync(path.join(dirOf(v), 'server.js')) && fs.existsSync(path.join(dirOf(v), '.manifest.json'))
    && verOf(dirOf(v)) === v && newer(v, bundledVer) && !(s.bad || []).includes(v)
    && (!s.compat || !s.compat[v] || s.compat[v] === compatKey(bundledDir, electronVer));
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

module.exports = { DATA, ROOT, STATE, loadState, saveState, readJson, verOf, dirOf, newer, compatKey, listFiles, sha256File, pickRoot, markBooted };
