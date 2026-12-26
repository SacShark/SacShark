// 官网接口：只有 POST /api/feedback（软件里和官网上「问题和建议」窗口发来的内容），转成邮件发给开发者。其余请求都是静态文件。
// /api/fb/open、/api/fb/type：有人打开了反馈窗口、开始写了。只回一个空的 204，什么都不存，次数看 Cloudflare 自带的请求统计。
// /api/hear/<角色>-<语言>：有人点了试听，同样只回空的 204。
// 收件人是 feedback@sacshark.com（在 Cloudflare Email Service 的 Destination Addresses 里验证过），再由 Email Routing 转到开发者的邮箱。
// 反馈不存数据库、不写日志内容；发件人的 IP 只用来限流，不写进邮件。
// POST /api/card：领鲨鱼号。只存「发到第几号」、每个活动发了多少枚、哪些预留号已经领走，不存谁领的；IP 只在内存里用来限流。卡的格式见软件里的 card.js。
// 1–99 和几个好记的号是预留的，公开领取从 100 开始；预留号要带领取码（scripts/sign.mjs code 生成），一个码只能用一次。
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, n);   // 留换行，去掉其他控制字符
const line = (s, n) => clean(s, n).replace(/\s+/g, ' ');
const EMAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,24}$/;

async function feedback(req, env) {
  if (req.method !== 'POST') return json({ ok: false, error: 'method' }, 405);
  // 自定义请求头 + 不给跨域许可：别的网页没法借访客的浏览器往这里发
  if (req.headers.get('x-sacshark') !== '1' || !/^application\/json\b/i.test(req.headers.get('content-type') || '')) return json({ ok: false, error: 'bad request' }, 400);
  const ip = req.headers.get('cf-connecting-ip') || '?';
  if (!(await env.PER_IP.limit({ key: ip })).success || !(await env.TOTAL.limit({ key: 'all' })).success) return json({ ok: false, error: 'rate' }, 429);
  if (Number(req.headers.get('content-length')) > 40000) return json({ ok: false, error: 'too large' }, 413);
  const raw = await req.text(); if (raw.length > 40000) return json({ ok: false, error: 'too large' }, 413);
  let b; try { b = JSON.parse(raw); } catch { return json({ ok: false, error: 'bad json' }, 400); }
  const text = clean(b?.text, 5000); if (!text) return json({ ok: false, error: 'empty' }, 400);
  const contact = line(b.contact, 200), info = (Array.isArray(b.info) ? b.info : []).slice(0, 8).map(x => line(x, 120)).filter(Boolean);
  const title = line(text, 60) + (text.length > 60 ? '…' : '');
  const site = b.from === 'site';
  const mail = {
    to: 'feedback@sacshark.com', from: { email: 'app@sacshark.com', name: 'SacShark 反馈' }, subject: `[${site ? '官网反馈' : '反馈'}] ${title}`,
    text: `${text}\n\n--------\n联系方式：${contact || '没留'}\n${info.length ? `${site ? '系统和浏览器' : '版本信息'}：${info.join(' / ')}\n` : ''}来自${site ? '官网' : '软件内'}的「问题和建议」窗口，内容由发送者填写，未经核实。`,
  };
  if (EMAIL.test(contact)) mail.replyTo = contact;   // 留了邮箱的，直接点「回复」就能回给对方
  try { await env.EMAIL.send(mail); return json({ ok: true }); } catch (e) { console.error('send failed', e.code || '', e.message); return json({ ok: false, error: 'send' }, 502); }
}

