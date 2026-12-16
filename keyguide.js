// 「跟着点」：国内新用户第一次用，要去云平台拿一个 Key。这里把它拆成一步一步，旁边停个小窗，一次只说一步；
// 用户复制了 Key 就自动认出来、填好、测试。登录、实名、同意条款都由用户自己来，我们不碰、也不代点。
// 看剪贴板的规矩：只有桌面版、只在引导开着时（最多 30 分钟）；开始时就在剪贴板里的内容不看；整段正好是这家 Key 的样子才收，别的当场丢掉，不存不记日志。
// 步骤里的图是照 2026-12-15 的页面画的示意图（public/keyguide.html 里按 pic 画），不是截图：对方小改版也不会显得不对。
import { createRequire } from 'node:module';

const DAY = 864e5;
// 排在前面的先推荐；until = 官网写的活动截止日，过了就不再推荐它，换下一家
const GUIDES = [
  {
    id: 'tokenhub', name: '腾讯云', until: '2026-12-31', key: /^sk-[A-Za-z0-9]{40,64}$/,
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
    id: 'modelscope', name: '魔搭社区', key: /^ms-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i,
    why: '每天赠送免费额度，可长期使用。需绑定已实名的阿里云账号，当天登录过魔搭网页后发放。',
    need: '手机号和阿里云账号（可在过程中注册）',
    steps: [
      { title: '登录魔搭', text: '打开魔搭社区，登录或注册账号。', link: 'https://modelscope.cn/my/myaccesstoken', go: '打开魔搭' },
      { title: '绑定阿里云', text: '在「账号设置」中绑定阿里云账号，授权时请全部勾选。阿里云账号未实名的，请按提示先完成认证。', link: 'https://modelscope.cn/my/myaccesstoken', go: '打开魔搭' },
      { title: '验证邮箱', text: '在「账号设置」中填写并验证邮箱，验证后才能使用免费额度。' },
      { pic: 'copy', title: '复制「访问令牌」', text: '回到「访问令牌」页面，新建令牌并复制，其余步骤自动完成。', link: 'https://modelscope.cn/my/myaccesstoken', go: '打开访问令牌页面', copy: true },
    ],
  },
];
// 按日期排：过了截止日的不再推荐
export function guides(now = Date.now()) { return GUIDES.filter(g => !g.until || now < Date.parse(g.until + 'T00:00:00+08:00') + DAY); }
export const hasGuide = id => guides().some(g => g.id === id);
// 剪贴板里的字是不是这家的 Key：前后空白去掉后，整段都要对得上
export function pickKey(g, text) { const t = String(text || '').trim(); return t.length < 200 && g.key.test(t) ? t : ''; }

const electron = () => { try { return process.versions.electron ? createRequire(import.meta.url)('electron') : null; } catch { return null; } };

// ready(id, key) → setupProvider 的结果；done() 接好以后叫一声
export function createKeyGuide({ ready, done = () => {}, baseUrl, log = () => {}, el = electron(), maxMs = 30 * 60e3 }) {
  let st = { phase: 'idle' }, g = null, timer = null, win = null, seen = '', tried = '', run = 0;
  const clipOn = () => !!timer;
  const view = x => ({ id: x.id, name: x.name, why: x.why, need: x.need, steps: x.steps });
  function state() { return { ...st, guide: g && view(g), others: guides().filter(x => x !== g).map(x => ({ id: x.id, name: x.name })), auto: clipOn(), float: !!win }; }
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
    const list = guides(), next = list.find(x => x.id === id) || list[0];
    if (!next) return { phase: 'idle', error: '当前没有可引导开通的平台' };
    if (next !== g || !['open', 'checking', 'error'].includes(st.phase)) { run++; g = next; st = { phase: 'open' }; tried = ''; if (local) watch(); }
    const f = local && float();
    return { ...state(), float: !!f };
  }
  async function tryKey(key) {
    const k = g && pickKey(g, key);
    if (!k) { if (g) st = { phase: 'error', kind: 'format', error: `格式与${g.name}的 Key 不符。请回到列表，点 Key 旁边的「复制」。` }; return state(); }
    if (st.phase === 'checking' && k === tried) return state();
    const me = ++run; tried = k; st = { phase: 'checking' };
    let r; try { r = await ready(g.id, k); } catch (e) { r = { ok: false, message: e.message }; }
    if (me !== run) return state();
    if (!r?.ok) {
      log(`${g.id} 的 Key 没通过：${r?.kind || ''}`);
      st = { phase: 'error', kind: r?.kind || 'other', error: r?.kind === 'auth' ? `${g.name}未接受此 Key，可能是复制不完整，请重新点「复制」。如仍未通过，请点「上一步」，确认实名认证是否已完成。` : r?.kind === 'network' ? `无法连接${g.name}，请检查网络后重试。` : String(r?.message || '验证未通过'), detail: String(r?.detail || '').replaceAll(k, '***').slice(0, 600) };
      win?.show?.(); return state();
    }
    log(`${g.id} 接好了`); unwatch(); tried = ''; st = { phase: 'done', warn: r.warn ? String(r.message || '') : '' };
    try { done(); } catch (e) { log(e.message); }
    const w = win;
    if (w) setTimeout(() => { if (w.isDestroyed()) return; w.close(); const m = el.BrowserWindow.getAllWindows().find(x => x !== w); m?.show(); m?.focus(); }, r.warn ? 9000 : 3500);
    return state();
  }
  const retry = () => (tried ? tryKey(tried) : Promise.resolve(state()));
  function stop() { run++; unwatch(); tried = ''; if (st.phase !== 'done') st = { phase: 'idle' }; const w = win; win = null; if (w && !w.isDestroyed()) w.close(); return state(); }
  return { start, stop, tryKey, retry, state };
}
