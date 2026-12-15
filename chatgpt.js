// 用 ChatGPT 账号直接登录（OpenAI 官方的 Sign in with ChatGPT，本地 app 那条路），用用户自己的套餐额度，不用另外登录 Codex。
// 文档：https://developers.openai.com/siwc/token-sharing-open-source （12-15 照文档写的；没有用他们的 DevKit 代码）
// 流程：开一个只在本机的回调地址 → 系统浏览器里登录、同意 → 拿 code 换凭证 → 验证身份签名 → 存在这台电脑上。
// 规矩（官方条款）：凭证只存本机、不进日志、不进网址；access_token 一小时过期，这里负责换新；换新要排队，同一个旧凭证不能用两次。
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { tr } from './i18n.js';
import { APP_NAME } from './brand.js';

const ISSUER = process.env.AGENT_DESK_OPENAI_AUTH || 'https://auth.openai.com';   // 环境变量只给测试用
const API = process.env.AGENT_DESK_OPENAI_API || 'https://api.openai.com/v1';
const RESOURCE = 'https://api.openai.com/v1', PLAN = 'chatgpt.tokens.use.direct';
const SCOPE = `openid profile email offline_access resource.invoke ${PLAN}`, DYNAMIC = 'dynamic_agent_client', CALLBACK = '/auth/callback';
export const USAGE_URL = 'https://chatgpt.com/settings/usage';
// 不在 OpenAI 支持列表里的主要地区（12-15 核对 https://developers.openai.com/api/docs/supported-countries ，官方只给支持的、不给不支持的）
const BLOCKED = new Set(['CN', 'HK', 'MO', 'RU', 'BY', 'IR', 'KP', 'CU', 'SY', 'VE']);
const b64 = b => Buffer.from(b).toString('base64url'), rand = n => b64(crypto.randomBytes(n));

// 登录入口显不显示：OpenAI 的登录服务器看到的国家。连不上 = 不显示。other：我们自己查的 IPv4 / IPv6 归属，有一个在不支持的地区也算
export async function reachable(other = []) {
  let loc = '';
  try { loc = (/^loc=([A-Z]{2})\r?$/m.exec(await (await fetch(`${ISSUER}/cdn-cgi/trace`, { signal: AbortSignal.timeout(6000) })).text()) || [])[1] || ''; } catch { /* 连不上 */ }
  if (!loc) return { ok: false, why: 'offline', loc };
  return [loc, ...other].some(x => BLOCKED.has(x)) ? { ok: false, why: 'region', loc } : { ok: true, loc };
}

const fail = (code, msg) => Object.assign(new Error(msg), { code });
async function form(url, body) {
  let r; try { r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: new URLSearchParams(body), signal: AbortSignal.timeout(20000) }); }
  catch { throw fail('network', tr('连不上 OpenAI，请检查网络后再试', "Couldn't reach OpenAI. Check your network and try again")); }
  let j = {}; try { j = await r.json(); } catch { /* 不是 JSON */ }
  if (!r.ok) throw fail(typeof j.error === 'string' ? j.error : j.error?.code || `http_${r.status}`, (typeof j.error_description === 'string' && j.error_description) || j.error?.message || `HTTP ${r.status}`);
  return j;
}

