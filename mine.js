// 「我的改动」：用户让助手改过的程序代码，单独放一份，官方程序一个字不动。只在桌面版里用（浏览器版由 core.js 管）。
//
// <数据目录>/mine/ 下：
//   base/     当初拷来的官方原版（更新时拿它比出"用户改了什么"）
//   code/     给助手改的一份。改到一半不影响正在跑的程序，说「重启」才生效
//   run/      正在用的一份（code 通过检查后的快照）。没改过就没有这个文件夹，直接跑官方程序
//   good/     最近一份确认能用的
//   broken/   起不来的，留着给助手看
//   history/  更新前的改动：changes.patch + 改过的完整文件，合不上时照着重做
// 每次启动（server.js → decide）：
//   官方程序换了版本 → 三方合并（merge3.js），合好、查过语法就接着用；合不上就先用官方的，改动留在 history，主界面问用户要不要重做；
//   新改的代码没能启动 → 换回 good，没有 good 就用官方的；一直好好的那份连续两次没起来 → 先停用，用官方的。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { rmx } from './fsx.js';
import { merge3, unified, insane } from './merge3.js';

const av = createRequire(import.meta.url)('./appver.cjs');
const TEXT = /\.(c?js|mjs|json|html|css|md|txt|ps1|sh|svg)$/i;
const KEEP = 20;
// 这几个管启动和合并，永远用官方的：改了也不生效
export const FIXED = ['server.js', 'mine.js', 'merge3.js', 'appver.cjs', 'main.cjs', 'core.js', 'fsx.js'];

