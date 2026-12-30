// 官网接口：只有 POST /api/feedback（软件里和官网上「问题和建议」窗口发来的内容），转成邮件发给开发者。其余请求都是静态文件。
// /api/fb/open、/api/fb/type：有人打开了反馈窗口、开始写了。只回一个空的 204，什么都不存，次数看 Cloudflare 自带的请求统计。
// /api/hear/<角色>-<语言>：有人点了试听，同样只回空的 204。/api/hear/song-<歌>：在 /iris 听满 5 秒；加 -end：听完了。
// /api/gift/made、open、back：送烟花页做好一条链接、打开一场、回送一场，同样只回空的 204，不带名字。
// 收件人是 feedback@sacshark.com（在 Cloudflare Email Service 的 Destination Addresses 里验证过），再由 Email Routing 转到开发者的邮箱。
// 反馈不存数据库、不写日志内容；发件人的 IP 只用来限流，不写进邮件。
// POST /api/card：领鲨鱼号。只存「发到第几号」、每个活动发了多少枚、哪些预留号已经领走，不存谁领的；IP 只在内存里用来限流。卡的格式见软件里的 card.js。
// 1–99 和几个好记的号是预留的，公开领取从 100 开始；预留号要带领取码（scripts/sign.mjs code 生成），一个码只能用一次。
// POST /api/tube：查 YouTube 频道有没有新视频，见 tube.js。
import { tube, Tube } from './tube.js';
export { Tube };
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

