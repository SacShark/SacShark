// 大版本更新：Electron 换了版本时，程序文件和依赖都换还不够，要装完整安装包。这里替用户把「下载、安装、重启」做完。
//
//   1. 用户点「下载更新」后，在后台下载完整安装包（断点续传），核对 sha256；
//   2. 用户点「安装并重启」（或下好后电脑空闲 5 分钟、没有任务在跑）→ 启动一个独立的脚本（tools/big_update.ps1 / .sh），确认它真的跑起来了，程序才退出；
//   3. 脚本：备份旧程序 → 静默安装 → 启动新版 → 等新版写下「起来了」的记号（main.cjs 写 app/booted.json）。
//      哪一步不行都把旧程序还原并重新打开，下次启动时告诉用户原因。
// 用户数据在数据目录，不在安装目录，全程不碰。脚本和安装包放在 <数据目录>/app/big/，成功后由脚本清掉。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { APP_NAME } from './brand.js';
import { rmx } from './fsx.js';

const require = createRequire(import.meta.url);
const av = require('./appver.cjs');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const WIN = process.platform === 'win32', MAC = process.platform === 'darwin';
const DIR = path.join(av.ROOT, 'big'), RESULT = path.join(av.ROOT, 'big-result.json');
const wait = ms => new Promise(r => setTimeout(r, ms));

export async function shaOf(file) {   // 大文件：边读边算，不卡住界面
  const h = crypto.createHash('sha256');
  for await (const b of fs.createReadStream(file, { highWaterMark: 1 << 20 })) h.update(b);
  return h.digest('hex');
}
// 一段时间没收到数据就断开（不限总时长：大文件慢网速也能下完）
export async function* chunks(url, headers, { onStatus, idleMs = 60e3 } = {}) {
  const ac = new AbortController(); let t = setTimeout(() => ac.abort(new Error('timeout')), idleMs);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': APP_NAME, ...headers }, signal: ac.signal });
    onStatus?.(r.status);
    if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
    for await (const b of r.body) { clearTimeout(t); t = setTimeout(() => ac.abort(new Error('timeout')), idleMs); yield Buffer.from(b); }
  } finally { clearTimeout(t); }
}

