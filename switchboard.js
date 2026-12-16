// 免费额度接力：几个送免费额度的平台（providers.js 里 pool: true 的）合起来用。
// Claude Code 的请求先发到本机这个小转发服务（只监听 127.0.0.1，每次启动换一个随机口令），由它转给平台：
// 额度用完 / 太忙 / 没有这个模型时，把同一个请求原样发给下一家，正在做的任务不会断，用户也不用重发。
// 顺序：别家的同款模型 → 本平台的其它模型 → 别家的其它模型；全用完了就问用户要不要用按量付费的平台（cfg.pool.paid = 'auto' 时不问）。
// 只管 API Key 的平台。Claude / Codex 订阅不经过这里，这里也从不接触它们的登录。
import http from 'node:http';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { AUTO, PROVIDERS, PROVIDER_IDS, providerState, apiRoot, authHeaders } from './providers.js';

export const FREE_OUT = /FreeTierOnly|CodeEndpointFreeQuotaExhausted|CodeEndpointNoFreePackage|\b40100[78]\b/i;
export const ALL_OUT = 'SACSHARK_ALL_FREE_OUT';
const NO_MODEL = /no provider supported|model.{0,60}(not (found|exist|support|available)|does ?n.t exist)|invalid.?model|模型.{0,12}(不存在|不支持|未开通)/i;
const HAS_CONTENT = /"(text|thinking|partial_json|data)"\s*:\s*"[^"]|"type"\s*:\s*"(server_)?tool_use"/;
const DAY = 86400e3;

// 同款：去掉发布者前缀、[1m] 和结尾的日期（deepseek-ai/DeepSeek-V4-Pro-0813 = deepseek-v4-pro）
export const family = m => String(m || '').replace(/\[1m\]$/i, '').split('/').pop().toLowerCase().replace(/-\d{4}$/, '');
const bare = m => String(m || '').replace(/\[1m\]$/i, '');

// 「自动」时每一档先用谁（写同款名，哪家有就用哪家；越靠前越先用）。某一档都用完了就借另外两档的。
// 2026-12-15 实测两套共 21 道难题（状态跟踪、计数、对账、时区、排程、读代码、逻辑，程序核对答案）：
//   高档：deepseek-v4.1-flash 20 对、hy4-flash 20 对（都约 30 秒）；kimi-k3.1-pro 做了 16 道对 14（约 50 秒）；step-5 16 对；
//   第一套 10 道：minimax-m4 7、mimo 两个 7、minimax-m3.1-flash 6；deepseek-v4-pro、glm-5.3 一道要三分钟，常常答不完。
//   低档（11 道）：deepseek-v4.1-flash、hy4-flash 各 10 对，step-5、minimax-m3.1-flash 各 5 对。
// 所以强弱不看价钱：V4.1 Flash 又快又准，中、高档都先用它；简单的事先用 hy4-flash，把 V4.1 Flash 的额度留给难的（每个模型额度分开算）。
// qwen4-max、qwen3.8-max、glm-5.4、qwen3.8-flash（百炼）没有用这套题测过，按以前小任务的实测排
export const TIERS = {
  low: ['hy4-flash', 'deepseek-v4.1-flash', 'qwen3.8-flash', 'qwen3.8-27b', 'step-5', 'minimax-m3.1-flash'],
  medium: ['deepseek-v4.1-flash', 'hy4-flash', 'qwen4-max', 'qwen3.8-27b', 'minimax-m4', 'kimi-k3.1-pro'],
  high: ['deepseek-v4.1-flash', 'qwen4-max', 'kimi-k3.1-pro', 'hy4-flash', 'qwen3.8-max', 'minimax-m4', 'deepseek-v4-pro', 'qwen3.8-27b'],
};
// 请另一个模型检查（用户说了才用）：检查员的模型名写成这个，由这里分给和主模型不同的模型。
// 「把一件事拆给几个模型同时做」也试过（2026-12-15，真实任务），没有放进来：三店对账 48 秒 → 160 秒以上，写三份长文 97 秒 → 278 秒还没写完，
// 额度多用几倍。原因是快的模型一个人就做完了，换成不同的模型反而要等最慢的那个
export const CHECKER = 'sacshark-checker';
const CHECK_ORDER = ['hy4-flash', 'deepseek-v4.1-flash', 'qwen4-max', 'minimax-m4', 'step-5', 'qwen3.8-27b', 'kimi-k3.1-pro'];   // kimi 查 26 行的小表要两分多钟，放最后
const BORROW = { low: ['low', 'medium', 'high'], medium: ['medium', 'high', 'low'], high: ['high', 'medium', 'low'] };

