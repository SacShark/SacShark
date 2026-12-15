// 外网访问（不装 Tailscale 也能用手机连）：Cloudflare 临时隧道 + 扫码配对。
//
// - 隧道进来的请求走一个单独的本机端口（随机端口，只给 cloudflared 用），服务端据此认出"这是外网来的"，
//   一律要配对过的设备钥匙（cookie）；没配对的只能看到"请扫码配对"的页面。
// - 临时隧道不用注册账号，但每次启动地址都会变（Cloudflare 说这是给测试用的），所以电脑或服务重启后要重新扫码。
// - cloudflared 是 Cloudflare 官方程序（Apache-2.0）：电脑上有就用现成的，没有就第一次开启时从官方 GitHub 下载。

import fs from 'node:fs';
import { rmx } from './fsx.js';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { tr } from './i18n.js';

const IS_WIN = process.platform === 'win32';
const DL = {
  'win32-x64': 'cloudflared-windows-amd64.exe',
  'win32-arm64': 'cloudflared-windows-amd64.exe',
  'linux-x64': 'cloudflared-linux-amd64',
  'linux-arm64': 'cloudflared-linux-arm64',
  'darwin-x64': 'cloudflared-darwin-amd64.tgz',
  'darwin-arm64': 'cloudflared-darwin-arm64.tgz',
};
const DL_BASE = process.env.AGENT_DESK_CLOUDFLARED_URL || 'https://github.com/cloudflare/cloudflared/releases/latest/download/';   // 测试时可以指到本机
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');

