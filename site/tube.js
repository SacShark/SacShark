// 查 YouTube 频道有没有新视频（软件里「某某发新视频没」用）。软件 → 这里 → YouTube 官方接口（YouTube Data API v3），Key 在机密变量 YT_KEY 里，不进软件。
// POST /api/tube  {op:'find', name:'影视飓风'}        → {ok, list:[{id,name}]}  最像的排前面，最多 5 个
//                 {op:'new', ids:['UC…'], brief:1}   → {ok, r:{'UC…':{main,extra}}}  main=最新正片，extra=比它还新的短视频或直播（brief 时不查）；没查到的是 null
// 存什么：频道名字 → 频道编号、频道 → 最新一条，最多 30 天（YouTube 规定的上限），不存是谁问的、谁关注了谁，也不写日志。IP 只在内存里用来限流。
// 默认额度：按名字搜每天 100 次，其他加起来每天 10,000 次，太平洋时间零点重算。所有用户共用，所以要缓存、要留余量。
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const MIN = 60e3, DAY = 864e5, KEEP = 29 * DAY, MAX = { search: 90, unit: 9000 }, PER_IP = 12, CID = /^UC[\w-]{22}$/;
export const squash = s => String(s || '').normalize('NFKC').toLowerCase().replace(/[\s·・.\-_'’"「」《》@]/g, '');
// 搜出来排第一的不一定是要找的人（搜「影视飓风」，第一个有时是别的频道）：名字或 @账号 对得上的优先。但粉丝不到最大那个的二十分之一就不算（搜「MKBHD」会有同名的剪辑号），都没有才信第一个
export function rank(list, who) {
  const k = squash(who), top = Math.max(0, ...list.map(c => c.subs || 0));
  const score = c => { const n = squash(c.name); if ((c.subs || 0) < top / 20) return 3; return n === k || squash(c.at) === k ? 0 : k.length > 1 && n.includes(k) ? 1 : 2; };
  return list.map((c, i) => [score(c), i, c]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => x[2]);
}
export async function tube(req, env) {
  if (req.method !== 'POST') return json({ ok: false, error: 'method' }, 405);
  if (req.headers.get('x-sacshark') !== '1' || !/^application\/json\b/i.test(req.headers.get('content-type') || '')) return json({ ok: false, error: 'bad request' }, 400);
  const raw = req.headers.get('cf-connecting-ip') || '?', ip = raw.includes(':') ? raw.split(':').slice(0, 4).join(':') : raw;   // IPv6 一家人是一整段，按前半段算
  if (!(await env.TUBE_IP.limit({ key: ip })).success) return json({ ok: false, error: 'rate' }, 429);
  if (!env.YT_KEY) return json({ ok: false, error: 'not ready' }, 503);
  const text = await req.text(); if (text.length > 2000) return json({ ok: false, error: 'too large' }, 413);
  let b; try { b = JSON.parse(text); } catch { return json({ ok: false, error: 'bad json' }, 400); }
  const name = typeof b?.name === 'string' ? b.name.normalize('NFKC').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) : '';
  const ids = Array.isArray(b?.ids) ? [...new Set(b.ids.filter(x => typeof x === 'string' && CID.test(x)))].slice(0, 10) : [];
  if (b?.op === 'find' ? !squash(name) : b?.op !== 'new' || !ids.length) return json({ ok: false, error: 'bad request' }, 400);
  return env.TUBE.get(env.TUBE.idFromName('main')).fetch('https://tube/', { method: 'POST', body: JSON.stringify({ op: b.op, name, ids, brief: !!b.brief, ip }) });
}
// 全世界共用一个：同一个频道不管多少人关注，一段时间里只问 YouTube 一次
export class Tube {
  constructor(ctx, env) {
    this.store = ctx.storage; this.sql = ctx.storage.sql; this.key = env.YT_KEY; this.busy = new Map(); this.seen = new Map(); this.day = '';
    this.sql.exec('CREATE TABLE IF NOT EXISTS c(k TEXT PRIMARY KEY, v TEXT NOT NULL, at INTEGER NOT NULL)'); this.sql.exec('CREATE TABLE IF NOT EXISTS q(k TEXT PRIMARY KEY, day TEXT NOT NULL, n INTEGER NOT NULL)');
  }
  alarm() { this.sql.exec('DELETE FROM c WHERE at<?', Date.now() - KEEP); return this.store.setAlarm(Date.now() + DAY); }   // 每天清一次到期的，没人用的时候也清
  get(k) { const x = this.sql.exec('SELECT v,at FROM c WHERE k=?', k).toArray()[0]; return x ? { v: JSON.parse(x.v), at: x.at } : null; }
  put(k, v) { this.sql.exec('INSERT INTO c(k,v,at) VALUES(?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, at=excluded.at', k, JSON.stringify(v), Date.now()); return v; }
  left(k) { const x = this.sql.exec('SELECT day,n FROM q WHERE k=?', k).toArray()[0]; return MAX[k] - (x?.day === this.day ? x.n : 0); }
  spend(k, n = 1) { if (this.left(k) < n) throw Object.assign(new Error('quota'), { code: 'quota' }); this.sql.exec('INSERT INTO q(k,day,n) VALUES(?,?,?) ON CONFLICT(k) DO UPDATE SET n=CASE WHEN day=excluded.day THEN n+excluded.n ELSE excluded.n END, day=excluded.day', k, this.day, n); }
  once(k, f) { let p = this.busy.get(k); if (!p) { p = f().finally(() => this.busy.delete(k)); this.busy.set(k, p); } return p; }   // 同时来问同一件事的，等同一次结果
  async api(what, q, kind = 'unit') {
    this.spend(kind);
    const r = await fetch(`https://www.googleapis.com/youtube/v3/${what}?${new URLSearchParams(q)}`, { headers: { 'x-goog-api-key': this.key }, signal: AbortSignal.timeout(5000) });
    if (r.ok) return r.json();
    const why = await r.json().then(j => String(j?.error?.errors?.[0]?.reason || ''), () => ''); if (r.status !== 404) console.error('youtube', what, r.status, why.slice(0, 40));   // 只记哪个接口、什么错，不记查的是谁
    throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status, code: /quota|rateLimit/i.test(why) ? 'quota' : 'down' });
  }
  async find(name, ip) {
    const k = 'n:' + squash(name), had = this.get(k); if (had && Date.now() - had.at < (had.v.length ? KEEP : DAY)) return had.v;
    const c = this.seen.get(ip) || 0; if (c >= PER_IP) throw Object.assign(new Error('quota'), { code: 'quota' }); this.seen.set(ip, c + 1);   // 一个人一天最多找这么多个新频道，不然一个人就能把大家的用完
    return this.once(k, async () => {
      const s = await this.api('search', { part: 'snippet', type: 'channel', maxResults: 5, q: name }, 'search'), ids = [...new Set((s.items || []).map(x => x.id?.channelId || x.snippet?.channelId).filter(x => CID.test(x)))];
      if (!ids.length) return this.put(k, []);
      const d = await this.api('channels', { part: 'snippet,statistics', id: ids.join(',') }), by = new Map((d.items || []).map(x => [x.id, x]));
      return this.put(k, rank(ids.filter(i => by.has(i)).map(i => ({ id: i, name: String(by.get(i).snippet?.title || '').slice(0, 80), at: by.get(i).snippet?.customUrl || '', subs: +by.get(i).statistics?.subscriberCount || 0 })).filter(x => x.name), name).map(({ id, name }) => ({ id, name })));
    });
  }
  // UU…=全部，UULF…=只有正片。没有正片的频道（只发短视频）回 404
  async list(id, pre) {
    const j = await this.api('playlistItems', { part: 'snippet,contentDetails', maxResults: 5, playlistId: pre + id.slice(2) }).catch(e => { if (e.status === 404) return {}; throw e; });
    return (j.items || []).map(x => ({ id: x.contentDetails?.videoId, title: String(x.snippet?.title || '').slice(0, 200), at: Date.parse(x.contentDetails?.videoPublishedAt || '') })).filter(v => /^[\w-]{6,20}$/.test(v.id) && v.at).sort((a, b) => b.at - a.at);
  }
  async latest(id, brief) {
    const k = 'v:' + id, had = this.get(k), age = had ? Date.now() - had.at : Infinity; if (age < (brief ? 25 : 10) * MIN && (brief || had.v.all)) return had.v;
    return this.once(k + (brief ? 'b' : ''), async () => {
      try {
        const [full, any] = await Promise.all([this.list(id, 'UULF'), brief ? null : this.list(id, 'UU')]), all = any || (full.length ? [] : await this.list(id, 'UU'));
        const main = full[0] || all[0] || null, extra = main && all[0] && all[0].id !== main.id && all[0].at > main.at ? all[0] : null; return this.put(k, { main, extra, all: !brief });
      } catch (e) { if (had && age < 6 * 60 * MIN) return had.v; throw e; }   // 额度用完或一时连不上：几小时内的旧结果照样给
    });
  }
  async fetch(req) {
    const { op, name, ids, brief, ip } = await req.json(), day = new Date(Date.now()).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
    if (day !== this.day) { this.day = day; this.seen.clear(); }
    if (!this.set) { this.set = true; if (!(await this.store.getAlarm())) await this.store.setAlarm(Date.now() + DAY); }
    try {
      if (op === 'find') return json({ ok: true, list: await this.find(name, ip) });
      let bad = ''; const r = Object.fromEntries(await Promise.all(ids.map(async i => [i, await this.latest(i, brief).then(({ main, extra }) => ({ main, extra: brief ? null : extra }), e => { bad = e.code || 'down'; return null; })])));
      return Object.values(r).some(Boolean) ? json({ ok: true, r }) : json({ ok: false, error: bad }, bad === 'quota' ? 429 : 502);
    } catch (e) { const c = e.code || 'down'; return json({ ok: false, error: c }, c === 'down' ? 502 : 429); }
  }
}
