// 陪伴提醒：知道用户在干什么，默默守着，只在值得说的时候说一句。宁可不说，也别烦人。
//
// 看什么：前台是哪个程序（名字、路径）、用了多久、多久没碰键鼠、是不是全屏。不读窗口标题，不截图，不碰别的程序的内存。
// 记什么（都只在这台电脑的 care.json 里，用户看得到、能清空）：每天各程序用了多少分钟；每天几点开始用电脑、几点停。
// 说什么：比平时晚了很多还没睡 / 连着坐了很久 / 前台的程序闪退了 / 系统盘快满 / 几小时后要下雨雪。
// 除了下雨和硬盘（不需要知道用户在干什么，默认开），其余默认关，由助手先问一次用户。
// 闸门：全屏时先等一等、放映演示时不说、人不在不说、刚说过话不说、两次至少隔 45 分钟、一天最多 4 次。
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { tr } from './i18n.js';

const MIN = 60e3, H = 3600e3, DAY = 24 * H;
const STEP = Number(process.env.AGENT_DESK_CARE_MS) || 10e3;         // 多久看一次
const FAST = Number(process.env.AGENT_DESK_CARE_FAST) || 1;          // 测试用：把下面这些时长缩短多少倍
const ACTIVE = 2 * MIN;               // 2 分钟内碰过键鼠算人在
const FULL_ACTIVE = 2 * H;            // 全屏（看片、用手柄玩）不碰键鼠也算人在，最多这么久
const SLEEP_GAP = 5 * H;              // 超过 5 小时没动静：算睡了一觉（或者出门了），新的一天从再次开始用算起
const BREAK = 10 * MIN;               // 离开 10 分钟以上才算歇过
const SIT = 3 * H;                    // 连着坐这么久说一次
const UP_MAX = 16 * H;                // 还不了解作息时：醒了 16 小时算很晚
const LATE_BY = 1.5 * H;              // 比平时多醒 / 晚睡这么久才说
const GAP = 45 * MIN, PER_DAY = 4, HOLD = 15 * MIN, EXPIRE = 2 * H;
const KEEP_SPANS = 60, KEEP_DAYS = 60;

// 不算"在用某个程序"的：桌面、系统界面、我们自己
const SHELL = /^(explorer|shellexperiencehost|searchhost|searchapp|startmenuexperiencehost|lockapp|logonui|textinputhost|applicationframehost|openwith|rundll32|dwm|finder|dock|loginwindow|sacshark|electron)$/i;
const GAME_DIR = /[\\/](?:steamapps[\\/]common|XboxGames|Epic Games|GOG Games|GOG Galaxy[\\/]Games|Riot Games|Ubisoft Game Launcher[\\/]games|EA Games|Origin Games)[\\/]([^\\/]+)/i;
const NOT_GAME = /^(launcher|epic ?online ?services|wallpaper_engine|.*redistributables|directxredist|lossless scaling|cpucores|steamvr|soundpad|obs studio|blender|krita|vpet)$/i;

// 一次观察 → { exe, name, dir, game }。名字优先用游戏文件夹（很多游戏的程序都叫 Game-Win64-Shipping）
export function whoIs({ path: p = '', desc = '', name = '' }) {
  const exe = (path.win32.basename(p) || name || '').replace(/\.exe$/i, '');
  if (!exe) return null;
  const g = GAME_DIR.exec(p);
  const game = !!g && !NOT_GAME.test(g[1]);
  return { exe, name: game ? g[1].trim() : (desc && desc.length <= 40 ? desc.replace(/ Host$/, '') : exe), game, dir: game ? p.slice(0, g.index + g[0].length) : '', shell: SHELL.test(exe) };
}

const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; };
const minutesOf = ms => { const d = new Date(ms); return d.getHours() * 60 + d.getMinutes(); };
// 钟点的平均值和离散程度（跨零点也对：23:30 和 00:30 的平均是 0 点，不是中午 12 点）。spread：0 = 每天同一时刻，1 = 完全没规律
export function clockMean(list) {
  if (!list.length) return null;
  let x = 0, y = 0;
  for (const m of list) { x += Math.cos(m / 1440 * 2 * Math.PI); y += Math.sin(m / 1440 * 2 * Math.PI); }
  const r = Math.hypot(x, y) / list.length;
  return { at: Math.round(((Math.atan2(y, x) / (2 * Math.PI) + 1) % 1) * 1440) % 1440, spread: 1 - r };
}
export const hm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