export function createBig({ shell, log = () => {}, tr = zh => zh }) {
  let cur = { status: 'none', v: '', done: 0, size: 0, error: '' }, job = null;

  // 能不能自动装：Windows 要是安装包装的（不是解压出来直接运行的）；Mac 要在能写的文件夹里
  function target() {
    if (!shell()) return null;
    const exe = process.execPath;
    if (WIN) {
      const dir = path.dirname(exe);
      let un = false; try { un = fs.readdirSync(dir).some(n => /^Uninstall .+\.exe$/i.test(n)); } catch { /* ignore */ }
      return un ? { exe, dir } : null;
    }
    if (MAC) {
      const m = /^(.+?\.app)\/Contents\/MacOS\//.exec(exe);
      if (!m || m[1].includes('/AppTranslocation/') || m[1].startsWith('/Volumes/')) return null;   // 直接从 dmg 里运行的
      try { fs.accessSync(path.dirname(m[1]), fs.constants.W_OK); fs.accessSync(m[1], fs.constants.W_OK); } catch { return null; }
      return { exe, dir: m[1] };
    }
    return null;
  }
  const fileOf = v => path.join(DIR, `update-${v}.${WIN ? 'exe' : 'dmg'}`);
  const isReady = v => { const b = av.loadState().big; return !!(b && b.v === v && fs.existsSync(fileOf(v))); };

  function state(v) {
    if (job || (cur.v === v && cur.status === 'error')) return { ...cur };
    return isReady(v) ? { status: 'ready', v, error: cur.v === v ? cur.error : '' } : { status: 'none', v };
  }

  function download(v, info) {
    if (job) return { ok: true };
    if (!target()) return { ok: false, error: tr('这份程序不能自动安装，请手动下载安装包', "This copy can't install updates by itself. Please download the installer.") };
    cur = { status: 'downloading', v, done: 0, size: info.size, error: '' };
    job = (async () => {
      fs.mkdirSync(DIR, { recursive: true });
      for (const n of fs.readdirSync(DIR)) if (/^update-/.test(n) && !n.startsWith(`update-${v}.`)) rmx(path.join(DIR, n));   // 以前版本没装成的安装包
      const dst = fileOf(v), part = dst + '.part';
      const free = fs.statfsSync(DIR); const gb = free.bavail * free.bsize / 1e9, need = WIN ? 3 : 2;
      if (gb < need) throw new Error(tr(`磁盘空间不够：还剩 ${gb.toFixed(1)} GB，更新需要 ${need} GB`, `Not enough disk space: ${gb.toFixed(1)} GB free, ${need} GB needed`));
      for (let fails = 0; ;) {
        let at = 0; try { at = fs.statSync(part).size; } catch { /* 从头下 */ }
        if (at > info.size) { rmx(part); at = 0; }
        if (at === info.size) break;
        const before = at; let fd = null;
        try {
          for await (const b of chunks(info.url, at ? { Range: `bytes=${at}-` } : {}, { onStatus: s => { if (at && s !== 206) at = 0; } })) {
            if (fd === null) fd = fs.openSync(part, at ? 'a' : 'w');
            fs.writeSync(fd, b); at += b.length; cur.done = at;
            if (at > info.size) throw new Error(tr('安装包大小不对', 'Unexpected installer size'));
          }
        } catch (e) { if (at > before) fails = 0; if (++fails >= 6) throw e; log(`安装包下载中断（${e.message}），重试`); await wait(2000 * fails); }
        finally { if (fd !== null) fs.closeSync(fd); }
      }
      if (await shaOf(part) !== info.sha256) { rmx(part); throw new Error(tr('安装包校验不通过，已丢弃', 'The installer failed verification and was discarded')); }
      rmx(dst); fs.renameSync(part, dst);
      const s = av.loadState(); s.big = { v, sha256: info.sha256, size: info.size, at: Date.now(), idle: true }; av.saveState(s);   // idle：空闲时可以自动装（用户已经点过下载）
      cur = { status: 'ready', v, error: '' };
      log(`安装包 ${v} 已下载好并核对过`);
    })().catch(e => { cur = { ...cur, status: 'error', error: String(e.message || e).slice(0, 200) }; log(`安装包下载失败：${cur.error}`); }).finally(() => { job = null; });
    return { ok: true };
  }

  // 启动安装脚本；确认脚本跑起来后让程序退出
  async function install(v, from) {
    const t = target(), s = av.loadState(), file = fileOf(v);
    if (!t || !isReady(v)) return { ok: false, error: tr('安装包还没下载好', "The installer isn't ready yet") };
    if (cur.status === 'installing') return { ok: true };
    cur = { status: 'installing', v, error: '' };
    const fail = e => { cur = { status: 'ready', v, error: e }; log(`大版本更新没能开始：${e}`); return { ok: false, error: e }; };
    try {
      if (await shaOf(file) !== s.big.sha256) { rmx(file); cur = { status: 'none', v, error: '' }; return { ok: false, error: tr('安装包不完整，请重新下载', 'The installer is damaged. Please download it again.') }; }
      const started = path.join(DIR, 'started'), script = path.join(DIR, WIN ? 'big_update.ps1' : 'big_update.sh');
      rmx(started); rmx(RESULT); rmx(av.BOOTED);
      fs.copyFileSync(path.join(HERE, 'tools', path.basename(script)), script);   // 复制出来：安装目录马上要被换掉
      const j = { installer: file, dir: t.dir, exe: t.exe, pid: process.pid, from, to: v, work: DIR, backup: path.join(DIR, 'backup'), started, result: RESULT, booted: av.BOOTED,
        log: path.join(av.ROOT, 'big-update.log'), title: APP_NAME, text: tr(`正在更新到 v${v}，大约 1 分钟。完成后会自动打开，请先不要手动打开。`, `Updating to v${v}. This takes about a minute. The app will reopen by itself; please don't open it yet.`),
        undo: tr('新版没能装好，正在还原到原来的版本…', "The update didn't work. Restoring the previous version…") };
      let err = '';
      if (WIN) {
        const jf = path.join(DIR, 'job.json'); fs.writeFileSync(jf, JSON.stringify(j));
        // 分两步启动：直接启动的子进程会随本程序退出一起被结束；加 detached 的 PowerShell 又不会执行脚本。由中间的 PowerShell 再开一个就都没问题
        const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
          `Start-Process powershell.exe -WindowStyle Hidden -WorkingDirectory $env:SAC_WORK -ArgumentList ('-NoProfile -STA -ExecutionPolicy Bypass -File "{0}" -Job "{1}"' -f $env:SAC_PS,$env:SAC_JOB)`],
        { env: { ...process.env, SAC_PS: script, SAC_JOB: jf, SAC_WORK: DIR }, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
        p.stderr.on('data', d => { err = (err + d).slice(-600); }); p.on('error', e => { err = e.message; });
      } else {
        const env = { ...process.env }; for (const [k, x] of Object.entries(j)) env['SAC_' + k.toUpperCase()] = String(x);
        const p = spawn('/bin/bash', [script], { env, detached: true, stdio: 'ignore', cwd: DIR });
        p.on('error', e => { err = e.message; }); p.unref();
      }
      // Mac 的脚本会先把新程序解出来、核对好才写 started，所以等久一点
      for (let i = 0; i < (WIN ? 100 : 900) && !fs.existsSync(started) && !fs.existsSync(RESULT); i++) await wait(200);
      if (!fs.existsSync(started)) { const r = av.readJson(RESULT); rmx(RESULT); return fail(String(r && r.error || err || tr('更新脚本没有启动', "The update script didn't start")).slice(0, 300)); }
      s.big = { ...s.big, idle: false }; av.saveState(s);
      log(`开始大版本更新 ${from} → ${v}，程序先退出`);
      setTimeout(() => { try { require('electron').app.quit(); } catch { process.exit(0); } }, 800);   // 先把回复发出去
      return { ok: true };
    } catch (e) { return fail(String(e.message || e).slice(0, 300)); }
  }

  // 上次装的结果：成功由升级提示说，失败返回原因（只说一次）
  function takeResult() {
    const r = av.readJson(RESULT); if (!r) return null;
    rmx(RESULT);
    const s = av.loadState(); if (s.big) { if (r.ok) delete s.big; else s.big.idle = false; av.saveState(s); }
    return r.ok ? null : { type: 'bigfail', from: String(r.from || ''), to: String(r.to || ''), error: why(String(r.error || '')).slice(0, 300), restored: r.restored !== false, at: Date.now() };
  }
  // 脚本写的原因是英文短句，换成界面语言；不认识的原样显示
  function why(e) {
    if (/didn't start/.test(e)) return tr('新版没能启动', "the new version didn't start");
    if (/backup failed/.test(e)) return tr('备份旧版失败，可能是磁盘空间不够', "couldn't back up the current version; the disk may be full");
    const m = /installer exit code (-?\d+)/.exec(e); if (m) return tr(`安装程序出错，代码 ${m[1]}`, `the installer failed with code ${m[1]}`);
    return e;
  }
  return { target, state, download, install, takeResult, idleOk: v => isReady(v) && !!av.loadState().big.idle };
}
