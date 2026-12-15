// 地区判断：Claude Code 只在 Anthropic 支持的国家和地区提供服务。
// 系统语言是中文，或者 IPv4 / IPv6 任一个归属中国大陆或港澳 → 不自动用本机的 Claude Code；用户手动选它时先提醒风险。
// 查 IP：分别连 Cloudflare 的 IPv4 地址（1.1.1.1）和 IPv6 地址，看 /cdn-cgi/trace 的国家代码；IPv4 查不到时退到国内可访问的 myip.ipip.net。
// 有系统代理就走代理（和这台电脑上其它程序访问外网的出口一致）。
// 结果缓存 6 小时。测试可用 AGENT_DESK_REGION_TEST="CN,"（逗号前是 IPv4 的国家，后面是 IPv6）
import https from 'node:https';
import http from 'node:http';
import tls from 'node:tls';
import net from 'node:net';
import { execFile } from 'node:child_process';
import { systemLang, tr } from './i18n.js';

const FLAG = new Set(['CN', 'HK', 'MO']);
let cache = null;

// 系统代理（企业网络常常只能走代理）：环境变量 HTTPS_PROXY / HTTP_PROXY → Windows「Internet 选项」→ macOS 网络设置。
// 只支持 HTTP 代理（Clash、企业代理都是）；只配了 PAC 脚本或 SOCKS 的按直连处理
function sh(cmd, args) { return new Promise(r => execFile(cmd, args, { timeout: 4000, windowsHide: true }, (e, out) => r(e ? '' : String(out)))); }
function parseHostPort(v) {
  const m = /^(?:https?:\/\/)?(?:[^@/]*@)?(\[[^\]]+\]|[^:/]+):(\d+)/i.exec(String(v || '').trim());
  return m ? { host: m[1].replace(/^\[|\]$/g, ''), port: Number(m[2]) } : null;
}
async function systemProxy() {
  const env = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || '';
  if (env && /^https?:\/\//i.test(env)) return parseHostPort(env);
  if (process.platform === 'win32') {
    const out = await sh('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings']);
    if (!/ProxyEnable\s+REG_DWORD\s+0x1/i.test(out)) return null;
    const srv = /ProxyServer\s+REG_SZ\s+(\S+)/i.exec(out)?.[1] || '';
    const part = srv.includes('=') ? (/(?:^|;)https=([^;]+)/i.exec(srv) || /(?:^|;)http=([^;]+)/i.exec(srv))?.[1] : srv;
    return parseHostPort(part);
  }
  if (process.platform === 'darwin') {
    const out = await sh('scutil', ['--proxy']);
    for (const k of ['HTTPS', 'HTTP']) {
      if (new RegExp(`${k}Enable\\s*:\\s*1`).test(out)) {
        const host = new RegExp(`${k}Proxy\\s*:\\s*(\\S+)`).exec(out)?.[1], port = new RegExp(`${k}Port\\s*:\\s*(\\d+)`).exec(out)?.[1];
        if (host && port) return { host, port: Number(port) };
      }
    }
  }
  return null;
}

// GET https://host/path：有代理走代理（CONNECT 隧道），没有就直连。host 可以是 IP（v4 / v6），用来强制走那一族
function get(host, path, proxy, ms = 4000) {
  return new Promise(res => {
    let done = false, sock = null;
    const end = v => { if (done) return; done = true; clearTimeout(t); try { sock?.destroy(); } catch {} res(v); };
    const t = setTimeout(() => end(''), ms);
    const hostHdr = net.isIPv6(host) ? `[${host}]` : host;
    const onTls = ts => {
      sock = ts; let b = '';
      ts.setEncoding('utf8');
      ts.on('data', d => { b += d; if (b.length > 8192) end(b); });
      ts.on('end', () => end(b)); ts.on('error', () => end(b));
      ts.write(`GET ${path} HTTP/1.1\r\nHost: ${hostHdr}\r\nUser-Agent: Mozilla/5.0\r\nAccept: */*\r\nConnection: close\r\n\r\n`);
    };
    const tlsOpts = { host, ...(net.isIP(host) ? {} : { servername: host }) };
    if (!proxy) {
      const ts = tls.connect({ ...tlsOpts, port: 443 }, () => onTls(ts));
      ts.on('error', () => end(''));
      return;
    }
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'CONNECT', path: `${hostHdr}:443`, headers: { host: `${hostHdr}:443` } });
    req.on('connect', (r, s) => {
      sock = s;
      if (r.statusCode !== 200) return end('');
      const ts = tls.connect({ ...tlsOpts, socket: s }, () => onTls(ts));
      ts.on('error', () => end(''));
    });
    req.on('error', () => end(''));
    req.end();
  });
}
async function country(family, proxy) {
  // Cloudflare 的 IPv4 / IPv6 地址直接连：IPv4 查出来的就是 IPv4 出口，IPv6 同理（走代理时就是代理的出口）
  const t = await get(family === 4 ? '1.1.1.1' : '2606:4700:4700::1111', '/cdn-cgi/trace', proxy);
  const loc = /^loc=([A-Z]{2})\r?$/m.exec(t)?.[1];
  if (loc) return loc;
  if (family === 4) {   // Cloudflare 在国内偶尔连不上，退到国内的 myip.ipip.net（只有 IPv4）
    const t2 = await get('myip.ipip.net', '/', proxy);
    const m = /来自于：\s*(\S+)/.exec(t2);
    if (m) return m[1] === '中国' ? (/香港/.test(t2) ? 'HK' : /澳门/.test(t2) ? 'MO' : /台湾/.test(t2) ? 'TW' : 'CN') : 'XX';
  }
  return null;
}