// 作息：最近 14 段"醒着"的记录（s=开始用电脑，e=最后一次动静）。至少 4 段、每段 2 小时以上才下结论
// regular：每天的钟点差不多（大致 ±2 小时以内）；不规律的人（每天往后漂）只看"醒了多久"，不看几点
export function rhythm(spans) {
  const done = spans.slice(0, -1).filter(x => x.e - x.s >= 2 * H && x.e - x.s <= 30 * H).slice(-14);
  if (done.length < 4) return { days: done.length, ready: false };
  const s = clockMean(done.map(x => minutesOf(x.s))), e = clockMean(done.map(x => minutesOf(x.e)));
  return { days: done.length, ready: true, start: s.at, end: e.at, regular: s.spread < 0.12 && e.spread < 0.12, length: median(done.map(x => x.e - x.s)) };
}
// 现在对这个用户来说是不是很晚了。返回 '' 或原因（up=醒太久，clock=过了平时停下来的时间）
export function isLate(now, span, r) {
  if (!span) return '';
  const up = now - span.s;
  if (r.ready) {
    if (r.regular) {
      const past = ((minutesOf(now) - r.end + 1440) % 1440) * MIN;   // 过了平时停下来的时间多久
      if (past >= LATE_BY && past < 8 * H && up > 2 * H) return 'clock';
    }
    return up >= Math.max(r.length + LATE_BY, 14 * H) ? 'up' : '';
  }
  return up >= UP_MAX ? 'up' : '';
}
// 这个钟点用户平时醒着吗（决定要不要往手机上推）。还不了解作息：早 8 点到晚 11 点
export function usuallyAwake(now, r, span = null) {
  const m = minutesOf(now);
  if (r.ready && !r.regular) return !!span && now - span.s < r.length;   // 作息不固定：从这次醒来算，还没到平时一天的长度
  const [a, b] = r.ready ? [r.start, r.end] : [8 * 60, 23 * 60];
  return a <= b ? m >= a && m <= b : m >= a || m <= b;
}

// 预报 → 几小时后开始下的那一场。w = Open-Meteo 的 { current, hourly }（时间是 unix 秒）。现在就在下、太小、把握不大的不算
const FREEZING = new Set([56, 57, 66, 67]), SNOW = new Set([71, 73, 75, 77, 85, 86]), STORM = new Set([95, 96, 99]);
export function wetAhead(w, now = Date.now()) {
  const h = w?.hourly, c = w?.current;
  if (!h?.time || !c) return null;
  if (c.precipitation > 0 || (c.weather_code >= 51 && c.weather_code <= 99)) return null;
  const wet = i => (h.precipitation_probability?.[i] ?? 100) >= 60 && (h.precipitation[i] >= 0.3 || h.snowfall?.[i] >= 0.3);
  const a = h.time.findIndex((t, i) => t * 1000 > now && wet(i));   // 每个钟点的雨量是「前一小时」的合计：19:00 那格 = 18:00~19:00 下的
  if (a < 0) return null;
  const at = (h.time[a] - 3600) * 1000;
  if (at - now < 20 * MIN || at - now > 6 * H) return null;
  let b = a; while (b + 1 < h.time.length && (wet(b + 1) || wet(b + 2))) b++;   // 中间停一小时算同一场
  const idx = []; for (let i = a; i <= b; i++) idx.push(i);
  const mm = idx.reduce((s, i) => s + h.precipitation[i], 0), cm = idx.reduce((s, i) => s + (h.snowfall?.[i] || 0), 0), codes = idx.map(i => h.weather_code[i]);
  const kind = codes.some(x => FREEZING.has(x)) ? 'freezing' : codes.some(x => STORM.has(x)) ? 'storm' : cm > 0 && codes.filter(x => SNOW.has(x)).length * 2 >= codes.length ? 'snow' : 'rain';
  if (kind === 'snow' ? cm < 1 : kind === 'rain' && mm < 0.8) return null;   // 飘几粒雪、零星几滴不值得说
  return { at, end: h.time[b] * 1000, kind, mm: Math.round(mm * 10) / 10, cm: Math.round(cm * 10) / 10 };
}

