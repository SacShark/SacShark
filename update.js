// 新版本：启动 1 分钟后、之后每 12 小时，看一眼最新发布的版本号。
// 先看官网上的版本信息文件（package.json 的 updateFeed，国内也能访问，下载地址在 dl.sacshark.com），
// 看不到再去 GitHub（package.json 的 updateRepo）。只发不带任何个人信息的请求（User-Agent 只写产品名）。
//
// 自动更新（只在桌面版里，appver.cjs 有原理说明）：
//   1. 版本信息里带了程序文件清单、且 Electron 和依赖没变 → 在后台只下载有变化的文件，逐个核对 sha256，放到数据目录 app/v<版本>/；
//   2. 下好以后：没有任务在跑、人离开电脑 5 分钟以上 → 自动重启换上；否则等下次打开程序时换上，或用户在提示里点「立即更新」；
//      有任务在跑时点「立即更新」，界面会先提醒会中断任务，确认后才换；
//   3. 换上后在主界面说一声，旧版本整份保留，设置里可以回滚；回滚后不再自动换上同一个版本。
// Electron 或依赖变了的版本、浏览器版（不是桌面版）：和以前一样，提示去下载完整安装包。
// config.updateCheck === false 时不检查。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { APP_NAME, APP_VERSION, UPDATE_REPO, UPDATE_FEED } from './brand.js';
import { rmx } from './fsx.js';

const require = createRequire(import.meta.url);
const av = require('./appver.cjs');
export const newer = av.newer;