export function createMine({ official, dataDir = process.env.AGENT_DESK_DATA_DIR || path.join(os.homedir(), '.agent-desk'), log = m => console.log('[我的改动]', m) }) {
  const ROOT = path.join(dataDir, 'mine'), at = n => path.join(ROOT, n);
  const BASE = at('base'), CODE = at('code'), RUN = at('run'), GOOD = at('good'), STATE = at('state.json');
  const has = d => fs.existsSync(path.join(d, 'package.json'));
  const dev = fs.existsSync(path.join(official, '.git'));   // 直接从源码运行的：改源码就行，用不着这一套
  const read = (d, p) => { try { return fs.readFileSync(path.join(d, ...p.split('/'))); } catch { return null; } };
  const put = (d, p, buf) => { const f = path.join(d, ...p.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, buf); };
  const load = () => av.readJson(STATE) || {};
  const save = s => { fs.mkdirSync(ROOT, { recursive: true }); fs.writeFileSync(STATE + '.tmp', JSON.stringify(s, null, 2)); fs.renameSync(STATE + '.tmp', STATE); };
  let leaving = false;   // 这个进程马上要退出了：结果留给重启后的那个去说
  const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);
  const list = d => (fs.existsSync(d) ? av.listFiles(d) : []);

  // b 相对 a 改了哪些文件：[{ p, kind: 'edit' | 'new' | 'del' }]
  function diff(a, b) {
    const A = new Set(list(a)), B = new Set(list(b)), out = [];
    for (const p of B) { if (!A.has(p)) out.push({ p, kind: 'new' }); else if (!read(a, p).equals(read(b, p))) out.push({ p, kind: 'edit' }); }
    for (const p of A) if (!B.has(p)) out.push({ p, kind: 'del' });
    return out.sort((x, y) => (x.p < y.p ? -1 : 1));
  }
  // 整份拷过去（先拷到旁边再换，拷到一半断电也不会留下半份）；第三方组件用链接指向官方那份
  function copy(from, to) {
    const tmp = to + '.part'; rmx(tmp, { recursive: true });
    for (const p of av.listFiles(from)) { const f = path.join(tmp, ...p.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.copyFileSync(path.join(from, ...p.split('/')), f); }
    swap(tmp, to);
  }
  // 用 tmp 换掉 to：旧的先改名挪开（有文件被占用时这一步就报错，旧的原样还在），不会出现删了一半的
  function swap(tmp, to) {
    const old = to + '.old'; rmx(old, { recursive: true });
    if (fs.existsSync(to)) move(to, old);
    try { move(tmp, to); } catch (e) { if (fs.existsSync(old)) fs.renameSync(old, to); throw e; }
    try { rmx(old, { recursive: true }); } catch { /* 下次再清 */ }
  }
  // 杀毒软件扫描时会短暂占用：多试几次
  function move(a, b) { for (let i = 0; ; i++) { try { return fs.renameSync(a, b); } catch (e) { if (i >= 15) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100); } } }
  function link(d) {
    const want = fs.realpathSync(path.join(official, 'node_modules')), l = path.join(d, 'node_modules');
    try { if (fs.realpathSync(l) === want) return; } catch { /* 没有，或者指向的已经不在了 */ }
    rmx(l); fs.symlinkSync(want, l, process.platform === 'win32' ? 'junction' : 'dir');
  }
  // 整个挪开再删：有文件被占用时，要么还在、要么没了，不会剩半份
  function drop(d) { if (!fs.existsSync(d)) return; const old = d + '.old'; rmx(old, { recursive: true }); move(d, old); try { rmx(old, { recursive: true }); } catch { /* 下次再清 */ } }
  // BASE 一定最后换：它和官方一样就表示"这一版处理完了"。前面哪一步没成（比如文件夹正被别的窗口开着），下次启动会重来
  function seed() { copy(official, CODE); drop(RUN); drop(GOOD); copy(official, BASE); }

  // 改过的文件有没有明显的错：js 用 node --check，json / html 在 insane 里查
  function errors(dir, ch) {
    const out = [];
    for (const { p, kind } of ch) {
      if (kind === 'del') continue;
      const f = path.join(dir, ...p.split('/'));
      if (/\.(c?js|mjs)$/.test(p) && !p.startsWith('public/')) {
        try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe', timeout: 20000, windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }); }
        catch (e) { const t = String(e.stderr || e.message); out.push(`${p}${(/:(\d+)\r?\n/.exec(t) || [])[1] ? ':' + /:(\d+)\r?\n/.exec(t)[1] : ''}: ${t.split('\n').find(l => /Error/.test(l))?.trim() || 'syntax error'}`); }
      } else { const e = insane(p, String(read(dir, p))); if (e) out.push(`${p}: ${e}`); }
    }
    return out;
  }
  // 改动存档：补丁 + 完整文件
  function archive(tag, ch, from, to) {
    const dir = path.join(at('history'), `${stamp()}_${tag}`); let patch = '';
    for (const { p, kind } of ch) {
      const a = read(from, p), b = read(to, p);
      if (b) put(path.join(dir, 'files'), p, b);
      patch += kind === 'del' ? `删除 / deleted: ${p}\n` : TEXT.test(p) ? unified(a ? String(a) : '', String(b), p) : `${kind === 'new' ? '新增 / added' : '替换 / replaced'}: ${p}\n`;
    }
    put(dir, 'changes.patch', patch);
    const old = fs.readdirSync(at('history')).sort(); for (const n of old.slice(0, Math.max(0, old.length - KEEP))) rmx(path.join(at('history'), n), { recursive: true });
    return dir;
  }

  // 官方换了版本：把 run 里的改动加到新版上
  function carry(st) {
    const from = av.verOf(BASE), to = av.verOf(official), ch = has(RUN) ? diff(BASE, RUN) : [], draft = has(CODE) ? diff(has(RUN) ? RUN : BASE, CODE) : [];
    if (draft.length) log(`有 ${draft.length} 个文件改了还没启用，存到 ${archive(`v${from}_draft`, draft, has(RUN) ? RUN : BASE, CODE)}`);
    if (!ch.length) { seed(); return { on: true, parked: st.parked }; }
    const dir = archive(`v${from}`, ch, BASE, RUN), next = at('next'), bad = [];
    copy(official, next);
    for (const { p, kind } of ch) {
      const o = read(BASE, p), m = read(RUN, p), n = read(official, p);
      if (n && m && n.equals(m)) continue;                          // 新版里已经是这样
      if (kind === 'del') { if (n && o.equals(n)) rmx(path.join(next, ...p.split('/'))); else if (n) bad.push(p); continue; }
      if (kind === 'new' ? !n : n && o.equals(n)) { put(next, p, m); continue; }   // 官方没动过这个文件：用用户的
      if (kind === 'new' || !n || !TEXT.test(p)) { bad.push(p); continue; }
      const r = merge3(String(o), String(m), String(n));
      if (r.ok) put(next, p, r.text); else bad.push(p);
    }
    const now = diff(official, next), errs = bad.length ? [] : errors(next, now);
    const same = p => { const m = read(RUN, p), n = read(official, p); return m && n ? m.equals(n) : !m && !n; };
    const files = ch.map(x => x.p).filter(p => !same(p));   // 上次合并到一半重来的：官方自己改的不算用户的
    if (bad.length || errs.length) {
      log(`v${from} → v${to}：改动没能自动加上（${bad.join('、') || errs.join('；')}），先用官方原版，改动在 ${dir}`);
      rmx(next, { recursive: true });
      const s = { on: true, parked: { from, to, dir, files, conflicts: bad, errors: errs, at: Date.now() } };
      save(s); seed(); return s;
    }
    copy(next, CODE); if (now.length) swap(next, RUN); else { drop(RUN); rmx(next, { recursive: true }); }
    drop(GOOD); copy(official, BASE);   // 顺序同 seed：最可能被占用的 code 先动，BASE 最后
    if (!now.length) return { on: st.on };   // 新版已经包含了所有改动
    log(`v${from} → v${to}：${files.length} 个文件的改动已加到新版`);
    return { on: st.on, trying: { carried: true, from, to, files, dir } };
  }

  // 新代码没起来：换回能用的。改坏的留在 broken，code 里也还在，助手可以接着改
  function fail(why) {
    leaving = true;
    const st = load(), t = st.trying || {}, dir = path.join(at('broken'), stamp());
    const clear = () => { try { const a = av.loadState(); if (a.boot) { a.boot = null; av.saveState(a); } } catch { /* 不是官方版本的问题，别算到它头上 */ } };
    if (!st.trying) {   // 一直好好的那份突然起不来，多半不是代码的问题：再试一次，还不行就先用官方的。不能拿它自己换它自己，那样会一直重启
      const n = (st.fails || 0) + 1, off = n >= 2;
      save({ ...st, tries: 0, fails: off ? 0 : n, ...(off ? { on: false, result: { ok: false, off: true, why: String(why).slice(0, 300), at: Date.now() } } : {}) });
      log(`改过的程序没能启动（${why}），${off ? '连续两次了，先用官方原版' : '再试一次'}`); clear(); return;
    }
    if (has(RUN)) { archive('broken', diff(BASE, RUN), BASE, RUN); copy(RUN, dir); }
    const back = has(GOOD);
    if (back) copy(GOOD, RUN); else rmx(RUN, { recursive: true });
    const s = { on: st.on, parked: st.parked, result: { ok: false, back, reason: t.reason || '', why: String(why).slice(0, 300), broken: dir, at: Date.now() } };
    s.lastFail = s.result;   // 提示说过一次就清掉，这份留给助手查
    if (t.carried) { s.parked = { from: t.from, to: t.to, dir: t.dir, files: t.files, conflicts: [], errors: [s.result.why], at: Date.now() }; s.result = null; copy(official, CODE); }
    save(s); log(`改过的程序没能启动（${why}），${back ? '已换回上一份能用的' : '已换回官方原版'}`);
    clear();
    try { const b = at('broken'); for (const n of fs.readdirSync(b).sort().slice(0, -3)) rmx(path.join(b, n), { recursive: true }); } catch { /* 还没有 */ }   // 只留最近 3 份
  }

  // 启动时：返回要跑的文件夹，null = 跑官方的
  function decide() {
    if (dev || !has(BASE)) return null;
    if (diff(BASE, official).length) save(carry(load()));
    let st = load();
    if (has(RUN) && st.on !== false && (st.tries || 0) >= (st.trying ? 1 : 2)) {
      if (st.trying) { fail('startup'); leaving = false; } else { save({ ...st, on: false, tries: 0, result: { ok: false, off: true, at: Date.now() } }); log('连续两次没起来，先用官方原版'); }
      st = load();
    }
    if (!has(RUN) || st.on === false) return null;
    link(RUN); save({ ...st, tries: (st.tries || 0) + 1 });
    return RUN;
  }
  // 页面能打开了
  function ready() {
    const st = load(), t = st.trying;
    save({ ...st, tries: t ? st.tries : 0, ...(t ? { result: { ok: true, carried: !!t.carried, to: t.to, n: (t.files || []).length, reason: t.reason || '', at: Date.now() } } : {}) });
  }
  // 又稳定跑了一会儿：记成能用的
  function stable() { const st = load(); if (st.trying) copy(RUN, GOOD); save({ ...st, trying: undefined, tries: 0, fails: 0 }); }
  // 没等到稳定就正常退出了：不算失败
  function quit() { const st = load(); if (st.tries) save({ ...st, tries: st.tries - 1 }); }

  // 第一次用：备好给助手改的那份
  function ensure() { if (!has(BASE) || !has(CODE)) { if (has(BASE)) copy(has(RUN) ? RUN : BASE, CODE); else seed(); } link(CODE); }
  const check = () => { ensure(); const ch = diff(BASE, CODE); return { files: ch.map(x => x.p), errors: errors(CODE, ch), fixed: ch.map(x => x.p).filter(p => FIXED.includes(p)) }; };
  // 启用 code 里的改动（调用的人接着重启程序）
  function publish(reason) {
    const c = check(); if (c.errors.length) return { ok: false, errors: c.errors };
    const st = load(); leaving = true;
    if (!c.files.length) { rmx(RUN, { recursive: true }); rmx(GOOD, { recursive: true }); save({ on: true, parked: st.parked, result: { ok: true, reason, at: Date.now() } }); return { ok: true, files: [] }; }
    copy(CODE, RUN); save({ on: true, parked: st.parked, tries: 0, trying: { reason, files: c.files } });
    return { ok: true, files: c.files };
  }
  function state() {
    const st = load(), run = has(RUN) ? diff(BASE, RUN).map(x => x.p) : [];
    return { on: st.on !== false, files: run, parked: st.parked && !st.parked.done ? st.parked : null };
  }
  const setOn = on => save({ ...load(), on: !!on, tries: 0 });
  const unpark = () => { const st = load(); if (st.parked) save({ ...st, parked: { ...st.parked, done: true } }); return st.parked; };
  function takeResult() { if (leaving) return null; const st = load(), r = st.result; if (r) save({ ...st, result: null }); return r; }
  return { official, dev, root: ROOT, code: CODE, decide, ready, stable, quit, fail, ensure, check, publish, state, setOn, unpark, takeResult };
}
