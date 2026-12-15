// 新版本提醒：启动 1 分钟后、之后每 12 小时，看一眼最新发布的版本号。
// 先看官网上的版本信息文件（package.json 的 updateFeed，国内也能访问，下载地址在 dl.sacshark.com），
// 看不到再去 GitHub（package.json 的 updateRepo）。
// 只发一个不带任何个人信息的请求（User-Agent 只写产品名），不下载、不自动安装：有新版就在菜单行显示一个格子，点了打开下载页。
// config.updateCheck === false 时不检查。没填 updateRepo（还没发布）时整个功能不工作。
import { APP_NAME, APP_VERSION, UPDATE_REPO, UPDATE_FEED } from './brand.js';

// 比版本号：1.2.10 > 1.2.9；前缀 v 和 -beta 之类的后缀忽略
export function newer(a, b) {
  const p = v => String(v || '').replace(/^v/i, '').split(/[-+]/)[0].split('.').map(n => parseInt(n, 10) || 0);
  const x = p(a), y = p(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); }
  return false;
}

export function createUpdater({ loadConfig, log = () => {} }) {
  let st = { current: APP_VERSION, latest: '', url: '', notes: '', newer: false, checkedAt: 0, error: '' };
  let busy = null;
  const enabled = () => !!(UPDATE_REPO || UPDATE_FEED) && loadConfig().updateCheck !== false;
  // 只接受我们自己的网站和 GitHub 上的链接，防止版本文件被篡改后把人引到别处
  const okUrl = u => typeof u === 'string' && /^https:\/\/((dl\.)?sacshark\.com|github\.com)\/[^\s"'<>]*$/.test(u);
  const platKey = process.platform === 'win32' ? `win-${process.arch}` : process.platform === 'darwin' ? `mac-${process.arch}` : `${process.platform}-${process.arch}`;

  async function fromFeed() {
    const r = await fetch(UPDATE_FEED + (UPDATE_FEED.includes('?') ? '&' : '?') + 't=' + Date.now(), {
      headers: { 'User-Agent': APP_NAME, Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    const latest = String(j.version || '').replace(/^v/i, '');
    if (!/^\d+\.\d+/.test(latest)) throw new Error('版本信息文件格式不对');
    const dl = (j.downloads || {})[platKey];
    const url = okUrl(dl) ? dl : okUrl(j.page) ? j.page : 'https://sacshark.com/';
    const notes = typeof j.notes === 'object' ? String(j.notes.zh || j.notes.en || '') : String(j.notes || '');
    return { latest, url, page: okUrl(j.page) ? j.page : '', notes: notes.slice(0, 1500) };
  }
  async function fromGitHub() {
    const r = await fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, {
      headers: { 'User-Agent': APP_NAME, Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15000) });
    if (r.status === 404) return { latest: '', url: '', notes: '' };   // 还没发布过
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    return { latest: String(j.tag_name || '').replace(/^v/i, ''), url: okUrl(j.html_url) ? j.html_url : `https://github.com/${UPDATE_REPO}/releases`, notes: String(j.body || '').slice(0, 1500) };
  }

  async function check() {
    if (!enabled()) return state();
    if (busy) return busy;
    busy = (async () => {
      try {
        let got = null, err1 = '';
        if (UPDATE_FEED) { try { got = { ...(await fromFeed()), source: 'site' }; } catch (e) { err1 = String(e.message || e); } }
        if (!got && UPDATE_REPO) got = { ...(await fromGitHub()), source: 'github' };
        if (!got) throw new Error(err1 || '没有可用的更新来源');
        st = { ...st, ...got, newer: !!got.latest && newer(got.latest, APP_VERSION), checkedAt: Date.now(), error: '' };
        if (st.newer) log(`有新版本 ${got.latest}（当前 ${APP_VERSION}，来源 ${got.source}）`);
      } catch (e) { st = { ...st, checkedAt: Date.now(), error: String(e.message || e).slice(0, 120) }; }
      return state();
    })().finally(() => { busy = null; });
    return busy;
  }
  const state = () => ({ ...st, enabled: enabled(), repo: UPDATE_REPO });
  setTimeout(() => { check(); setInterval(check, 12 * 3600e3).unref?.(); }, 60e3).unref?.();
  return { check, state };
}
