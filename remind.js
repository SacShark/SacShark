// 定时提醒：「20 分钟后提醒我关火」「明早 8 点叫我」「每个工作日 10 点提醒我站起来走走」。
// 听懂时间交给前台模型（它只输出"多少秒后"或"几月几号几点"），算到点、存盘、补报都在这里，不靠模型。
// 带 run 的是到点去办事（「每天 8 点帮我查天气」）：当成用户在那时说了这句话，交给助手做。
// 到点：主界面出一张卡片 + 念出来 + 弹系统通知 + 推到手机（由 home.js 的 notify 实现）。
// 电脑关着 / 睡着时错过的：只提醒一次的，醒来后补一句并说明晚了多久；重复的晚了 1 小时以上就跳过这次，等下一次。
import fs from 'node:fs';
import path from 'node:path';
import { tr, lang } from './i18n.js';

const EVERY = Number(process.env.AGENT_DESK_REMIND_MS) || 5000;
const LATE_SAY = 2 * 60e3, LATE_SKIP = 3600e3, MAX = 200, DAY = 86400e3;
export const REPEATS = new Set(['daily', 'weekdays', 'weekly']);
const pad = n => String(n).padStart(2, '0');

// 给模型看的现在时间：它要据此换算"明天""周五""下午"
export function nowLine(now = new Date()) {
  const wd = lang() === 'en' ? ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] : ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${wd[now.getDay()]} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

// 日历上往后挪 n 天、钟点不变（不能直接加 24 小时：夏令时切换那天会差一小时）
function addDays(ms, n) { const d = new Date(ms); d.setDate(d.getDate() + n); return d.getTime(); }
const weekend = ms => [0, 6].includes(new Date(ms).getDay());

// 下一次：比 now 晚的第一个符合重复规则的时间
export function nextAt(at, repeat, now = Date.now()) {
  if (!REPEATS.has(repeat)) return null;
  const step = repeat === 'weekly' ? 7 : 1;
  const skip = Math.max(0, Math.floor((now - at) / (step * DAY)) - 1) * step;   // 隔了很久（电脑几个月没开）不用一天天数
  let t = skip ? addDays(at, skip) : at;
  while (t <= now || (repeat === 'weekdays' && weekend(t))) t = addDays(t, step);
  return t;
}

// 前台模型给的 { in: 秒 } 或 { at: "2026-12-16 08:00" } → 毫秒时间戳。返回 { at } 或 { err: 'bad' | 'past' | 'far' }
export function resolveWhen({ in: sec, at, repeat }, now = Date.now()) {
  let t;
  if (sec != null && sec !== '' && Number.isFinite(Number(sec))) {
    if (Number(sec) < 1) return { err: 'past' };
    t = now + Number(sec) * 1000;
  } else {
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})[T\s]+(\d{1,2}):(\d{2})/.exec(String(at || '').trim());
    if (!m) return { err: 'bad' };
    const [y, mo, d, h, mi] = m.slice(1).map(Number);
    const x = new Date(y, mo - 1, d, h, mi);
    if (x.getMonth() !== mo - 1 || x.getDate() !== d || h > 23 || mi > 59) return { err: 'bad' };   // 2 月 30 号这种
    t = x.getTime();
  }
  if (REPEATS.has(repeat) && (t <= now || (repeat === 'weekdays' && weekend(t)))) t = nextAt(t, repeat, now);
  if (t <= now - 60e3) return { err: 'past' };   // 这一分钟内的不算过去（说话、想的时候过了几秒）
  if (t > now + 5 * 366 * DAY) return { err: 'far' };
  return { at: t };
}

