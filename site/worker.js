// 官网接口：只有 POST /api/feedback（软件里「问题和建议」窗口发来的内容），转成邮件发给开发者。其余请求都是静态文件。
// 收件地址放在 Cloudflare 后台的 Secret「FEEDBACK_TO」里（必须是 Email Routing 里验证过的地址），不写进公开仓库。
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
  if (!env.FEEDBACK_TO) return json({ ok: false, error: 'not configured' }, 503);
  const title = line(text, 60) + (text.length > 60 ? '…' : '');
  const mail = {
    to: env.FEEDBACK_TO, from: { email: 'feedback@sacshark.com', name: 'SacShark 反馈' }, subject: `[反馈] ${title}`,
    text: `${text}\n\n--------\n联系方式：${contact || '没留'}\n${info.length ? `版本信息：${info.join(' / ')}\n` : ''}来自软件内的「问题和建议」窗口，内容由发送者填写，未经核实。`,
  };
  if (EMAIL.test(contact)) mail.replyTo = contact;   // 留了邮箱的，直接点「回复」就能回给对方
  try { await env.EMAIL.send(mail); return json({ ok: true }); } catch (e) { console.error('send failed', e.code || '', e.message); return json({ ok: false, error: 'send' }, 502); }
}

export default {
  async fetch(req, env) {
    const p = new URL(req.url).pathname;
    if (p === '/api/feedback') return feedback(req, env);
    return env.ASSETS.fetch(req);
  },
};
