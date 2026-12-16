// 新版本：启动 1 分钟后、之后每 12 小时，看一眼最新发布的版本号。
// 先看官网上的版本信息文件（package.json 的 updateFeed，国内也能访问，下载地址在 dl.sacshark.com），
// 看不到再去 GitHub（package.json 的 updateRepo）。只发不带任何个人信息的请求（User-Agent 只写产品名）。
//
// 自动更新（只在桌面版里，appver.cjs 有原理说明）：
//   0. 版本信息要有作者的数字签名（updatesig.js），签名不对就当没看到，什么都不更新；清单和安装包的校验值都在签名范围里；
//   1. 版本信息里带了程序文件清单、且 Electron 和依赖没变 → 在后台只下载有变化的文件，逐个核对 sha256，放到数据目录 app/v<版本>/；
//   2. 下好以后：没有任务在跑、人离开电脑 5 分钟以上 → 自动重启换上；否则等下次打开程序时换上，或用户在提示里点「立即更新」；
//      有任务在跑时点「立即更新」，界面会先提醒会中断任务，确认后才换；
//   3. 换上后在主界面说一声，旧版本整份保留，设置里可以回滚；回滚后不再自动换上同一个版本。
// 第三方依赖变了、Electron 没变（deps）：同样在后台下载，多下有变化的依赖文件（压缩过的，.br）。
// Electron 变了（big）：先问用户，再自动下载完整安装包、静默安装、重启（big.js）。
// 浏览器版（不是桌面版）、装不了的情况：提示去下载完整安装包。
// config.updateCheck === false 时不检查。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createRequire } from 'node:module';
import { APP_NAME, APP_VERSION, UPDATE_REPO, UPDATE_FEED, UPDATE_KEY } from './brand.js';
import { verifyFeed } from './updatesig.js';
import { rmx } from './fsx.js';
import { createBig, shaOf, chunks } from './big.js';

const require = createRequire(import.meta.url);
const av = require('./appver.cjs');
export const newer = av.newer;