// 测试用：允许本机地址当更新来源（AGENT_DESK_UPDATE_TEST=1）
const TEST = process.env.AGENT_DESK_UPDATE_TEST === '1';
const okUrl = u => typeof u === 'string' && (/^https:\/\/((dl\.)?sacshark\.com|github\.com)\/[^\s"'<>]*$/.test(u) || (TEST && /^http:\/\/127\.0\.0\.1:\d+\/[^\s"'<>]*$/.test(u)));
const okFeed = u => /^https:\/\/[^\s"'<>]+$/.test(u) || (TEST && /^http:\/\/127\.0\.0\.1:\d+\//.test(u));
const KEEP = 3;   // 数据目录里最多留几份自动更新下的版本（不算安装版）

export function createUpdater({ loadConfig, log = () => {}, busy = () => false, idleSeconds = async () => null, notify = () => {} }) {
  let st = { current: APP_VERSION, latest: '', url: '', notes: '', newer: false, checkedAt: 0, error: '' };
  let busyCheck = null, staging = null, stageErr = '';
  const enabled = () => !!(UPDATE_REPO || UPDATE_FEED) && loadConfig().updateCheck !== false;
  const shell = () => globalThis.__sacApp || null;   // 桌面版才有；浏览器版（node core.js）没有
  const platKey = process.platform === 'win32' ? `win-${process.arch}` : process.platform === 'darwin' ? `mac-${process.arch}` : `${process.platform}-${process.arch}`;
  const localCompat = () => { const s = shell(); return s ? av.compatKey(s.bundled, s.electron) : ''; };

  async function getJson(url) {
    const r = await fetch(url, { headers: { 'User-Agent': APP_NAME, Accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }
  async function fromFeed() {
    const j = await getJson(UPDATE_FEED + (UPDATE_FEED.includes('?') ? '&' : '?') + 't=' + Date.now());
    const latest = String(j.version || '').replace(/^v/i, '');
    if (!/^\d+\.\d+/.test(latest)) throw new Error('版本信息文件格式不对');
    const dl = (j.downloads || {})[platKey];
    const url = okUrl(dl) ? dl : okUrl(j.page) ? j.page : 'https://sacshark.com/';
    const notes = typeof j.notes === 'object' && j.notes ? String(j.notes.zh || j.notes.en || '') : String(j.notes || '');
    const patch = cleanPatch(j.patch);   // 结构化的更新说明：{ zh: { summary, groups: [{ v, items }] }, en: {...} }
    // 自动更新的文件清单按系统分开：app: { "win-x64": {manifest, compat}, "mac-arm64": {...} }（也兼容只写一份）
    const plat = `${process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : process.platform}-${process.arch}`;
    const a = j.app && (j.app[plat] || (j.app.manifest ? j.app : null));
    const appInfo = a && okUrl(a.manifest) ? { manifest: a.manifest, compat: String(a.compat || '') } : null;
    return { latest, url, notes: notes.slice(0, 1500), patch, appInfo };
  }
  // 只留下需要的字段，并限制长度（说明来自网上，按纯文本显示）
  function cleanPatch(p) {
    if (!p || typeof p !== 'object') return null;
    const one = x => x && typeof x === 'object' ? { summary: String(x.summary || '').slice(0, 300),
      groups: (Array.isArray(x.groups) ? x.groups : []).slice(0, 20).map(g => ({ v: String(g && g.v || '').slice(0, 20), items: (Array.isArray(g && g.items) ? g.items : []).slice(0, 30).map(i => String(i).slice(0, 400)) })) } : null;
    const out = { zh: one(p.zh), en: one(p.en) };
    return out.zh || out.en ? out : null;
  }
  async function fromGitHub() {
    const r = await fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, {
      headers: { 'User-Agent': APP_NAME, Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15000) });
    if (r.status === 404) return { latest: '', url: '', notes: '', appInfo: null };   // 还没发布过
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    return { latest: String(j.tag_name || '').replace(/^v/i, ''), url: okUrl(j.html_url) ? j.html_url : `https://github.com/${UPDATE_REPO}/releases`, notes: String(j.body || '').slice(0, 1500), patch: null, appInfo: null };
  }

  // ── 下载新版程序文件（只下有变化的）──
  async function stage(v, appInfo) {
    const s0 = shell();
    const manifest = await getJson(appInfo.manifest);
    if (String(manifest.version) !== v) throw new Error('文件清单的版本号不对');
    if (manifest.compat !== localCompat()) throw new Error('需要完整安装包');
    if (!okUrl(manifest.blobs)) throw new Error('文件清单里的下载地址不对');
    const files = manifest.files || {};
    const names = Object.keys(files);
    if (!names.length || !files['server.js'] || !files['package.json']) throw new Error('文件清单不完整');
    for (const n of names) {
      if (!/^[\w@.\-+ ]+(\/[\w@.\-+ ]+)*$/.test(n) || n.split('/').includes('..') || n.startsWith('node_modules/')) throw new Error('文件清单里有不允许的路径：' + n);
      if (!/^[0-9a-f]{64}$/.test(files[n].sha256 || '')) throw new Error('文件清单里的校验值不对：' + n);
    }
    const dir = av.dirOf(v), tmp = dir + '.part';
    rmx(tmp, { recursive: true });
    fs.mkdirSync(tmp, { recursive: true });
    // 本机已有的同内容文件直接复制：先看正在用的这份，再看安装版
    const sources = [s0.root, s0.bundled].filter((x, i, a) => x && a.indexOf(x) === i);
    let got = 0, copied = 0;
    for (const n of names) {
      const want = files[n].sha256, dst = path.join(tmp, ...n.split('/'));
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      let done = false;
      for (const src of sources) {
        const f = path.join(src, ...n.split('/'));
        try { if (fs.statSync(f).size === files[n].size && av.sha256File(f) === want) { fs.copyFileSync(f, dst); copied++; done = true; break; } } catch { /* 没有这个文件 */ }
      }
      if (done) continue;
      const r = await fetch(manifest.blobs.replace(/\/?$/, '/') + want, { headers: { 'User-Agent': APP_NAME }, signal: AbortSignal.timeout(120000) });
      if (!r.ok) throw new Error(`下载 ${n} 失败：HTTP ${r.status}`);
      const buf = Buffer.from(await r.arrayBuffer());
      if (crypto.createHash('sha256').update(buf).digest('hex') !== want) throw new Error(`${n} 校验不通过`);
      fs.writeFileSync(dst, buf); got += buf.length;
    }
    // 依赖不变（compat 一样），直接指向安装版的 node_modules
    fs.symlinkSync(path.join(s0.bundled, 'node_modules'), path.join(tmp, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    fs.writeFileSync(path.join(tmp, '.manifest.json'), JSON.stringify({ version: v, compat: manifest.compat, files }, null, 1));
    rmx(dir, { recursive: true });
    fs.renameSync(tmp, dir);
    const s = av.loadState();
    s.compat = { ...(s.compat || {}), [v]: manifest.compat };
    s.ready = { v, at: Date.now(), modified: modifiedFiles() };
    s.bad = (s.bad || []).filter(x => x !== v);
    av.saveState(s);
    log(`新版本 ${v} 已下载好：下载 ${(got / 1048576).toFixed(1)} MB，其余 ${copied} 个文件本机已有`);
    prune();
  }
  // 正在用的这份里，有没有被改过的文件（助手或用户改过程序）：换版本时告诉用户旧版本里的改动都还在
  function modifiedFiles() {
    const s0 = shell(); if (!s0 || s0.root === s0.bundled) return [];
    const m = av.readJson(path.join(s0.root, '.manifest.json')); if (!m) return [];
    const out = [];
    for (const [n, f] of Object.entries(m.files || {})) { try { if (av.sha256File(path.join(s0.root, ...n.split('/'))) !== f.sha256) out.push(n); } catch { out.push(n); } }
    return out.slice(0, 50);
  }
  // 只留最近几份：正在用的、上一个、准备换上的不删
  function prune() {
    const s = av.loadState(), cur = shell()?.version;
    const keep = new Set([s.active, s.prev, s.ready && s.ready.v, cur].filter(Boolean));
    let vers = [];
    try { vers = fs.readdirSync(av.ROOT).filter(d => /^v\d/.test(d) && !d.endsWith('.part')).map(d => d.slice(1)); } catch { return; }
    vers.sort((a, b) => (av.newer(a, b) ? -1 : av.newer(b, a) ? 1 : 0));
    for (const v of vers.slice(KEEP)) if (!keep.has(v)) { rmx(av.dirOf(v), { recursive: true }); log(`清理了旧版本 ${v}`); }
  }

  async function check() {
    if (!enabled()) return state();
    if (busyCheck) return busyCheck;
    busyCheck = (async () => {
      try {
        let got = null, err1 = '';
        if (UPDATE_FEED && okFeed(UPDATE_FEED)) { try { got = { ...(await fromFeed()), source: 'site' }; } catch (e) { err1 = String(e.message || e); } }
        if (!got && UPDATE_REPO) got = { ...(await fromGitHub()), source: 'github' };
        if (!got) throw new Error(err1 || '没有可用的更新来源');
        st = { ...st, ...got, newer: !!got.latest && newer(got.latest, APP_VERSION), checkedAt: Date.now(), error: '' };
        if (st.newer) log(`有新版本 ${got.latest}（当前 ${APP_VERSION}，来源 ${got.source}）`);
      } catch (e) { st = { ...st, checkedAt: Date.now(), error: String(e.message || e).slice(0, 120) }; }
      // 能自动更新就在后台下载
      const s = av.loadState();
      // 回滚过的版本、启动失败过的版本：不再自动下载、换上（有更新的版本照常）
      const held = (s.hold && !newer(st.latest, s.hold)) || (s.bad || []).includes(st.latest);
      if (st.newer && !held && shell() && st.appInfo && st.appInfo.compat === localCompat() && !(s.ready && s.ready.v === st.latest) && !staging) {
        staging = stage(st.latest, st.appInfo).then(() => { stageErr = ''; }, e => { stageErr = String(e.message || e).slice(0, 160); log(`自动更新下载失败：${stageErr}`); }).finally(() => { staging = null; maybeApply(); });
      }
      return state();
    })().finally(() => { busyCheck = null; });
    return busyCheck;
  }

  // 换上已下载好的新版：重启整个程序
  function apply() {
    const s = av.loadState();
    if (!s.ready || !shell()) return { ok: false, error: '没有已下载好的新版本' };
    s.hold = null; av.saveState(s);
    notify('relaunch');
    setTimeout(() => globalThis.__sacRelaunch?.(), 800);   // 先把回复发出去
    return { ok: true };
  }
  // 没人用、没任务在跑时自动换上
  async function maybeApply() {
    const s = av.loadState();
    if (!s.ready || (s.hold && !newer(s.ready.v, s.hold)) || !shell() || busy()) return;
    const idle = await idleSeconds().catch(() => null);
    if (idle != null && idle >= 300) { log(`电脑空闲 ${Math.round(idle / 60)} 分钟，自动换上新版本 ${s.ready.v}`); apply(); }
  }

  // 回滚：to = 版本号，或 'bundled'（安装版）
  function rollback(to) {
    const s0 = shell(); if (!s0) return { ok: false, error: '浏览器版不支持' };
    const s = av.loadState();
    const cur = s0.version || av.verOf(s0.bundled);
    if (to !== 'bundled') {
      const d = av.dirOf(to);
      if (!fs.existsSync(path.join(d, '.manifest.json')) || (s.bad || []).includes(to)) return { ok: false, error: '没有这个版本' };
    }
    s.prev = s.active || null;
    s.active = to === 'bundled' ? null : to;
    s.hold = cur;   // 回滚后不再自动换上 cur 及更早的版本
    if (s.ready && !newer(s.ready.v, cur)) s.ready = null;
    s.boot = null;
    s.event = { type: 'rollback', from: cur, to: to === 'bundled' ? av.verOf(s0.bundled) : to, at: Date.now() };
    av.saveState(s);
    setTimeout(() => globalThis.__sacRelaunch?.(), 800);
    return { ok: true };
  }

  // 回滚过又想更新：取消「不再自动换上」，重新下载
  function unhold() { const s = av.loadState(); s.hold = null; av.saveState(s); check(); return { ok: true }; }

  function versions() {
    const s0 = shell(); if (!s0) return [];
    const s = av.loadState(), out = [{ id: 'bundled', version: av.verOf(s0.bundled), label: 'installed', active: s0.root === s0.bundled }];
    let dirs = []; try { dirs = fs.readdirSync(av.ROOT).filter(d => /^v\d/.test(d) && !d.endsWith('.part')); } catch { /* 还没有 */ }
    for (const d of dirs) {
      const v = d.slice(1);
      if (!fs.existsSync(path.join(av.ROOT, d, '.manifest.json')) || (s.bad || []).includes(v)) continue;
      out.push({ id: v, version: v, active: s0.version === v, ready: !!(s.ready && s.ready.v === v) });
    }
    return out.sort((a, b) => (newer(a.version, b.version) ? -1 : newer(b.version, a.version) ? 1 : 0));
  }

  // 启动后要告诉用户的事（换上了新版 / 新版起不来退回了 / 回滚了），只说一次
  function takeEvent() {
    const s = av.loadState(); const e = s.event;
    if (!e || e.told) return null;
    s.event = { ...e, told: true }; av.saveState(s);
    return e;
  }

  const state = () => {
    const s = av.loadState(), sh = shell();
    const auto = !!(sh && st.appInfo && st.appInfo.compat === localCompat()) && !(s.bad || []).includes(st.latest);
    return { ...st, appInfo: undefined, enabled: enabled(), repo: UPDATE_REPO,
      desktop: !!sh, auto, staging: !!staging, stageError: stageErr,
      ready: s.ready && newer(s.ready.v, APP_VERSION) ? s.ready.v : '', held: !!(s.hold && st.latest && !newer(st.latest, s.hold)), busy: busy(),
      needInstaller: st.newer && !auto, versions: versions() };
  };
  setTimeout(() => { check(); setInterval(check, 12 * 3600e3).unref?.(); }, 60e3).unref?.();
  setInterval(() => { maybeApply(); }, 60e3).unref?.();
  return { check, state, apply, rollback, unhold, takeEvent };
}
