// 核心进程：一个很小、几乎不用改的守护进程，负责拉起 / 重启服务（server.js）。
//
// 为什么要有它：助手要能自己改自己（界面、程序代码）。改程序代码要重启服务，而服务没法可靠地重启自己——
// 改坏了起不来，就没人能救了。所以重启交给这里：
//   1. 重启前先查语法（node --check 每个 .js），有错就不重启，旧服务照常跑；
//   2. 起新服务，90 秒内健康检查不通过 → 把改坏的代码存到 <数据目录>/core/broken/，换回"上一个能用的版本"再起；
//   3. 服务稳定跑 20 秒后，把当前代码存成"上一个能用的版本"（<数据目录>/core/lastgood/）；
//   4. 服务意外退出 → 自动拉起（起不来同样回滚）。
// 结果写到 <数据目录>/core/last.json，服务启动时读它，在主界面说一声"重启好了 / 改坏了已经退回"。
//
// 只用 Node 自带的模块，别引用服务的任何文件：这个文件要做到"服务怎么改都不影响它"。
// 接口（只听 127.0.0.1:<端口-1>）：GET /status；POST /restart?reason=…&delay=秒

import http from 'node:http';
import fs from 'node:fs';
import { rmx } from './fsx.js';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const APP = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3725;
const CORE_PORT = Number(process.env.AGENT_DESK_CORE_PORT) || PORT - 1;
const DATA = process.env.AGENT_DESK_DATA_DIR || path.join(os.homedir(), '.agent-desk');
const DIR = path.join(DATA, 'core');
const LASTGOOD = path.join(DIR, 'lastgood'), BROKEN = path.join(DIR, 'broken'), LAST = path.join(DIR, 'last.json');
const BOOT_WAIT = 90e3, STABLE = 20e3;
// "上一个能用的版本"是哪个程序版本的：装了新版（package.json 版本号变了）以后不能退回旧版的代码，
// 那样会把旧版文件拷进新版程序目录、新旧混在一起。退回只用于同一个版本里改坏了代码的情况。
const LASTGOOD_VER = path.join(DIR, 'lastgood.version');
const appVersion = () => { try { return String(JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8')).version || ''); } catch { return ''; } };
// 算"程序代码"的文件：根目录的 .js/.cjs、engines/、public/（不含 node_modules）
const CODE = [/^[^/]+\.(c?js)$/, /^engines\/[^/]+\.js$/, /^public\/.+/];

fs.mkdirSync(DIR, { recursive: true });
const log = m => { const line = `[core ${new Date().toLocaleTimeString()}] ${m}`; console.log(line); fs.appendFileSync(path.join(DIR, 'core.log'), line + '\n'); };

function codeFiles() {
  const out = [];
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (['engines', 'public', 'characters'].includes(r.split('/')[0])) walk(path.join(d, e.name), r); }
      else if (CODE.some(re => re.test(r))) out.push(r);
    }
  };
  walk(APP, '');
  return out;
}
function copyTree(files, from, to) {
  rmx(to, { recursive: true });
  for (const r of files) { const dst = path.join(to, r); fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(path.join(from, r), dst); }
}
function syntaxErrors() {
  const errs = [];
  for (const r of codeFiles().filter(f => /\.(c?js)$/.test(f) && !f.startsWith('public/'))) {
    try { execFileSync(process.execPath, ['--check', path.join(APP, r)], { stdio: 'pipe', timeout: 20000 }); }
    catch (e) { errs.push(`${r}：${String(e.stderr || e.message).split('\n').find(l => /Error/.test(l)) || '语法错误'}`); }
  }
  return errs;
}
// 给人看的字：error / reason 是中文，errorEn / reasonEn 是英文，服务按界面语言挑（这里不引用服务的 i18n.js）
const REASON_EN = { '启动': 'startup', '服务意外退出后自动拉起': 'auto-restart after the service quit unexpectedly', '改了程序代码': 'program code changed' };
function writeLast(o) { fs.writeFileSync(LAST, JSON.stringify({ ...o, reasonEn: REASON_EN[o.reason] || o.reason, at: Date.now() }, null, 2)); }

