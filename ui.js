// 主界面的"可改层"：助手能自己改自己的界面，不用重启。
//
// <数据目录>/ui/ 下的文件就是主界面，第一次运行从程序自带的 public/ 拷一份过来：
//   home.html      主页面。一改，所有打开的页面自动刷新（正在打字的就显示刷新按钮）
//   apps.json      顶部菜单。一改先校验，通过了直接推给页面，不用刷新；没通过保持上一版
//   tiles/<名>.js  菜单里的自定义小格子（apps.json 里写 "tile": "名"），一改推新版本号，页面重新加载这个模块
//   memory.html    记忆页
// 菜单项写了 src 的，按 every 秒定时取数（http / ps / cmd），值变了推给页面。
// 每个文件被改之前的版本自动存到 <数据目录>/ui_history/（每个文件留最近 30 份），"退回上一版"就从这里拷回去。
// 改坏了打不开：访问 /?safe 用程序自带的原版页面。

import fs from 'node:fs';
import { rmx } from './fsx.js';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { tr } from './i18n.js';
import { merge3, insane } from './merge3.js';

const SEEDS = ['home.html', 'memory.html', 'apps.json', 'tiles/_example.js'];
const KEEP = 30;

export function createUi({ appDir, dataDir, push, log = console }) {
  const uiDir = path.join(dataDir, 'ui');
  const histDir = path.join(dataDir, 'ui_history');
  const tilesDir = path.join(uiDir, 'tiles');
  fs.mkdirSync(tilesDir, { recursive: true });
  fs.mkdirSync(histDir, { recursive: true });
  // 程序自带的版本更新了怎么办：.base/ 里记着可改层是从哪一版拷来的。
  //   可改层没被改过（= base）→ 跟着换成新版（旧的照样备份到 ui_history）
  //   改过了 → 三方合并：用户改的和新版改的不在同一处，两边都留下（旧的照样备份）；
  //            合不上就不动，记进 upgrades，主界面让用户选：让助手合并，还是换成新版
  const baseDir = path.join(uiDir, '.base');
  const upgrades = [], merged = [];
  const text = f => fs.readFileSync(f, 'utf8');
  const same = (a, b) => { try { return fs.readFileSync(a).equals(fs.readFileSync(b)); } catch { return false; } };
  const stampName = f => `${f.replace(/[\\/]/g, '__')}.${new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15)}`;
  for (const f of SEEDS) {
    const dst = path.join(uiDir, f), src = path.join(appDir, 'public', f), base = path.join(baseDir, f);
    if (!fs.existsSync(src)) continue;
    fs.mkdirSync(path.dirname(base), { recursive: true });
    if (!fs.existsSync(dst)) { fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(src, dst); fs.copyFileSync(src, base); continue; }
    if (same(dst, src)) { fs.copyFileSync(src, base); continue; }
    if (!fs.existsSync(base)) { upgrades.push(f); continue; } // 不知道是从哪版来的：当作改过，交给用户决定
    if (same(base, src)) continue; // 程序没更新，是用户改过的
    if (same(dst, base)) { // 没改过：直接跟着更新
      fs.copyFileSync(dst, path.join(histDir, stampName(f)));
      fs.copyFileSync(src, dst); fs.copyFileSync(src, base);
      log.log?.(`界面 ${f} 跟着程序更新了`);
    } else {
      let r = { ok: false };
      try { r = merge3(text(base), text(dst), text(src)); if (r.ok && insane(f, r.text)) r.ok = false; if (r.ok && f === 'apps.json') validate(JSON.parse(r.text)); } catch { r.ok = false; }
      if (!r.ok) { upgrades.push(f); continue; }
      fs.copyFileSync(dst, path.join(histDir, stampName(f)));
      fs.writeFileSync(dst, r.text); fs.copyFileSync(src, base); merged.push(f);
      log.log?.(`界面 ${f}：新版的改动已合进用户改过的这份`);
    }
  }
  // 助手手工合好后会把新版拷到 .base/，这时就不用再提示了
  const left = () => upgrades.filter(f => !same(path.join(baseDir, f), path.join(appDir, 'public', f)));
  // 用户点了「换成新版」：旧的备份，换成程序自带的
  function upgrade(f) {
    if (!upgrades.includes(f)) return false;
    const dst = path.join(uiDir, f), src = path.join(appDir, 'public', f);
    fs.copyFileSync(dst, path.join(histDir, stampName(f)));
    fs.copyFileSync(src, dst); fs.copyFileSync(src, path.join(baseDir, f));
    upgrades.splice(upgrades.indexOf(f), 1);
    return true;
  }

  let APPS = [], TILES = {}, VALS = {}, ERR = '';
  const keyOf = a => String(a.key || a.id || a.n);

  function validate(data) {
    if (!Array.isArray(data)) throw new Error(tr('最外层必须是 [ ] 数组', 'The top level must be a [ ] array'));
    const seen = new Set();
    data.forEach((a, i) => {
      if (!a || typeof a !== 'object' || typeof a.n !== 'string') throw new Error(tr(`第 ${i + 1} 项必须是对象，且包含 n（名称）`, `Item ${i + 1} must be an object with n (name)`));
      const k = keyOf(a);
      if (seen.has(k)) throw new Error(tr(`有两项的标识均为「${k}」，请为其中一项设置不同的 key`, `Two items share the id "${k}". Give one of them a different key.`));
      seen.add(k);
      if (a.src != null && !(typeof a.src === 'object' && ['http', 'ps', 'cmd'].some(x => x in a.src))) throw new Error(tr(`「${a.n}」的 src 必须包含 http、ps 或 cmd 之一`, `The src of "${a.n}" must include one of http, ps or cmd`));
      if (a.tile && !fs.existsSync(path.join(tilesDir, `${a.tile}.js`))) throw new Error(tr(`「${a.n}」引用的模块 tiles/${a.tile}.js 不存在`, `The module tiles/${a.tile}.js used by "${a.n}" doesn't exist`));
    });
    return data;
  }
  function readApps() {
    const f = path.join(uiDir, 'apps.json');
    if (!fs.existsSync(f)) return [];
    return validate(JSON.parse(fs.readFileSync(f, 'utf8')));
  }
  function tileVersions() {
    const out = {};
    try { for (const n of fs.readdirSync(tilesDir)) if (n.endsWith('.js')) out[n.slice(0, -3)] = Math.floor(fs.statSync(path.join(tilesDir, n)).mtimeMs / 1000); } catch { /* 没有 */ }
    return out;
  }
  try { APPS = readApps(); TILES = tileVersions(); } catch (e) { ERR = e.message; log.warn?.(`ui/apps.json 读不了：${e.message}`); }

  // ---------------------------------------------------------------- 改动前自动备份
  const cache = new Map(); // 相对路径 → { mtime, buf }
  function listFiles() {
    const out = [];
    const walk = (d, rel) => {
      let names = [];
      try { names = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of names) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.name.startsWith('.')) continue; // .base（记着从哪版拷来的）不算界面文件
        if (e.isDirectory()) { if (rel.split('/').length < 3) walk(path.join(d, e.name), r); }
        else out.push(r);
      }
    };
    walk(uiDir, '');
    return out;
  }
  function backup(rel, buf) {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);
    const base = rel.replace(/[\\/]/g, '__');
    fs.writeFileSync(path.join(histDir, `${base}.${stamp}`), buf);
    const old = fs.readdirSync(histDir).filter(n => n.startsWith(base + '.')).sort();
    for (const n of old.slice(0, Math.max(0, old.length - KEEP))) rmx(path.join(histDir, n));
  }
  for (const rel of listFiles()) {
    try { const f = path.join(uiDir, rel); cache.set(rel, { mtime: fs.statSync(f).mtimeMs, buf: fs.readFileSync(f) }); } catch { /* ignore */ }
  }

  // ---------------------------------------------------------------- 菜单格子定时取数
  const lastRun = new Map(), running = new Set();
  function runCmd(args, tmo) {
    return new Promise((resolve, reject) => {
      const p = spawn(args[0], args.slice(1), { windowsHide: true });
      let out = '', err = '';
      const timer = setTimeout(() => { p.kill(); reject(new Error(tr(`超过 ${tmo} 秒未返回结果`, `Timed out after ${tmo} s`))); }, tmo * 1000);
      p.stdout.on('data', d => out += d); p.stderr.on('data', d => err += d);
      p.on('error', e => { clearTimeout(timer); reject(e); });
      p.on('close', code => { clearTimeout(timer); code ? reject(new Error((err || out).trim().slice(-200) || tr(`退出码 ${code}`, `exit code ${code}`))) : resolve(out); });
    });
  }
  const parse = t => { t = String(t).trim(); try { return JSON.parse(t); } catch { return t; } };
  async function fetchSrc(src) {
    const tmo = Number(src.timeout) || 10;
    let v;
    if (src.http) {
      const r = await fetch(src.http, { signal: AbortSignal.timeout(tmo * 1000) });
      v = parse(await r.text());
    } else if (src.ps) {
      v = parse(await runCmd(['powershell', '-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8;' + src.ps], tmo));
    } else {
      v = parse(await runCmd(process.platform === 'win32' ? ['cmd.exe', '/c', src.cmd] : ['sh', '-c', src.cmd], tmo));
    }
    if (src.pick) for (const part of String(src.pick).split('.').filter(Boolean)) v = Array.isArray(v) ? v[Number(part)] : v?.[part];
    if (src.fmt) v = String(src.fmt).replace('{v}', String(v));
    return v;
  }
  async function pollOne(a) {
    const k = keyOf(a);
    let v;
    try { v = await fetchSrc(a.src); } catch (e) { v = { err: String(e.message || e).slice(0, 200) }; }
    running.delete(k);
    if (JSON.stringify(VALS[k]) !== JSON.stringify(v)) { VALS[k] = v; push({ kind: 'ui', op: 'vals', vals: { [k]: v } }); }
  }

  // ---------------------------------------------------------------- 每秒看一眼
  let pageChanged = false;
  setInterval(() => {
    try {
      let appsDirty = false;
      for (const rel of listFiles()) {
        const f = path.join(uiDir, rel);
        let st;
        try { st = fs.statSync(f); } catch { continue; }
        const c = cache.get(rel);
        if (c && c.mtime === st.mtimeMs) continue;
        const buf = fs.readFileSync(f);
        if (c && !c.buf.equals(buf)) {
          backup(rel, c.buf);
          log.log?.(`界面文件改了：${rel}（旧版已备份）`);
          if (rel === 'home.html') pageChanged = true;
          if (rel === 'apps.json' || rel.startsWith('tiles/')) appsDirty = true;
        } else if (!c && (rel === 'apps.json' || rel.startsWith('tiles/'))) appsDirty = true;
        cache.set(rel, { mtime: st.mtimeMs, buf });
      }
      if (appsDirty) {
        try {
          const apps = readApps(), tv = tileVersions();
          ERR = '';
          APPS = apps; TILES = tv;
          const keys = new Set(apps.map(keyOf));
          for (const k of Object.keys(VALS)) if (!keys.has(k)) delete VALS[k];
          push({ kind: 'ui', op: 'apps', apps: APPS, tiles: TILES });
        } catch (e) {
          if (e.message !== ERR) { ERR = e.message; log.warn?.(`ui/apps.json 没通过检查，菜单保持上一版：${e.message}`); push({ kind: 'ui', op: 'err', err: ERR }); }
        }
      }
      if (pageChanged) { pageChanged = false; push({ kind: 'ui', op: 'page' }); }
      const now = Date.now();
      for (const a of APPS) {
        if (!a.src) continue;
        const k = keyOf(a), sig = k + JSON.stringify(a.src);
        const every = Math.max(5, Number(a.every) || 60) * 1000;
        if (running.has(k) || now - (lastRun.get(sig) || 0) < every) continue;
        lastRun.set(sig, now); running.add(k);
        pollOne(a);
      }
    } catch (e) { log.error?.('界面监视出错', e); }
  }, 1000).unref();

  return {
    upgrades: left, upgrade, uiDir, histDir, baseDir, merged: () => merged.splice(0),
    // 主界面文件：可改层里有就用它，?safe 或改坏删掉了就用程序自带的
    file(name, safe = false) {
      const mine = path.join(uiDir, name);
      return !safe && fs.existsSync(mine) ? mine : path.join(appDir, 'public', name);
    },
    tile(name) {
      if (!/^[\w\-一-鿿]{1,60}$/.test(name)) return null;
      const f = path.join(tilesDir, `${name}.js`);
      return fs.existsSync(f) ? f : null;
    },
    snapshot: () => ({ apps: APPS, tiles: TILES, vals: VALS, err: ERR }),
  };
}
