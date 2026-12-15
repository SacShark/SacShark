// 「用 ChatGPT 登录」：用户不用自己去装 Codex、也不用开终端。
// 没有 Codex → 从 OpenAI 的官方 GitHub 下载，核对校验值和签名后放进数据目录（不动系统、不改 PATH）；
// 没登录 → 调 Codex 自带的登录（app-server 的 account/login/start），浏览器里点同意就好。登录信息由 Codex 自己保存，这里不读。
// 免费的 ChatGPT 账号也能用（12-15 实测）。官方推荐的另一条路（chatgpt.js）只给付费套餐，等有付费账号测通再接。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { spawn, execFile } from 'node:child_process';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { tr } from './i18n.js';
import { APP_NAME } from './brand.js';

const IS_WIN = process.platform === 'win32', IS_MAC = process.platform === 'darwin';
const LATEST = process.env.AGENT_DESK_CODEX_RELEASE || 'https://api.github.com/repos/openai/codex/releases/latest';   // 环境变量只给测试用
const FROM = process.env.AGENT_DESK_CODEX_FROM || 'https://github.com/openai/codex/releases/download/';
const TARGET = { 'win32-x64': 'x86_64-pc-windows-msvc', 'win32-arm64': 'aarch64-pc-windows-msvc', 'darwin-arm64': 'aarch64-apple-darwin', 'darwin-x64': 'x86_64-apple-darwin', 'linux-x64': 'x86_64-unknown-linux-musl', 'linux-arm64': 'aarch64-unknown-linux-musl' }[`${process.platform}-${process.arch}`];
const EXE = IS_WIN ? 'codex.exe' : 'codex';
export const DOWNLOAD_MB = 150, DISK_MB = 570, NEED_GB = 1.5;   // 12-15 实测 v0.178.0：下载 154 MB，解开 564 MB

const fail = (code, msg) => Object.assign(new Error(msg), { code });
const run = (exe, args, ms = 30000) => new Promise(r => execFile(exe, args, { timeout: ms, windowsHide: true, maxBuffer: 1 << 20 }, (e, out, err) => r({ ok: !e, out: String(out || ''), err: String(err || e?.message || '') })));
// 在解开的文件夹里找 codex 程序（官方以后改目录层级也找得到）
function findExe(dir, depth = 4) {
  let list = []; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  if (list.some(x => x.isFile() && x.name === EXE)) return path.join(dir, EXE);
  if (depth) for (const x of list) if (x.isDirectory()) { const f = findExe(path.join(dir, x.name), depth - 1); if (f) return f; }
  return null;
}
// 我们自己下载的那份（新的在前）；没有返回 null。用户自己装了 Codex 的，优先用他自己的
export function ownCodex(dataDir) {
  const root = path.join(dataDir, 'codex'); let list = [];
  try { list = fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory() && /^rust-v[\w.-]+$/.test(d.name)).map(d => [fs.statSync(path.join(root, d.name)).mtimeMs, d.name]).sort((a, b) => b[0] - a[0]); } catch { /* 没下载过 */ }
  for (const [, n] of list) { const f = findExe(path.join(root, n)); if (f) return f; }
  return null;
}

async function signedByOpenAI(exe) {
  if (process.env.AGENT_DESK_CODEX_FROM) return true;   // 测试用的假程序没有签名
  if (IS_WIN) {
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const r = await run(ps, ['-NoProfile', '-NonInteractive', '-Command', `$s=Get-AuthenticodeSignature -LiteralPath '${exe.replace(/'/g, "''")}'; "$($s.Status)|$($s.SignerCertificate.Subject)"`]);
    return /^Valid\|.*O="?OpenAI\b/m.test(r.out);
  }
  if (IS_MAC) { if (!(await run('/usr/bin/codesign', ['--verify', '--strict', exe])).ok) return false; return /Authority=Developer ID Application: OpenAI\b/.test((await run('/usr/bin/codesign', ['-dvv', exe])).err); }
  return true;   // Linux 没有系统自带的签名检查，靠上面的校验值
}

