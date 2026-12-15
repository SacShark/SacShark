// 新版本提醒：启动 1 分钟后、之后每 12 小时，去 GitHub 看一眼最新发布的版本号（package.json 的 updateRepo）。
// 只发一个不带任何个人信息的请求（User-Agent 只写产品名），不下载、不自动安装：有新版就在菜单行显示一个格子，点了打开下载页。
// config.updateCheck === false 时不检查。没填 updateRepo（还没发布）时整个功能不工作。
import { APP_NAME, APP_VERSION, UPDATE_REPO } from './brand.js';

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
  const enabled = () => !!UPDATE_REPO && loadConfig().updateCheck !== false;

  async function check() {
    if (!enabled()) return state();
    if (busy) return busy;
    busy = (async () => {
      try {
        const r = await fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, {
          headers: { 'User-Agent': APP_NAME, Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15000) });
        if (r.status === 404) { st = { ...st, latest: '', newer: false, checkedAt: Date.now(), error: '' }; return state(); }   // 还没发布过
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const j = await r.json();
        const latest = String(j.tag_name || '').replace(/^v/i, '');
        st = { ...st, latest, url: /^https:\/\/github\.com\/[^\s"'<>]+$/.test(j.html_url || '') ? j.html_url : `https://github.com/${UPDATE_REPO}/releases`, notes: String(j.body || '').slice(0, 1500),
          newer: newer(latest, APP_VERSION), checkedAt: Date.now(), error: '' };
        if (st.newer) log(`有新版本 ${latest}（当前 ${APP_VERSION}）`);
      } catch (e) { st = { ...st, checkedAt: Date.now(), error: String(e.message || e).slice(0, 120) }; }
      return state();
    })().finally(() => { busy = null; });
    return busy;
  }
  const state = () => ({ ...st, enabled: enabled(), repo: UPDATE_REPO });
  setTimeout(() => { check(); setInterval(check, 12 * 3600e3).unref?.(); }, 60e3).unref?.();
  return { check, state };
}