export function createCare({ dataDir, appDir, loadConfig, say, place, system, log = () => {}, platform = process.platform, now: clock = Date.now }) {
  const FILE = path.join(dataDir, 'care.json'), WIN = platform === 'win32', MAC = platform === 'darwin';
  let d = {};
  try { d = JSON.parse(fs.readFileSync(FILE, 'utf8')) || {}; } catch { /* 第一次 */ }
  d.spans = Array.isArray(d.spans) ? d.spans : []; d.use ||= {}; d.said = Array.isArray(d.said) ? d.said : []; d.told ||= {};
  let dirty = false, savedAt = 0;
  const save = (force = false) => { if (!dirty || (!force && clock() - savedAt < MIN)) return; dirty = false; savedAt = clock(); try { fs.writeFileSync(FILE, JSON.stringify(d)); } catch (e) { log(`存不了 care.json：${e.message}`); } };
  const conf = () => ({ on: false, rest: true, late: true, crash: true, rain: true, disk: true, ...(loadConfig().care || {}) });

  let last = null;       // 上一次观察 { t, app, pid, idle, full, state }
  let app = null;        // 正在用的程序 { ...whoIs, since, seen }；切走不到 10 分钟又回来算同一段
  const apps = new Map();
  let sitting = 0, sat = 0, pending = [], lastTalk = 0, crashed = new Map();
  const span = () => d.spans.at(-1) || null;

  // 一次观察。o = { path, desc, name, pid, idle（秒）, state }
  function observe(o, t = clock()) {
    const c = conf(), w = whoIs(o), full = [2, 3, 4, 7].includes(o.state), idle = Math.max(0, Number(o.idle) || 0) * 1000;
    const here = w?.exe?.toLowerCase() !== 'lockapp' && w?.exe !== 'LogonUI' && (idle < ACTIVE || (full && idle < FULL_ACTIVE));
    const prev = last; last = { t, app: w, pid: o.pid, idle, full, state: o.state, here };
    if (!here) { sitting = sitting && t - (last.hereAt = prev?.hereAt || t) > BREAK / FAST ? 0 : sitting; save(); return; }
    last.hereAt = t;
    // 作息
    const sp = span();
    if (!sp || t - sp.e > SLEEP_GAP / FAST) { d.spans.push({ s: t, e: t }); d.spans = d.spans.slice(-KEEP_SPANS); pending = []; } else sp.e = t;
    dirty = true;
    // 歇过没有：上次人在到现在超过 10 分钟
    if (!sitting || t - (prev?.hereAt || 0) > BREAK / FAST) { sitting = t; sat = 0; }
    // 每个程序用了多久
    if (w && !w.shell) {
      const a = apps.get(w.exe);
      app = a && t - a.seen < BREAK / FAST ? a : { ...w, since: t, seen: t };
      app.seen = t; app.pid = o.pid; apps.set(w.exe, app);
      if (prev?.here && t - prev.t < 5 * STEP && prev.app?.exe === w.exe) {
        const day = dayOf(span().s); d.use[day] ||= {}; d.use[day][w.name] = (d.use[day][w.name] || 0) + (t - prev.t) / MIN;
        const ds = Object.keys(d.use).sort(); while (ds.length > KEEP_DAYS) delete d.use[ds.shift()];
      }
    }
    if (c.on) {
      if (c.rest && t - sitting >= (SIT / FAST) * (sat + 1)) { sat++; const k = span().s; if (d.told.rest?.[0] !== k) d.told.rest = [k, 0]; if (d.told.rest[1]++ < 2) add({ kind: 'rest', ms: (t - sitting) * FAST, app: app?.name, game: app?.game ? app : null }, t); }   // 一段醒着的时间里最多 2 次，名额留给更要紧的
      const s = span(), why = c.late && isLate(t, s, rhythm(d.spans));
      if (why && d.told.late !== s.s) { d.told.late = s.s; add({ kind: 'late', why, up: t - s.s, usual: rhythm(d.spans), app: app?.name, isGame: !!app?.game }, t); }   // 一段醒着的时间只说一次
      // 刚才在用的程序没了：看看是不是闪退
      if (c.crash && prev?.app && !prev.app.shell && prev.pid !== o.pid) { const a = apps.get(prev.app.exe); if (a && (t - a.since) * FAST >= 3 * MIN) checkCrash(a, prev.pid, t); }
    }
    save();
  }
  const dayOf = t => { const x = new Date(t); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };

  function checkCrash(a, pid, t) {
    if (!pid || !WIN || !system?.crashes) return;
    try { process.kill(pid, 0); return; } catch (e) { if (e.code !== 'ESRCH') return; }   // 还在，只是切走了
    setTimeout(async () => {   // 系统写错误报告要几秒
      const ev = await system.crashes(a.exe, 3).catch(() => null);
      if (!ev || t - (crashed.get(a.exe) || 0) < 10 * MIN) return;
      crashed.set(a.exe, t);
      add({ kind: 'crash', app: a.name, exe: a.exe, hang: ev.hang, mod: ev.module, ms: (t - a.since) * FAST }, clock());
    }, 12e3 / Math.min(FAST, 6)).unref?.();
  }
  function add(x, t) { pending = [...pending.filter(p => p.kind !== x.kind), { ...x, t }]; log(`想说：${x.kind} ${x.app || ''}`); }

  // 现在能不能说。返回不说的原因，'' = 可以
  function gate(x, t = clock()) {
    const c = conf();
    if (t < (d.quiet || 0) && !['rain', 'disk'].includes(x.kind)) return '用户让安静';
    if (x.kind === 'crash') return last?.here ? '' : '人不在';   // 闪退是当场的事，不受次数限制
    if (last?.state === 4) return '在放映演示';
    if (last && !last.here) return '人不在';
    if (last?.full && t - x.t < HOLD / FAST) return '全屏，等一等';
    if (t - lastTalk < 2 * MIN / FAST) return '刚说过话';
    d.said = d.said.filter(s => t - s < DAY);
    if (d.said.length && t - d.said.at(-1) < GAP / FAST) return '刚提醒过';
    if (d.said.length >= PER_DAY) return '今天说够了';
    if (!c.on && !['rain', 'disk'].includes(x.kind)) return '关着';
    return '';
  }
  let saying = false;
  async function flush(t = clock()) {
    pending = pending.filter(x => t - x.t < EXPIRE);
    if (saying) return;
    for (const x of [...pending].sort((a, b) => (b.kind === 'crash') - (a.kind === 'crash'))) {
      if (gate(x, t)) continue;
      pending = pending.filter(y => y !== x); saying = true;
      try { if (await say(x) !== false && x.kind !== 'crash') d.said.push(t); dirty = true; save(true); } catch (e) { log(`没说出来：${e.message}`); } finally { saying = false; }
      return;
    }
  }

  // ---- 下雨、硬盘：不需要知道用户在干什么
  let rainAt = 0;
  async function weather(t = clock()) {
    const p = place?.();
    if (!conf().rain || !p || t - rainAt < 20 * MIN / FAST) return;
    rainAt = t;
    const base = process.env.AGENT_DESK_METEO || 'https://api.open-meteo.com/v1/forecast';
    const r = await fetch(`${base}?latitude=${p.lat}&longitude=${p.lon}&current=precipitation,weather_code&hourly=precipitation,precipitation_probability,snowfall,weather_code&forecast_hours=18&timeformat=unixtime&timezone=auto`, { signal: AbortSignal.timeout(15000) });
    const x = wetAhead(await r.json(), t);
    if (!x || t < (d.told.rain || 0)) return;   // 说过的那一场下完之前不再说
    const here = last ? last.here : await system?.foreground?.().then(f => f.idle != null && f.idle * 1000 < ACTIVE, () => false);
    const awake = usuallyAwake(t, rhythm(d.spans), span());
    if (!here && !awake) return;                 // 多半在睡：醒来再说，下次检查还会看到
    d.told.rain = x.end + 2 * H; dirty = true; save(true);
    await say({ ...x, kind: 'rain', kind2: x.kind, here });
  }
  function disk(t = clock()) {
    if (!conf().disk || t - (d.told.disk || 0) < 7 * DAY) return;
    const root = WIN ? (process.env.SystemDrive || 'C:') + '\\' : '/';
    const s = fs.statfsSync(root), free = s.bavail * s.bsize, total = s.blocks * s.bsize;
    if (free > 10 * 2 ** 30 || free > total * 0.05) return;
    d.told.disk = t; dirty = true;
    add({ kind: 'disk', free, root: root.replace(/\\$/, '') }, t);
  }

  // ---- 感知：Windows 用一个常驻的小助手（约 10 秒一行），Mac 每次问一下系统
  let proc = null, timer = null, buf = '', fails = 0;
  function spawnHelper() {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(appDir, 'tools', 'activity.ps1'), '-Every', String(Math.max(1, Math.round(STEP / 1000)))], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    proc = p; buf = '';
    p.stdin.on('error', () => {}); p.on('error', e => log(`看不了前台程序：${e.message}`));
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', s => { buf += s; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) try { fails = 0; observe(JSON.parse(l)); } catch (e) { log(`读不懂：${e.message}`); } } });
    p.on('exit', () => { if (proc !== p) return; proc = null; if (conf().on && ++fails <= 5) setTimeout(apply, 30e3).unref?.(); });
  }
  function stopHelper() { const p = proc; proc = null; last = null; app = null; sitting = 0; pending = pending.filter(x => x.kind === 'disk'); if (p) { try { p.stdin.end(); } catch { /* ignore */ } setTimeout(() => { try { p.kill(); } catch { /* ignore */ } }, 2000).unref?.(); } }
  function apply() { if (conf().on && WIN) { if (!proc) spawnHelper(); } else if (!conf().on) stopHelper(); }
  let ticks = 0, diskAt = 0;
  async function tick() {
    const t = clock();
    if (MAC && conf().on && ticks % Math.max(1, Math.round(30e3 / STEP)) === 0) { const f = await system.foreground().catch(() => null); if (f?.name) observe(f); }
    ticks++;
    if (t - diskAt > H) { diskAt = t; try { disk(t); } catch { /* 读不到就算了 */ } }
    await weather(t).catch(e => log(`看天气预报出错：${e.message}`));
    await flush(t);
  }
  let ticking = false;
  function start() { apply(); if (!timer) { timer = setInterval(() => { if (ticking) return; ticking = true; tick().catch(e => log(`出错：${e.message}`)).finally(() => { ticking = false; }); }, STEP); timer.unref?.(); } }

  return {
    start, apply, observe, flush, gate, weather, tick,
    talked: () => { lastTalk = clock(); },
    quiet: hours => { d.quiet = hours ? clock() + hours * H : 0; pending = pending.filter(x => x.kind === 'disk'); dirty = true; save(true); return d.quiet; },
    // 用户现在在干什么（一句话，交给助手当背景）；关着或人不在就没有
    current: () => { if (!conf().on || !last?.here || !app || clock() - app.seen > 2 * MIN) return null; return { name: app.name, game: app.game, dir: app.dir, ms: app.seen - app.since, full: last.full }; },
    // 最近玩的单机 / 游戏（调难度时用）：正在玩的，或刚退出的
    lastGame: () => [...apps.values()].filter(a => a.game).sort((a, b) => b.seen - a.seen)[0] || null,
    rhythm: () => rhythm(d.spans),
    state: () => ({ ...conf(), quietUntil: d.quiet > clock() ? d.quiet : 0, rhythm: rhythm(d.spans), today: span(), use: d.use, spans: d.spans }),
    clear: () => { d = { spans: [], use: {}, said: [], told: {} }; apps.clear(); app = null; sitting = 0; pending = []; dirty = true; save(true); },
  };
}