// 测试用：允许本机地址当更新来源（AGENT_DESK_UPDATE_TEST=1）
const TEST = process.env.AGENT_DESK_UPDATE_TEST === '1';
const okUrl = u => typeof u === 'string' && (/^https:\/\/((dl\.)?sacshark\.com|github\.com)\/[^\s"'<>]*$/.test(u) || (TEST && /^http:\/\/127\.0\.0\.1:\d+\/[^\s"'<>]*$/.test(u)));
const okFeed = u => /^https:\/\/[^\s"'<>]+$/.test(u) || (TEST && /^http:\/\/127\.0\.0\.1:\d+\//.test(u));
const KEEP = 3;   // 数据目录里最多留几份自动更新下的版本（不算安装版）

export function createUpdater({ loadConfig, log = () => {}, busy = () => false, idleSeconds = async () => null, notify = () => {}, beforeRollback = () => {}, tr = zh => zh }) {
  let st = { current: APP_VERSION, latest: '', url: '', notes: '', newer: false, checkedAt: 0, error: '' };
  let busyCheck = null, staging = null, stageErr = '', prog = null;
  const enabled = () => !!(UPDATE_REPO || UPDATE_FEED) && loadConfig().updateCheck !== false;
  const shell = () => globalThis.__sacApp || null;   // 桌面版才有；浏览器版（node core.js）没有
  const platKey = process.platform === 'win32' ? `win-${process.arch}` : process.platform === 'darwin' ? `mac-${process.arch}` : `${process.platform}-${process.arch}`;
  const big = createBig({ shell: () => globalThis.__sacApp || null, log, tr });
  // 上次的大版本更新没装成：记下来，启动后告诉用户
  { const r = shell() && big.takeResult(); if (r) { const s = av.loadState(); s.event = r; av.saveState(s); } }
  const localCompat = () => { const s = shell(); return s ? av.compatKey(s.bundled, s.electron) : ''; };

  async function getJson(url) {
    const r = await fetch(url, { headers: { 'User-Agent': APP_NAME, Accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }
  async function fromFeed() {
    let j = await getJson(UPDATE_FEED + (UPDATE_FEED.includes('?') ? '&' : '?') + 't=' + Date.now());
    if (UPDATE_KEY && !verifyFeed(j, UPDATE_KEY)) throw Object.assign(new Error(tr('更新信息的数字签名不对，已停止更新，正在用的版本不受影响', 'The update\'s digital signature is invalid, so updating was stopped. Your current version is not affected')), { badSig: true });
    if (j.next && typeof j.next === 'object') j = j.next;   // 外层是给旧版过渡用的版本，next 才是最新版（scripts/site-feed.mjs 有说明）。签名管着整个文件
    const latest = String(j.version || '').replace(/^v/i, '');
    if (!/^\d+\.\d+/.test(latest)) throw new Error('版本信息文件格式不对');
    const dl = (j.downloads || {})[platKey];
    const url = okUrl(dl) ? dl : okUrl(j.page) ? j.page : 'https://sacshark.com/';
    const notes = typeof j.notes === 'object' && j.notes ? String(j.notes.zh || j.notes.en || '') : String(j.notes || '');
    const patch = cleanPatch(j.patch);   // 结构化的更新说明：{ zh: { summary, groups: [{ v, items }] }, en: {...} }
    // 自动更新的文件清单按系统分开：app: { "win-x64": {manifest, compat}, "mac-arm64": {...} }（也兼容只写一份）
    const plat = `${process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : process.platform}-${process.arch}`;
    const a = j.app && (j.app[plat] || (j.app.manifest ? j.app : null));
    const ins = a && a.installer && okUrl(a.installer.url) && /^[0-9a-f]{64}$/.test(a.installer.sha256 || '') && a.installer.size > 1e6
      ? { url: a.installer.url, sha256: a.installer.sha256, size: Number(a.installer.size) } : null;
    // 没有公钥（别人改出来的版本没填自己的）：核对不了，只提示、不自动更新
    const appInfo = UPDATE_KEY && a && okUrl(a.manifest) && /^[0-9a-f]{64}$/.test(a.manifestSha || '') ? { manifest: a.manifest, manifestSha: a.manifestSha, compat: String(a.compat || ''), electron: String(a.electron || ''), installer: ins } : null;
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

  // 这个版本怎么更新：files / deps / big / manual（说明见文件开头和 appver.cjs）
  function modeOf(a) {
    const s0 = shell(); if (!a || !s0) return 'manual';
    if (a.compat === localCompat()) return 'files';
    if (a.electron && a.electron === s0.electron) return 'deps';
    return a.installer && big.target() ? 'big' : 'manual';
  }

  // 下载一个文件到 dst，边下边解压、边算校验值；br = 服务器上存的是 brotli 压缩的
  async function fetchTo(url, dst, want, br) {
    for (let i = 1; ; i++) {
      const h = crypto.createHash('sha256');
      const count = new Transform({ transform(b, _e, cb) { if (prog) prog.done += b.length; cb(null, b); } });
      const hash = new Transform({ transform(b, _e, cb) { h.update(b); cb(null, b); } });
      const before = prog ? prog.done : 0;
      try {
        await pipeline([Readable.from(chunks(url, {})), count, ...(br ? [zlib.createBrotliDecompress()] : []), hash, fs.createWriteStream(dst)]);
        if (h.digest('hex') !== want) throw new Error('校验不通过');
        return;
      } catch (e) { rmx(dst); if (prog) prog.done = before; if (i >= 3 || (e.status >= 400 && e.status < 500)) throw e; await new Promise(r => setTimeout(r, 2000 * i)); }
    }
  }

  // ── 下载新版程序文件（只下有变化的）──
  async function stage(v, appInfo, mode) {
    const s0 = shell(), own = mode === 'deps';   // own：这一层自带 node_modules
    const mr = await fetch(appInfo.manifest, { headers: { 'User-Agent': APP_NAME }, signal: AbortSignal.timeout(60000) });
    if (!mr.ok) throw new Error(`HTTP ${mr.status}`);
    const mbuf = Buffer.from(await mr.arrayBuffer());
    if (crypto.createHash('sha256').update(mbuf).digest('hex') !== appInfo.manifestSha) throw new Error('文件清单校验不通过');
    const manifest = JSON.parse(mbuf.toString('utf8'));
    if (String(manifest.version) !== v) throw new Error('文件清单的版本号不对');
    if (manifest.compat !== appInfo.compat) throw new Error('文件清单和版本信息对不上');
    if (own ? manifest.electron !== s0.electron || !manifest.deps : manifest.compat !== localCompat()) throw new Error('需要完整安装包');
    if (!okUrl(manifest.blobs)) throw new Error('文件清单里的下载地址不对');
    const files = manifest.files || {};
    const names = Object.keys(files);
    if (!names.length || !files['server.js'] || !files['package.json']) throw new Error('文件清单不完整');
    for (const n of names) {
      if (!/^[\w@.\-+ ]+(\/[\w@.\-+ ]+)*$/.test(n) || n.split('/').includes('..') || n.startsWith('node_modules/')) throw new Error('文件清单里有不允许的路径：' + n);
      if (!/^[0-9a-f]{64}$/.test(files[n].sha256 || '')) throw new Error('文件清单里的校验值不对：' + n);
    }
    const deps = own ? manifest.deps : {}, depNames = Object.keys(deps);
    if (own && !depNames.length) throw new Error('文件清单不完整');
    for (const n of depNames) {
      const seg = n.split('/');
      if (seg[0] !== 'node_modules' || seg.length < 3 || seg.some(x => !x || x === '.' || x === '..' || /[\\:*?"<>|\x00-\x1f]/.test(x))) throw new Error('文件清单里有不允许的路径：' + n);
      if (!/^[0-9a-f]{64}$/.test(deps[n].sha256 || '')) throw new Error('文件清单里的校验值不对：' + n);
    }
    const dir = av.dirOf(v), tmp = dir + '.part';
    if (!own) rmx(tmp, { recursive: true });   // 带依赖的可能很大：上次下到一半的留着，下面逐个核对后接着用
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
    if (own) {   // 依赖：先找本机已有的同内容文件（没变的用硬链接，Mac 上用克隆，都不多占空间），剩下的再下载
      const todo = [];
      for (const n of depNames) {
        const d = deps[n], dst = path.join(tmp, ...n.split('/'));
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        const same = async f => { try { return (await fs.promises.stat(f)).size === d.size && await shaOf(f) === d.sha256; } catch { return false; } };
        if (await same(dst)) continue;
        rmx(dst);
        let done = false;
        for (const src of sources) {
          const f = path.join(src, ...n.split('/'));
          if (!(await same(f))) continue;
          try { if (process.platform !== 'win32') throw 0; fs.linkSync(f, dst); } catch { await fs.promises.copyFile(f, dst, fs.constants.COPYFILE_FICLONE); }
          copied++; done = true; break;
        }
        if (!done) todo.push(n);
      }
      prog = { done: 0, total: todo.reduce((a, n) => a + (deps[n].br || deps[n].size), 0) };
      const queue = [...todo];
      await Promise.all([1, 2, 3, 4].map(async () => {
        for (let n; (n = queue.shift());) {
          const d = deps[n], dst = path.join(tmp, ...n.split('/'));
          try { await fetchTo(manifest.blobs.replace(/\/?$/, '/') + d.sha256 + (d.br ? '.br' : ''), dst, d.sha256, !!d.br); }
          catch (e) { queue.length = 0; throw new Error(`下载 ${n} 失败：${e.message}`); }
          if (d.x && process.platform !== 'win32') fs.chmodSync(dst, 0o755);
        }
      }));
      got += prog.done;
    } else   // 依赖不变（compat 一样），直接指向安装版的 node_modules
    fs.symlinkSync(path.join(s0.bundled, 'node_modules'), path.join(tmp, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    fs.writeFileSync(path.join(tmp, '.manifest.json'), JSON.stringify({ version: v, compat: manifest.compat, electron: manifest.electron, ownDeps: own || undefined, files }, null, 1));
    rmx(dir, { recursive: true });
    fs.renameSync(tmp, dir);
    const s = av.loadState();
    // 自带依赖的不记 compat：旧的安装版启动时拿它和自己的依赖比，不一样就不用这一层
    s.compat = { ...(s.compat || {}) }; s.electron = { ...(s.electron || {}) };
    if (own) { delete s.compat[v]; s.electron[v] = s0.electron; } else { s.compat[v] = manifest.compat; delete s.electron[v]; }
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
    for (const v of vers.slice(KEEP)) if (!keep.has(v)) { try { rmx(av.dirOf(v), { recursive: true }); log(`清理了旧版本 ${v}`); } catch (e) { log(`旧版本 ${v} 还有文件在用，下次再清理（${e.code || e.message}）`); } }
  }

  async function check() {
    if (!enabled()) return state();
    if (busyCheck) return busyCheck;
    busyCheck = (async () => {
      try {
        let got = null, err1 = '';
        if (UPDATE_FEED && okFeed(UPDATE_FEED)) { try { got = { ...(await fromFeed()), source: 'site' }; } catch (e) { if (e.badSig) throw e; err1 = String(e.message || e); } }   // 签名不对不能再去别处找：可能正有人动手脚
        if (!got && UPDATE_REPO) got = { ...(await fromGitHub()), source: 'github' };
        if (!got) throw new Error(err1 || '没有可用的更新来源');
        st = { ...st, ...got, newer: !!got.latest && newer(got.latest, APP_VERSION), checkedAt: Date.now(), error: '', badSig: false };
        if (st.newer) log(`有新版本 ${got.latest}（当前 ${APP_VERSION}，来源 ${got.source}）`);
      } catch (e) {
        st = { ...st, checkedAt: Date.now(), error: String(e.message || e).slice(0, 160) };
        if (e.badSig) { st = { ...st, latest: '', url: '', notes: '', patch: null, appInfo: null, newer: false, badSig: true }; log(st.error); }
      }
      // 能自动更新就在后台下载
      const s = av.loadState();
      // 回滚过的版本、启动失败过的版本：不再自动下载、换上（有更新的版本照常）
      const held = (s.hold && !newer(st.latest, s.hold)) || (s.bad || []).includes(st.latest);
      const mode = modeOf(st.appInfo);
      if (st.newer && !held && (mode === 'files' || mode === 'deps') && !(s.ready && s.ready.v === st.latest) && !staging) {
        staging = stage(st.latest, st.appInfo, mode).then(() => { stageErr = ''; }, e => { stageErr = String(e.message || e).slice(0, 160); log(`自动更新下载失败：${stageErr}`); }).finally(() => { staging = null; prog = null; maybeApply(); });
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
  // 要不要走完整安装包：Electron 变了，或者增量下载失败了
  const bigMode = () => st.newer && !!st.appInfo?.installer && !!big.target() && (modeOf(st.appInfo) === 'big' || !!stageErr);
  async function bigAct(action) {
    if (!bigMode()) return { ok: false, error: tr('没有需要安装的大版本', 'There is no full update to install') };
    return action === 'install' ? big.install(st.latest, APP_VERSION) : big.download(st.latest, st.appInfo.installer);
  }
  // 没人用、没任务在跑时自动换上
  async function maybeApply() {
    const s = av.loadState();
    if (!shell() || busy()) return;
    const canBig = !s.ready && bigMode() && big.idleOk(st.latest);
    if (!canBig && (!s.ready || (s.hold && !newer(s.ready.v, s.hold)))) return;
    const idle = await idleSeconds().catch(() => null);
    if (canBig) { if (idle != null && idle >= 300) { log(`电脑空闲 ${Math.round(idle / 60)} 分钟，自动安装大版本 ${st.latest}`); bigAct('install'); } return; }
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
    beforeRollback(to === 'bundled' ? s0.bundled : av.dirOf(to));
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

  // 刚由自动更新换上的版本（还没告诉用户）：升级提示那边看到就不再重复说一遍
  const justUpdated = () => { const e = av.loadState().event; return e && !e.told && e.type === 'updated' && Date.now() - e.at < 30 * 60e3 ? e.to : ''; };

  const state = () => {
    const s = av.loadState(), sh = shell();
    const mode = modeOf(st.appInfo), auto = (mode === 'files' || mode === 'deps') && !(s.bad || []).includes(st.latest);
    const b = bigMode() ? { ...big.state(st.latest), size: st.appInfo.installer.size } : null;
    return { ...st, appInfo: undefined, enabled: enabled(), repo: UPDATE_REPO,
      desktop: !!sh, auto, staging: !!staging, stageError: stageErr,
      ready: s.ready && newer(s.ready.v, APP_VERSION) ? s.ready.v : '', held: !!(s.hold && st.latest && !newer(st.latest, s.hold)), busy: busy(),
      progress: staging && prog && prog.total ? { ...prog } : null, big: b, needInstaller: st.newer && !auto && !b, versions: versions() };
  };
  setTimeout(() => { check(); setInterval(check, 12 * 3600e3).unref?.(); }, 60e3).unref?.();
  setInterval(() => { maybeApply(); }, 60e3).unref?.();
  return { check, state, apply, rollback, unhold, takeEvent, justUpdated, bigAct };
}