export const isPool = id => !!PROVIDERS[id]?.pool;
// 参加接力：存了 Key 且没关掉。joinOff 的平台（百炼：没开「用完即停」会扣费）要用户自己勾
export function joined(cfg, id) {
  if (!isPool(id) || !cfg.providers?.[id]?.apiKey) return false;
  if (id === cfg.provider) return true;
  return cfg.pool?.join?.[id] ?? !PROVIDERS[id].joinOff;
}
const members = cfg => [cfg.provider, ...PROVIDER_IDS.filter(id => id !== cfg.provider)].filter(id => joined(cfg, id));
// 百炼（joinOff）：免费额度用完默认会接着扣费，所以多管几样，都记在 cfg.providers.bailian 里：
//   stopFor = 用户确认过已打开「免费额度用完即停」时的模型名单。以后新加的模型不在里面，要他再去点一次才启用；
//   used    = 每个模型从本机用掉多少 token（别处用的看不到）。快到赠送数量就当作用完，不等平台停；
//   payg    = 用户选了「用完继续按量付费」：上面两样都不拦。
export const stopModels = id => [...new Set([...PROVIDERS[id].models, ...(PROVIDERS[id].frontModels || []), PROVIDERS[id].smallModel].filter(m => m && m !== AUTO))];
export function stopInfo(cfg, id) {
  const p = cfg.providers?.[id]; if (!PROVIDERS[id]?.joinOff || !p?.apiKey) return null;
  return { ok: !!p.stopFor, fresh: p.stopFor ? stopModels(id).filter(m => !p.stopFor.includes(m)) : [], payg: !!p.payg };
}
const guarded = (cfg, id) => !!PROVIDERS[id]?.quota && !cfg.providers?.[id]?.payg;
const nextBeijingMidnight = () => { const t = Date.now() + 8 * 3600e3; return t - t % DAY + DAY - 8 * 3600e3; };
export function isOut(cfg, id, model) {
  const p = cfg.providers?.[id] || {};
  if (PROVIDERS[id].joinOff && !p.payg) {
    if (p.stopFor && !p.stopFor.includes(model)) return true;
    if (p.exhausted?.[model] && !p.stopFor) return true;   // 没确认过「用完即停」：用完的不再试，试了就扣费
  }
  return (p.outUntil || 0) > Date.now() || Date.now() - (p.exhausted?.[model] || 0) < 30 * DAY;
}
// 一个请求可以依次试的 { id, model }。fast = 前台和零碎小步骤用的快模型
export function candidates(cfg, model, fast = false, tier = 'medium') {
  const ids = members(cfg), out = [], seen = new Set(), fam = family(model);
  const add = (id, m) => { const k = id + '|' + m; if (m && !seen.has(k)) { seen.add(k); out.push({ id, model: m, same: family(m) === fam }); } };
  const fronts = id => { const s = providerState(cfg, id); return [s.frontModel, s.smallModel, ...(s.frontModels || [])]; };
  // 简单的事先用每天送的额度（魔搭）：当天不用就作废，一次性的留给难的
  if (model === AUTO && tier === 'low') for (const f of TIERS.low) for (const id of ids) if (PROVIDERS[id].dailyCredit) for (const m of PROVIDERS[id].models) if (family(m) === f) add(id, m);
  if (model === AUTO) for (const tr of BORROW[tier] || BORROW.medium) for (const f of TIERS[tr]) for (const id of ids) for (const m of PROVIDERS[id].models) if (family(m) === f) add(id, m);
  for (const id of ids) for (const m of [...PROVIDERS[id].models, ...(PROVIDERS[id].frontModels || [])]) if (bare(m) === bare(model)) add(id, m);
  for (const id of ids) for (const m of PROVIDERS[id].models) if (family(m) === fam) add(id, m);
  for (const id of ids) for (const m of fast ? fronts(id) : PROVIDERS[id].models) add(id, m);
  return out;
}
// 检查员用谁：避开主模型那一款（main），没有别的可用才重复
export function checkerCandidates(cfg, main) {
  const ids = members(cfg), out = [], fams = [...CHECK_ORDER.filter(f => f !== main), main];
  for (const f of fams) for (const id of ids) for (const m of PROVIDERS[id].models) if (family(m) === f) out.push({ id, model: m });
  for (const c of candidates(cfg, AUTO, false, 'medium')) if (!out.some(x => x.id === c.id && x.model === c.model)) out.push(c);
  return out;
}
// 模型菜单：按模型列，同款只列一个，写明哪几家有
export function poolModels(cfg) {
  const by = new Map();
  for (const id of members(cfg)) for (const m of PROVIDERS[id].models) {
    const f = family(m), x = by.get(f) || { model: m, on: [], left: 0 };
    if (!x.on.includes(PROVIDERS[id].short)) x.on.push(PROVIDERS[id].short);
    if (!isOut(cfg, id, m)) x.left++;
    by.set(f, x);
  }
  return [...by.values()];
}
export function paidFallback(cfg) {
  const id = ['deepseek', 'kimi', 'anthropic', 'relay'].find(x => cfg.providers?.[x]?.apiKey);
  return id ? { id, model: providerState(cfg, id).model, paid: true } : null;
}

