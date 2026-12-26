// 官网接口：只有 POST /api/feedback（软件里和官网上「问题和建议」窗口发来的内容），转成邮件发给开发者。其余请求都是静态文件。
// /api/fb/open、/api/fb/type：有人打开了反馈窗口、开始写了。只回一个空的 204，什么都不存，次数看 Cloudflare 自带的请求统计。
// /api/hear/<角色>-<语言>：有人点了试听，同样只回空的 204。
// 收件人是 feedback@sacshark.com（在 Cloudflare Email Service 的 Destination Addresses 里验证过），再由 Email Routing 转到开发者的邮箱。
// 不存数据库、不写日志内容；发件人的 IP 只用来限流，不写进邮件。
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

export default {
  async fetch(req, env) {
    const p = new URL(req.url).pathname;
    if (p === '/api/feedback') return feedback(req, env);
    if (p === '/api/fb/open' || p === '/api/fb/type') return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
    if (/^\/api\/hear\/(iris|sacshark)-(zh|en|ja|ko)$/.test(p)) return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
    const c = /^\/(ko|ja)(?=\/|$)/i.exec(p); if (c) return new Response(null, { status: 301, headers: { location: `/${c[1].toLowerCase() === 'ko' ? 'kr' : 'jp'}${p.slice(3)}${new URL(req.url).search}`, 'cache-control': 'public, max-age=3600' } });   // 韩文、日文页以前的网址
    if (p === '/voices' || p === '/voices/') return page(req, env, 'voices');
    return env.ASSETS.fetch(req);
  },
};