// 身份凭证：用 OpenAI 公开的密钥验签名，再核对是谁发的、发给谁的、过期没有、是不是这一次登录
let keys = { at: 0, list: [] };
export async function verifyIdToken(jwt, { clientId, nonce }, now = Date.now()) {
  const bad = m => fail('id_token', tr(`身份验证没通过（${m}）`, `Identity check failed (${m})`));
  const [h, p, s, extra] = String(jwt || '').split('.'); if (!s || extra !== undefined) throw bad('format');
  let head, c; try { head = JSON.parse(Buffer.from(h, 'base64url')); c = JSON.parse(Buffer.from(p, 'base64url')); } catch { throw bad('format'); }
  const alg = { RS256: ['sha256', {}], ES256: ['sha256', { dsaEncoding: 'ieee-p1363' }] }[head.alg]; if (!alg) throw bad('alg');   // 只认这两种，alg=none 之类直接拒绝
  let k = keys.list.find(x => x.kid === head.kid);
  if (!k) { try { keys = { at: now, list: (await (await fetch(`${ISSUER}/.well-known/jwks.json`, { signal: AbortSignal.timeout(10000) })).json()).keys || [] }; } catch { throw fail('network', tr('连不上 OpenAI，请检查网络后再试', "Couldn't reach OpenAI. Check your network and try again")); } k = keys.list.find(x => x.kid === head.kid); }
  if (!k || (k.kty === 'RSA') !== (head.alg === 'RS256')) throw bad('key');
  if (!crypto.verify(alg[0], Buffer.from(`${h}.${p}`), { key: crypto.createPublicKey({ key: k, format: 'jwk' }), ...alg[1] }, Buffer.from(s, 'base64url'))) throw bad('signature');
  if (c.iss !== ISSUER) throw bad('issuer');
  if (![].concat(c.aud).includes(clientId)) throw bad('audience');
  if (!(c.exp * 1000 > now - 60e3)) throw bad('expired');
  if (c.nonce !== nonce) throw bad('nonce');
  if (!c.sub) throw bad('subject');
  return c;
}