// 说给人听的时间：「今天下午 3 点半」「明天早上 8 点」/ "tomorrow at 8:00 AM"
export function fmtWhen(at, now = Date.now()) {
  const a = new Date(at), n = new Date(now);
  const dd = Math.round((new Date(a.getFullYear(), a.getMonth(), a.getDate()) - new Date(n.getFullYear(), n.getMonth(), n.getDate())) / DAY);
  const h = a.getHours(), mi = a.getMinutes(), other = a.getFullYear() !== n.getFullYear();
  if (lang() === 'en') {
    const day = dd === 0 ? 'today' : dd === 1 ? 'tomorrow' : a.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', ...(other ? { year: 'numeric' } : {}) });
    return `${day} at ${h % 12 || 12}:${pad(mi)} ${h < 12 ? 'AM' : 'PM'}`;
  }
  const day = { 0: '今天', 1: '明天', 2: '后天' }[dd] || `${other ? `${a.getFullYear()} 年 ` : ''}${a.getMonth() + 1} 月 ${a.getDate()} 日`;
  const ap = h < 6 ? '凌晨' : h < 9 ? '早上' : h < 12 ? '上午' : h < 13 ? '中午' : h < 18 ? '下午' : '晚上';
  return `${day}${ap} ${h <= 12 ? h : h - 12} 点${mi === 0 ? '' : mi === 30 ? '半' : ` ${mi} 分`}`;
}
export function fmtRepeat(r) {
  const at = new Date(r.at), clock = fmtWhen(r.at, r.at).replace(/^今天|^today at /, '');
  if (lang() === 'en') return r.repeat === 'daily' ? `every day at ${clock}` : r.repeat === 'weekdays' ? `every weekday at ${clock}` : `every ${at.toLocaleDateString('en-US', { weekday: 'long' })} at ${clock}`;
  return (r.repeat === 'daily' ? '每天' : r.repeat === 'weekdays' ? '工作日每天' : `每周${'日一二三四五六'[at.getDay()]}`) + clock;
}
export function span(ms) {
  if (ms < 60e3) { const s = Math.max(1, Math.round(ms / 1000)); return tr(`${s} 秒`, `${s} second${s === 1 ? '' : 's'}`); }
  const m = Math.round(ms / 60e3), h = Math.floor(m / 60), r = m % 60;
  if (m >= 48 * 60) return tr(`${Math.round(m / 1440)} 天`, `${Math.round(m / 1440)} days`);
  if (!h) return tr(`${m} 分钟`, `${m} minute${m === 1 ? '' : 's'}`);
  return tr(`${h} 小时${r ? ` ${r} 分钟` : ''}`, `${h} hour${h === 1 ? '' : 's'}${r ? ` ${r} min` : ''}`);
}
export const describe = (r, now = Date.now()) => `${r.repeat ? fmtRepeat(r) : fmtWhen(r.at, now)}${r.text && r.run ? tr(`去办：${r.text}`, `, do: ${r.text}`) : r.text ? tr(`：${r.text}`, `: ${r.text}`) : ''}`;

export function createRemind({ dataDir, notify, changed = () => {}, log = () => {} }) {
  const FILE = path.join(dataDir, 'reminders.json');
  let list = [], timer = null;
  try { const d = JSON.parse(fs.readFileSync(FILE, 'utf8')); if (Array.isArray(d)) list = d.filter(r => r && Number.isFinite(r.at)); }
  catch (e) { if (e.code !== 'ENOENT') { log(`提醒文件读不了，另存为 reminders.json.bad：${e.message}`); try { fs.copyFileSync(FILE, FILE + '.bad'); } catch { /* ignore */ } } }
  function save() {
    list.sort((a, b) => a.at - b.at);
    fs.writeFileSync(FILE + '.tmp', JSON.stringify(list, null, 1)); fs.renameSync(FILE + '.tmp', FILE);   // 先写临时文件再换：写到一半断电也不会把提醒全丢了
    changed();
  }
  const newId = () => { let i = 1; while (list.some(r => r.id === i)) i++; return i; };   // 小编号，用户好说、模型也不容易抄错

  // 加一个，或者改已有的（给了 id）。返回 { ok, r } 或 { ok: false, err }
  // run（或 do）= 到点不是说一声，而是去把 text 这件事做了
  function set({ id, text, repeat, run, do: go, ...when }) {
    const old = id ? list.find(r => r.id === Number(id)) : null;
    if (id && !old) return { ok: false, err: 'none' };
    const rep = repeat === undefined && old ? old.repeat : REPEATS.has(repeat) ? repeat : '';
    const hasWhen = when.in != null || when.at;
    if (!hasWhen && !old) return { ok: false, err: 'bad' };
    const w = hasWhen ? resolveWhen({ ...when, repeat: rep }) : { at: old.at };
    if (w.err) return { ok: false, err: w.err };
    if (!old && list.length >= MAX) return { ok: false, err: 'full' };
    const r = old || { id: newId(), added: Date.now() };
    Object.assign(r, { at: w.at, repeat: rep });
    const act = run ?? go; if (act === true) r.run = true; else if (act === false) delete r.run;
    if (!old || String(text || '').trim()) r.text = String(text || '').trim().slice(0, 300);
    if (!old) list.push(r);
    save();
    log(`${old ? '改' : '加'}提醒 #${r.id} ${new Date(r.at).toLocaleString()} ${r.repeat}`);
    return { ok: true, r };
  }
  // which：编号 / 'all'。返回被取消的
  function cancel(which) {
    const gone = which === 'all' ? [...list] : list.filter(r => r.id === Number(which));
    if (gone.length) { list = list.filter(r => !gone.includes(r)); save(); }
    return gone;
  }
  function tick(now = Date.now()) {
    const due = list.filter(r => r.at <= now);
    if (!due.length) return;
    for (const r of due) {
      const late = now - r.at, fired = { ...r };
      if (r.repeat) r.at = nextAt(r.at, r.repeat, now); else list = list.filter(x => x !== r);
      if (r.repeat && late > LATE_SKIP) { log(`提醒 #${r.id} 错过了 ${span(late)}，等下一次`); continue; }
      try { notify(fired, late > LATE_SAY ? late : 0); } catch (e) { log(`提醒 #${r.id} 没发出去：${e.message}`); }
    }
    save();
  }
  function start() { if (!timer) { timer = setInterval(() => { try { tick(); } catch (e) { log(`提醒循环出错：${e.message}`); } }, EVERY); timer.unref?.(); } }
  return { start, tick, set, cancel, list: () => [...list].sort((a, b) => a.at - b.at) };
}