// 临时页面：文件放在 R2 的 pages/<名字>.html，删掉文件这个网址就自动变回 404，不用再部署官网。
async function page(req, env, name) {
  if (req.method === 'GET' || req.method === 'HEAD') try {
    const r = await fetch(`https://dl.sacshark.com/pages/${name}.html`);
    if (r.ok) return new Response(req.method === 'HEAD' ? null : r.body, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=60', 'x-robots-tag': 'noindex' } });
  } catch (e) { console.error('page failed', name, e.message); }
  return env.ASSETS.fetch(req);
}

// 编号卡：版本 1 字节 | 编号 3 字节 | 领取日期 2 字节（2026-01-01 起第几天）| 徽章数 1 | 留空 1 | 每枚徽章：活动 2 字节 + 日期 2 字节 | 签名 64 字节
const DAY0 = Date.UTC(2026, 0, 1), EVENTS = { 1: [Date.UTC(2026, 11, 20), Date.UTC(2027, 5, 1)] };   // 活动编号 → 什么时候能领。1=2027 跨年：元旦前就装了、晚几个月才更新的人也能领
const b64 = u => btoa(String.fromCharCode(...u)), CARD_TAG = new TextEncoder().encode('sacshark-card-v1\n');
const LUCKY = [520, 666, 888, 1314, 2027, 8888], reserved = n => n < 100 || LUCKY.includes(n);   // 只能在公开发到之前往里加
// 领取码：号码[.第几次补发]-12 位。12 位是用签名钥匙算出来的，官网不用存码
const ABC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
async function codeOf(key, s) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), h = new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode('sacshark-code-v1\n' + s)));
  return [...h.subarray(0, 12)].map(x => ABC[x & 31]).join('');
}
async function readCode(key, s) {
  const m = /^(\d{1,7})(?:\.(\d{1,3}))?-?([0-9A-Z]{12})$/.exec(s.trim().toUpperCase().replace(/[\s-]+/g, '-').replace(/^([\d.]+-)(.*)$/, (_, a, b) => a + b.replace(/-/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')));
  if (!m) return null; const no = +m[1], rev = +(m[2] || 1); if (no < 1 || rev < 1 || !reserved(no)) return null;
  const want = await codeOf(key, no + '.' + rev); let d = 0; for (let i = 0; i < 12; i++) d |= want.charCodeAt(i) ^ m[3].charCodeAt(i); return d ? null : { no, rev };
}
async function card(req, env) {
  if (req.method !== 'POST') return json({ ok: false, error: 'method' }, 405);
  if (req.headers.get('x-sacshark') !== '1' || !/^application\/json\b/i.test(req.headers.get('content-type') || '')) return json({ ok: false, error: 'bad request' }, 400);
  const ip = req.headers.get('cf-connecting-ip') || '?';
  if (!(await env.CARD_IP.limit({ key: ip })).success || !(await env.CARD_ALL.limit({ key: 'all' })).success) return json({ ok: false, error: 'rate' }, 429);
  const raw = await req.text(); if (raw.length > 500) return json({ ok: false, error: 'too large' }, 413);
  let b; try { b = JSON.parse(raw); } catch { return json({ ok: false, error: 'bad json' }, 400); }
  const now = Date.now(), ev = [...new Set(Array.isArray(b?.events) ? b.events.slice(0, 8) : [])].filter(e => Number.isInteger(e) && Object.hasOwn(EVENTS, e) && now >= EVENTS[e][0] && now < EVENTS[e][1]);
  // 先确认能签名再发号：钥匙没配好时不浪费号码
  let key, raw8; try { raw8 = Uint8Array.from(atob(env.CARD_KEY || ''), c => c.charCodeAt(0)); key = await crypto.subtle.importKey('pkcs8', raw8, { name: 'Ed25519' }, false, ['sign']); } catch { console.error('card key missing or bad'); return json({ ok: false, error: 'not ready' }, 503); }
  let want = null; if (b?.code) { want = await readCode(raw8, String(b.code).slice(0, 60)); if (!want) return json({ ok: false, error: 'code' }, 403); }
  const r = await env.CARDS.get(env.CARDS.idFromName('main')).fetch('https://cards/next', { method: 'POST', body: JSON.stringify({ ip, ev: b?.had ? [] : ev, want }) });   // had：手里已经有号、换成预留号的，活动枚数不重复算
  if (r.status === 409) return json({ ok: false, error: 'used' }, 409);
  if (!r.ok) return json({ ok: false, error: r.status === 429 ? 'rate' : 'busy' }, r.status === 429 ? 429 : 503);
  const { no } = await r.json(), day = Math.floor((now - DAY0) / 864e5), u = new Uint8Array(8 + ev.length * 4), v = new DataView(u.buffer);
  v.setUint32(0, no); u[0] = 1; v.setUint16(4, day); u[6] = ev.length; ev.forEach((e, i) => { v.setUint16(8 + i * 4, e); v.setUint16(10 + i * 4, day); });
  const msg = new Uint8Array(CARD_TAG.length + u.length); msg.set(CARD_TAG); msg.set(u, CARD_TAG.length);
  const sig = new Uint8Array(await crypto.subtle.sign('Ed25519', key, msg)), out = new Uint8Array(u.length + 64); out.set(u); out.set(sig, u.length);
  return json({ ok: true, card: b64(out) });
}
// 计数器：全世界只有这一个，号码不会重复。同一个 IP 一天最多 30 张，只记在内存里、不落盘
export class Cards {
  constructor(ctx) { this.sql = ctx.storage.sql; this.seen = new Map(); this.day = 0; this.sql.exec('CREATE TABLE IF NOT EXISTS n(k TEXT PRIMARY KEY, v INTEGER NOT NULL)'); this.sql.exec("INSERT OR IGNORE INTO n(k,v) VALUES('no',99)"); }
  add(k) { return this.sql.exec('INSERT INTO n(k,v) VALUES(?,1) ON CONFLICT(k) DO UPDATE SET v=v+1 RETURNING v', k).toArray()[0].v; }
  async fetch(req) {
    const { ip, ev, want } = await req.json(), d = Math.floor(Date.now() / 864e5); if (d !== this.day) { this.day = d; this.seen.clear(); }
    const c = (this.seen.get(ip) || 0) + 1; if (c > 30) return new Response(null, { status: 429 }); this.seen.set(ip, c);
    let no; if (want) {   // 预留号：记下这个号用到第几次补发的码，同一个码和更早的码都不再认
      const k = 'r' + want.no, x = this.sql.exec('SELECT v FROM n WHERE k=?', k).toArray()[0]; if (x && x.v >= want.rev) return new Response(null, { status: 409 });
      this.sql.exec('INSERT INTO n(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, want.rev); no = want.no;
    } else do no = this.add('no'); while (reserved(no));
    for (const e of ev) this.add('e' + e);
    return new Response(JSON.stringify({ no }));
  }
}

export default {
  async fetch(req, env) {
    const p = new URL(req.url).pathname;
    if (p === '/api/feedback') return feedback(req, env);
    if (p === '/api/card') return card(req, env);
    if (p === '/api/fb/open' || p === '/api/fb/type') return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
    if (/^\/api\/hear\/(iris|sacshark)-(zh|en|ja|ko)$/.test(p)) return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
    const c = /^\/(ko|ja)(?=\/|$)/i.exec(p); if (c) return new Response(null, { status: 301, headers: { location: `/${c[1].toLowerCase() === 'ko' ? 'kr' : 'jp'}${p.slice(3)}${new URL(req.url).search}`, 'cache-control': 'public, max-age=3600' } });   // 韩文、日文页以前的网址
    if (p === '/voices' || p === '/voices/') return page(req, env, 'voices');
    return env.ASSETS.fetch(req);
  },
};
