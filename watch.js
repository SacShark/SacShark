// 异常占用主动提醒（不写死服务名）：
// 每分钟看一次各程序（按 system.procs 的分组）占多少内存 / 显存，每 10 分钟记一个样本当"平时"。
// 某个程序平时很稳定、现在突然比平时多很多（像相册从一百多 M 涨到 3G），连续 3 分钟都这样，就主动说一声，问要不要查。
// 平时就忽高忽低的程序（浏览器、ComfyUI、训练）靠"稳定性"过滤掉，不提醒；用户点"以后不提醒它"的记在 config.watchIgnore。
// 另外整机内存快满（≥92%）持续 3 分钟，也说一声，带上占得最多的几个。
import fs from 'node:fs';
import path from 'node:path';
import { tr } from './i18n.js';

const CHECK_EVERY = Number(process.env.AGENT_DESK_WATCH_MS) || 60e3; // 测试时可以调短
const SAMPLE_EVERY = 10 * 60e3;
const FULL_AT = Number(process.env.AGENT_DESK_WATCH_FULL) || 0.92;   // 整机内存用到多少算快满（测试时可以调低）
const MIN_SAMPLES = 18;          // 至少 3 小时的样本才开始判断
const KEEP = 1000;               // 约 7 天
const COOLDOWN = 6 * 3600e3;     // 同一个程序 6 小时内只提醒一次
const GB = 2 ** 30, MB = 2 ** 20;
// 前台是这些程序时，就算它用了很多显存也不算在玩游戏
const NOT_GAMES = /^(chrome|msedge|firefox|brave|opera|explorer|dwm|code|cursor|windowsterminal|powershell|cmd|potplayer.*|vlc|mpv|obs.*|python.*|node|comfyui.*|blender|photoshop|premiere.*|davinci.*|resolve)$/i;

// 用户在玩游戏 / 全屏：不打扰。state 是 Windows 的 SHQueryUserNotificationState：
// 2 全屏程序 / 3 D3D 全屏游戏 / 4 演示模式 / 7 全屏的商店应用。窗口化的游戏靠"前台程序用了 ≥1G 显存、又不是浏览器之类"认出来
export function isGaming(fg, rows) {
  if ([2, 3, 4, 7].includes(fg.state)) return `全屏中（${fg.name || '未知程序'}）`;
  if (!fg.pid || NOT_GAMES.test(fg.name)) return '';
  const row = rows.find(r => r.pids?.includes(fg.pid));
  return row && row.gpu >= GB ? `前台在玩 ${row.label}` : '';
}

const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : 0; };
export const fmt = b => (b >= GB ? `${(b / GB).toFixed(1)}G` : `${Math.round(b / MB)}M`);

// 判断一个程序的某项（内存/显存）是不是异常：hist 是平时的样本（字节）
export function abnormal(cur, hist) {
  if (hist.length < MIN_SAMPLES) return null;
  const med = median(hist);
  const lo = pct(hist, 0.1), hi = pct(hist, 0.9);
  if (hi > Math.max(1.6 * lo, lo + 300 * MB)) return null; // 平时就忽高忽低（浏览器、跑图、训练）：不算异常
  if (cur >= GB && cur >= Math.max(2.5 * med, med + 800 * MB)) return med;
  return null;
}

