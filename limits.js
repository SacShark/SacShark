// 订阅额度：会话页底部那行用的 5 小时 / 每周 / Fable 用量。
// 数据由 Claude Code / Codex 自己查了告诉我们（和它们的 /usage 是同一份），这里不碰登录信息。
// 只有用订阅登录的才有；用 Key 按量付费的没有这些额度，一律返回 null。
import { takeFlagshipUse } from './flagship.js';

const data = { claude: null, codex: null };   // { windows: [{ mins, pct, reset }], fable: { pct, reset } | null, at }
export const limitsOf = kind => data[kind] || null;
const ms = v => { const n = typeof v === 'number' ? (v < 1e11 ? v * 1000 : v) : Date.parse(v); return Number.isFinite(n) ? Math.round(n / 6e4) * 6e4 : null; };   // 给的是 17:29:59.6 这种，凑成整分
const win = (mins, pct, reset) => (typeof pct === 'number' ? { mins, pct: Math.round(pct), reset: reset == null ? null : ms(reset) } : null);

// q = 开着的 Claude Code。接口标着实验性，拿不到就当没有
export async function readClaudeLimits(q) {
  const f = q?.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
  if (!f) return null;
  try {
    const u = await Promise.race([f.call(q), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 15000).unref?.())]);
    const rl = u?.rate_limits;
    if (!rl) { if (u?.rate_limits_available === false) data.claude = null; return null; }
    const fab = takeFlagshipUse(rl);
    // 它用缓存回答时不带 model_scoped：沿用上次的 Fable 用量；带了但是空的才是真没有
    const kept = rl.model_scoped ? null : data.claude?.fable || null;
    data.claude = { at: Date.now(), fable: fab ? { pct: fab.pct, reset: fab.resetsAt ? ms(fab.resetsAt) : null } : kept,
      windows: [win(300, rl.five_hour?.utilization, rl.five_hour?.resets_at), win(10080, rl.seven_day?.utilization, rl.seven_day?.resets_at)].filter(Boolean) };
    return data.claude;
  } catch { return null; }
}

// Codex 的额度：primary / secondary 两个窗口，长短看套餐（5 小时、一周、一个月都有）。更新时可能只带其中一个
export function takeCodexLimits(rl) {
  if (!rl) return null;
  const w = x => (x ? win(x.windowDurationMins || 0, x.usedPercent, x.resetsAt) : null);
  const got = [w(rl.primary), w(rl.secondary)].filter(x => x?.mins);
  if (!got.length) return null;
  const keep = (data.codex?.windows || []).filter(o => !got.some(g => g.mins === o.mins) && (o.reset || 0) > Date.now());
  data.codex = { at: Date.now(), fable: null, windows: [...got, ...keep].sort((a, b) => a.mins - b.mins) };
  return data.codex;
}
