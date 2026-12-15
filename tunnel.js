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
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');

export function createTunnel({ dataDir, handler, upgrade, log = () => {}, onChange = () => {} }) {
  const dir = path.join(dataDir, 'tunnel');
  fs.mkdirSync(dir, { recursive: true });
  const DEV_FILE = path.join(dir, 'devices.json');
  const exeLocal = path.join(dir, IS_WIN ? 'cloudflared.exe' : 'cloudflared');

  let state = 'off', msg = '', url = '', proc = null, gatePort = 0, wantOn = false, retry = 0, retryT = null;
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
  async function download() {
    const name = DL[`${process.platform}-${process.arch}`];
    if (!name) throw new Error(tr(`当前系统（${process.platform}-${process.arch}）暂无可用的 cloudflared`, `No cloudflared build is available for this system (${process.platform}-${process.arch})`));
    set('downloading', tr('首次开启，正在从 Cloudflare 官方下载隧道程序（约 50MB）…', 'First-time setup: downloading the tunnel program from Cloudflare (about 50 MB)…'));
    const r = await fetch(`https://github.com/cloudflare/cloudflared/releases/latest/download/${name}`, { redirect: 'follow' });
    if (!r.ok) throw new Error(tr(`下载失败（HTTP ${r.status}）`, `Download failed (HTTP ${r.status})`));
    const buf = Buffer.from(await r.arrayBuffer());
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
    set('starting', tr('正在生成二维码…', 'Generating QR code…'));
    try {
      await gateReady;
      let exe = await findExe();
      if (!exe) exe = await download();
      if (!wantOn) return;
      set('starting', tr('正在生成二维码…', 'Generating QR code…'));
      url = '';
      // --protocol http2：只用 TCP 往外连 Cloudflare。默认的 QUIC 会在本机所有网卡上开一个 UDP 端口，
      // Windows 会因此弹出需要管理员权限的防火墙提示（其实用不上：通道只往外连）；国内网络下 QUIC 也常被限速或拦截。
      const p = spawn(exe, ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', `http://127.0.0.1:${gatePort}`], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      proc = p;
      const onData = d => {
        const m = String(d).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
        if (m && !url) { url = m[0]; retry = 0; newPair(); set('on'); log(`外网访问：${url}`); }
      };
      p.stdout.on('data', onData); p.stderr.on('data', onData);
      p.on('error', e => { log(`隧道程序起不来：${e.message}`); });
      p.on('exit', code => {
        if (proc !== p) return;
        proc = null; url = ''; pair = null;
        if (!wantOn) return set('off');
        // 掉线了：等一会儿自动重连（地址会变）
        const wait = Math.min(60, 5 * 2 ** retry++);
        set('error', tr(`隧道已断开（${code}），将在 ${wait} 秒后重连。重连后地址会变化，需要重新扫码`, `Tunnel disconnected (${code}). Reconnecting in ${wait} s. The address will change, so you'll need to scan again.`));
        retryT = setTimeout(start, wait * 1000);
      });
    } catch (e) {
      proc = null;
      set('error', tr(`启动失败：${e.message || e}`, `Couldn't start: ${e.message || e}`));
    }
  }
  function stop() {
    wantOn = false; clearTimeout(retryT);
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

  function info() { return { state, msg, url, on: wantOn, devices: devices.length }; }

  return {
    start, stop, info, currentPair, tryPair, issueDevice, checkDevice, deviceKey, revokeAll,
    get host() { return url ? url.replace(/^https:\/\//, '') : ''; },
    close() { stop(); try { gate.close(); } catch { /* ignore */ } },
  };
}