export function createWatch({ dataDir, system, loadConfig, notify, log = () => {} }) {
  const FILE = path.join(dataDir, 'watch_baseline.json');
  let base = {};
  try { base = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { base = {}; }
  let lastSample = 0, fullHigh = 0, timer = null, busy = false, quietLog = 0;
  // 负载记录：每次检查（约每分钟）记一个点，留 24 小时，画「负载趋势」图用。重启后从文件接着记
  const HFILE = path.join(dataDir, 'watch_history.json'), H_SPAN = 24 * 3600e3;
  let hist = { labels: {}, pts: [] }, hSaved = 0;
  try { const h = JSON.parse(fs.readFileSync(HFILE, 'utf8')); if (Array.isArray(h.pts)) hist = { labels: h.labels || {}, pts: h.pts }; } catch { /* 第一次 */ }
  function record(rows, mem, gpu, now, hw) {
    const apps = {};
    for (const r of rows) if (r.mem + r.gpu >= 150 * MB) { apps[r.key] = [Math.round(r.mem / MB), Math.round(r.gpu / MB)]; hist.labels[r.key] = r.label; }
    hist.pts.push({ t: now, mem: mem ? [Math.round(mem[0] / MB), Math.round(mem[1] / MB)] : null, gpu: gpu ? [Math.round(gpu[0] / MB), Math.round(gpu[1] / MB)] : null, apps, hw: hw || null });
    lastHw = { ...(hw || {}), mem: mem ? Math.round(100 * mem[0] / mem[1]) : null, vram: gpu ? Math.round(100 * gpu[0] / gpu[1]) : null, t: now };
    while (hist.pts.length && hist.pts[0].t < now - H_SPAN) hist.pts.shift();
    if (now - hSaved > 2 * 60e3) {   // 2 分钟存一次盘：服务重启最多丢 2 分钟
      hSaved = now;
      const used = new Set(hist.pts.flatMap(p => Object.keys(p.apps)));
      for (const k of Object.keys(hist.labels)) if (!used.has(k)) delete hist.labels[k];
      fs.promises.writeFile(HFILE, JSON.stringify(hist)).catch(() => {});
    }
  }
  // 硬件：CPU / GPU 使用率、内存 / 显存占比、温度。和程序负载同一批点
  let lastHw = null;
  function hwHistory(hours = 1) {
    const now = Date.now(), first = hist.pts[0]?.t ?? now, from = Math.max(now - hours * 3600e3, Math.min(first, now - 10 * 60e3));
    const pts = hist.pts.filter(p => p.t >= from);
    // 每格至少 1 分钟（每分钟才记一次）：刚开始记录、时间跨度短时格子少一些，不然大多数格子是空的，连不成线
    const BUCKETS = Math.max(2, Math.min({ 1: 60, 6: 120, 24: 144 }[hours] || 60, Math.ceil((now - from) / 60e3))), step = (now - from) / BUCKETS;
    const pct = (p, k) => k === 'mem' ? (p.mem ? 100 * p.mem[0] / p.mem[1] : null) : k === 'vram' ? (p.gpu ? 100 * p.gpu[0] / p.gpu[1] : null) : p.hw?.[k] ?? null;
    const keys = ['cpu', 'gpu', 'mem', 'vram', 'cpuTemp', 'gpuTemp', 'gpuPower'], out = Object.fromEntries(keys.map(k => [k, []])), t = [];
    for (let i = 0; i < BUCKETS; i++) {
      const a = from + i * step, b = a + step, inB = pts.filter(p => p.t >= a && p.t < b);
      t.push(Math.round(b));
      for (const k of keys) { const v = inB.map(p => pct(p, k)).filter(x => x != null); out[k].push(v.length ? Math.round(Math.max(...v)) : null); }
    }
    return { hours, t, ...out, now: lastHw };
  }
  // 给图用：最近 hours 小时，按时间分桶（每桶取最大值，峰值不会被抹平），挑最占的 5 个程序，其余合成「其他」
  function history(hours = 1, metric = 'mem') {
    const now = Date.now(), idx = metric === 'gpu' ? 1 : 0;
    // 刚开始记录、还不满所选时长的：横轴从第一个点开始（至少 10 分钟宽），不留一大片空白
    const first = hist.pts[0]?.t ?? now, from = Math.max(now - hours * 3600e3, Math.min(first, now - 10 * 60e3));
    const pts = hist.pts.filter(p => p.t >= from);
    // 每格至少 1 分钟（每分钟才记一次）：刚开始记录、时间跨度短时格子少一些，不然大多数格子是空的，连不成线
    const BUCKETS = Math.max(2, Math.min({ 1: 60, 6: 120, 24: 144 }[hours] || 60, Math.ceil((now - from) / 60e3))), step = (now - from) / BUCKETS;
    const peak = {};
    for (const p of pts) for (const [k, v] of Object.entries(p.apps)) peak[k] = Math.max(peak[k] || 0, v[idx]);
    const top = Object.entries(peak).filter(([, v]) => v >= 100).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k]) => k);
    const t = [], series = Object.fromEntries([...top, '__other'].map(k => [k, []])), total = [];
    for (let i = 0; i < BUCKETS; i++) {
      const a = from + i * step, b = a + step, inB = pts.filter(p => p.t >= a && p.t < b);
      t.push(Math.round(b));
      if (!inB.length) { for (const k in series) series[k].push(null); total.push(null); continue; }
      for (const k of top) series[k].push(Math.max(...inB.map(p => (p.apps[k] || [0, 0])[idx])));
      series.__other.push(Math.max(...inB.map(p => Object.entries(p.apps).filter(([k]) => !top.includes(k)).reduce((s, [, v]) => s + v[idx], 0))));
      const tot = inB.map(p => p[metric]).filter(Boolean);
      total.push(tot.length ? Math.max(...tot.map(x => x[0])) : null);
    }
    const last = [...hist.pts].reverse().find(p => p[metric]);
    return { hours, metric, t, total, cap: last ? last[metric][1] : null, since: hist.pts[0]?.t || null,
      series: [...top.map(k => ({ key: k, label: hist.labels[k] || k, vals: series[k] })), { key: '__other', label: tr('其他', 'Other'), vals: series.__other }] };
  }

  // 要提醒之前问一下：用户在玩游戏 / 全屏就先不说（过后还高的话，游戏一结束就会提醒）
  async function quiet(rows) {
    if (loadConfig().watchWhileGaming === true || !system.foreground) return '';
    const why = isGaming(await system.foreground().catch(() => ({ state: 0 })), rows);
    if (why && Date.now() - quietLog > 10 * 60e3) { quietLog = Date.now(); log(`有占用要提醒，但${why}，先不打扰`); }
    return why;
  }
  const high = new Map(), told = new Map();

  async function check() {
    if (busy) return;
    busy = true;
    try {
      const cfg = loadConfig();
      if (cfg.watch === false) return;
      const { rows, mem, gpu, hw } = await system.procs();
      const now = Date.now();
      record(rows, mem, gpu, now, hw);
      if (now - lastSample >= SAMPLE_EVERY) {
        lastSample = now;
        for (const r of rows) {
          const b = base[r.key] ||= { label: r.label, mem: [], gpu: [] };
          b.label = r.label;
          b.mem = [...b.mem, Math.round(r.mem / MB)].slice(-KEEP);
          b.gpu = [...b.gpu, Math.round(r.gpu / MB)].slice(-KEEP);
        }
        try { fs.writeFileSync(FILE, JSON.stringify(base)); } catch { /* ignore */ }
      }
      const ignore = new Set(cfg.watchIgnore || []);
      for (const r of rows) {
        const b = base[r.key];
        if (!b || ignore.has(r.key)) continue;
        const hits = [];
        for (const [k, name] of [['mem', tr('内存', 'memory')], ['gpu', tr('显存', 'VRAM')]]) {
          const med = abnormal(r[k], b[k].map(x => x * MB));
          if (med != null) hits.push(tr(`${name}${fmt(r[k])}，平时只有${fmt(med)}左右`, `${fmt(r[k])} of ${name} (usually around ${fmt(med)})`));
        }
        const n = hits.length ? (high.get(r.key) || 0) + 1 : 0;
        high.set(r.key, n);
        if (n >= 3 && now - (told.get(r.key) || 0) > COOLDOWN) {
          if (await quiet(rows)) continue;
          told.set(r.key, now);
          log(`异常占用：${r.label} ${hits.join('；')}`);
          notify({ key: r.key, label: r.label, text: tr(`「${r.label}」现在占了${hits.join('；')}。要我查查是怎么回事吗？`, `"${r.label}" is now using ${hits.join(' and ')}. Want me to look into it?`) });
        }
      }
      // 整机内存快满
      if (mem && mem[0] / mem[1] >= FULL_AT) fullHigh++; else fullHigh = 0;
      // 内存满着就每次都报给主界面（附上现在的数字）：要不要念、要不要推到手机、还是只刷新那张卡片上的数字，由主界面决定
      if (fullHigh >= 3) {
        const pct = Math.round(mem[0] / mem[1] * 100);
        const top = rows.filter(r => r.mem >= 500 * MB).sort((a, b) => b.mem - a.mem).slice(0, 3).map(r => `${r.label} ${fmt(r.mem)}`);
        notify({ key: '', full: true, pct, quiet: await quiet(rows), label: tr('内存', 'Memory'),
          text: tr(`电脑内存快满了（用了${pct}%）${top.length ? `，占得最多的是${top.join('、')}` : ''}。要我看看能关掉哪些吗？`, `The computer's memory is almost full (${pct}% used)${top.length ? `. Biggest users: ${top.join(', ')}` : ''}. Want me to see what can be closed?`) });
      }
    } catch (e) {
      log(`占用检查出错：${e.message}`);
    } finally {
      busy = false;
    }
  }

  function start() {
    if (timer) return;
    timer = setInterval(check, CHECK_EVERY);
    timer.unref?.();
    setTimeout(check, CHECK_EVERY).unref?.();
  }
  function baseline() {
    return Object.entries(base).map(([key, b]) => ({ key, label: b.label, n: b.mem.length, mem: median(b.mem) * MB, gpu: median(b.gpu) * MB }));
  }
  return { start, check, baseline, history, hwHistory };
}
