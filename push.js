// 不在电脑前时推到手机：用 Bark（iPhone 上的免费推送 App，https://bark.day.app）。
// 设置：config.bark = { key, server }。key 在 Bark App 首页那个网址里（https://api.day.app/<key>/…），整段网址贴进来也认。
// 什么时候推由 home.js 决定（做完了 / 要确认 / 出错 / 主动提醒，并且人不在电脑前、也没在看页面）。

import { APP_NAME } from './brand.js';

export function parseBark(input) {
  const s = String(input || '').trim();
  if (!s) return null;
  const m = /^(https?:\/\/[^/\s]+)\/([A-Za-z0-9_-]{8,})(?:\/|$)/.exec(s);
  if (m) return { server: m[1], key: m[2] };
  if (/^[A-Za-z0-9_-]{8,}$/.test(s)) return { server: 'https://api.day.app', key: s };
  return null;
}

export function createPush({ loadConfig, log = () => {} }) {
  const conf = () => {
    const b = loadConfig().bark || {};
    return b.key ? { key: String(b.key), server: String(b.server || 'https://api.day.app').replace(/\/+$/, '') } : null;
  };
  // title / body：通知的标题和内容；url：点通知打开的网页；urgent：「时效性通知」，专注模式下也会弹
  async function send({ title, body, url, urgent = false, group }) {
    const c = conf();
    if (!c) return false;
    try {
      const r = await fetch(`${c.server}/push`, {
        method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8' }, signal: AbortSignal.timeout(10000),
        body: JSON.stringify({ device_key: c.key, title, body: String(body || '').slice(0, 800), group: group || APP_NAME, ...(url ? { url } : {}), ...(urgent ? { level: 'timeSensitive' } : {}) }),
      });
      if (!r.ok) log(`Bark 推送失败：HTTP ${r.status}`);
      return r.ok;
    } catch (e) { log(`Bark 推送失败：${e.message}`); return false; }
  }
  return { send, configured: () => !!conf(), server: () => conf()?.server || '' };
}
