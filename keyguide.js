// 「跟着点」：国内新用户第一次用，要去云平台拿一个 Key。这里把它拆成一步一步，旁边停个小窗，一次只说一步；
// 用户复制了 Key 就自动认出来、填好、测试。登录、实名、同意条款都由用户自己来，我们不碰、也不代点。
// 看剪贴板的规矩：只有桌面版、只在引导开着时（最多 30 分钟）；开始时就在剪贴板里的内容不看；整段正好是这家 Key 的样子才收，别的当场丢掉，不存不记日志。
// 步骤里的图是照 2026-12-15 的页面画的示意图（public/keyguide.html 里按 pic 画），不是截图：对方小改版也不会显得不对。
import { createRequire } from 'node:module';

const DAY = 864e5;
// 腾讯云和魔搭并列推荐（用户 2026-12-16 定）：一个一次性量大、一个每天都送，两家都开通时合起来用；pick = 首页选择卡片上的两行字。
// until = 官网写的活动截止日，过了就不再推荐它，换下一家。
// first = 第一次用时推荐、可以互相换的（只放真免费、用完不扣费的）；其余的在设置里点到那一家才出现。
// 步骤里的 confirm = 要用户明确点一下「已开启」才往下走；没点之前就算收到了 Key 也不接上
const GUIDES = [
  {
    id: 'tokenhub', first: true, name: '腾讯云', until: '2026-12-31', key: /^sk-[A-Za-z0-9]{40,64}$/,
    pick: ['一次性大额度，效果最好', '十余个模型各送 100 万 Token。用微信扫码登录并实名认证'],
    why: '支持微信扫码登录和实名认证，国内可直接访问。十余个模型各赠送 100 万 Token。',
    need: '已登录微信的手机；实名认证须年满 18 岁',
    steps: [
      { pic: 'wxlogin', title: '微信扫码登录', text: '打开腾讯云，用微信扫描页面上的二维码。首次使用请按手机提示完成注册。', link: 'https://console.cloud.tencent.com/tokenhub/apikey', go: '打开腾讯云' },
      { pic: 'wxauth', title: '微信扫码实名认证', text: '国内云平台均要求实名认证，通常即时通过。选择「个人认证」，再用微信扫码。已认证过的账号可直接进入下一步。', link: 'https://console.cloud.tencent.com/developer/auth', go: '打开认证页面' },
      { pic: 'create', title: '点「创建 API Key」', text: '首次进入需开通 TokenHub，请阅读并同意条款，然后点左上角的蓝色按钮。', link: 'https://console.cloud.tencent.com/tokenhub/apikey', go: '打开 Key 页面', note: '请勿开启「后付费」。这样免费额度用完后会自动停止，不会产生费用。' },
      { pic: 'form', title: '填写名称，点「确定」', text: '名称可自行填写，例如 iris。其他选项保持默认。' },
      { pic: 'copy', title: '点「复制」', text: '在列表中找到刚创建的 Key，点旁边的「复制」，其余步骤自动完成。', copy: true },
    ],
  },
  {
    id: 'modelscope', first: true, name: '魔搭社区', key: /^ms-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i,
    pick: ['每天赠送，长期可用', '每天 250 魔粒，约可完成十几件小任务。需绑定已实名的阿里云账号'],
    why: '每天赠送 250 魔粒，可长期使用。当天登录过魔搭网页后发放，当天有效。需绑定已实名的阿里云账号。',
    need: '手机号和阿里云账号（可在过程中注册）',
    steps: [
      { title: '登录魔搭', text: '打开魔搭社区，登录或注册账号。', link: 'https://modelscope.cn/my/myaccesstoken', go: '打开魔搭' },
      { title: '绑定阿里云', text: '在「账号设置」中绑定阿里云账号，授权时请全部勾选。阿里云账号未实名的，请按提示先完成认证。', link: 'https://modelscope.cn/my/myaccesstoken', go: '打开魔搭' },
      { title: '验证邮箱', text: '在「账号设置」中填写并验证邮箱，验证后才能使用免费额度。' },
      { pic: 'copy', title: '复制「访问令牌」', text: '回到「访问令牌」页面，新建令牌并复制，其余步骤自动完成。', link: 'https://modelscope.cn/my/myaccesstoken', go: '打开访问令牌页面', copy: true },
    ],
  },
  {
    id: 'bailian', name: '阿里云百炼', key: /^sk-[A-Za-z0-9._-]{20,190}$/,   // 2026-12 的新 Key 是 sk-ws- 开头、中间带点号，116 个字符
    why: '千问、GLM、DeepSeek 等模型各赠送约 100 万 Token，90 天内有效。额度用完后默认会扣费，引导中会带你设为自动停止。',
    need: '手机号；阿里云账号需实名认证',
    steps: [
      { title: '登录阿里云百炼', text: '打开百炼控制台并登录，没有账号的请先注册。首次进入需阅读并同意开通条款。', link: 'https://bailian.console.aliyun.com/', go: '打开百炼' },
      { title: '完成实名认证', text: '选择「个人认证」，按页面提示操作，通常几分钟内完成。已认证过的账号可直接进入下一步。', link: 'https://account.console.aliyun.com/v2/#/authc/home', go: '打开认证页面' },
      { pic: 'stopall', title: '打开「用完即停」，避免扣费', text: '在免费额度页点表格右上方的「批量设置」，勾选「全选」，再点「批量开启」并确认。如果看到「一键开启所有模型」，直接点它即可。完成后，列表的状态应全部显示「已开启」。', link: 'https://bailian.console.aliyun.com/cn-beijing/costing-balance/free-quota', go: '打开免费额度页', confirm: '已开启，下一步',
        note: '此开关默认关闭。不打开的话，额度用完后会自动按量扣费。', more: { title: '列表是空的，或同一账号还有其他付费项目？', text: '刚开通时，额度通常在两小时内到账，请稍后再来完成这一步。同一账号还有其他付费项目在用百炼的，请不要全选，只勾选这些模型（可在列表上方搜索），再点「批量开启」，以免其他项目被停用：', models: true } },
      { pic: 'newkey', title: '创建并复制 API Key', text: '点右上角的「创建API-KEY」，选项保持默认并确定，再点「复制」，其余步骤自动完成。Key 只在创建后显示这一次，请直接复制。', link: 'https://bailian.console.aliyun.com/cn-beijing/settings/api-key', go: '打开 Key 页面', copy: true },
    ],
  },
  // 下面几家没有能干活的免费额度，只带着拿 Key，说清楚要充值
  {
    id: 'deepseek', name: 'DeepSeek', key: /^sk-[A-Za-z0-9]{20,80}$/,
    why: '按用量计费，价格较低，需先充值。',
    need: '手机号；用于充值的微信或支付宝',
    steps: [
      { title: '登录 DeepSeek 开放平台', text: '打开开放平台，用手机号登录。', link: 'https://platform.deepseek.com/api_keys', go: '打开 DeepSeek' },
      { title: '充值', text: '在「充值」页选择金额并付款，用多少扣多少。如提示实名认证，请按页面完成。已有余额的可直接进入下一步。', link: 'https://platform.deepseek.com/top_up', go: '打开充值页面' },
      { title: '创建并复制 API Key', text: '在「API keys」页点「创建 API key」，名称自行填写，创建后点「复制」。Key 只显示这一次。', link: 'https://platform.deepseek.com/api_keys', go: '打开 Key 页面', copy: true },
    ],
  },
  {
    id: 'kimi', name: 'Kimi', key: /^sk-[A-Za-z0-9_-]{20,120}$/,
    why: '按用量计费，需先充值。新用户充值 1 元可获 15 元代金券，有效期 3 个月。',
    need: '中国大陆手机号；用于充值的微信或支付宝',
    steps: [
      { title: '登录 Kimi 开放平台', text: '打开开放平台，用手机号登录。', link: 'https://platform.kimi.com/console/api-keys', go: '打开 Kimi' },
      { title: '充值', text: '在左侧打开「充值」页。充值 1 元即可领取 15 元代金券，活动以官网为准。未充值的账号调用次数限制很严，任务容易中断。', link: 'https://platform.kimi.com/console/fee-detail', go: '打开费用页面' },
      { title: '创建并复制 API Key', text: '在「API Key 管理」页点「新建」，名称自行填写，创建后点「复制」。', link: 'https://platform.kimi.com/console/api-keys', go: '打开 Key 页面', copy: true },
    ],
  },
  {
    id: 'zhipu', name: '智谱', key: /^[A-Za-z0-9]{20,64}\.[A-Za-z0-9]{8,64}$/,
    why: '按用量计费。仅部分小模型免费，执行任务用的主力模型需充值。',
    need: '手机号；用于充值的微信或支付宝',
    steps: [
      { title: '登录智谱开放平台', text: '打开开放平台，登录或注册账号。', link: 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys', go: '打开智谱' },
      { title: '充值', text: '在右上角「费用中心」充值，用多少扣多少。如提示实名认证，请按页面完成。已有余额的可直接进入下一步。', link: 'https://bigmodel.cn/finance/overview', go: '打开费用中心' },
      { title: '创建并复制 API Key', text: '在「API Keys」页点「添加新的 API Key」，名称自行填写，创建后点「复制」。', link: 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys', go: '打开 Key 页面', copy: true },
    ],
  },
];
// 按日期排：过了截止日的不再推荐
export function guides(now = Date.now()) { return GUIDES.filter(g => !g.until || now < Date.parse(g.until + 'T00:00:00+08:00') + DAY); }
const firsts = () => guides().filter(g => g.first);
export const hasGuide = id => guides().some(g => g.id === id);
// 剪贴板里的字是不是这家的 Key：前后空白去掉后，整段都要对得上
export function pickKey(g, text) { const t = String(text || '').trim(); return t.length < 200 && g.key.test(t) ? t : ''; }

const electron = () => { try { return process.versions.electron ? createRequire(import.meta.url)('electron') : null; } catch { return null; } };

// ready(id, key) → setupProvider 的结果；done() 接好以后叫一声
export function createKeyGuide({ models = () => [], hasKey = () => false, ready, done = () => {}, baseUrl, log = () => {}, el = electron(), maxMs = 30 * 60e3 }) {
  let st = { phase: 'idle' }, held = '', confirmed = false, g = null, timer = null, win = null, seen = '', tried = '', run = 0;
  const clipOn = () => !!timer;
  const view = x => ({ id: x.id, name: x.name, why: x.why, need: x.need, steps: x.steps.map(s => (s.more?.models ? { ...s, more: { ...s.more, text: s.more.text + models(x.id).join('、') } } : s)) });
  function state() { return { ...st, guide: g && view(g), confirmed, held: !!held, next: nextUp(), others: firsts().filter(x => x !== g).map(x => ({ id: x.id, name: x.name })), auto: clipOn(), float: !!win }; }
  // 首次推荐的两家，接好一家后问要不要把另一家也开通
  function nextUp() { const n = st.phase === 'done' && g?.first && firsts().find(x => x !== g && !hasKey(x.id)); return n ? { id: n.id, name: n.name, tip: n.pick[0] } : null; }
  function unwatch() { clearInterval(timer); timer = null; seen = ''; }
  function watch() {
    unwatch(); if (!el?.clipboard) return;
    const t0 = Date.now(); seen = el.clipboard.readText();
    timer = setInterval(() => {
      if (Date.now() - t0 > maxMs) return unwatch();
      let t = ''; try { t = el.clipboard.readText(); } catch { return; }
      if (t === seen) return; seen = t;
      const k = pickKey(g, t); if (k) tryKey(k);
    }, 600);
    timer.unref?.();
  }
  function float() {
    if (!el?.BrowserWindow) return false;
    if (win && !win.isDestroyed()) { win.show(); win.focus(); return true; }
    const a = el.screen.getPrimaryDisplay().workArea, w = 400, h = Math.min(680, a.height - 40);
    win = new el.BrowserWindow({ width: w, height: h, x: a.x + a.width - w - 20, y: a.y + Math.round((a.height - h) / 2), minWidth: 340, minHeight: 420,
      title: '', backgroundColor: '#0e0f12', autoHideMenuBar: true, maximizable: false, fullscreenable: false, alwaysOnTop: true, webPreferences: { contextIsolation: true, nodeIntegration: false, spellcheck: false } });
    win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) el.shell.openExternal(url); return { action: 'deny' }; });
    win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(baseUrl())) e.preventDefault(); });
    win.on('closed', () => { win = null; if (st.phase !== 'done') stop(); });
    win.loadURL(baseUrl() + '/keyguide');
    return true;
  }
  function start(id, { local = true } = {}) {
    const next = guides().find(x => x.id === id) || firsts()[0];
    if (!next) return { phase: 'idle', error: '当前没有可引导开通的平台' };
    if (next !== g || !['open', 'checking', 'error'].includes(st.phase)) { run++; g = next; st = { phase: 'open' }; tried = ''; held = ''; confirmed = false; if (local) watch(); }
    const f = local && float();
    return { ...state(), float: !!f };
  }
  async function tryKey(key) {
    const k = g && pickKey(g, key);
    if (!k) { if (g) st = { phase: 'error', kind: 'format', error: `格式与${g.name}的 Key 不符。请回到列表，点 Key 旁边的「复制」。` }; return state(); }
    if (st.phase === 'checking' && k === tried) return state();
    if (!confirmed && g.steps.some(s => s.confirm)) { held = k; st = { phase: 'open' }; win?.show?.(); return state(); }   // 先确认「用完即停」，Key 留着，点了再接上
    const me = ++run; tried = k; st = { phase: 'checking' };
    let r; try { r = await ready(g.id, k, confirmed ? { stop: true } : {}); } catch (e) { r = { ok: false, message: e.message }; }
    if (me !== run) return state();
    if (!r?.ok) {
      log(`${g.id} 的 Key 没通过：${r?.kind || ''}`);
      st = { phase: 'error', kind: r?.kind || 'other', error: r?.kind === 'auth' ? `${g.name}未接受此 Key，可能是复制不完整，请重新点「复制」。如仍未通过，请点「上一步」，确认实名认证是否已完成。` : r?.kind === 'network' ? `无法连接${g.name}，请检查网络后重试。` : String(r?.message || '验证未通过'), detail: String(r?.detail || '').replaceAll(k, '***').slice(0, 600) };
      win?.show?.(); return state();
    }
    log(`${g.id} 接好了`); unwatch(); tried = held = ''; st = { phase: 'done', warn: r.warn ? String(r.message || '') : '' };
    try { done(); } catch (e) { log(e.message); }
    const w = win;
    if (w && !nextUp()) setTimeout(() => { if (w.isDestroyed()) return; w.close(); const m = el.BrowserWindow.getAllWindows().find(x => x !== w); m?.show(); m?.focus(); }, r.warn ? 9000 : 3500);
    return state();
  }
  const retry = () => (tried ? tryKey(tried) : Promise.resolve(state()));
  // 用户点了「已开启」：之前已经收到 Key 的，现在接上
  const confirm = () => { confirmed = true; const k = held; held = ''; return k ? tryKey(k) : Promise.resolve(state()); };
  function stop() { run++; unwatch(); tried = held = ''; if (st.phase !== 'done') st = { phase: 'idle' }; const w = win; win = null; if (w && !w.isDestroyed()) w.close(); return state(); }
  return { start, stop, confirm, tryKey, retry, state };
}