export function createChatGPT({ dataDir, openUrl, onChange = () => {}, log = () => {} }) {
  const FILE = path.join(dataDir, 'chatgpt.json');
  let d = {}; try { d = JSON.parse(fs.readFileSync(FILE, 'utf8')) || {}; } catch { /* 没登录过 */ }
  function save() {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(FILE + '.tmp', JSON.stringify(d, null, 1), { mode: 0o600 }); fs.renameSync(FILE + '.tmp', FILE);
    onChange();
  }
  const host = () => { if (!d.host) { d.host = `urn:uuid:${crypto.randomUUID()}`; save(); } return d.host; };   // 这台电脑的编号：随机的，和用户、硬件无关
  const signedIn = () => !!d.refresh_token, planOn = () => !!d.scopes?.includes(PLAN);
  function keep(t, extra = {}) {
    Object.assign(d, extra, { access_token: t.access_token, refresh_token: t.refresh_token || d.refresh_token, expires_at: Date.now() + (Number(t.expires_in) || 3600) * 1000 });
    if (t.id_token) d.id_token = t.id_token;
    if (t.scope) d.scopes = String(t.scope).split(/\s+/).filter(Boolean);
    save();
  }
  const forget = () => { for (const k of ['access_token', 'refresh_token', 'id_token', 'expires_at', 'scopes']) delete d[k]; save(); };

  // ---- 登录。同时只有一次；再点一次就作废上一次，重新打开浏览器
  let cur = null;
  function cancel(why = 'cancelled') { cur?.stop(fail(why, tr('登录已取消', 'Sign-in cancelled'))); }
  // fresh：换一个账号。again：刚登记好、但授权码没换成凭证（invalid_grant）→ 照官方说的，留着刚发的编号在同一个网页里重新授权一次，只重来一次
  async function signIn({ fresh = false, timeout = 10 * 60e3, again = null } = {}) {
    cancel('replaced');
    const own = !fresh && !again && d.client_id ? d.client_id : '', known = again?.clientId || own, state = rand(32), nonce = rand(32), verifier = rand(48), hostId = host();
    const server = http.createServer(); await new Promise((ok, no) => { server.once('error', no); server.listen(0, '127.0.0.1', ok); });
    const redirect = `http://127.0.0.1:${server.address().port}${CALLBACK}`;
    const u = new URL(`${ISSUER}/api/accounts/authorize`);
    for (const [k, v] of Object.entries({ client_id: known || DYNAMIC, ...(known ? {} : { agent_name_hint: APP_NAME }), ext_agent_host_id: hostId, ...(own && d.id_token ? { id_token_hint: d.id_token } : {}), ...(own && d.email ? { login_hint: d.email } : {}),
      response_type: 'code', redirect_uri: redirect, scope: SCOPE, resource: RESOURCE, state, nonce, code_challenge_method: 'S256', code_challenge: b64(crypto.createHash('sha256').update(verifier).digest()) })) u.searchParams.set(k, v);
    const page = (res, ok, msg) => { res.writeHead(ok ? 200 : 400, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', connection: 'close' });
      res.end(`<!doctype html><meta charset="utf-8"><title>${APP_NAME}</title><body style="font:17px/1.6 system-ui,'Microsoft YaHei',sans-serif;display:grid;place-items:center;min-height:90vh;margin:0;text-align:center;color:#0b1c3d"><div><h2>${ok ? tr('登录好了', "You're signed in") : tr('没有登录成功', "Sign-in didn't finish")}</h2><p>${String(msg).replace(/[<>&"]/g, '')}</p></div>`); };
    let mine = null;
    try {
      const got = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => me.stop(fail('timeout', tr('等太久了，登录已取消。再点一次就行', 'Timed out. Click to try again'))), timeout);
        const me = cur = mine = { stop: e => { clearTimeout(timer); reject(e); } };
        server.on('request', (req, res) => {
          const q = new URL(req.url, redirect);
          if (req.method !== 'GET' || q.pathname !== CALLBACK) { res.writeHead(404); return res.end(); }
          const s = Buffer.from(q.searchParams.get('state') || ''), want = Buffer.from(state);
          if (s.length !== want.length || !crypto.timingSafeEqual(s, want)) return page(res, false, tr('这不是刚才那次登录的页面，请回到程序里重新点登录。', 'This page is from a different sign-in. Go back to the app and start again.'));   // 别的网页乱撞进来的：不理，继续等真的
          clearTimeout(timer); resolve({ q: q.searchParams, res });
        });
        Promise.resolve((again?.go || openUrl)(u.href)).catch(e => me.stop(fail('browser', e.message)));
      });
      const { q, res } = got;
      try {
        if (q.get('error')) throw fail(q.get('error'), q.get('error') === 'access_denied' ? tr('你没有同意授权，什么都没有改动', "You didn't approve access. Nothing was changed") : String(q.get('error_description') || q.get('error')).slice(0, 200));
        const issued = q.get('client_id') || '', clientId = known || issued;
        if (!q.get('code') || !clientId || clientId === DYNAMIC) throw fail('incomplete', tr('OpenAI 返回的信息不完整，请再试一次', 'OpenAI returned incomplete information. Try again'));
        if (known && issued && issued !== known) throw fail('mismatch', tr('登录的账号和原来的对不上，请用「换一个账号」登录', 'This is a different account. Use "Switch account" instead'));
        let t; try { t = await form(`${ISSUER}/api/accounts/oauth/token`, { grant_type: 'authorization_code', client_id: clientId, code: q.get('code'), code_verifier: verifier, redirect_uri: redirect, resource: RESOURCE }); }
        catch (e) {
          log(`ChatGPT 换凭证失败：${e.code}｜${e.message}｜回调带了 ${[...q.keys()].join(',')}｜授权码 ${q.get('code').length} 位${/[^\w.~-]/.test(q.get('code')) ? '，含特殊字符' : ''}｜${again ? '第二次' : own ? '老编号' : '新编号'}`);   // 只记名字和长度
          if (e.code !== 'invalid_grant' || again) throw e;
          cur = null; return await signIn({ fresh, timeout, again: { clientId, go: href => { res.writeHead(302, { location: href, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', connection: 'close' }); res.end(); } } });
        }
        const c = await verifyIdToken(t.id_token, { clientId, nonce });
        if (own && d.subject && c.sub !== d.subject) throw fail('mismatch', tr('登录的账号和原来的对不上，请用「换一个账号」登录', 'This is a different account. Use "Switch account" instead'));
        if (!t.access_token || !t.refresh_token) throw fail('incomplete', tr('OpenAI 返回的信息不完整，请再试一次', 'OpenAI returned incomplete information. Try again'));
        d.scopes = []; keep(t, { client_id: clientId, subject: c.sub, email: c.email || '', name: c.name || '', since: Date.now() });
        page(res, true, tr(`可以关掉这个页面，回到 ${APP_NAME} 了。`, `You can close this page and go back to ${APP_NAME}.`));
        log(`ChatGPT 登录成功，套餐额度${planOn() ? '可用' : '没授权'}`);   // 不记邮箱和凭证
        return state_();
      } catch (e) { if (!res.headersSent) page(res, false, e.message); throw e; }
    } finally { if (cur === mine) cur = null; server.close(); server.closeIdleConnections?.(); }
  }

  // ---- 取一个能用的 access_token：快过期就换新。多处同时要，只换一次
  let refreshing = null;
  const DEAD = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused']);
  async function token({ margin = 5 * 60e3, force = false } = {}) {
    if (!signedIn()) throw fail('signin', tr('还没有登录 ChatGPT', 'Not signed in to ChatGPT'));
    if (!planOn()) throw fail('plan', tr('登录时没有允许使用 ChatGPT 套餐额度，请重新登录并同意', "Using your ChatGPT plan wasn't approved. Sign in again and allow it"));
    if (!force && d.access_token && d.expires_at - Date.now() > margin) return d.access_token;
    return refreshing ||= (async () => {
      const used = d.refresh_token;
      try { const t = await form(`${ISSUER}/api/accounts/oauth/token`, { grant_type: 'refresh_token', client_id: d.client_id, refresh_token: used, resource: RESOURCE }); if (d.refresh_token === used) keep(t); return t.access_token; }
      catch (e) {
        if (DEAD.has(e.code)) { if (d.refresh_token === used) forget(); throw fail('signin', tr('ChatGPT 登录过期了，请重新登录', 'Your ChatGPT sign-in has expired. Sign in again')); }
        if (d.access_token && d.expires_at > Date.now() + 10e3) return d.access_token;   // 一时连不上，旧的还没过期就先用着，不丢登录
        throw e;
      }
    })().finally(() => { refreshing = null; });
  }
  async function models() {
    const r = await fetch(`${API}/models`, { headers: { authorization: `Bearer ${await token()}` }, signal: AbortSignal.timeout(15000) });
    const j = await r.json().catch(() => ({})); if (!r.ok) throw fail(j.error?.code || `http_${r.status}`, j.error?.message || j.detail || `HTTP ${r.status}`);
    return (j.models || []).filter(m => m.visibility === 'list').map(m => ({ id: m.slug, name: m.display_name || m.slug }));
  }
  // 退出：先让 OpenAI 作废凭证，再删本机的。没作废成也照样删，告诉用户去哪里断开
  async function signOut() {
    const rt = d.refresh_token, id = d.client_id; let revoked = !rt;
    if (rt) try { const c = await (await fetch(`${ISSUER}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(8000) })).json();
      revoked = (await fetch(c.revocation_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: rt, token_type_hint: 'refresh_token', client_id: id }), signal: AbortSignal.timeout(8000) })).ok; } catch { /* 下面会说 */ }
    forget(); return { ok: true, revoked };
  }
  // 交给 Codex 程序用：凭证放环境变量里，不放命令行（命令行别的程序看得到）
  const codexArgs = () => ['app-server', '--listen', 'stdio://', ...Object.entries({ model_provider: 'openai_chatgpt_plan', 'model_providers.openai_chatgpt_plan.name': 'ChatGPT plan', 'model_providers.openai_chatgpt_plan.base_url': API, 'model_providers.openai_chatgpt_plan.env_key': 'ACCESS_TOKEN',
    'model_providers.openai_chatgpt_plan.wire_api': 'responses', 'model_providers.openai_chatgpt_plan.requires_openai_auth': false, 'model_providers.openai_chatgpt_plan.supports_websockets': false }).flatMap(([k, v]) => ['-c', `${k}=${JSON.stringify(v)}`])];
  const state_ = () => ({ signedIn: signedIn(), plan: signedIn() && planOn(), email: signedIn() ? d.email || '' : '', name: signedIn() ? d.name || '' : '', pending: !!cur, usageUrl: USAGE_URL });
  return { signIn, cancel, token, models, signOut, codexArgs, state: state_, expiresAt: () => d.expires_at || 0 };
}