export async function downloadCodex({ dataDir, signal, progress = () => {} }) {
  if (!TARGET) throw fail('platform', tr('这种电脑没有对应的官方 Codex，请选择其他提供商', "There's no official Codex for this computer. Choose another provider"));
  const root = path.join(dataDir, 'codex'); fs.mkdirSync(root, { recursive: true });
  try { const s = fs.statfsSync(root); if (s.bavail * s.bsize < NEED_GB * 1e9) throw fail('disk', tr(`磁盘空间不够，需要空出约 ${NEED_GB} GB`, `Not enough disk space. Free up about ${NEED_GB} GB`)); } catch (e) { if (e.code === 'disk') throw e; }
  const netFail = e => signal?.aborted ? fail('cancelled', tr('已取消', 'Cancelled')) : e.code && ['checksum', 'release', 'disk'].includes(e.code) ? e : fail('network', tr('下载没有完成，请检查网络后再试', "The download didn't finish. Check your network and try again"));
  let rel, asset;
  try {
    const r = await fetch(LATEST, { headers: { accept: 'application/vnd.github+json', 'user-agent': APP_NAME }, signal: AbortSignal.any([AbortSignal.timeout(20000), ...(signal ? [signal] : [])]) });
    if (!r.ok) throw fail('release', tr(`暂时拿不到官方 Codex 的下载信息（${r.status}），请过一会儿再试`, `Couldn't get the official Codex download info (${r.status}). Try again later`)); rel = await r.json();
  } catch (e) { throw netFail(e); }
  const kinds = typeof zlib.createZstdDecompress === 'function' ? ['tar.zst', 'tar.gz'] : ['tar.gz'];
  for (const k of kinds) if ((asset = rel.assets?.find(a => a.name === `codex-package-${TARGET}.${k}`))) break;
  const want = /^sha256:([0-9a-f]{64})$/.exec(asset?.digest || '')?.[1], tag = String(rel.tag_name || '');
  if (!asset || !want || !/^rust-v[\w.-]+$/.test(tag) || !String(asset.browser_download_url).startsWith(FROM)) throw fail('release', tr('官方 Codex 的下载信息和预期的不一样，已停止', "The official Codex download info isn't what we expected, so it was stopped"));
  const dest = path.join(root, tag), old = findExe(dest); if (old) return { exe: old, tag };
  // 临时文件：要等文件真正关上才删得掉，所以用异步的；上次中途断电、被杀留下的也在这里清
  const drop = p => fs.promises.rm(p, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }).catch(() => {});
  for (const n of fs.readdirSync(root)) if (n.startsWith('.tmp-')) await drop(path.join(root, n));
  const work = fs.mkdtempSync(path.join(root, '.tmp-')), file = path.join(work, 'codex.' + (asset.name.endsWith('zst') ? 'tar.zst' : 'tar.gz')), out = path.join(work, 'x');
  try {
    // ① 下载，边下边算校验值；45 秒一点数据都没有就算断了
    const idle = new AbortController(); let timer; const kick = () => { clearTimeout(timer); timer = setTimeout(() => idle.abort(), 45000); };
    try {
      kick(); const r = await fetch(asset.browser_download_url, { headers: { 'user-agent': APP_NAME }, signal: AbortSignal.any([idle.signal, ...(signal ? [signal] : [])]) });
      if (!r.ok || !r.body) throw fail('network', `HTTP ${r.status}`);
      const hash = crypto.createHash('sha256'); let got = 0;
      await pipeline(Readable.fromWeb(r.body), new Transform({ transform(c, _, cb) { kick(); got += c.length; if (got > asset.size) return cb(fail('checksum', 'size')); hash.update(c); progress(got, asset.size); cb(null, c); } }), fs.createWriteStream(file));
      if (got !== asset.size || hash.digest('hex') !== want) throw fail('checksum', '');
    } catch (e) { throw e.code === 'checksum' ? fail('checksum', tr('下载的文件和官方的校验值对不上，已丢弃，请再试一次', "The download didn't match the official checksum, so it was discarded. Try again")) : netFail(e); }
    finally { clearTimeout(timer); }
    // ② 解开：用系统自带的 tar（写死路径，避免用到别的同名程序）
    progress(asset.size, asset.size, 'unpack'); fs.mkdirSync(out);
    const tar = IS_WIN ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : fs.existsSync('/usr/bin/tar') ? '/usr/bin/tar' : '/bin/tar';
    const p = spawn(tar, ['-xf', '-', '-C', out], { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true }); let err = ''; p.stderr.on('data', d => { err += d; });
    const end = new Promise((ok, no) => { p.on('error', no); p.on('close', c => (c ? no(new Error(err.slice(0, 200) || `tar ${c}`)) : ok())); });
    try { await Promise.all([pipeline(fs.createReadStream(file), asset.name.endsWith('zst') ? zlib.createZstdDecompress() : zlib.createGunzip(), p.stdin), end]); } catch (e) { p.kill(); throw fail('unpack', tr('解压 Codex 失败：', "Couldn't unpack Codex: ") + e.message); }
    // ③ 核对签名，能运行才算数
    const exe = findExe(out); if (!exe) throw fail('unpack', tr('下载的文件里没有 Codex 程序', "The download doesn't contain the Codex program"));
    if (!(await signedByOpenAI(exe))) throw fail('signature', tr('下载的程序没有通过 OpenAI 的签名检查，已丢弃', "The program didn't pass OpenAI's signature check, so it was discarded"));
    if (!process.env.AGENT_DESK_CODEX_FROM) { const v = await run(exe, ['--version']); if (!v.ok) throw fail('run', tr('Codex 下载好了但运行不起来：', "Codex was downloaded but won't run: ") + v.err.slice(0, 200)); }
    if (signal?.aborted) throw fail('cancelled', tr('已取消', 'Cancelled'));
    for (let i = 0; ; i++) try { fs.renameSync(out, dest); break; } catch (e) { if (i >= 8) throw fail('unpack', e.message); await new Promise(r => setTimeout(r, 500)); }   // 杀毒软件正在扫描时会暂时改不了名
    return { exe: findExe(dest), tag };
  } finally { await drop(work); }
}

