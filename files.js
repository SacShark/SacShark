// 手机 ⇄ 电脑传文件。
// 电脑 → 手机：助手在回复末尾写 <file>完整路径</file>，这里登记一个 24 小时有效的链接（/f/<token>），聊天里显示成文件卡片。
// 手机 → 电脑：页面上点 📎 选文件，流式上传到「下载」文件夹里的「<产品名> 收到的文件」。
// 两个方向都记一条记录（<数据目录>/files.json，最近 300 条）：链接过期了，用户说"那个文件再发一下"，助手能从记录里找到路径重新发。
// 链接只能从已配对的设备打开（外网访问的鉴权在 server.js 里，/f/ 跟其他页面一样要过）。密码密钥类文件不许发。
import fs from 'node:fs';
import { rmx } from './fsx.js';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { tr } from './i18n.js';
import { APP_NAME } from './brand.js';

const TTL = 24 * 3600e3;
const MAX_OUT = 2 * 1024 ** 3;   // 发出去的文件最大 2GB
const MAX_IN = 2 * 1024 ** 3;    // 收到的文件最大 2GB
const KEEP = 300;
// 端到端加密（走 Cloudflare 公共通道时用）：AES-256-GCM，格式 = 12 字节 IV + 密文 + 16 字节校验码，跟浏览器 WebCrypto 的格式一致。
// 手机要在内存里整个解密，所以只对 200MB 以内的文件做；更大的要用户确认后明文传。
export const E2E_MAX = 200 * 1024 ** 2;
const keyBuf = k => { const b = Buffer.from(String(k || ''), 'base64url'); if (b.length !== 32) throw new Error('bad key'); return b; };
const MIME = {
  '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.heic': 'image/heic', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.csv': 'text/csv; charset=utf-8',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.zip': 'application/zip',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
// 能在浏览器里直接打开看的（其余的点"打开"也是下载）
const INLINE = /^(image\/(png|jpeg|gif|webp)|application\/pdf|text\/plain|video\/mp4|audio\/)/;

export const mimeOf = p => MIME[path.extname(p).toLowerCase()] || 'application/octet-stream';
export const sizeText = n => n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(0)} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(2)} GB`;

// 系统的「下载」文件夹（Windows 上可能被挪到别处，比如 D:\下载，按系统设置找）
let downloadsDir = null;
function findDownloads() {
  if (downloadsDir) return Promise.resolve(downloadsDir);
  const fallback = path.join(process.env.USERPROFILE || process.env.HOME || '.', 'Downloads');
  if (process.platform !== 'win32') return Promise.resolve(downloadsDir = fallback);
  return new Promise(resolve => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "[Console]::OutputEncoding=[Text.Encoding]::UTF8; (New-Object -ComObject Shell.Application).NameSpace('shell:Downloads').Self.Path"],
    { timeout: 15000, windowsHide: true, encoding: 'utf8' }, (err, out) => {
      const p = String(out || '').trim();
      resolve(downloadsDir = !err && p && fs.existsSync(p) ? p : fallback);
    });
  });
}

export function createFiles({ dataDir, inboxDir = '', isSensitive = () => false, log = () => {} }) {
  const file = path.join(dataDir, 'files.json');
  let items = [];
  try { items = JSON.parse(fs.readFileSync(file, 'utf8')).items || []; } catch { /* 第一次 */ }
  const save = () => { items = items.slice(-KEEP); fs.writeFile(file, JSON.stringify({ items }, null, 1), () => {}); };
  findDownloads();

  const pub = r => ({ token: r.token, dir: r.dir, name: r.name, size: r.size, sizeText: sizeText(r.size), mime: r.mime, at: r.at, exp: r.exp,
    url: `/f/${r.token}`, inline: INLINE.test(r.mime), where: r.dir === 'in' ? r.path : undefined });

  // 电脑 → 手机：登记一个链接
  function share(p) {
    p = path.resolve(String(p || '').trim().replace(/^["']|["']$/g, ''));
    if (isSensitive(p)) throw new Error(tr('这是密码、密钥类文件，不能发送', "That's a password or key file and can't be sent"));
    let st;
    try { st = fs.statSync(p); } catch { throw new Error(tr(`找不到文件：${p}`, `File not found: ${p}`)); }
    if (!st.isFile()) throw new Error(tr(`这是文件夹，不是文件：${p}`, `That's a folder, not a file: ${p}`));
    if (st.size > MAX_OUT) throw new Error(tr(`文件太大（${sizeText(st.size)}），最大 2 GB`, `The file is too large (${sizeText(st.size)}). The limit is 2 GB`));
    const r = { token: crypto.randomBytes(16).toString('hex'), dir: 'out', path: p, name: path.basename(p), size: st.size, mime: mimeOf(p), at: Date.now(), exp: Date.now() + TTL };
    items.push(r); save();
    log(`发送文件：${r.name}（${sizeText(r.size)}）`);
    return pub(r);
  }

  // 手机 → 电脑：流式写进「下载/<产品名> 收到的文件」，同名就加 (2)、(3)
  async function receive(req, rawName, { key = '' } = {}) {
    let name = path.basename(String(rawName || '').replace(/[\\/]/g, '_')).replace(/[<>:"|?*\x00-\x1f]/g, '_').trim().slice(0, 150) || 'file';
    if (/^\.+$/.test(name)) name = 'file';
    const dir = inboxDir || path.join(await findDownloads(), tr(`${APP_NAME} 收到的文件`, `${APP_NAME} received files`));
    fs.mkdirSync(dir, { recursive: true });
    const ext = path.extname(name), stem = name.slice(0, name.length - ext.length);
    let dest = path.join(dir, name);
    for (let i = 2; fs.existsSync(dest); i++) dest = path.join(dir, `${stem} (${i})${ext}`);
    const tmp = dest + '.part';
    let n = 0;
    if (key) {   // 手机上加密过的：收齐（最多 200MB）再解密，校验不过就不保存
      const bufs = [];
      await new Promise((resolve, reject) => {
        req.on('data', c => { n += c.length; if (n > E2E_MAX + 28) { req.destroy(); reject(new Error(tr('文件超过 200 MB，无法加密传输', 'The file is over 200 MB and can\'t be sent encrypted'))); } else bufs.push(c); });
        req.on('end', resolve); req.on('aborted', () => reject(new Error(tr('上传中断', 'The upload was interrupted'))));
      });
      const all = Buffer.concat(bufs);
      if (all.length < 28) throw new Error(tr('上传的数据不完整', 'The upload is incomplete'));
      let plain;
      try {
        const d = crypto.createDecipheriv('aes-256-gcm', keyBuf(key), all.subarray(0, 12));
        d.setAuthTag(all.subarray(all.length - 16));
        plain = Buffer.concat([d.update(all.subarray(12, all.length - 16)), d.final()]);
      } catch { throw new Error(tr('解密失败：这台手机的钥匙不对，请重新扫码配对', 'Decryption failed: this phone has the wrong key. Scan the QR code to pair again')); }
      fs.writeFileSync(dest, plain); n = plain.length;
    } else await new Promise((resolve, reject) => {
      const out = fs.createWriteStream(tmp);
      req.on('data', c => { n += c.length; if (n > MAX_IN) { req.destroy(); out.destroy(); reject(new Error(tr('文件太大，最大 2 GB', 'The file is too large. The limit is 2 GB'))); } });
      req.on('aborted', () => { out.destroy(); reject(new Error(tr('上传中断', 'The upload was interrupted'))); });
      req.pipe(out);
      out.on('finish', resolve); out.on('error', reject);
    }).catch(e => { fs.rm(tmp, { force: true }, () => {}); throw e; }).then(() => fs.renameSync(tmp, dest));
    const r = { token: crypto.randomBytes(16).toString('hex'), dir: 'in', path: dest, name: path.basename(dest), size: n, mime: mimeOf(dest), at: Date.now(), exp: Date.now() + TTL };
    items.push(r); save();
    log(`收到文件：${r.name}（${sizeText(n)}）`);
    return pub(r);
  }

  // GET /f/<token>（?dl=1 下载，否则能直接看的就在浏览器里打开）
  function serve(req, res, token, download, { key = '' } = {}) {
    const r = items.find(x => x.token === token);
    const fail = (code, msg) => { res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' }); res.end(msg); };
    if (!r) return fail(404, tr('链接无效', 'Invalid link'));
    if (Date.now() > r.exp) return fail(410, tr('链接已过期（24 小时）。请让助手重新发送。', 'This link has expired (24 hours). Ask the assistant to send it again.'));
    let st;
    try { st = fs.statSync(r.path); } catch { return fail(404, tr('文件已被移动或删除', 'The file has been moved or deleted')); }
    if (key) {   // 加密后发出去：Cloudflare 那里只经过密文
      if (st.size > E2E_MAX) return fail(413, tr('文件超过 200 MB，无法加密传输', 'The file is over 200 MB and can\'t be sent encrypted'));
      const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', keyBuf(key), iv);
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': 12 + st.size + 16, 'cache-control': 'private, no-store' });
      res.write(iv);
      const src = fs.createReadStream(r.path);
      src.on('data', d => { if (!res.write(c.update(d))) { src.pause(); res.once('drain', () => src.resume()); } });
      src.on('end', () => { res.write(c.final()); res.end(c.getAuthTag()); });
      src.on('error', () => res.destroy());
      return;
    }
    const disp = `${download || !INLINE.test(r.mime) ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(r.name)}`;
    res.writeHead(200, { 'content-type': r.mime, 'content-length': st.size, 'content-disposition': disp, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' });
    fs.createReadStream(r.path).pipe(res);
  }

  // 给助手看的最近记录（附在用户这句话前面）：一周内最多 8 条
  function brief() {
    const recent = items.filter(x => Date.now() - x.at < 7 * 86400e3).slice(-8);
    if (!recent.length) return '';
    const t = ms => { const d = new Date(ms); return `${d.getMonth() + 1}-${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
    return recent.map(x => tr(`- ${t(x.at)} ${x.dir === 'out' ? '发给了用户' : '用户发来'}：${x.path}`, `- ${t(x.at)} ${x.dir === 'out' ? 'sent to the user' : 'received from the user'}: ${x.path}`)).join('\n');
  }

  // 收文件的文件夹（「下载」还没查到时先按默认位置给）
  const inboxNow = () => inboxDir || path.join(downloadsDir || path.join(process.env.USERPROFILE || process.env.HOME || '.', 'Downloads'), tr(`${APP_NAME} 收到的文件`, `${APP_NAME} received files`));
  // 页面输入框里的附件：按 token 找回（含完整路径）；用户点 ✕ 拿掉刚传上来、还没发出去的附件时连文件一起删
  const get = tok => { const r = items.find(x => x.token === tok && x.dir === 'in'); return r && fs.existsSync(r.path) ? { ...pub(r), path: r.path } : null; };
  function discard(tok) {
    const r = items.find(x => x.token === tok && x.dir === 'in' && Date.now() - x.at < 3600e3);
    if (!r) return false;
    try { rmx(r.path); } catch (e) { log(`撤销附件时删除失败：${r.name}：${e.code || e.message}`); }
    items = items.filter(x => x !== r); save(); return true;
  }
  return { share, receive, serve, brief, inboxNow, get, discard };
}