export function createTunnel({ dataDir, handler, upgrade, log = () => {}, onChange = () => {}, isCN = async () => false, waits = [5, 10, 20, 40, 60] }) {
  const dir = path.join(dataDir, 'tunnel');
  fs.mkdirSync(dir, { recursive: true });
  const DEV_FILE = path.join(dir, 'devices.json');
  const exeLocal = path.join(dir, IS_WIN ? 'cloudflared.exe' : 'cloudflared');

  let state = 'off', msg = '', url = '', proc = null, gatePort = 0, wantOn = false, retry = 0, retryT = null, busy = false;
  // 国内直连 Cloudflare 和 GitHub 常常前一两次超时、多等一会儿就能连上：没连上之前自动重试，只提示「请多等一会儿」，不当成出错
  let cn = false, fails = 0, since = 0;
  const giveUp = 8;              // 连续这么多次都没连上，才说「一直连不上」（之后仍每分钟重试）
  let pair = null;               // { long, short, until, tries }
  let devices = [];
  try { devices = JSON.parse(fs.readFileSync(DEV_FILE, 'utf8')); } catch { devices = []; }
  const saveDevices = () => fs.writeFileSync(DEV_FILE, JSON.stringify(devices, null, 2));
  const set = (s, m = '') => { state = s; msg = m; onChange(info()); };

  // 只给 cloudflared 用的入口：这里进来的请求都标成"外网"
  const gate = http.createServer((req, res) => { req.viaTunnel = true; handler(req, res); });
  gate.on('upgrade', (req, socket, head) => { req.viaTunnel = true; upgrade(req, socket, head); });
  const gateReady = new Promise(r => gate.listen(0, '127.0.0.1', () => { gatePort = gate.address().port; r(); }));

  function findExe() {
    if (fs.existsSync(exeLocal)) return Promise.resolve(exeLocal);
    return new Promise(r => execFile(IS_WIN ? 'where' : 'which', ['cloudflared'], { windowsHide: true, timeout: 5000 }, (e, out) => r(e ? null : String(out).split(/\r?\n/)[0].trim() || null)));
  }
  const mb = n => (n / 1048576).toFixed(0);
  // 下载一个文件到内存：30 秒没有新数据就断开重连，从断的地方接着下（先记住跳转后的真实版本地址，免得重连时版本变了拼错）
  async function getFile(url, onProgress) {
    let parts = [], got = 0, total = 0, at = 0, src = '';
    for (let i = 0; ; i++) {
      const ac = new AbortController(); let t = setTimeout(() => ac.abort(), 30e3);
      try {
        if (!src) {
          const r0 = await fetch(url, { redirect: 'manual', signal: ac.signal });
          src = r0.status >= 300 && r0.status < 400 && r0.headers.get('location') ? new URL(r0.headers.get('location'), url).href : url;
          r0.body?.cancel().catch(() => {});
        }
        const r = await fetch(src, { signal: ac.signal, headers: got ? { range: `bytes=${got}-` } : {} });
        if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { fatal: r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429 });
        if (got && r.status !== 206) { parts = []; got = 0; }
        total = got + (Number(r.headers.get('content-length')) || 0);
        for await (const c of r.body) {
          clearTimeout(t); t = setTimeout(() => ac.abort(), 30e3);
          if (!wantOn) throw Object.assign(new Error('off'), { off: true });
          parts.push(c); got += c.length; i = 0;
          if (Date.now() - at > 700) { at = Date.now(); onProgress(got, total); }
        }
        if (total && got < total) throw new Error('incomplete');
        return Buffer.concat(parts);
      } catch (e) {
        if (e.off || !wantOn) throw Object.assign(new Error('off'), { off: true });
        if (e.fatal || i >= giveUp) throw Object.assign(new Error(tr(`隧道程序下载失败（${e.cause?.code || e.message}），1 分钟后自动重试`, `Couldn't download the tunnel program (${e.cause?.code || e.message}). Retrying in a minute`)), { again: true });
        log(`下载隧道程序断了（${e.cause?.code || e.message}），${mb(got)} MB 处接着下`);
        await new Promise(r => setTimeout(r, waits[Math.min(i, waits.length - 1)] * 1000));
      } finally { clearTimeout(t); }
    }
  }
  async function download() {
    const name = DL[`${process.platform}-${process.arch}`];
    if (!name) throw new Error(tr(`当前系统（${process.platform}-${process.arch}）暂无可用的 cloudflared`, `No cloudflared build is available for this system (${process.platform}-${process.arch})`));
    set('downloading', tr('首次开启，正在从 Cloudflare 官方下载隧道程序（约 50MB）…', 'First-time setup: downloading the tunnel program from Cloudflare (about 50 MB)…'));
    const buf = await getFile(`${DL_BASE}${name}`, (got, total) => set('downloading', tr(`首次开启，正在从 Cloudflare 官方下载隧道程序：${mb(got)}${total ? ` / ${mb(total)}` : ''} MB`, `First-time setup: downloading the tunnel program from Cloudflare: ${mb(got)}${total ? ` / ${mb(total)}` : ''} MB`)));
    if (name.endsWith('.tgz')) {
      const tgz = exeLocal + '.tgz';
      fs.writeFileSync(tgz, buf);
      await new Promise((ok, bad) => execFile('tar', ['-xzf', tgz, '-C', dir], e => (e ? bad(e) : ok())));
      rmx(tgz);
    } else fs.writeFileSync(exeLocal + '.part', buf), fs.renameSync(exeLocal + '.part', exeLocal);
    if (!IS_WIN) fs.chmodSync(exeLocal, 0o755);
    return exeLocal;
  }

  async function start() {
    wantOn = true; clearTimeout(retryT);
    if (proc) return;
    if (busy) { if (state === 'off') set('starting', tr('正在生成二维码…', 'Generating QR code…')); return; }   // 上一次还没停干净（比如正在下载）：它会接着做
    busy = true; since ||= Date.now();
    if (!fails) set('starting', tr('正在生成二维码…', 'Generating QR code…'));
    isCN().then(v => { if (v !== cn) { cn = v; onChange(info()); } }, () => {});
    try {
      await gateReady;
      let exe = await findExe();
      if (!exe) exe = await download();
      if (!wantOn) return;
      if (!fails) set('starting', tr('正在生成二维码…', 'Generating QR code…'));
      url = '';
      // --protocol http2：只用 TCP 往外连 Cloudflare。默认的 QUIC 会在本机所有网卡上开一个 UDP 端口，
      // Windows 会因此弹出需要管理员权限的防火墙提示（其实用不上：通道只往外连）；国内网络下 QUIC 也常被限速或拦截。
      const p = spawn(exe, ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', `http://127.0.0.1:${gatePort}`], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      proc = p;
      // 拿到地址后还要等通道真的接通（Registered tunnel connection）才放出二维码，不然手机扫了打不开。
      // 连接超时的报错里带着 https://api.trycloudflare.com/tunnel，不能当成地址
      let got = '', up = false, buf = '', why = '';
      const onLine = l => {
        if (proc !== p) return;
        const m = l.match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/);
        if (m && !got) { got = m[0]; set('starting', tr('地址已拿到，正在接通…', 'Got the address. Connecting…')); }
        if (/\bERR\b|failed|error/i.test(l)) why = l.replace(/^\S+Z\s+/, '').slice(0, 200);
        if (!up && got && /Registered tunnel connection/i.test(l)) { up = true; url = got; retry = fails = 0; since = 0; newPair(); set('on'); log(`外网访问：${url}`); }
      };
      const onData = d => { buf += d; const ls = buf.split(/\r?\n/); buf = ls.pop().slice(-4000); ls.forEach(onLine); };
      p.stdout.on('data', onData); p.stderr.on('data', onData);
      p.on('error', e => { log(`隧道程序起不来：${e.message}`); if (proc === p && p.pid == null) { proc = null; set('error', tr(`启动失败：${e.message}`, `Couldn't start: ${e.message}`)); } });
      p.on('exit', code => {
        if (proc !== p) return;
        if (buf) onLine(buf);
        proc = null; url = ''; pair = null;
        if (!wantOn) return set('off');
        if (!up) {   // 还没连上过：自动重试。Cloudflare 说太频繁（429）就多歇一会儿
          fails++; since ||= Date.now();
          const wait = Math.max(/\b429\b/.test(why) ? 30 : 0, waits[Math.min(fails - 1, waits.length - 1)]);
          log(`隧道第 ${fails} 次没连上（${code}）：${why || '没有说明'}；${wait} 秒后重试`);
          if (fails >= giveUp) set('error', tr('一直连不上 Cloudflare，仍会每分钟自动重试。可以检查网络，或改用下方的 Tailscale。', "Still can't reach Cloudflare. It keeps retrying every minute. Check your network, or use Tailscale (below) instead."));
          else set('starting', tr(`暂时没连上 Cloudflare，正在自动重试（第 ${fails + 1} 次）…`, `Couldn't reach Cloudflare yet. Retrying (attempt ${fails + 1})…`));
          retryT = setTimeout(start, wait * 1000);
          return;
        }
        // 掉线了：等一会儿自动重连（地址会变）
        const wait = Math.min(60, 5 * 2 ** retry++);
        set('error', tr(`隧道已断开（${code}），将在 ${wait} 秒后重连。重连后地址会变化，需要重新扫码`, `Tunnel disconnected (${code}). Reconnecting in ${wait} s. The address will change, so you'll need to scan again.`));
        retryT = setTimeout(start, wait * 1000);
      });
    } catch (e) {
      proc = null;
      if (e.off) { if (wantOn) retryT = setTimeout(start, 0); }   // 中途关掉又打开：重新来
      else if (wantOn) { set('error', e.again ? e.message : tr(`启动失败：${e.message || e}`, `Couldn't start: ${e.message || e}`)); if (e.again) retryT = setTimeout(start, 60e3); }
    } finally { busy = false; }
  }
  function stop() {
    wantOn = false; clearTimeout(retryT); fails = retry = since = 0;
    const p = proc; proc = null; url = ''; pair = null;
    if (p) try { p.kill(); } catch { /* ignore */ }
    set('off');
  }

  // 配对码：二维码里是长码（猜不到），旁边显示 6 位短码（手动输入用，10 分钟有效、错 5 次作废）。
  // 二维码网址的 # 后面还带一把这台手机专用的钥匙（key）：# 后面的部分浏览器不会发给服务器，Cloudflare 看不到；
  // 传文件时用它端到端加密。手动输入短码配对的设备没有钥匙，传文件前要用户确认。
  function newPair() {
    pair = { key: crypto.randomBytes(32).toString('base64url'), long: crypto.randomBytes(18).toString('base64url'), short: String(crypto.randomInt(0, 1e6)).padStart(6, '0'), until: Date.now() + 10 * 60e3, tries: 0 };
    return pair;
  }
  function currentPair() {
    if (!url) return null;
    if (!pair || Date.now() > pair.until || pair.tries >= 5) newPair();
    return pair;
  }
  function tryPair(code) {
    const p = pair;
    if (!p || Date.now() > p.until || p.tries >= 5) return false;
    const c = String(code || '').trim();
    if (c && (c === p.long || c === p.short)) { pair = null; return { key: c === p.long ? p.key : '' }; }   // 用过就换新的；扫码配对的才有钥匙
    p.tries++;
    return false;
  }
  function issueDevice(name, key = '') {
    const token = crypto.randomBytes(32).toString('base64url');
    devices.push({ id: sha(token), name: String(name || tr('设备', 'Device')).slice(0, 60), created: Date.now(), seen: Date.now(), ...(key ? { key } : {}) });
    // 太久没用的（30 天）顺手清掉：地址每次都变，老钥匙本来也用不上
    devices = devices.filter(d => Date.now() - (d.seen || d.created) < 30 * 86400e3).slice(-50);
    saveDevices();
    return token;
  }
  function checkDevice(token) {
    if (!token) return false;
    const id = sha(token);
    const d = devices.find(x => x.id === id);
    if (!d) return false;
    if (Date.now() - (d.seen || 0) > 3600e3) { d.seen = Date.now(); saveDevices(); }
    return true;
  }
  // 这台设备的传文件钥匙（没有就是空字符串）
  function deviceKey(token) { const d = token && devices.find(x => x.id === sha(token)); return (d && d.key) || ''; }
  function revokeAll() { devices = []; saveDevices(); pair = null; onChange(info()); }

  // hint：还在连的时候给用户看的话。国内直接提示多等一会儿；别的地方等久了（20 秒）才说
  function hint() {
    if (state !== 'starting' && state !== 'downloading') return '';
    if (cn) return tr('国内网络连接 Cloudflare 较慢，前一两次常常连不上，请多等一会儿，不用重复点。', 'Connecting to Cloudflare from mainland China is slow and often fails the first time or two. Please wait a little longer; no need to tap again.');
    return since && Date.now() - since > 20e3 ? tr('比平时慢一些，请再等一会儿。', 'This is taking longer than usual. Please wait a bit more.') : '';
  }
  function info() { return { state, msg, hint: hint(), cn, url, on: wantOn, devices: devices.length }; }

  return {
    start, stop, info, currentPair, tryPair, issueDevice, checkDevice, deviceKey, revokeAll,
    get host() { return url ? url.replace(/^https:\/\//, '') : ''; },
    close() { stop(); try { gate.close(); } catch { /* ignore */ } },
  };
}