let child = null, busy = false, startedAt = 0, stableTimer = null, expectExit = false;
function health() {
  return new Promise(res => {
    const r = http.get({ host: '127.0.0.1', port: PORT, path: '/api/config', timeout: 3000 }, x => { x.resume(); res(x.statusCode === 200); });
    r.on('error', () => res(false)); r.on('timeout', () => { r.destroy(); res(false); });
  });
}
let launchSnap = null; // 启动那一刻的代码：稳定后存成"上一个能用的版本"（不能存稳定时刻的，期间可能又被改了）
function launch() {
  expectExit = false;
  launchSnap = new Map(codeFiles().map(r => [r, fs.readFileSync(path.join(APP, r))]));
  child = spawn(process.execPath, [path.join(APP, 'server.js')], {
    // stdin 用管道：核心进程没了（哪怕是被强杀），管道一断服务就自己退出，不会留下占着端口的孤儿进程
    cwd: APP, env: { ...process.env, AGENT_DESK_CORE: String(CORE_PORT), NO_BROWSER: '1' }, stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true,
  });
  startedAt = Date.now();
  const me = child;
  child.on('exit', code => {
    if (me !== child || expectExit || busy) return; // 启动检查中崩溃由 bootAndCheck 处理
    clearTimeout(stableTimer);
    const quick = Date.now() - startedAt < 60e3;
    log(`服务意外退出（${code}），${quick ? '10 秒后' : ''}重新拉起`);
    setTimeout(() => { if (!busy && child === me) bootAndCheck('服务意外退出后自动拉起'); }, quick ? 10e3 : 500);
  });
}
// 返回 'ok' | 'port'（端口被别的进程占着，退出码 3，和代码无关）| 'fail'
async function waitHealthy() {
  const until = Date.now() + BOOT_WAIT;
  const me = child;
  const gone = () => me.exitCode != null ? (me.exitCode === 3 ? 'port' : 'fail') : null;
  while (Date.now() < until) {
    if (gone()) return gone(); // 已经退出了，不用等满 90 秒
    // 健康检查通过后再等 2 秒确认进程还在：端口被别的进程占着时，回应检查的不是它
    if (await health()) { await new Promise(r => setTimeout(r, 2000)); return gone() || 'ok'; }
    await new Promise(r => setTimeout(r, 1000));
  }
  return 'fail';
}
function sameAsLastGood() {
  if (!fs.existsSync(LASTGOOD)) return true;
  return codeFiles().every(r => { try { return fs.readFileSync(path.join(APP, r)).equals(fs.readFileSync(path.join(LASTGOOD, r))); } catch { return false; } });
}
function stopChild() {
  return new Promise(res => {
    if (!child || child.exitCode != null) return res();
    expectExit = true;
    const c = child;
    c.once('exit', () => res());
    c.kill();
    setTimeout(() => { try { c.kill('SIGKILL'); } catch { /* ignore */ } res(); }, 8000);
  });
}
// mayRollBack：只有"改了代码后重启"和"运行中崩溃后拉起"才可能退回旧版本。
// 首次启动起不来、端口被占、代码和上一个能用的版本一样，都不退回（退回会覆盖程序目录里的文件，只在确实是新改的代码坏了时才做）。
async function bootAndCheck(reason, mayRollBack = true) {
  busy = true;
  launch();
  const r = await waitHealthy();
  if (r === 'port') {
    log(`端口 ${PORT} 被别的进程占着，30 秒后再试`);
    writeLast({ ok: false, reason, error: `端口 ${PORT} 被别的程序占着，服务起不来`, errorEn: `Port ${PORT} is taken by another program, so the service can't start` });
    busy = false;
    setTimeout(() => { if (!busy && child?.exitCode != null) bootAndCheck(reason, false); }, 30e3);
    return;
  }
  if (r === 'ok') {
    log(`服务起来了（${reason}）`);
    writeLast({ ok: true, reason });
    clearTimeout(stableTimer);
    const snap = launchSnap;
    stableTimer = setTimeout(() => {
      rmx(LASTGOOD, { recursive: true });
      for (const [r, buf] of snap) { const dst = path.join(LASTGOOD, r); fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.writeFileSync(dst, buf); }
      fs.writeFileSync(LASTGOOD_VER, appVersion());
      log('启动时的代码存为"上一个能用的版本"');
    }, STABLE);
    busy = false;
    return;
  }
  // 起不来：存下改坏的版本，换回上一个能用的
  await stopChild();
  let otherVer = false;
  try { otherVer = fs.readFileSync(LASTGOOD_VER, 'utf8').trim() !== appVersion(); } catch { otherVer = true; }
  if (!mayRollBack || otherVer || sameAsLastGood()) {
    if (otherVer && mayRollBack) log('"上一个能用的版本"是另一个程序版本的，不退回');
    log(`服务起不来（${reason}），30 秒后再试`);
    writeLast({ ok: false, reason, error: '服务起不来', errorEn: "The service won't start" });
    busy = false;
    setTimeout(() => { if (!busy && child?.exitCode != null) bootAndCheck(reason, false); }, 30e3);
    return;
  }
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);
  copyTree(codeFiles(), APP, path.join(BROKEN, stamp));
  const good = [];
  const walk = (d, rel) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const r = rel ? `${rel}/${e.name}` : e.name; e.isDirectory() ? walk(path.join(d, e.name), r) : good.push(r); } };
  walk(LASTGOOD, '');
  for (const r of good) { const dst = path.join(APP, r); fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(path.join(LASTGOOD, r), dst); }
  log(`新代码起不来，已退回上一个能用的版本（改坏的存在 core/broken/${stamp}）`);
  launch();
  const ok = (await waitHealthy()) === 'ok';
  writeLast({ ok: false, rolledBack: true, reason, broken: path.join(BROKEN, stamp), error: ok ? '新代码起不来，已经自动退回上一个能用的版本' : '退回之后也没起来',
    errorEn: ok ? "The new code wouldn't start, so it was rolled back to the last working version" : "It still wouldn't start after rolling back" });
  busy = false;
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const json = (code, o) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(o)); };
  if (url.pathname === '/status') return json(200, { pid: child?.pid || null, busy, since: startedAt });
  if (url.pathname === '/restart' && req.method === 'POST') {
    if (busy) return json(200, { ok: false, error: '正在重启中', errorEn: 'Already restarting' });
    const errs = syntaxErrors();
    if (errs.length) return json(200, { ok: false, error: '代码有语法错误，先改好再重启：' + errs.join('；'), errorEn: 'The code has syntax errors. Fix them before restarting: ' + errs.join('; ') });
    const reason = url.searchParams.get('reason') || '改了程序代码';
    const delay = Math.min(60, Number(url.searchParams.get('delay')) || 1) * 1000;
    json(200, { ok: true });
    setTimeout(async () => { busy = true; clearTimeout(stableTimer); log(`重启服务：${reason}`); await stopChild(); bootAndCheck(reason); }, delay);
    return;
  }
  json(404, { error: 'not found' });
}).listen(CORE_PORT, '127.0.0.1', () => log(`核心进程已启动（${CORE_PORT}），拉起服务（${PORT}）`));

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { await stopChild(); process.exit(0); });
bootAndCheck('启动', false);
