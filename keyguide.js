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
    why: '微信扫码就能登录和实名，国内直连。十来个模型各送 100 万 Token，够先用一阵。',
    need: '一部登录了微信的手机；实名要满 18 岁',
    steps: [
      { pic: 'wxlogin', title: '微信扫码登录', text: '打开腾讯云，用微信扫页面上的二维码。没用过腾讯云的，按手机上的提示注册。', link: 'https://console.cloud.tencent.com/tokenhub/apikey', go: '打开腾讯云' },
      { pic: 'wxauth', title: '微信扫码实名', text: '国内的云平台都要求实名，一般当场就能过。选「个人认证」，再用微信扫一次。以前认证过的，直接点下一步。', link: 'https://console.cloud.tencent.com/developer/auth', go: '打开实名页面' },
      { pic: 'create', title: '点「创建 API Key」', text: '第一次进来会请你开通 TokenHub，看过条款同意就行。然后点左上角的蓝色按钮。', link: 'https://console.cloud.tencent.com/tokenhub/apikey', go: '打开 Key 页面', note: '看到「后付费」不要开，这样免费的用完就停，不会扣钱。' },
      { pic: 'form', title: '起个名字，点「确定」', text: '名字随便写，比如 iris。其他的都不用动。' },
      { pic: 'copy', title: '点「复制」', text: '列表里刚建好的那一行，Key 旁边有「复制」。点一下就行，剩下的交给我。', copy: true },
    ],
  },
  {
    id: 'modelscope', name: '魔搭社区', key: /^ms-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i,
    why: '每天送一些额度，可以长期用，但要绑定实名的阿里云账号，当天登录过魔搭网页才会发。',
    need: '手机号、一个阿里云账号（没有可以现场注册）',
    steps: [
      { title: '登录魔搭', text: '打开魔搭社区，登录或注册。', link: 'https://modelscope.cn/my/myaccesstoken', go: '打开魔搭' },
      { title: '绑定阿里云', text: '在「账号设置」里绑定阿里云账号，授权时全部勾选。阿里云还没实名的，按提示先实名。', link: 'https://modelscope.cn/my/myaccesstoken', go: '打开魔搭' },
      { title: '验证邮箱', text: '还是在「账号设置」里，填上邮箱并验证，不然免费额度用不了。' },
      { pic: 'copy', title: '复制「访问令牌」', text: '回到「访问令牌」页面，新建一个，然后点复制。剩下的交给我。', link: 'https://modelscope.cn/my/myaccesstoken', go: '打开访问令牌页面', copy: true },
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
    if (!next) return { phase: 'idle', error: '现在没有能引导的平台' };
    if (next !== g || !['open', 'checking', 'error'].includes(st.phase)) { run++; g = next; st = { phase: 'open' }; tried = ''; if (local) watch(); }
    const f = local && float();
    return { ...state(), float: !!f };
  }
  async function tryKey(key) {
    const k = g && pickKey(g, key);
    if (!k) { if (g) st = { phase: 'error', kind: 'format', error: `这不像${g.name}的 Key。请回到列表，点 Key 旁边的「复制」。` }; return state(); }
    if (st.phase === 'checking' && k === tried) return state();
    const me = ++run; tried = k; st = { phase: 'checking' };
    let r; try { r = await ready(g.id, k); } catch (e) { r = { ok: false, message: e.message }; }
    if (me !== run) return state();
    if (!r?.ok) {
      log(`${g.id} 的 Key 没通过：${r?.kind || ''}`);
      st = { phase: 'error', kind: r?.kind || 'other', error: r?.kind === 'auth' ? `${g.name}不认这个 Key。多半是没复制全，再点一次「复制」试试；还不行，就点「上一步」回去看看实名有没有通过。` : r?.kind === 'network' ? `连不上${g.name}，看看网络是不是断了，再试一次。` : String(r?.message || '测试没有通过'), detail: String(r?.detail || '').replaceAll(k, '***').slice(0, 600) };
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