// ---------------------------------------------------------------- 说什么
export function carePrompt(c = {}, memory = '') {
  return tr(`你是「${c.name || '助手'}」${c.persona ? `：${c.persona}` : '，一个靠谱的个人助手'}。${c.callUser && c.callUser !== '你' ? `称呼用户为「${c.callUser}」。` : ''}
你一直安静地陪着用户，只有值得说的时候才开口。下面给你一件刚注意到的事，用你自己的口吻对用户说一句话：像熟人随口关心，不说教、不列清单、不催第二遍，不超过 35 个字，不用表情符号。
只说给你的事实，不要编别的（不知道他在游戏里遇到什么、心情怎样）。给了「可以提议」的，就自然地带上这个提议，用问句结尾。只输出这句话。${memory ? `\n你记得的、关于用户的事（合适就用，别硬提）：\n${memory}` : ''}`,
  `You are "${c.name || 'the assistant'}"${c.persona ? `: ${c.persona}` : ', a dependable personal assistant'}. ${c.callUser && c.callUser !== 'you' ? `Address the user as "${c.callUser}". ` : ''}
You quietly keep the user company and only speak when it's worth it. You're given one thing you just noticed. Say one sentence about it in your own voice: like a friend who cares, no lecturing, no lists, no nagging, at most 25 words, no emoji.
Stick to the facts given; don't invent anything else (you don't know what happened in the game or how they feel). If there's a "you may offer", include that offer naturally and end with a question. Output only the sentence. Write in English.${memory ? `\nThings you remember about the user (use only if it fits):\n${memory}` : ''}`);
}
const hours = ms => { const h = Math.round(ms / H * 2) / 2; return tr(`${h} 个小时`, `${h} hours`); };
const clockText = t => { const x = new Date(t); return hm(x.getHours() * 60 + x.getMinutes()); };
// 给模型的事实 + 模型没回时用的现成句子
export function scene(x, now = Date.now()) {
  if (x.kind === 'rest') return {
    facts: tr(`用户已经连着在电脑前 ${hours(x.ms)}没歇过了，现在在用「${x.app || '电脑'}」${x.game ? '（游戏）' : ''}。${x.easier ? `\n可以提议：如果是卡关了，可以帮他把《${x.app}》调简单一点。` : '\n可以提醒他起来动一动、喝口水。'}`, `The user has been at the computer for ${hours(x.ms)} without a break, now using "${x.app || 'the computer'}"${x.game ? ' (a game)' : ''}.${x.easier ? `\nYou may offer: if they're stuck, you can make "${x.app}" easier for them.` : '\nYou could suggest getting up for a moment or drinking some water.'}`),
    plain: x.easier ? tr(`《${x.app}》已经打了 ${hours(x.ms)}了，是卡住了吗？要不要我帮你调简单一点？`, `You've been at "${x.app}" for ${hours(x.ms)}. Stuck? Want me to make it a bit easier?`) : tr(`已经坐了 ${hours(x.ms)}了，起来走两步、喝口水吧。`, `That's ${hours(x.ms)} without a break. Get up for a minute and have some water.`) };
  if (x.kind === 'late') return {
    facts: tr(`现在 ${clockText(now)}。${x.why === 'clock' ? `用户平时 ${hm(x.usual.end)} 左右就不用电脑了，今天还在用` : `用户这次已经醒着用了 ${hours(x.up)}的电脑${x.usual?.ready ? `，平时一天大约 ${hours(x.usual.length)}` : ''}`}${x.app ? `，正在用「${x.app}」${x.isGame ? '（游戏）' : ''}` : ''}。\n可以劝他差不多该休息了。`, `It's ${clockText(now)}. ${x.why === 'clock' ? `The user usually stops using the computer around ${hm(x.usual.end)} but is still on it today` : `The user has been up at the computer for ${hours(x.up)} this time${x.usual?.ready ? `; a usual day is about ${hours(x.usual.length)}` : ''}`}${x.app ? `, using "${x.app}"${x.isGame ? ' (a game)' : ''}` : ''}.\nYou could suggest it's about time to rest.`),
    plain: x.why === 'clock' ? tr('比平时晚不少了，差不多该休息了。', "It's later than your usual. Time to get some rest.") : tr(`你已经醒着 ${hours(x.up)}了，该休息了。`, `You've been up for ${hours(x.up)}. Time to get some rest.`) };
  if (x.kind === 'crash') return { plain: x.hang ? tr(`「${x.app}」刚才卡死退出了。要我查查是什么原因吗？`, `"${x.app}" just froze and closed. Want me to find out why?`) : tr(`「${x.app}」刚才闪退了。要我查查是什么原因吗？`, `"${x.app}" just crashed. Want me to find out why?`) };
  if (x.kind === 'disk') { const g = Math.round(x.free / 2 ** 30 * 10) / 10; return { plain: tr(`${x.root === '/' ? '系统盘' : `${x.root} 盘`.replace(':', '')}只剩 ${g} GB 了。要我看看有什么可以清理的吗？清之前会先给你看清单。`, `Only ${g} GB left on ${x.root === '/' ? 'the system disk' : x.root}. Want me to see what can be cleaned up? I'll show you a list before removing anything.`) }; }
  if (x.kind === 'rain') {
    const h = Math.max(1, Math.round((x.at - now) / H)), w = { rain: tr('下雨', 'rain'), storm: tr('有雷雨', 'have a thunderstorm'), snow: tr('下雪', 'snow'), freezing: tr('下冻雨，路会很滑', 'have freezing rain, so roads will be icy') }[x.kind2 || 'rain'];
    const long = x.end - x.at > 10 * H, till = long ? tr('，会下很久', ' and last for hours') : tr(`，到 ${clockText(x.end)} 左右停`, `, ending around ${clockText(x.end)}`);
    return { plain: tr(`大约 ${h} 小时后（${clockText(x.at)} 左右）外面会${w}${till}。${x.kind2 === 'snow' || x.kind2 === 'freezing' ? '要出门的话早点走，多穿点。' : '出门记得带伞。'}`, `It's going to ${w} in about ${h} hour${h === 1 ? '' : 's'} (around ${clockText(x.at)})${till}. ${x.kind2 === 'snow' || x.kind2 === 'freezing' ? "If you're heading out, leave early and dress warm." : 'Take an umbrella if you go out.'}`) };
  }
  return { plain: '' };
}