// 调 Codex 自带的登录：拿到网址 → 打开浏览器 → 等它说登录好了
export function codexLogin({ exe, env, signal, onUrl, timeout = 15 * 60e3 }) {
  return new Promise((resolve, reject) => {
    const proc = spawn(exe, ['app-server'], { env, cwd: os.homedir(), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    let done = false, n = 0, loginId = null, early = null; const wait = new Map();
    const end = (e, v) => { if (done) return; done = true; clearTimeout(timer); signal?.removeEventListener('abort', stop); try { if (e && loginId) send('account/login/cancel', { loginId }); } catch { /* 进程已经没了 */ } setTimeout(() => proc.kill(), e ? 300 : 0); e ? reject(e) : resolve(v); };
    const write = o => proc.stdin.write(JSON.stringify(o) + '\n');
    const send = (method, params) => new Promise(r => { const id = ++n; wait.set(id, r); write({ id, method, params }); });
    const stop = () => end(fail('cancelled', tr('已取消', 'Cancelled')));
    const timer = setTimeout(() => end(fail('timeout', tr('等太久了，登录已取消。再点一次就行', 'Timed out. Click to try again'))), timeout);
    if (signal?.aborted) return stop(); signal?.addEventListener('abort', stop);
    proc.stdin.on('error', () => {}); proc.on('error', e => end(fail('run', e.message))); proc.on('exit', c => end(fail('run', tr(`Codex 进程退出了（${c}）`, `The Codex process exited (${c})`))));
    const finish = p => (p.success ? end(null, true) : end(fail('denied', tr('登录没有完成：', "Sign-in didn't finish: ") + String(p.error || tr('网页里没有同意', 'not approved in the browser')).slice(0, 300))));
    readline.createInterface({ input: proc.stdout }).on('line', l => {
      let m; try { m = JSON.parse(l); } catch { return; }
      if (m.id != null && !m.method) { wait.get(m.id)?.(m); wait.delete(m.id); }
      else if (m.method === 'account/login/completed') { const p = m.params || {}; if (loginId === null) early = p; else if (!p.loginId || p.loginId === loginId) finish(p); }
    });
    (async () => {
      await send('initialize', { clientInfo: { name: 'agent_desk', title: APP_NAME, version: '0.1.0' }, capabilities: { experimentalApi: false, requestAttestation: false } }); write({ method: 'initialized', params: {} });
      const r = await send('account/login/start', { type: 'chatgpt' }), x = r.result;
      if (!x?.authUrl || !/^https:\/\/[\w.-]*\bopenai\.com\//.test(x.authUrl) && !process.env.AGENT_DESK_CODEX_FROM) throw fail('login', tr('Codex 没能开始登录：', "Codex couldn't start sign-in: ") + (r.error?.message || tr('请更新 Codex 后再试', 'update Codex and try again')).slice(0, 300));
      loginId = x.loginId || ''; onUrl(x.authUrl); if (early) finish(early);
    })().catch(end);
  });
}

/** 一整套：下载（需要时）→ 登录 → 选用。界面轮询 state()。ready()：登录好以后做的事 */
export function createCodexSetup({ dataDir, detect, env, openUrl, ready, log = () => {}, download = downloadCodex, login = codexLogin }) {
  let st = { phase: 'idle' }, ctl = null;
  const set = v => { st = v; }, busy = () => ['check', 'download', 'unpack', 'signin', 'finish'].includes(st.phase);
  function start() {
    if (busy()) { if (st.phase === 'signin' && st.url) openUrl(st.url); return state(); }   // 再点一次：把登录页重新打开
    const c = ctl = new AbortController(); set({ phase: 'check' });
    (async () => {
      let cx = await detect({ fresh: true });
      if (!cx.installed) {
        set({ phase: 'download', got: 0, total: 0 });
        const r = await download({ dataDir, signal: c.signal, progress: (got, total, what) => { if (ctl === c) set({ phase: what === 'unpack' ? 'unpack' : 'download', got, total }); } });
        log(`已下载官方 Codex ${r.tag}`); cx = await detect({ fresh: true }); if (!cx.installed) throw fail('run', tr('Codex 下载好了但找不到，请再试一次', "Codex was downloaded but can't be found. Try again"));
      }
      if (!cx.loggedIn) {
        set({ phase: 'signin' });
        await login({ exe: cx.path, env: env(), signal: c.signal, onUrl: url => { if (ctl === c) set({ phase: 'signin', url }); openUrl(url); } });
        cx = await detect({ fresh: true }); if (!cx.loggedIn) throw fail('login', tr('登录好像没有保存下来，请再试一次', "The sign-in doesn't seem to have been saved. Try again"));
      }
      set({ phase: 'finish' }); const r = await ready(cx); if (r && r.ok === false) throw fail('setup', r.message);
      if (ctl === c) set({ phase: 'done', plan: cx.plan || '', message: r?.message || '', warn: !!r?.warn }); log(`ChatGPT 登录完成（${cx.plan || '?'}）`);
    })().catch(e => { if (ctl !== c) return; log(`ChatGPT 登录没完成：${e.code || ''} ${e.message}`); set(e.code === 'cancelled' ? { phase: 'idle' } : { phase: 'error', code: e.code || '', error: e.message }); });
    return state();
  }
  function cancel() { ctl?.abort(); if (busy()) { ctl = null; set({ phase: 'idle' }); } return state(); }
  const state = () => ({ ...st, busy: busy() });
  return { start, cancel, state };
}
