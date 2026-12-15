// 网页推送（Web Push）：手机把主界面「添加到主屏幕」后，不用装别的 App 就能收到系统通知（iPhone 要 iOS 16.4 以上）。
// 只用 Node 自带的 crypto：VAPID 签名（RFC 8292）+ 内容加密 aes128gcm（RFC 8291）。推送经浏览器厂商的推送服务器
// （苹果 / 谷歌 / Mozilla）转发，内容是加密的，它们看不到。
// 存在 <data>/webpush.json：{ vapid: { pub, jwk }, subs: [{ endpoint, keys: { p256dh, auth }, name, at }] }
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { tr } from './i18n.js';

const b64u = b => Buffer.from(b).toString('base64url');
const unb64u = s => Buffer.from(String(s), 'base64url');

// 加密一条消息给某个订阅（RFC 8291）
export function encrypt(sub, payload, test = {}) { // test：固定的临时私钥和 salt，只给核对 RFC 示例用
  const uaPub = unb64u(sub.keys.p256dh), auth = unb64u(sub.keys.auth);
  const ecdh = crypto.createECDH('prime256v1');
  if (test.asPrivate) ecdh.setPrivateKey(unb64u(test.asPrivate));
  const asPub = test.asPrivate ? ecdh.getPublicKey() : ecdh.generateKeys();
  const shared = ecdh.computeSecret(uaPub);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, auth, Buffer.concat([Buffer.from('WebPush: info\0'), uaPub, asPub]), 32));
  const salt = test.salt ? unb64u(test.salt) : crypto.randomBytes(16);
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([c.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const head = Buffer.alloc(21); salt.copy(head, 0); head.writeUInt32BE(4096, 16); head[20] = asPub.length;
  return Buffer.concat([head, asPub, body]);
}

export function createWebPush({ dataDir, contact = () => '', log = () => {} }) {
  const FILE = path.join(dataDir, 'webpush.json');
  let st = { vapid: null, subs: [] };
  try { st = { ...st, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch { /* 第一次用 */ }
  const save = () => { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(st, null, 2)); };
  if (!st.vapid) { // 这台服务器的推送身份（第一次用时生成，之后不变；换了的话手机要重新点一次允许）
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const jwk = privateKey.export({ format: 'jwk' });
    st.vapid = { pub: b64u(Buffer.concat([Buffer.from([4]), unb64u(jwk.x), unb64u(jwk.y)])), jwk };
    void publicKey; save();
  }
  const key = crypto.createPrivateKey({ key: st.vapid.jwk, format: 'jwk' });

  function vapidAuth(endpoint) {
    const aud = new URL(endpoint).origin;
    const sub = contact() || 'mailto:noreply@example.com';
    const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
    const claims = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub }));
    const sig = crypto.sign('sha256', Buffer.from(`${head}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
    return `vapid t=${head}.${claims}.${b64u(sig)}, k=${st.vapid.pub}`;
  }

  async function sendOne(s, msg, urgent) {
    try {
      const r = await fetch(s.endpoint, {
        method: 'POST', signal: AbortSignal.timeout(15000),
        headers: { 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '86400', urgency: urgent ? 'high' : 'normal', authorization: vapidAuth(s.endpoint) },
        body: encrypt(s, JSON.stringify(msg)),
      });
      if (r.status === 404 || r.status === 410) return 'gone'; // 这个设备取消了 / 删掉了主屏幕图标
      if (!r.ok) { log(`网页推送失败（${s.name || '设备'}）：HTTP ${r.status} ${(await r.text().catch(() => '')).slice(0, 200)}`); return false; }
      return true;
    } catch (e) { log(`网页推送失败（${s.name || '设备'}）：${e.message}`); return false; }
  }

  return {
    publicKey: () => st.vapid.pub,
    count: () => st.subs.length,
    devices: () => st.subs.map(s => ({ name: s.name, at: s.at, id: s.endpoint.slice(-12) })),
    has: endpoint => st.subs.some(s => s.endpoint === endpoint),
    subscribe(sub, name) {
      if (!sub?.endpoint || !/^https:\/\//.test(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) throw new Error(tr('订阅信息不完整', 'Incomplete subscription info'));
      st.subs = st.subs.filter(s => s.endpoint !== sub.endpoint);
      st.subs.push({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, name: String(name || tr('设备', 'Device')).slice(0, 60), at: Date.now() });
      save();
    },
    unsubscribe(endpoint) { const n = st.subs.length; st.subs = st.subs.filter(s => s.endpoint !== endpoint); if (st.subs.length !== n) save(); },
    // 发给所有订阅了的设备；msg = { title, body, url, tag }。返回发成功了几个
    async send(msg, { urgent = false } = {}) {
      const res = await Promise.all(st.subs.map(s => sendOne(s, msg, urgent).then(r => [s, r])));
      const gone = res.filter(([, r]) => r === 'gone').map(([s]) => s.endpoint);
      if (gone.length) { st.subs = st.subs.filter(s => !gone.includes(s.endpoint)); save(); log(`${gone.length} 个设备已经不再接收（取消了通知或删了主屏幕图标），不再往那里推`); }
      return res.filter(([, r]) => r === true).length;
    },
  };
}