export async function regionInfo({ fresh = false } = {}) {
  if (!fresh && cache && Date.now() - cache.at < 6 * 3600e3) return cache;
  let ip4, ip6;
  let proxy = null;
  if (process.env.AGENT_DESK_REGION_TEST !== undefined) [ip4, ip6] = process.env.AGENT_DESK_REGION_TEST.split(',').map(x => x || null);
  else { proxy = await systemProxy().catch(() => null); [ip4, ip6] = await Promise.all([country(4, proxy), country(6, proxy)]); }
  const zh = systemLang() === 'zh';
  const reasons = [];
  if (FLAG.has(ip4)) reasons.push(tr('IPv4 地址在中国', 'your IPv4 address is in China'));
  if (FLAG.has(ip6)) reasons.push(tr('IPv6 地址在中国', 'your IPv6 address is in China'));
  if (zh) reasons.push(tr('系统语言为中文', 'the system language is Chinese'));
  cache = { at: Date.now(), ip4, ip6, proxy: proxy ? `${proxy.host}:${proxy.port}` : null, zh, flag: reasons.length > 0, reasons };
  return cache;
}

// 这台电脑直接上网（不走代理）时在不在中国大陆：只用来决定要不要提示「国内网络可能要多等一会儿」。
// 天气、云图、二维码通道都是直连的，所以这里也查直连的出口；查不到就按系统时区猜。结果缓存 6 小时
let direct = null;
export function directCN() {
  if (direct && Date.now() - direct.at < 6 * 3600e3) return direct.p;
  const tz = () => /^Asia\/(Shanghai|Urumqi|Chongqing|Harbin|Kashgar)$|^PRC$/.test(Intl.DateTimeFormat().resolvedOptions().timeZone || '');
  const p = (async () => {
    if (process.env.AGENT_DESK_REGION_TEST !== undefined) return process.env.AGENT_DESK_REGION_TEST.split(',')[0] === 'CN';
    const c = cache && !cache.proxy && cache.ip4 && Date.now() - cache.at < 6 * 3600e3 ? cache.ip4 : await country(4, null).catch(() => null);
    return c ? c === 'CN' : tz();
  })().catch(() => tz());
  direct = { at: Date.now(), p };
  return p;
}

export function netNote() {
  return tr('Claude Code 是从运行 SacShark 的这台电脑访问 Anthropic 的：这台电脑需要处在合规、稳定的网络环境里（位于 Anthropic 支持的国家和地区，IPv4 和 IPv6 都算）。用手机远程访问时，手机在哪、用什么网络都不受影响。',
    'Claude Code reaches Anthropic from the computer running SacShark, so that computer needs a compliant, stable network (in a country or region Anthropic supports; this applies to both IPv4 and IPv6). Phones that connect remotely are not affected, wherever they are and whatever network they use.');
}
export function regionWarn(r) {
  const why = r.reasons.join(tr('、', ', '));
  return tr(`检测到${why}。Claude Code 只在 Anthropic 支持的国家和地区提供服务，在不支持的地区使用，可能导致账号被封禁。`,
    `Detected that ${why}. Claude Code is only offered in countries and regions Anthropic supports; using it from an unsupported region may get your account banned.`);
}

const ISSUER = process.env.AGENT_DESK_OPENAI_AUTH || 'https://auth.openai.com';   // 环境变量只给测试用
// 不在 OpenAI 支持列表里的主要地区（12-15 核对 https://developers.openai.com/api/docs/supported-countries ，官方只给支持的、不给不支持的）
const BLOCKED = new Set(['CN', 'HK', 'MO', 'RU', 'BY', 'IR', 'KP', 'CU', 'SY', 'VE']);
// 登录入口显不显示：OpenAI 的登录服务器看到的国家。连不上 = 不显示。other：我们自己查的 IPv4 / IPv6 归属，有一个在不支持的地区也算
export async function reachable(other = []) {
  let loc = '';
  try { loc = (/^loc=([A-Z]{2})\r?$/m.exec(await (await fetch(`${ISSUER}/cdn-cgi/trace`, { signal: AbortSignal.timeout(6000) })).text()) || [])[1] || ''; } catch { /* 连不上 */ }
  if (!loc) return { ok: false, why: 'offline', loc };
  return [loc, ...other].some(x => BLOCKED.has(x)) ? { ok: false, why: 'region', loc } : { ok: true, loc };
}