// 编号卡：版本 1 字节（现在是 2）| 编号 3 字节 | 领取日期 2 字节（2026-01-01 起第几天）| 徽章数 1 | 留空 1 | 每枚徽章：活动 2 + 日期 2 + 序号 3（这个活动的第几枚，各活动都从 1 起）| 签名 64 字节
const DAY0 = Date.UTC(2026, 0, 1), EVENTS = { 1: [Date.UTC(2026, 11, 20), Date.UTC(2027, 2, 2, 12)] };   // 活动编号 → 什么时候能领。1=2027 跨年：徽章只发到 1 月 7 日，编号能补领到 3 月 1 日（含，按全世界最晚的时区算），给晚更新的人留时间
const b64 = u => btoa(String.fromCharCode(...u)), CARD_TAG = new TextEncoder().encode('sacshark-card-v1\n');
const LUCKY = [100, 520, 666, 888, 1314, 2027, 8888], reserved = n => n < 100 || LUCKY.includes(n), CN = n => n >= 200 && n < 300;   // 已经写在软件的鲨鱼号页里对外公布，要改两边一起改，而且只能在公开发到之前往里加。CN：留给国内版首发的一包，这里跳过；以后两边每次领 100 个一包，谁用完谁领下一包
// 活动 2=「首批鲨鱼」：最先领到公开号的 100 位，只看号，不用软件报，也不排第几枚（序号存 0）。开发者另有 2 枚预留款，不在 100 枚之列，序号存最大值，界面显示「预留款」。国内版那 100 位是 200–299，由国内版自己发
const FIRST = 2, KEPT = [1, 5], first = n => n > 100 && n < 200 || n === 300 || KEPT.includes(n);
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
const signed = async (key, u) => { const m = new Uint8Array(CARD_TAG.length + u.length); m.set(CARD_TAG); m.set(u, CARD_TAG.length); const s = new Uint8Array(await crypto.subtle.sign('Ed25519', key, m)), out = new Uint8Array(u.length + 64); out.set(u); out.set(s, u.length); return b64(out); };
const pack = (no, day, badges) => { const u = new Uint8Array(8 + badges.length * 7), v = new DataView(u.buffer); v.setUint32(0, no); u[0] = 2; v.setUint16(4, day); u[6] = badges.length; badges.forEach(([e, d, n], i) => { const p = 8 + i * 7; v.setUint32(p + 3, n); v.setUint16(p, e); v.setUint16(p + 2, d); }); return u; };
// 手里那张旧卡：重新签一遍，和原来的一样才算数（Ed25519 同样内容签出来总是一样）。对就返回 { no, day, badges }
async function oldCard(key, s) {
  let b; try { b = Uint8Array.from(atob(s), c => c.charCodeAt(0)); } catch { return null; } if (b[0] !== 2 || b.length !== 8 + b[6] * 7 + 64 || await signed(key, b.slice(0, -64)) !== b64(b)) return null;
  const v = new DataView(b.buffer); return { no: v.getUint32(0) & 0xffffff, day: v.getUint16(4), badges: Array.from({ length: b[6] }, (_, i) => [v.getUint16(8 + i * 7), v.getUint16(10 + i * 7), v.getUint32(11 + i * 7) & 0xffffff]) };
}
async function card(req, env) {
  if (req.method !== 'POST') return json({ ok: false, error: 'method' }, 405);
  if (req.headers.get('x-sacshark') !== '1' || !/^application\/json\b/i.test(req.headers.get('content-type') || '')) return json({ ok: false, error: 'bad request' }, 400);
  const ip = req.headers.get('cf-connecting-ip') || '?';
  if (!(await env.CARD_IP.limit({ key: ip })).success || !(await env.CARD_ALL.limit({ key: 'all' })).success) return json({ ok: false, error: 'rate' }, 429);
  const raw = await req.text(); if (raw.length > 2000) return json({ ok: false, error: 'too large' }, 413);
  let b; try { b = JSON.parse(raw); } catch { return json({ ok: false, error: 'bad json' }, 400); }
  const now = Date.now(), ev = [...new Set(Array.isArray(b?.events) ? b.events.slice(0, 8) : [])].filter(e => Number.isInteger(e) && Object.hasOwn(EVENTS, e) && now >= EVENTS[e][0] && now < EVENTS[e][1]);
  // 先确认能签名再发号：钥匙没配好时不浪费号码
  let key, raw8; try { raw8 = Uint8Array.from(atob(env.CARD_KEY || ''), c => c.charCodeAt(0)); key = await crypto.subtle.importKey('pkcs8', raw8, { name: 'Ed25519' }, false, ['sign']); } catch { console.error('card key missing or bad'); return json({ ok: false, error: 'not ready' }, 503); }
  let want = null; if (b?.code) { want = await readCode(raw8, String(b.code).slice(0, 60)); if (!want) return json({ ok: false, error: 'code' }, 403); }
  // 带着旧卡来：填了码就换号，没填就给原来的号补上新徽章；已有的徽章和序号都留着
  let old = null; if (b?.card) { old = await oldCard(key, String(b.card)); if (!old) return json({ ok: false, error: 'card' }, 403); }
  const add = ev.filter(e => !old?.badges.some(x => x[0] === e)).slice(0, 99 - (old?.badges.length || 0)); const have = old?.badges.some(x => x[0] === FIRST); if (old && !want && !add.length && (have || !first(old.no))) return json({ ok: true, card: b.card });
  const r = await env.CARDS.get(env.CARDS.idFromName('main')).fetch('https://cards/next', { method: 'POST', body: JSON.stringify({ ip, ev: add, want, keep: want ? 0 : old?.no || 0 }) });
  if (r.status === 409) return json({ ok: false, error: 'used' }, 409);
  if (!r.ok) return json({ ok: false, error: r.status === 429 ? 'rate' : 'busy' }, r.status === 429 ? 429 : 503);
  const { no, nth } = await r.json(), day = Math.floor((now - DAY0) / 864e5);
  return json({ ok: true, card: await signed(key, pack(no, want || !old ? day : old.day, [...(old?.badges || []), ...add.map((e, i) => [e, day, nth[i]]), ...(first(no) && !have ? [[FIRST, old?.no === no ? old.day : day, KEPT.includes(no) ? 0xffffff : 0]] : [])])) });
}
// 徽章分享页 /c/<20 位短码>：短码 = 活动 1 字节 | 鲨鱼号 3 | 第几枚 3 | 校验 8，用签名钥匙算出来的，改一个字就不认，所以没法冒充别的编号。里面没有整张卡，拿到链接的人用不了这个鲨鱼号；官网也不存谁分享过
const LINK_TAG = 'sacshark-share-v1\n', NAMES = { 1: 'ny2027', 2: 'first100' }, FACES = 'BDAE', OVER = Date.UTC(2027, 0, 8, 12);   // OVER：全世界都过完 1 月 7 日，跨年活动结束，这以后才显示「共多少枚」
const linkMac = async (key, u) => { const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), t = new TextEncoder().encode(LINK_TAG), m = new Uint8Array(t.length + 7); m.set(t); m.set(u.subarray(0, 7), t.length); return new Uint8Array(await crypto.subtle.sign('HMAC', k, m)).subarray(0, 8); };
const keyOf = env => { try { const k = Uint8Array.from(atob(env.CARD_KEY || ''), c => c.charCodeAt(0)); return k.length ? k : null; } catch { return null; } };
async function cardLink(req, env) {
  if (req.method !== 'POST') return json({ ok: false, error: 'method' }, 405);
  if (req.headers.get('x-sacshark') !== '1' || !/^application\/json\b/i.test(req.headers.get('content-type') || '')) return json({ ok: false, error: 'bad request' }, 400);
  if (!(await env.CARD_IP.limit({ key: 'link ' + (req.headers.get('cf-connecting-ip') || '?') })).success) return json({ ok: false, error: 'rate' }, 429);
  const raw = await req.text(); if (raw.length > 2000) return json({ ok: false, error: 'too large' }, 413);
  let b, key; const raw8 = keyOf(env); try { b = JSON.parse(raw); } catch { return json({ ok: false, error: 'bad json' }, 400); }
  try { key = await crypto.subtle.importKey('pkcs8', raw8, { name: 'Ed25519' }, false, ['sign']); } catch { return json({ ok: false, error: 'not ready' }, 503); }
  const c = await oldCard(key, typeof b?.card === 'string' ? b.card : ''), x = c?.badges.find(x => x[0] === b.event); if (!c || !x || !Object.hasOwn(NAMES, x[0])) return json({ ok: false, error: 'card' }, 403);
  // 卡面：B 天蓝鲨鱼、D 纪念票根谁都能用；A 要跨年徽章，E 要首批鲨鱼徽章，没有就用 B。记在第一个字节的高 4 位
  const need = b.face === 'A' ? 1 : b.face === 'E' ? 2 : 0, f = need && !c.badges.some(x => x[0] === need) ? 0 : Math.max(0, typeof b.face === 'string' && b.face.length === 1 ? FACES.indexOf(b.face) : 0);
  const u = new Uint8Array(15), v = new DataView(u.buffer); v.setUint32(3, x[2]); v.setUint32(0, c.no); u[0] = x[0] | f << 4; u.set(await linkMac(raw8, u), 7);
  return json({ ok: true, url: 'https://sacshark.com/c/' + b64(u).replace(/\+/g, '-').replace(/\//g, '_') });
}
async function readLink(env, s) {
  const key = keyOf(env); if (!key || !/^[A-Za-z0-9_-]{20}$/.test(s)) return null;
  const u = Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)), w = await linkMac(key, u); let d = 0; for (let i = 0; i < 8; i++) d |= w[i] ^ u[7 + i]; if (d || !NAMES[u[0] & 15] || !FACES[u[0] >> 4]) return null;
  return { b: NAMES[u[0] & 15], no: u[1] << 16 | u[2] << 8 | u[3], nth: u[4] << 16 | u[5] << 8 | u[6], face: FACES[u[0] >> 4] };
}
// 聊天软件里显示的标题：l=分享的人用的语言（看的人打开后按自己的语言显示）
const LINK_T = { zh: [n => `我的鲨鱼号是 ${n}`, '2027 跨年金币', '首批鲨鱼', n => `第 ${n} 枚`, 'SacShark 口袋鲨鱼 · AI 助手'], tw: [n => `我的鯊魚號是 ${n}`, '2027 跨年金幣', '首批鯊魚', n => `第 ${n} 枚`, 'SacShark · AI 助手'], ja: [n => `私の Shark ID は ${n}`, '2027 新年コイン', 'ファースト100', n => `${n} 枚目`, 'SacShark · AI アシスタント'], ko: [n => `내 Shark ID는 ${n}`, '2027 새해 코인', '퍼스트 100', n => `${n}번째`, 'SacShark · AI 비서'], es: [n => `Mi Shark ID es el ${n}`, 'Moneda de Año Nuevo 2027', 'Primeros 100', n => `n.º ${n}`, 'SacShark · Asistente de IA'], fr: [n => `Mon Shark ID est le ${n}`, 'Pièce du Nouvel An 2027', 'Les 100 premiers', n => `n° ${n}`, 'SacShark · Assistant IA'], en: [n => `My Shark ID is ${n}`, 'New Year 2027 coin', 'First 100', n => `Coin #${n}`, 'SacShark · AI assistant'] };
let ALL = { n: 0, at: 0 };   // 一共发了多少枚：五分钟数一次，不用每次打开都去数
async function linkPage(req, env, s) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return json({ ok: false, error: 'method' }, 405);
  const url = new URL(req.url), me = await readLink(env, s); if (!me) return Response.redirect(url.origin + '/coin', 302);   // 短码不对：只给看示例金币
  if (me.b === 'ny2027' && Date.now() >= OVER) try { if (!(Date.now() - ALL.at < 3e5)) ALL = { n: (await (await env.CARDS.get(env.CARDS.idFromName('main')).fetch('https://cards/stat')).json()).all, at: Date.now() }; me.total = Math.max(ALL.n, me.nth === 0xffffff ? 0 : me.nth); } catch (e) { console.error('total failed', e.message); }
  const page = await env.ASSETS.fetch(new Request(url.origin + '/coin')), T = LINK_T[Object.keys(LINK_T).find(x => x === url.searchParams.get('l')) || 'en'], t = T[0](me.no) + ' · SacShark', about = (me.b === 'first100' ? T[2] : T[1]) + (me.nth && me.nth !== 0xffffff ? ' · ' + T[3](me.nth) : '') + ' | ' + T[4];
  const r = new HTMLRewriter().on('title', { element: e => { e.setInnerContent(t); } }).on('meta[property="og:title"]', { element: e => { e.setAttribute('content', t); } }).on('meta[name="description"]', { element: e => { e.setAttribute('content', about); } }).on('meta[property="og:description"]', { element: e => { e.setAttribute('content', about); } }).on('meta[property="og:image"]', { element: e => { if (me.b === 'first100') e.setAttribute('content', url.origin + '/coin/gem.jpg'); } }).on('link[rel=canonical]', { element: e => { e.remove(); } })
    .on('head', { element: e => { e.append(`<meta name="robots" content="noindex"><script>window.MINE=${JSON.stringify(me)}</script>`, { html: true }); } }).transform(page);
  return new Response(r.body, { status: page.status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300', 'x-robots-tag': 'noindex' } });
}
// GET /api/card/stat：开发者自己看两枚徽章发了多少，只有两个总数。钥匙只在开发者电脑上，这里只有它的 SHA-256；不对就当没有这个网址
const STAT = 'fcad31cc6d32b8daa194ec249172ffa7d51a5c8c82b1c5bb0d67404ff8f2ec27';
async function cardStat(req, env) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(req.headers.get('x-card-stat') || '')));
  if (req.method !== 'GET' || [...h].map(x => x.toString(16).padStart(2, '0')).join('') !== STAT) return json({ ok: false, error: 'not found' }, 404);
  return env.CARDS.get(env.CARDS.idFromName('main')).fetch('https://cards/stat');
}
// 计数器：全世界只有这一个，号码不会重复。同一个 IP 一天最多 30 张，只记在内存里、不落盘
export class Cards {
  constructor(ctx, env) { this.sql = ctx.storage.sql; this.hold = new Set(String(env?.CARD_HOLD || '').split(/\D+/).filter(Boolean).map(Number));   // 后台里设的、暂不发放的号
    this.seen = new Map(); this.day = 0; this.sql.exec('CREATE TABLE IF NOT EXISTS n(k TEXT PRIMARY KEY, v INTEGER NOT NULL)'); this.sql.exec("INSERT OR IGNORE INTO n(k,v) VALUES('no',99),('b1',2)");
    if (!this.sql.exec("SELECT v FROM n WHERE k='fix1'").toArray().length) { this.sql.exec("UPDATE n SET v=100 WHERE k='no' AND v=101"); this.sql.exec("INSERT INTO n(k,v) VALUES('fix1',1)"); } }   // 只跑一次：上线前测试领掉的 101 号退回来；已经有人领过后面的号就不动。名字别用 r 开头，r+号码是「这个预留号领过了」
  // 跨年徽章第 1 枚归小鲨鱼、第 2 枚归 Iris（不用领），大家从第 3 枚起
  add(k) { return this.sql.exec('INSERT INTO n(k,v) VALUES(?,1) ON CONFLICT(k) DO UPDATE SET v=v+1 RETURNING v', k).toArray()[0].v; }
  stat() {   // 只读，不动计数。首批鲨鱼：数已经发出去的公开号里有几个在那 100 个之内（跳过的号不算）；跨年：减掉小鲨鱼和 Iris 那两枚
    const v = k => this.sql.exec('SELECT v FROM n WHERE k=?', k).toArray()[0]?.v || 0; let n = 0;
    for (let i = 101; i <= Math.min(v('no'), 300); i++) n += first(i) && !reserved(i) && !CN(i) && !this.hold.has(i);
    return json({ ok: true, first: n, ny: Math.max(0, v('b1') - 2), all: v('b1') });   // all：发到第几枚，分享页用
  }
  async fetch(req) {
    if (new URL(req.url).pathname === '/stat') return this.stat();
    const { ip, ev, want, keep } = await req.json(), d = Math.floor(Date.now() / 864e5); if (d !== this.day) { this.day = d; this.seen.clear(); }
    const c = (this.seen.get(ip) || 0) + 1; if (c > 30) return new Response(null, { status: 429 }); this.seen.set(ip, c);
    let no = keep; if (want) {   // 预留号：记下这个号用到第几次补发的码，同一个码和更早的码都不再认
      const k = 'r' + want.no, x = this.sql.exec('SELECT v FROM n WHERE k=?', k).toArray()[0]; if (x && x.v >= want.rev) return new Response(null, { status: 409 });
      this.sql.exec('INSERT INTO n(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, want.rev); no = want.no;
    } else if (!no) do no = this.add('no'); while (reserved(no) || CN(no) || this.hold.has(no));
    return new Response(JSON.stringify({ no, nth: ev.map(e => this.add('b' + e)) }));   // 徽章序号：每个活动从 1 起，谁先领谁在前（早先内测用过的 e1 计数作废）
  }
}

export default {
  async fetch(req, env) {
    const p = new URL(req.url).pathname;
    if (p === '/api/feedback') return feedback(req, env);
    if (p === '/api/card') return card(req, env);
    if (p === '/api/tube') return tube(req, env);
    if (p === '/api/card/link') return cardLink(req, env);
    const lk = /^\/c\/([^/]+)\/?$/.exec(p); if (lk) return linkPage(req, env, lk[1]);
    if (p === '/api/card/stat') return cardStat(req, env);
    if (p === '/api/fb/open' || p === '/api/fb/type') return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
    if (/^\/api\/hear\/((iris|sacshark)-(zh|en|ja|ko|es)|song-(too-easy|on-it-chorus|on-it|one-more-thing-chorus)(-end)?)$/.test(p)) return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
    if (/^\/api\/gift\/(made|open|back)$/.test(p)) return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
    const c = /^\/(ko|ja)(?=\/|$)/i.exec(p); if (c) return new Response(null, { status: 301, headers: { location: `/${c[1].toLowerCase() === 'ko' ? 'kr' : 'jp'}${p.slice(3)}${new URL(req.url).search}`, 'cache-control': 'public, max-age=3600' } });   // 韩文、日文页以前的网址
    const g = /^(\/(?:zh|tw|jp|kr|es|fr))?\/gift(?:\.html)?\/?$/i.exec(p); if (g) return new Response(null, { status: 301, headers: { location: `${(g[1] || '').toLowerCase()}/fireworks${new URL(req.url).search}`, 'cache-control': 'public, max-age=3600' } });   // 送烟花以前的网址：发出去的链接和视频里写的都是它，别删。# 后面的名字浏览器会自己带过去
    if (p === '/voices' || p === '/voices/') return page(req, env, 'voices');
    return env.ASSETS.fetch(req);
  },
};