function fitEffort(e, lv) {
  if (!e || !lv || lv.includes(e)) return e;
  return e === 'low' ? lv[0] : lv.includes('high') ? 'high' : lv[lv.length - 1];
}
const hasThinking = b => (b.messages || []).some(m => Array.isArray(m.content) && m.content.some(c => /^(redacted_)?thinking$/.test(c.type)));
function dropThinking(b) {
  return { ...b, messages: b.messages.map(m => Array.isArray(m.content) ? { ...m, content: m.content.filter(c => !/^(redacted_)?thinking$/.test(c.type)) } : m).filter(m => !Array.isArray(m.content) || m.content.length) };
}

// 估算一个请求要多少 token。图片和附件是按内容算的，和文件大小无关：不能拿那一大串编码去除（以前这样算，发两张大图就会把所有模型都误标成用完）
export function estTokens(body) {
  let extra = 0;
  const text = JSON.stringify(body, (k, v) => { if (v && typeof v === 'object' && v.type === 'base64' && typeof v.data === 'string') { extra += v.media_type === 'application/pdf' ? Math.min(100e3, v.data.length / 40) : 2000; return undefined; } return v; });
  return Math.ceil(Buffer.byteLength(text) / 3 + extra) + 4000;
}

// onSwitch(tab, { from, to, why, want })：真的换了平台或模型；askPaid(tab, entry) → 用户同意用付费的吗；fastFor(tab, model)：这是不是零碎小步骤
export function createSwitchboard({ loadConfig, saveConfig, onSwitch, askPaid, onHelper, fastFor, tierOf, log = console.log }) {
  const secret = crypto.randomBytes(18).toString('hex');
  const cool = new Map();      // 'id|model' 或 'id|*' → 什么时候再试
  const last = new Map();      // tab → { want, id, model, at }：刚才是谁接的，短时间内接着用它，免得来回跳
  const paidOk = new Map();    // tab → 用户对「用付费的继续」的答复，只管这一件事（endTurn 清掉）
  const inflight = new Map();  // 平台 → 正在跑的请求数（魔搭只保证同时一个）
  const noThink = new Set();   // 不认别家思考记录的 'id|model'
  let port = 0;

  const cooling = c => Math.max(cool.get(`${c.id}|${c.model}`) || 0, cool.get(`${c.id}|*`) || 0) > Date.now();
  const rest = (c, ms, all) => cool.set(`${c.id}|${all ? '*' : c.model}`, Date.now() + ms);
  function markOut(c) {
    const cfg = loadConfig(), p = (cfg.providers ||= {})[c.id] ||= {};
    if (PROVIDERS[c.id].dailyCredit) p.outUntil = nextBeijingMidnight();
    else p.exhausted = { ...(p.exhausted || {}), [c.model]: Date.now() };
    saveConfig(cfg); log(`[接力] ${c.id} ${PROVIDERS[c.id].dailyCredit ? '今天的额度' : c.model} 用完了`);
  }
  // 用量记账（只有写了 quota 的平台，即百炼）：估算这次请求要多少，加上已用的快到赠送数量了就不发
  const usedOf = c => loadConfig().providers?.[c.id]?.used?.[c.model] || 0;
  const room = c => (guarded(loadConfig(), c.id) ? PROVIDERS[c.id].quota * 0.97 - usedOf(c) : Infinity);   // 还能用多少
  function addUse(c, n) {
    const cfg = loadConfig(), p = cfg.providers?.[c.id]; if (!p || !(n > 0)) return;
    p.used = { ...(p.used || {}), [c.model]: (p.used?.[c.model] || 0) + Math.round(n) }; saveConfig(cfg);
  }
  async function* meter(src, c, est) {
    const dec = new TextDecoder(), u = {}; let buf = '';
    const take = line => {
      if (!line.includes('"usage"')) return;
      try { const j = JSON.parse(line.replace(/^data:\s*/, '')), x = j.usage || j.message?.usage || {}; for (const k of ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'output_tokens']) u[k] = Math.max(u[k] || 0, Number(x[k]) || 0); } catch { /* 不完整的行 */ }
    };
    try {
      for await (const x of src) { buf += dec.decode(x, { stream: true }); const ls = buf.split('\n'); buf = ls.pop(); ls.forEach(take); yield x; }
      take(buf);
    } finally { const n = Object.values(u).reduce((a, b) => a + b, 0); addUse(c, n > (u.output_tokens || 0) ? n : est); }   // 中途停了、没收到用量：按估算记
  }
  // 魔搭太快和额度用完都报 429：查一下余额才知道是哪种。查不到就当太快
  async function balance(id) {
    const u = PROVIDERS[id].creditUrl; if (!u) return NaN;
    try {
      const r = await fetch(u, { headers: authHeaders(providerState(loadConfig(), id)), signal: AbortSignal.timeout(6000) });
      return Number((await r.json())?.data?.available_balance ?? NaN);
    } catch { return NaN; }
  }
  const creditGone = async c => (await balance(c.id)) < 2;
  // 魔搭的额度要当天登录过网页才发：标了「今天用完」以后，用户可能刚去登录领了。每 5 分钟最多查一次，有了就接着用
  const looked = new Map();
  async function recheck() {
    const cfg = loadConfig();
    for (const id of members(cfg)) {
      if (!PROVIDERS[id].dailyCredit || !((cfg.providers[id].outUntil || 0) > Date.now()) || Date.now() - (looked.get(id) || 0) < 5 * 60e3) continue;
      looked.set(id, Date.now());
      if (!((await balance(id)) >= 20)) continue;   // 只剩零头就算了，免得来回换
      const now = loadConfig(); delete now.providers[id].outUntil; saveConfig(now); log(`[接力] ${id} 又有额度了`);
    }
  }

  async function send1(c, body, headers, signal) {
    const s = providerState(loadConfig(), c.id);
    const b = { ...body, model: bare(c.model) };
    if (b.output_config?.effort) {
      const { effort, ...o } = b.output_config;
      if (s.effortLevels || s.id === 'anthropic') b.output_config = { ...o, effort: fitEffort(effort, s.effortLevels) };
      else if (Object.keys(o).length) b.output_config = o; else delete b.output_config;
    }
    const h = { ...headers, ...authHeaders(s), 'content-type': 'application/json' };
    const go = x => fetch(`${apiRoot(s.baseUrl)}/v1/messages`, { method: 'POST', headers: h, body: JSON.stringify(x), signal });
    const ck = `${c.id}|${c.model}`;
    let r = await go(noThink.has(ck) && hasThinking(b) ? dropThinking(b) : b);
    if (r.status === 400 && hasThinking(b) && !noThink.has(ck)) {   // 换了平台：不认上一家的思考记录就去掉再发
      const t = await r.text();
      if (!/thinking|signature|reasoning/i.test(t)) return { status: 400, text: t, headers: r.headers };
      r = await go(dropThinking(b)); if (r.ok) noThink.add(ck);
    }
    if (!r.ok) return { status: r.status, text: await r.text().catch(() => ''), headers: r.headers };
    // 回了 200 也不一定成了：有的在流里第一条才报错；魔搭的额度用完时回一条空白（2026-12-15 实测）。
    // 所以等到第一个真内容（文字 / 思考 / 调用工具）再往回传；最多等 20 秒，免得慢的模型一直没动静
    const rd = r.body.getReader(), dec = new TextDecoder(), held = []; let head = '', ended = false;
    const until = Date.now() + 20e3;
    while (!HAS_CONTENT.test(head) && !/^\s*event:\s*error/.test(head) && Date.now() < until) {
      const x = await rd.read(); if (x.done) { ended = true; break; }
      held.push(x.value); head += dec.decode(x.value, { stream: true });
    }
    if (/^\s*event:\s*error/.test(head)) { rd.cancel().catch(() => {}); return { status: FREE_OUT.test(head) ? 402 : 529, text: head, headers: r.headers }; }
    if (ended && !HAS_CONTENT.test(head) && !(b.max_tokens < 16)) return { status: 529, empty: true, text: 'empty response', headers: r.headers };
    return { ok: true, status: r.status, headers: r.headers, body: (async function* () { yield* held; while (!ended) { const x = await rd.read(); if (x.done) return; yield x.value; } })() };
  }

  async function handle(req, res) {
    const auth = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '') || String(req.headers['x-api-key'] || '');
    const i = auth.lastIndexOf('.'), tab = auth.slice(0, i), key = Buffer.from(auth.slice(i + 1)), want0 = Buffer.from(secret);
    if (key.length !== want0.length || !crypto.timingSafeEqual(key, want0)) { res.writeHead(401).end(); return; }
    const json = (st, type, message) => { if (!res.headersSent) res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify({ type: 'error', error: { type, message } })); };
    if (req.method !== 'POST' || !/^\/v1\/messages(\?|$)/.test(req.url)) return json(404, 'not_found_error', 'not found');
    const chunks = []; for await (const x of req) chunks.push(x);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const ac = new AbortController(); res.on('close', () => ac.abort());   // 用户点了停止：上游也断开，不白花额度
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => /^(anthropic-|user-agent|x-app|accept$)/.test(k)));

    const kind = body.model === CHECKER;
    if (kind) body.output_config = { ...body.output_config, effort: 'low' };   // 核对是照着算，不用想太多
    // 同一个子任务的每次请求第一条消息都一样，拿它认人
    const slot = kind ? `${tab}#${crypto.createHash('sha1').update(JSON.stringify(body.messages?.[0]?.content ?? '')).digest('hex').slice(0, 12)}` : tab;
    const tier = body.model === AUTO ? tierOf?.(tab) || 'medium' : '', want = body.model + (tier && '/' + tier), fast = tab === 'front' || !!fastFor?.(tab, body.model);
    let why = '', from = null, fail = null;
    const est = estTokens(body), tight = new Set();   // tight：还没用完、但放不下这一次的。只跳过这一次，不标成用完
    const serve = async (c, r) => {
      const p = last.get(slot);
      // 简单任务顺手先试魔搭，它今天没额度：任务还没开始，用户也没选它，不用提
      if (from && !p && why === 'out' && PROVIDERS[from.id].dailyCredit && from.id !== cfg.provider) { log(`[接力] ${from.id} 今天没有额度，直接用 ${c.id}`); from = null; }
      if (kind) {
        last.set(slot, { want, id: c.id, model: c.model, at: Date.now(), tab });
        if (!p || from) onHelper?.(tab, { to: c, from });
      } else if (!fast) {
        last.set(tab, { want, id: c.id, model: c.model, at: Date.now(), paid: c.paid });
        if (from || p?.want !== want || p.id !== c.id || p.model !== c.model) onSwitch?.(tab, { from, to: c, why, want: body.model });
      } else if (from) log(`[接力] ${tab} 快模型换成 ${c.id} ${c.model}（${why}）`);
      const h = {}; for (const [k, v] of r.headers) if (!/^(content-encoding|content-length|transfer-encoding|connection|set-cookie)$/i.test(k)) h[k] = v;
      res.writeHead(r.status, h);
      const st = Readable.from(PROVIDERS[c.id].quota ? meter(r.body, c, est) : r.body); st.on('error', () => res.destroy()); st.pipe(res);
      await new Promise(x => res.on('close', x));   // 传完才算空出来
    };
    const attempt = async c => {   // true = 已经回给 Claude Code 了
      for (let n = 0; ; n++) {
        let r;
        inflight.set(c.id, (inflight.get(c.id) || 0) + 1);
        try {
          try { r = await send1(c, body, headers, ac.signal); }
          catch (e) { if (ac.signal.aborted) return true; r = { status: 502, text: `${e.message} ${e.cause?.message || ''}` }; }
          if (r.ok) { await serve(c, r); return true; }
        } finally { inflight.set(c.id, inflight.get(c.id) - 1); }
        fail = r;
        const t = `${r.status} ${r.text}`;
        log(`[接力] ${c.id} ${c.model} → ${t.slice(0, 160).replace(/\s+/g, ' ')}`);
        if (FREE_OUT.test(t) || ((r.status === 429 || r.empty) && await creditGone(c))) { markOut(c); why ||= 'out'; from ||= c; return false; }
        if (r.status === 404 || NO_MODEL.test(r.text)) { rest(c, DAY); why ||= 'missing'; from ||= c; return false; }
        if (r.status === 401 || r.status === 403) { rest(c, 600e3, true); why ||= 'key'; from ||= c; return false; }
        if (r.status === 429 || r.status >= 500) {
          if (n === 0 && c.alone) { await new Promise(x => setTimeout(x, 3000)); if (ac.signal.aborted) return true; continue; }   // 没有同款可换：先等一下再试一次
          rest(c, r.status === 429 ? 60e3 : 30e3); why ||= 'busy'; from ||= c; return false;
        }
        return pass();   // 请求本身的问题（太长、格式不对）：换谁都一样，原样交回
      }
    };
    const pass = () => { res.writeHead(fail.status, { 'content-type': fail.headers?.get?.('content-type') || 'application/json' }); res.end(fail.text); return true; };

    const cfg = loadConfig();
    const pickList = () => (kind ? checkerCandidates(cfg, family(last.get(tab)?.model)) : candidates(cfg, body.model, fast, tier)).filter(c => !isOut(loadConfig(), c.id, c.model));
    const again = recheck().catch(() => {});
    let list = pickList();
    if (!list.length) { await again; list = pickList(); }
    const p = last.get(slot);
    if (!fast && p && p.want === want && Date.now() - p.at < 600e3) { const k = list.findIndex(c => c.id === p.id && c.model === p.model); if (k > 0) list.unshift(list.splice(k, 1)[0]); }
    const ready = list.filter(c => !cooling(c));
    if (!p || p.want !== want) {   // 一次只接一个请求的平台正忙：先用别家的，做到一半的不换
      const full = c => PROVIDERS[c.id].oneAtATime && inflight.get(c.id) > 0;
      ready.sort((a, b) => full(a) - full(b));
    }
    ready.forEach((c, k) => { c.alone = !ready.slice(k + 1).some(x => family(x.model) === family(c.model)); });
    for (const c of ready) { if (isOut(loadConfig(), c.id, c.model) || cooling(c)) continue; if (est > room(c)) { if (room(c) <= 0) markOut(c); else tight.add(c); why ||= 'out'; from ||= c; continue; } if (await attempt(c)) return; }
    // 还有额度、只是暂时忙（或 Key 有问题）：把原来的报错交回去，Claude Code 自己会隔一会儿重试
    if (list.some(c => !tight.has(c) && !isOut(loadConfig(), c.id, c.model))) return fail ? pass() : json(529, 'overloaded_error', 'Overloaded');

    if (!fast) {
      const paid = paidFallback(loadConfig());
      if (paid) {
        if (loadConfig().pool?.paid !== 'auto' && !paidOk.has(tab)) paidOk.set(tab, Promise.resolve(askPaid?.(tab, paid)).catch(() => false));
        const ok = loadConfig().pool?.paid === 'auto' || await paidOk.get(tab);
        if (ac.signal.aborted) return;
        why = 'paid'; from = null;
        if (ok) return void (await attempt(paid) || pass());
      }
    }
    json(402, 'billing_error', ALL_OUT);
  }

  const server = http.createServer((q, s) => { handle(q, s).catch(e => { log('[接力] 出错', e.message); if (!s.headersSent) s.writeHead(502, { 'content-type': 'application/json' }); s.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: e.message } })); }); });
  server.requestTimeout = 0;
  const ready = new Promise(r => { server.on('error', e => { log('[接力] 启动失败，直接连平台', e.message); r(0); }); server.listen(0, '127.0.0.1', () => { port = server.address().port; server.unref(); r(port); }); });
  return {
    ready,
    active: cfg => !!port && isPool(cfg.provider),
    // 给 Claude Code 进程的地址和口令：平台的 Key 不再交给干活的进程
    env(cfg, tab) {
      if (!port || !isPool(cfg.provider)) return {};
      const no = [...new Set(['127.0.0.1', 'localhost', ...String(process.env.NO_PROXY || process.env.no_proxy || '').split(',')].map(x => x.trim()).filter(Boolean))].join(',');
      return { ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, ANTHROPIC_AUTH_TOKEN: `${tab}.${secret}`, NO_PROXY: no, no_proxy: no };
    },
    via: tab => last.get(tab) || null,
    endTurn: tab => { paidOk.delete(tab); for (const [k, v] of last) if (v.tab === tab) last.delete(k); },
    reset: id => { for (const k of [...cool.keys()]) if (k.startsWith(id + '|')) cool.delete(k); },
  };
}
