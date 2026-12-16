// 主界面（public/home.html）用的接口。
// 页面用的是"事件"格式：{ id, t, kind, text, ... }
//   heard=用户说的话  done=回复  progress=步骤  ask/asked=确认和结果  error=出错 ……
// 这里把"助手"窗口的事件翻译成这种格式，并提供它要的 /api/state、/api/text、/api/approve 等接口。
// 会话（文件夹窗口）的进度也从这里给主界面：顶部只显示一个会话，完整的会话页在 /session。

import fs from 'node:fs';
import { APP_VERSION } from './brand.js';
import path from 'node:path';
import crypto from 'node:crypto';
import { WebSocketServer } from 'ws';
import { readMultipart, speakable, splitSentences, parseWav } from './voice.js';
import { tr, lang, sendPage } from './i18n.js';

// 一段录音有多响：峰值（0~1）和"有声音的帧"占多少
function level(wav) {
  try {
    const { samples, rate } = parseWav(wav);
    let peak = 0, loud = 0, n = 0;
    const fr = Math.max(1, Math.floor(rate * 0.03));
    for (let i = 0; i + fr <= samples.length; i += fr, n++) {
      let e = 0;
      for (let j = i; j < i + fr; j++) { const x = samples[j]; e += x * x; if (Math.abs(x) > peak) peak = Math.abs(x); }
      if (Math.sqrt(e / fr) > 0.01) loud++;
    }
    return { peak, loud: n ? loud / n : 0 };
  } catch { return { peak: 1, loud: 1 }; }
}
import { parseRoute, sanitize, bareText, acceptFix, YES_RE, NO_RE, SHORT_REPLY_RE, EFFORT_CN, pickEffort } from './front.js';
import { isFlagship, flagshipOf, wantsFlagship, dropFlagship } from './flagship.js';
import { createWatch } from './watch.js';
import { createBattery } from './battery.js';
import { createCare, scene as careScene } from './care.js';
import { createGames, wantsGameEdit, gameRules } from './games.js';
import { createRemind, nowLine, fmtWhen, describe as describeRemind, span } from './remind.js';
import { createIsland } from './island.js';
import { createPtt, PTT_ID } from './ptt.js';
import { directCN } from './region.js';
import { createPush, parseBark } from './push.js';
import { createWebPush } from './webpush.js';
import { createDeskNotify } from './desknotify.js';

// 真的是这台电脑上打开的：来源是本机、Host 是 127.0.0.1/localhost，而且不是外网隧道转进来的
export function fromPC(req) {
  return !req.viaTunnel && /^(::1|127\.|::ffff:127\.)/.test(req.socket?.remoteAddress || '') && /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(String(req.headers?.host || ''));
}

export function createHome({ webSearch, webSearchChanged, carer, careReady = () => false, ui, getHome, getSessions, sendMessage, stopTurn, injectMessage, getSlots, freshSlot, getResumes, cancelResumes, front, emit, loadConfig, saveConfig, getProvider, setMode, assistant, readJson, send, voice, system, skills, files, appDir, dataDir }) {
  const clients = new Set();
  const wss = new WebSocketServer({ noServer: true });

  wss.on('connection', (ws, req) => {
    ws.cid = new URL(req.url, 'http://x').searchParams.get('client') || '';
    ws.local = fromPC(req); // 电脑本机打开的页面（经 Tailscale / 外网隧道转进来的虽然也是 127.0.0.1，但不算）
    clients.add(ws);
    if (loadConfig().front !== false) front.warm(); // 主界面打开了：前台先准备好，第一句也快
    ws.on('close', () => clients.delete(ws));
    ws.on('message', raw => { const s = String(raw); if (s === 'ping') ws.send('pong'); else if (s === 'vis:1' || s === 'vis:0') ws.visible = s === 'vis:1'; });
    // 手机是从哪个地址打开的（Tailscale 的 https 地址）：推送通知点开就去这里
    const host = String(req.headers.host || '');
    if (!ws.local && /\.ts\.net(:\d+)?$/.test(host)) { const u = `https://${host}`; if (loadConfig().pushUrl !== u) saveConfig({ ...loadConfig(), pushUrl: u }); }
  });
  function push(obj) {
    const s = JSON.stringify(obj);
    for (const ws of clients) if (ws.readyState === 1) ws.send(s);
  }
  const nid = () => crypto.randomBytes(5).toString('hex');
  const online = cid => cid === PTT_ID ? !!ptt?.active() : [...clients].some(ws => ws.cid === cid && ws.readyState === 1);

  // ---------------------------------------------------------------- 说话（回复念出来）
  // 谁说的话就在谁那里念（那个页面不在了就所有打开的主界面都念）。语音开关和静音都在这里看。
  let origin = '';
  const shortcutWait = new Map(); // iOS 快捷指令在同步等结果：结论直接交给它让手机念，电脑上不出声
  let speakChain = Promise.resolve();
  // 念回复：默认关（语音这块还在完善），用户在页面上打开才念
  function voiceOn() { return loadConfig().voiceOn === true; }
  function speak(text, { target } = {}) {
    const cfg = loadConfig();
    if (!voiceOn() || cfg.mute || (!clients.size && !ptt?.active())) return;
    const tgt = target || (origin && online(origin) ? origin : '*');
    // 各句同时开始合成（快），按顺序发出去（播放顺序不乱）
    const jobs = splitSentences(speakable(text)).map(part => voice.synth(part).catch(() => null));
    speakChain = speakChain.then(async () => {
      for (const job of jobs) {
        const url = await job;
        if (!url) return;
        sendAudio(url, tgt);
      }
    }).catch(() => {});
  }

  // 发给谁：电脑（按键说话）→ 电脑音箱放；'*' → 所有页面 + 电脑音箱（电脑本机打开的页面就不放了，免得同一台电脑响两遍）
  function sendAudio(url, tgt) {
    const ev = { id: nid(), t: Date.now() / 1000, kind: 'audio', audio: url, target: tgt };
    const pc = ptt?.active();
    if (pc && (tgt === PTT_ID || tgt === '*')) ptt.play(voice.audio(url.split('/').pop()));
    if (tgt === PTT_ID) return;
    if (tgt === '*' && pc) { const s = JSON.stringify(ev); for (const ws of clients) if (ws.readyState === 1 && !ws.local) ws.send(s); return; }
    push(ev);
  }

  // ---------------------------------------------------------------- 事件翻译
  function toHomeEvent(ev) {
    if (!ev.eid) return null;
    const b = { id: ev.eid, t: (ev.ts || Date.now()) / 1000 };
    switch (ev.type) {
      case 'user': return { ...b, kind: 'heard', text: ev.text, ...(ev.files ? { files: ev.files } : {}) };
      case 'folder': return { ...b, kind: 'folder', path: ev.path, saved: ev.saved, ...(ev.project ? { project: ev.project, created: !!ev.created } : {}) };
      case 'userFix': return { ...b, kind: 'heardfix', ref: ev.ref, text: ev.text, orig: ev.orig };
      case 'step': return { ...b, kind: 'progress', text: ev.text, ...(ev.arg ? { tool: ev.tool, arg: ev.arg } : {}), ...(ev.multi ? { task: ev.task } : {}) };
      case 'ack': return { ...b, kind: 'ack', text: ev.text };
      case 'text': return { ...b, kind: 'done', text: ev.text, ...(ev.multi ? { task: ev.task } : {}) };
      case 'perm': return { ...b, kind: 'ask', text: tr(`需要确认：${ev.title}。可以吗？`, `Needs your OK: ${ev.title}. Allow?`), detail: ev.detail || '', pending_id: ev.id, ...(ev.project ? { task: ev.task } : {}) };
      case 'permDone': return { ...b, kind: 'asked', pending_id: ev.id, verdict: ev.allow ? 'yes' : 'no' };
      case 'error': return { ...b, kind: 'error', text: ev.text };
      case 'memory': return { ...b, kind: 'memory', text: tr(`📝 已记住：${ev.items.join('；')}`, `📝 Remembered: ${ev.items.join('; ')}`) };
      case 'changes': {
        const n = ev.created.length + ev.modified.length + ev.deleted.length;
        return { ...b, kind: 'progress', text: tr(`已修改 ${n} 个文件：${[...ev.created, ...ev.modified, ...ev.deleted].slice(0, 5).join('、')}${n > 5 ? '…' : ''}`, `Modified ${n} file${n === 1 ? '' : 's'}: ${[...ev.created, ...ev.modified, ...ev.deleted].slice(0, 5).join(', ')}${n > 5 ? '…' : ''}`) };
      }
      case 'sessionNote': return { ...b, kind: 'session', ref: ev.ref, title: ev.title, sk: ev.kind, text: ev.text, files: ev.files || 0 };
      case 'shot': return { ...b, kind: 'shot', url: `/shots/${ev.name}`, text: ev.text || tr('屏幕截图', 'Screenshot') };
      case 'file': return { ...b, kind: 'file', file: ev.file };
      case 'upgrade': return { ...b, kind: 'memory', text: ev.text };
      case 'patch': { const en = tr('zh', 'en') === 'en', n = ev.notes && (en ? ev.notes.en : ev.notes.zh);   // 更新完成：一句话 + 简述 + 默认收起的详细列表
        return { ...b, kind: 'patch', text: en ? ev.head.en : ev.head.zh, summary: n ? n.summary : '', groups: n ? n.groups : [] }; }
      case 'notice': return { ...b, kind: 'progress', text: ev.text };
      case 'resume': return { ...b, kind: 'notice', ref: `resume-${ev.rid}`, text: `${{ wait: '⏳', ask: '❔', go: '▶', done: '✓' }[ev.st] || '·'} ${ev.text}`,   // 同一个 ref 的新卡片换掉旧的
        ...(ev.st === 'wait' ? { button: { label: tr('取消', 'Cancel'), post: `/api/resume?do=cancel&id=${ev.rid}` } } : ev.st === 'ask' ? { button: { label: tr('接着做', 'Continue'), post: `/api/resume?do=go&id=${ev.rid}` } } : {}) };
      case 'aiInfo': return { ...b, kind: 'notice', text: ev.text };
      case 'care': return { ...b, kind: 'notice', text: ev.text, ...(ev.ref ? { ref: ev.ref, plain: true } : {}), buttons: ev.ask ? [{ label: tr('好，开着', 'Sure, turn it on'), post: '/api/care?on=1&asked=1' }, { label: tr('不用', 'No thanks'), post: '/api/care?on=0&asked=1' }]
        : [...(ev.offer ? [{ label: ev.offer, post: `/api/care/go?e=${encodeURIComponent(ev.eid)}` }] : []), ...(['rest', 'late'].includes(ev.what) ? [{ label: tr('今天别说了', 'Not today'), post: '/api/care?quiet=12' }] : []), { label: tr('不再提醒这类', "Don't mention this again"), post: `/api/care?${ev.what}=0` }] };
      case 'remind': return { ...b, kind: 'notice', text: `⏰ ${ev.text}`, button: { label: tr('10 分钟后再提醒', 'Remind me again in 10 min'), post: `/api/remind/snooze?e=${encodeURIComponent(ev.eid)}` } };
      case 'watch': return { ...b, kind: 'notice', text: `⚠ ${ev.text}`, ...(ev.key ? { button: { label: tr('不再提醒', "Don't remind me again"), post: `/api/watch/ignore?key=${encodeURIComponent(ev.key)}` } } : {}),
        ...(ev.ref ? { ref: ev.ref, silent: !!ev.silent, procs: true, ...(ev.muted ? { button: { label: tr('恢复播报', 'Resume alerts'), post: '/api/watch/announce?on=1' } } : {}) } : {}) };
      default: return null;
    }
  }
  function onEmit(t, ev) {
    island?.changed();
    if (t.kind !== 'assistant') return;
    const p = toHomeEvent(ev);
    if (p) push(p);
    phoneFor(t, ev);
    // 回复 / 要确认 / 出错：念出来；iOS 快捷指令在等的话交给它
    const say = ev.type === 'text' || ev.type === 'ack' || ev.type === 'watch' || ev.type === 'remind' || ev.type === 'care' ? ev.text : ev.type === 'perm' ? tr(`需要确认：${ev.title}。可以吗？`, `Needs your OK: ${ev.title}. Allow?`) : ev.type === 'error' ? ev.text : ev.type === 'sessionNote' ? tr(`「${ev.title}」`, `"${ev.title}"`) + ((tr({ done: '做完了', error: '出错停下了', perm: '在等你确认' }, { done: ' is done', error: ' stopped with an error', perm: ' is waiting for your OK' }))[ev.kind] || '') : null;
    if (!say) return;
    if (ev.type === 'remind' || ev.type === 'care') { speak(say, { target: '*' }); return; }
    if (ev.type === 'watch') { if (!ev.ref) speak(say, { target: '*' }); return; } // 主动提醒：所有打开的主界面都念（内存满的那张卡片 memFull 自己管）
    const w = shortcutWait.get(origin);
    if (w && ev.type === 'ack') return; // iOS 快捷指令在等：前台的"收到"不用念，等结果
    if (w && ev.type !== 'sessionNote') { if (ev.type !== 'text' || !t.running) w(say); else w.partial = say; return; }
    speak(say);
  }
  // 一轮回复结束（server.js 的 finishTurn 调）：快捷指令在等的话把最后一段给它
  function onTurnEnd(t) {
    setImmediate(nextQueued);
    phoneDone(t);
    const w = shortcutWait.get(origin);
    if (w && w.partial) w(w.partial);
  }

  // ---------------------------------------------------------------- 会话摘要（顶部只显示最要紧的一个）
  function sessionList() {
    const rank = m => (m.waiting ? 4 : m.busy ? 3 : m.unread ? 2 : 1);
    return getSessions().map(t => {
      const m = { id: t.id, title: t.name || path.basename(t.folder) || t.folder, note: t.note || '', folder: t.folder, busy: !!t.running, waiting: t.pending.size > 0, unread: !!t.unread, readAt: t.readAt || 0, queue: t.queue.length, last: t.lastSummary || '', at: t.lastActiveAt || 0 };
      m.state = m.waiting ? tr('待确认', 'Awaiting approval') : m.busy ? (m.queue ? tr(`运行中 · ${m.queue} 条排队`, `Running · ${m.queue} queued`) : tr('运行中', 'Running')) : m.unread ? tr('有新回复', 'New reply') : tr('空闲', 'Idle');
      m.rank = rank(m);
      return m;
    }).sort((a, b) => b.rank - a.rank || b.at - a.at);
  }
  function pushSessions() { push({ kind: 'sessions', list: sessionList() }); island?.changed(); }

  function state() {
    const a = getHome();
    const run = getSlots().filter(x => x.running);
    const busy = run.length > 0;
    const ss = sessionList();
    const parts = [busy ? tr(`助手：${run.length > 1 ? `${run.length} 个任务运行中` : '运行中'}`, `Assistant: ${run.length > 1 ? `${run.length} tasks running` : 'running'}`) : tr('助手：空闲', 'Assistant: idle')];
    for (const s of ss) parts.push(`${s.title}${tr('：', ': ')}${s.state}`);
    return {
      state: parts.join(' · '),
      devices: [{ name: tr('本机', 'This computer'), online: true, busy, tasks: run.map(x => ({ effort: x.effort || 'low', ...(isFlagship(x.model) ? { flagship: true } : {}) })) }],
      auto: a ? a.mode !== 'default' : true,
      cuteText: loadConfig().cuteText !== false,   // 趣味状态文字：所有设备共用一个开关
      pending: a ? [...a.pending.keys()].map(id => ({ id })) : [],
      events: [...welcome(a), ...(a ? a.log.map(toHomeEvent).filter(Boolean).slice(-400) : []), ...upgradeNotice(), ...mineNotice()],   // 欢迎说明放最前（只在还没说过话时出现）
      island: island.list(),
      sessions: ss,
    };
  }

  // ---------------------------------------------------------------- 接口
  async function handle(req, res, url) {
    const p = url.pathname, m = req.method;
    const a = getHome();
    if (p === '/api/state' && m === 'GET') return send(res, 200, state()), true;
    if (p === '/api/sessions' && m === 'GET') return send(res, 200, { list: sessionList() }), true;
    if (p === '/api/text' && m === 'POST') {
      const { text, client, files: toks, voice: byVoice } = await readJson(req);
      const t = typeof text === 'string' ? text.trim() : '';
      const att = (Array.isArray(toks) ? toks : []).slice(0, 20).map(x => files && files.get(String(x))).filter(Boolean);
      if (att.length) await withFiles(t, att, String(client || ''));
      else if (t) await utterance(t, String(client || ''), { voice: !!byVoice });
      return send(res, 200, { ok: true }), true;
    }
    if (p === '/api/approve' && m === 'POST') {
      const { id, ok } = await readJson(req);
      for (const t of [...getSlots(), ...getSessions()]) {
        const pend = t?.pending.get(id);
        if (pend) { pend.resolve(!!ok, false); return send(res, 200, { ok: true }), true; }
      }
      return send(res, 200, { ok: false }), true;
    }
    if (p === '/api/auto') {
      // 自动模式：开 = 安全的步骤自动放行（auto），关 = 每一步都问（default）
      if (m === 'POST') { const { on } = await readJson(req); if (a) setMode(a, on ? 'auto' : 'default'); }
      return send(res, 200, { on: a ? a.mode !== 'default' : true }), true;
    }
    if (p === '/api/ui' && m === 'GET') return send(res, 200, ui().snapshot()), true;
    if (p === '/api/ui/merge' && m === 'POST') {   // 让助手把新版界面的改动合到用户改过的这份
      const u = ui(), fs_ = u.upgrades(); if (!fs_.length) return send(res, 200, { ok: true }), true;
      utterance(tr(`请把新版内置界面的改动合并到我自定义的界面：${fs_.join('、')}（见说明文件「改你自己」一节）。`, `Please merge the changes in the new built-in interface into my customized one: ${fs_.join(', ')}. See "Changing yourself" in the guide file.`));
      return send(res, 200, { ok: true }), true;
    }
    if (p === '/api/ui/upgrade' && m === 'POST') { for (const f of ui().upgrades()) ui().upgrade(f); return send(res, 200, { ok: true }), true; }
    if (p.startsWith('/tiles/') && p.endsWith('.js') && m === 'GET') {
      const f = ui().tile(decodeURIComponent(p.slice(7, -3)));
      if (!f) { res.writeHead(404); res.end(); return true; }
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
      fs.createReadStream(f).pipe(res);
      return true;
    }
    // 天气卡片里的云图动画页（见 public/cloudmap.html）和它用的图：NASA GIBS / RainViewer 都不让浏览器缓存，
    // 每次打开都得重下十来兆；这里转一手，图片存到本地（同一张只下一次，两天前的清掉），时间表之类的在内存里留 2 分钟
    if (p === '/cloudmap' && m === 'GET') {
      return sendPage(res, path.join(appDir, 'public', 'cloudmap.html')), true;
    }
    if (p === '/api/maptile' && m === 'GET') return mapTile(req, res), true;
    if (p === '/api/net' && m === 'GET') return send(res, 200, { cn: await directCN() }), true;   // 在不在国内：页面上决定要不要提示「多等一会儿」
    if (p === '/api/volume') {
      const cfg = loadConfig();
      if (m === 'POST') {
        const b = await readJson(req);
        const vol = Math.max(0, Math.min(100, Number(b.vol ?? cfg.volume ?? 100)));
        saveConfig({ ...cfg, volume: vol, mute: !!b.mute });
        push({ id: crypto.randomBytes(5).toString('hex'), kind: 'volume', vol, mute: !!b.mute });
        return send(res, 200, { vol, mute: !!b.mute }), true;
      }
      return send(res, 200, { vol: cfg.volume ?? 100, mute: !!cfg.mute }), true;
    }
    if (p === '/api/voice' && m === 'POST') return send(res, 200, await voiceIn(req, url)), true;
    if (p === '/api/voice/partial' && m === 'POST') return send(res, 200, await voicePartial(req, url)), true;
    if (p === '/api/cutetext' && m === 'POST') { const b = await readJson(req); saveConfig({ ...loadConfig(), cuteText: !!b.on }); pushSessions(); return send(res, 200, { on: !!b.on }), true; }   // 推一下，别的设备马上重取状态
    // 联网搜索：开关，和可选的用户自己的 Exa Key（只回显后四位）
    if (p === '/api/websearch' && m === 'GET') return send(res, 200, { ...webSearch.state(), used: !!getProvider()?.noWebSearch }), true;
    if (p === '/api/websearch' && m === 'POST') {
      const b = await readJson(req);
      if (typeof b.key === 'string') {
        const k = b.key.trim(), why = k && (/^[\w-]{16,100}$/.test(k) ? await webSearch.testKey(k) : 'bad');
        if (why) return send(res, 400, { error: why === 'bad' ? tr('这个 Key 用不了，请检查是否复制完整', "This key doesn't work. Check that you copied all of it") : tr('连不上 Exa，请稍后再试', "Couldn't reach Exa. Try again later") }), true;
        saveConfig({ ...loadConfig(), webSearch: { ...(loadConfig().webSearch || {}), exaKey: k || undefined } });
      }
      if (typeof b.on === 'boolean' && b.on !== webSearch.on()) { saveConfig({ ...loadConfig(), webSearch: { ...(loadConfig().webSearch || {}), on: b.on } }); webSearchChanged(); }
      return send(res, 200, webSearch.state()), true;
    }
    if (p === '/api/voicefix' && m === 'GET') return send(res, 200, { on: loadConfig().voiceFix !== false }), true;
    if (p === '/api/voicefix' && m === 'POST') { const b = await readJson(req); saveConfig({ ...loadConfig(), voiceFix: !!b.on }); return send(res, 200, { on: !!b.on }), true; }
    if (p === '/api/voice' && m === 'GET') return send(res, 200, { voice: voiceOn(), asr: voice.modelReady(), downloading: voice.isDownloading() }), true;
    if (p === '/api/voice_toggle' && m === 'POST') {
      const cfg = loadConfig(), was = voiceOn(); saveConfig({ ...cfg, voiceOn: !was });
      if (was) voice.stopSovits('关了语音'); // 关语音：顺手把角色语音服务关了，让出显存
      return send(res, 200, { voice: voiceOn() }), true;
    }
    if (p === '/api/voice/model' && m === 'POST') { downloadModel(); return send(res, 200, { ok: true }), true; }
    if (p === '/api/wake' && m === 'POST') { req.resume(); voice.warm(); if (loadConfig().front !== false) front.warm(); return send(res, 200, { ok: true }), true; }
    if (p === '/api/clientlog' && m === 'POST') { req.resume(); return send(res, 200, { ok: true }), true; }
    if (p.startsWith('/audio/') && m === 'GET') {
      const x = voice.audio(p.slice(7));
      if (!x) { res.writeHead(404); res.end(); return true; }
      res.writeHead(200, { 'content-type': x.mime, 'content-length': x.data.length, 'cache-control': 'private, max-age=3600' });
      res.end(x.data);
      return true;
    }
    // ---- 远程操控本机
    if (p === '/api/screen_off' && m === 'POST') return send(res, 200, await system.screenOff()), true;
    if (p === '/api/lock' && m === 'POST') return send(res, 200, await system.lock()), true;
    if (p === '/api/sleep' && m === 'POST') return send(res, 200, system.sleep()), true;
    if (p === '/api/screenshot' && m === 'POST') {
      const r = await system.screenshot();
      if (r.ok && a) emit(a, { type: 'shot', name: r.name, text: tr(`屏幕截图（${r.size}）`, `Screenshot (${r.size})`) });
      return send(res, 200, r), true;
    }
    if (p.startsWith('/shots/') && m === 'GET') {
      const f = system.shotFile(decodeURIComponent(p.slice(7)));
      if (!f) { res.writeHead(404); res.end(); return true; }
      res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=86400' });
      fs.createReadStream(f).pipe(res);
      return true;
    }
    if (p === '/api/hw/history' && m === 'GET') {   // 硬件：?h=1|6|24
      const h = [1, 6, 24].includes(Number(url.searchParams.get('h'))) ? Number(url.searchParams.get('h')) : 1;
      return send(res, 200, { ...watch.hwHistory(h), win: process.platform === 'win32', mac: process.platform === 'darwin' }), true;
    }
    if (p === '/api/procs/history' && m === 'GET') {   // 负载趋势：?h=1|6|24 &m=mem|gpu
      const h = [1, 6, 24].includes(Number(url.searchParams.get('h'))) ? Number(url.searchParams.get('h')) : 1;
      return send(res, 200, watch.history(h, url.searchParams.get('m') === 'gpu' ? 'gpu' : 'mem')), true;
    }
    if (p === '/api/procs' && m === 'GET') {
      try { return send(res, 200, await system.procs()), true; } catch (e) { return send(res, 500, { error: e.message }), true; }
    }
    // 手机推送设置：GET 看配没配（不返回 key）；POST { bark: '网址或 key', on, test }
    if (p === '/api/push' && m === 'GET') return send(res, 200, pushInfo()), true;
    if (p === '/api/push/google' && m === 'GET') return send(res, 200, { ok: await googlePush() }), true;   // 这台电脑连不连得上谷歌推送（安卓网页推送都走它）
    // 网页推送：{ sub, name } 这台设备订阅；{ unsubscribe: endpoint } 取消；{ has: endpoint } 问这台设备订阅过没有
    if (p === '/api/webpush' && m === 'POST') {
      const b = await readJson(req);
      if (b.sub) { try { wpush.subscribe(b.sub, b.name); } catch (e) { return send(res, 200, { ok: false, msg: e.message }), true; } return send(res, 200, { ok: true, ...pushInfo() }), true; }
      if (b.unsubscribe) { wpush.unsubscribe(String(b.unsubscribe)); return send(res, 200, { ok: true, ...pushInfo() }), true; }
      if (b.has) return send(res, 200, { has: wpush.has(String(b.has)) }), true;
      return send(res, 400, { ok: false }), true;
    }
    if (/^\/fonts\/sc(-[12]\.woff2|\.css)$/.test(p) && m === 'GET') {   // 思源黑体（只有 Windows 会用到，见 fonts/sc.css）
      const f = path.join(appDir, 'fonts', p.slice(7));
      res.writeHead(200, { 'content-type': p.endsWith('.css') ? 'text/css; charset=utf-8' : 'font/woff2', 'cache-control': 'public, max-age=604800' });
      fs.createReadStream(f).on('error', () => res.end()).pipe(res);
      return true;
    }
    if (p === '/sw.js' && m === 'GET') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' });
      fs.createReadStream(path.join(appDir, 'public', 'sw.js')).pipe(res);
      return true;
    }
    if (p === '/api/push' && m === 'POST') {
      const b = await readJson(req); let cfg = loadConfig();
      if (typeof b.bark === 'string') {
        const k = parseBark(b.bark);
        if (!k) return send(res, 200, { ok: false, msg: b.bark.trim() ? tr('无法识别该网址，请粘贴 Bark App 首页显示的网址（https://api.day.app/…）', "Unrecognized URL. Paste the URL shown on the Bark app's home screen (https://api.day.app/…).") : tr('请先粘贴网址', 'Paste the URL first.') }), true;
        cfg = { ...cfg, bark: k, push: true }; saveConfig(cfg);
      }
      if (typeof b.on === 'boolean') { cfg = { ...cfg, push: b.on }; saveConfig(cfg); }
      if (typeof b.desk === 'boolean') { cfg = { ...cfg, deskNotify: b.desk }; saveConfig(cfg); }
      let msg = '';
      if (b.deskTest) msg = (await desk.show({ title: tr(`${cname()}：测试通知`, `${cname()}: test notification`), body: tr('任务完成、待确认和出错时，会在这里提醒你。点按可打开窗口。', "You'll be told here when a task finishes, needs approval or runs into an error. Click to open the window."), force: true }))
        ? tr(`已发送。没看到的话，请检查${NSET[0]}，以及是否开着「${MACOS ? '专注模式' : '请勿打扰'}」。`, `Sent. If you don't see it, check ${NSET[1]}, and whether ${MACOS ? 'a Focus' : 'Do not disturb'} is on.`) : tr(`没有弹出来，请在${NSET[0]}中允许此应用`, `Couldn't show it. Allow this app in ${NSET[1]}.`);
      if (b.test) msg = (await notifyPhone(tr(`${cname()}：测试通知`, `${cname()}: test notification`), tr('推送已连通。你不在电脑前时，任务完成、待确认和出错的通知将发送到这里。', "Notifications are working. When you're away from the computer, notifications for completed tasks, approvals and errors will appear here."), { force: true })) ? tr('已发送，请查看手机', 'Sent. Check your phone.') : tr('发送失败，请检查网址是否正确、手机是否联网', "Couldn't send. Check the URL and make sure your phone is online.");
      return send(res, 200, { ok: true, msg, ...pushInfo() }), true;
    }
    if (p === '/api/ptt/field' && m === 'GET') return pttFieldOpen(req, res), true;
    if (p === '/api/ptt' && m === 'GET') return send(res, 200, ptt.state()), true;
    if (p === '/api/ptt' && m === 'POST') {
      const b = await readJson(req), cfg = loadConfig();
      saveConfig({ ...cfg, ptt: { ...(cfg.ptt || {}), ...(typeof b.enabled === 'boolean' ? { enabled: b.enabled } : {}), ...(typeof b.key === 'string' ? { key: b.key } : {}), ...(typeof b.mic === 'string' ? { mic: b.mic } : {}) } });
      ptt.apply();
      await new Promise(r => setTimeout(r, 2500)); // 等小助手起来，返回的状态才准
      return send(res, 200, ptt.state()), true;
    }
    // 测试用：模拟按下 / 松开（只接受本机）
    if (p === '/api/ptt/test' && m === 'POST') {
      if (!fromPC(req)) return send(res, 403, { ok: false }), true;
      const b = await readJson(req); b.down ? ptt.press() : ptt.release();
      return send(res, 200, { ok: true }), true;
    }
    if (p === '/api/island' && m === 'GET') return send(res, 200, { items: island.list(), widgets: island.widgets(), dir: island.dir }), true;
    if (p === '/api/island/act' && m === 'POST') { const b = await readJson(req); return send(res, 200, await island.act(String(b.id || ''), String(b.act || ''), b.value)), true; }
    // 外部脚本往菜单行里放格子 / 拿掉：{ id, item }（item 为空就是拿掉）。只接受本机来的请求
    if (p === '/api/island/set' && m === 'POST') {
      if (!fromPC(req)) return send(res, 403, { ok: false }), true;
      const b = await readJson(req);
      if (!b.id) return send(res, 400, { ok: false }), true;
      if (b.item) island.set(`ext:${b.id}`, { priority: 20, ...b.item }); else island.remove(`ext:${b.id}`);
      return send(res, 200, { ok: true }), true;
    }
    if (p === '/api/watch/ignore' && m === 'POST') {
      const key = url.searchParams.get('key') || '';
      const cfg = loadConfig();
      if (key && !(cfg.watchIgnore || []).includes(key)) saveConfig({ ...cfg, watchIgnore: [...(cfg.watchIgnore || []), key] });
      return send(res, 200, { ok: true }), true;
    }
    if (p === '/api/watch/announce' && m === 'POST') {   // 内存快满的播报：on=1 恢复，on=0 停止（卡片按钮、助手都用这个）
      const on = url.searchParams.get('on') !== '0';
      saveConfig({ ...loadConfig(), watchMemQuiet: !on });
      memAck(); if (on) mem.at = 0;
      return send(res, 200, { ok: true, on }), true;
    }
    // ---- 陪伴提醒（见 care.js）和单机游戏调简单（见 games.js）
    if (p === '/api/care' && m === 'GET') return send(res, 200, care.state()), true;
    if (p === '/api/care' && m === 'POST') return send(res, 200, careSet(url.searchParams)), true;
    if (p === '/api/care/go' && m === 'POST') {   // 卡片上的「好，帮我看看」
      const ev = getHome()?.log.find(e => e.type === 'care' && e.eid === url.searchParams.get('e'));
      if (!ev?.offer) return send(res, 404, { ok: false }), true;
      emit(getHome(), { type: 'user', text: ev.offer });
      await dispatch(ev.offer, gameSafe('', '', ev.what === 'rest') + tr(`（这是在回答你刚才主动跟用户说的：${ev.text}${ev.note ? `\n${ev.note}` : ''}）\n用户说：${ev.offer}`, `(This is a reply to what you just told the user: ${ev.text}${ev.note ? `\n${ev.note}` : ''})\nThe user says: ${ev.offer}`), 'medium', tr('收到，我去看看。', 'Got it, taking a look.'));
      proactive = null;
      return send(res, 200, { ok: true }), true;
    }
    if (p === '/api/game' && m === 'GET') {
      const g = care.lastGame(), dir = url.searchParams.get('dir') || g?.dir;
      return send(res, 200, dir ? { ...(await games.check(dir)), playing: !!g && g.dir === dir && care.current()?.dir === dir } : { ok: false, error: tr('不知道是哪个游戏：没有开陪伴提醒，或最近没在玩。问用户是哪个，找到它的文件夹再带上 dir 查', "Don't know which game: Companion is off or nothing was played recently. Ask the user, find its folder and pass dir") }), true;
    }
    if (p === '/api/game/backups' && m === 'GET') return send(res, 200, { items: games.list() }), true;
    if (p === '/api/game/backup' && m === 'POST') {
      if (!fromPC(req)) return send(res, 403, { ok: false }), true;
      const b = await readJson(req);
      try { return send(res, 200, games.backup(b)), true; } catch (e) { return send(res, 200, { ok: false, error: e.message }), true; }
    }
    if (p === '/api/game/restore' && m === 'POST') {
      if (!fromPC(req)) return send(res, 403, { ok: false }), true;
      try { return send(res, 200, games.restore(url.searchParams.get('id') || '')), true; } catch (e) { return send(res, 200, { ok: false, error: e.message }), true; }
    }
    // ---- 定时提醒（见 remind.js）。助手也用这个：{ op:'add', text, in | at, repeat, id } / { op:'cancel', id }
    if (p === '/api/remind' && m === 'GET') return send(res, 200, { now: nowLine(), items: remind.list().map(r => ({ ...r, when: describeRemind(r) })) }), true;
    if (p === '/api/remind' && m === 'POST') { const b = await readJson(req); return send(res, 200, doRemind(b)), true; }
    if (p === '/api/remind/snooze' && m === 'POST') {
      const ev = getHome()?.log.find(e => e.type === 'remind' && e.eid === url.searchParams.get('e'));
      if (!ev) return send(res, 404, { ok: false }), true;
      const r = remind.set({ in: 600, text: ev.what });
      if (r.ok) emit(getHome(), { type: 'ack', text: tr('好，10 分钟后再提醒你。', "OK, I'll remind you again in 10 minutes.") });
      return send(res, 200, { ok: r.ok }), true;
    }
    if (p === '/api/battery' && m === 'GET') return send(res, 200, { items: await battery.read() }), true;   // 现在读得到的无线设备电量
    if (p === '/api/watch' && m === 'GET') return send(res, 200, { ignore: loadConfig().watchIgnore || [], baseline: watch.baseline() }), true;
    if (p === '/api/procs/kill' && m === 'POST') { const b = await readJson(req); return send(res, 200, await system.kill(b.key, b.pids)), true; }
    // ---- 快捷指令
    if (p === '/skills' && m === 'GET') {
      return sendPage(res, path.join(appDir, 'public', 'skills.html')), true;
    }
    if (p === '/api/skills' && m === 'GET') return send(res, 200, { items: skills.load() }), true;
    if (p === '/api/skills' && m === 'POST') {
      const b = await readJson(req), id = Number(b.id) || 0;
      if (b.op === 'mine') skillsCmd('mine');
      else if (b.op === 'delete') skills.remove(id);
      else if (b.op === 'keep' || b.op === 'reject') skills.setStatus(id, b.op === 'keep' ? 'active' : 'rejected');
      return send(res, 200, { ok: true, items: skills.load() }), true;
    }
    // ---- iOS 快捷指令（操作按钮）：{ text, client, wait, format:'audio' }，等到有结果再返回让手机念
    if (p === '/api/shortcut' && m === 'POST') return shortcut(req, res), true;
    // 记忆页（public/memory.html）
    if (p === '/api/memory' && m === 'GET') return send(res, 200, { list: assistant.loadMemory(), items: memItems() }), true;
    if (p === '/api/memory' && m === 'POST') {
      const b = await readJson(req);
      let ok = false;
      if (b.op === 'delete') ok = assistant.deleteMemory(String(b.id)) > 0;
      else if (b.op === 'edit') ok = assistant.editMemory(String(b.id), b.text);
      else if (b.op === 'seen') { assistant.markSeen(); ok = true; }
      return send(res, 200, { ok, items: memItems() }), true;
    }
    if (p === '/home/avatar' && m === 'GET') {
      const c = assistant.getCharacter(loadConfig().character);
      const av = assistant.avatarOf(c.id);
      if (!av) { res.writeHead(404); res.end(); return true; }
      res.writeHead(200, { 'content-type': av.type, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" });
      fs.createReadStream(av.file).pipe(res);
      return true;
    }
    return false;
  }
  // ---------------------------------------------------------------- 一句话进来：先看是不是快捷口令，不是再交给助手
  let lastActivity = Date.now();
  async function utterance(text, client, { voice: fromVoice = false } = {}) {
    const a = getHome();
    if (!a) return { route: 'none' };
    origin = client || origin;
    lastActivity = Date.now(); care.talked();
    const c = assistant.getCharacter(loadConfig().character);
    const b = skills.bare(text, [c.name]);
    let say = null;
    try {
      say = await skills.quick(b, quickCtx(a));
      if (!say) { const sk = skills.match(b); if (sk) say = await skills.run(sk, b, note => emit(a, { type: 'step', text: note })); }
    } catch (e) { console.error('快捷口令出错', e); }
    if (say) {
      emit(a, { type: 'user', text });
      emit(a, { type: 'text', text: say });
      return { route: 'quick', say };
    }
    if (loadConfig().front === false) { await sendMessage(a, gameSafe(text, text)); return { route: 'model' }; }
    return frontRoute(a, text, b, fromVoice);
  }
  // 语音来的话交给前台时附上：最近几句对话、常见名字，让它顺手修正同音错字和专有名词
  function voiceHints(a) {
    const recent = a.log.filter(e => e.type === 'user' || e.type === 'text').slice(-6)
      .map(e => `${e.type === 'user' ? tr('用户', 'User') : tr('助手', 'Assistant')}${tr('：', ': ')}${String(e.text || '').replace(/\s+/g, ' ').slice(0, 80)}`);
    const names = [cname(), 'Claude Code', 'Codex', ...(flagship() ? ['Fable'] : []), ...new Set(getSessions().map(t => path.basename(t.folder || '')).filter(Boolean))].slice(0, 20);
    return `[最近]\n${recent.join('\n') || tr('（无）', '(none)')}\n[名词] ${names.join(tr('、', ', '))}\n[语音] `;
  }

  // ---------------------------------------------------------------- 异常占用主动提醒（见 watch.js）
  let proactive = null; // 最近一次主动提醒 { text, at }：用户接着说"好/查一下"时带给助手
  const watch = createWatch({
    dataDir, system, loadConfig, log: m => console.log(`[占用] ${m}`),
    notify: ({ key, label, text, full, pct, quiet }) => {
      const a = getHome();
      if (!a) return;
      if (full && memFull(a, text, pct, quiet)) return;
      proactive = { text, at: Date.now() };
      emit(a, { type: 'watch', key, label, text });
      island.set('watch', { icon: '⚠', tone: 'warn', priority: 80, text: key ? tr(`${label} 占用异常`, `${label}: unusual usage`) : tr('内存即将用尽', 'Memory almost full'), sub: text.replace(/。要我.*$| Want me to .*$/, ''), until: Date.now() + 30 * 60e3, wkey: key,
        actions: [{ label: tr('排查', 'Investigate'), act: 'check' }, ...(key ? [{ label: tr('不再提醒', "Don't remind me again"), act: 'ignore' }] : []), { label: tr('我知道了', 'Got it'), act: 'dismiss' }] });
    },
  });
  watch.start();
  // 无线设备电量低（见 battery.js）：卡片 + 念出来 + 菜单行格子，每台设备只说一次
  const battery = createBattery({
    dataDir, system, loadConfig, log: m => console.log(`[电量] ${m}`),
    notify: ({ key, label, text, pct }) => {
      const a = getHome();
      if (!a) return;
      emit(a, { type: 'watch', key, label, text });
      island.set(key, { icon: '🪫', tone: 'warn', priority: 70, text: `${label} ${pct}%`, sub: text, until: Date.now() + 30 * 60e3,
        actions: [{ label: tr('不再提醒', "Don't remind me again"), act: 'ignore' }, { label: tr('我知道了', 'Got it'), act: 'dismiss' }] });
    },
  });
  battery.start();
  // ---------------------------------------------------------------- 陪伴提醒（见 care.js）
  const games = createGames({ dataDir, log: m => console.log(`[游戏] ${m}`) });
  const care = createCare({
    dataDir, appDir, loadConfig, system, log: m => console.log(`[陪伴] ${m}`),
    place: () => { const w = island.store('weather').get(); return w.lat == null ? null : { lat: w.lat, lon: w.lon }; },   // 和天气格子用同一个位置；没设过位置就不看下雨
    say: async x => {
      const a = getHome();
      if (!a) return false;
      let offer = '', note = '';
      if (x.kind === 'rest' && x.game) {   // 同一个单机游戏连着玩了很久：可以提议帮他调简单（同一个游戏两周内只提一次）
        const asked = loadConfig().care?.easier || {}, g = await games.check(x.game.dir).catch(() => null);
        if (g?.ok && ['yes', 'solo'].includes(g.verdict) && Date.now() - (asked[g.name] || 0) > 14 * 86400e3) {
          x = { ...x, app: g.name, easier: true }; offer = tr('帮我调简单点', 'Make it easier');
          note = tr(`游戏：${g.name}，文件夹：${g.dir}。照说明里「单机游戏调简单」做；先问清楚是哪里难、想要什么效果。`, `Game: ${g.name}, folder: ${g.dir}. Follow "Making a single-player game easier"; first ask what is hard and what they'd like.`);
          saveConfig({ ...loadConfig(), care: { ...(loadConfig().care || {}), easier: { ...asked, [g.name]: Date.now() } } });
        }
      }
      if (x.kind === 'crash') { offer = tr('查查原因', 'Find out why'); note = tr(`程序：${x.exe}.exe${x.mod ? `，出错的模块：${x.mod}` : ''}。在 Windows 事件查看器的「应用程序」日志、游戏自己的日志和崩溃文件里找原因，只查不改，用大白话告诉用户怎么办。`, `Program: ${x.exe}.exe${x.mod ? `, faulting module: ${x.mod}` : ''}. Look in the Windows Application event log, the program's own logs and crash files. Investigate only, change nothing, and explain in plain words what to do.`); }
      if (x.kind === 'disk') { offer = tr('看看能清什么', 'See what can go'); note = tr('只看不删：列出占地方的、可以清的给用户挑，用户点头才删。', 'Look only: list what takes space and could go, and delete nothing until the user agrees.'); }
      const s = careScene(x);
      let text = s.plain;
      if (s.facts && carer) {
        const r = String(await Promise.race([carer.ask(s.facts), new Promise(k => setTimeout(k, 20e3, ''))]).catch(() => '') || '').trim().replace(/^["“「]|["”」]$/g, '').split('\n')[0];
        if (r && r.length <= 160) text = r;
      }
      if (!text) return false;
      emit(a, { type: 'care', what: x.kind, text, ...(offer ? { offer, note } : {}) });
      proactive = { text: offer ? `${text}${note ? `\n${note}` : ''}` : text + tr('（只是关心一句，用户应一声就行，不用去做什么）', ' (just a caring remark; if the user simply acknowledges it, nothing needs doing)'), at: Date.now() };
      return true;
    },
  });
  // 开关和指令：on / rest / late / crash / rain / disk = 1 或 0；quiet = 安静几小时；clear = 清空记录
  function careSet(q) {
    const cfg = loadConfig(), c = { ...(cfg.care || {}) }; let msg = '';
    for (const k of ['on', 'rest', 'late', 'crash', 'rain', 'disk']) if (q.has(k)) c[k] = q.get(k) === '1';
    if (q.has('asked') || q.has('on')) c.asked = true;
    saveConfig({ ...cfg, care: c });
    if (q.has('on')) msg = c.on ? tr('好，我陪着你。平时不出声，觉得该说的时候才说一句。想看我记了什么或者关掉，在「设置 → 陪伴提醒」。', "OK, I'm here. I'll stay quiet and only speak up when it matters. To see what I've recorded or turn it off, go to Settings → Companion.") : tr('好，不开。以后想开，在「设置 → 陪伴提醒」。', "OK, leaving it off. You can turn it on later in Settings → Companion.");
    else if (q.has('quiet')) { const h = Math.max(0, Math.min(24 * 30, Number(q.get('quiet')) || 0)); care.quiet(h); msg = h ? tr(`好，${h} 小时内我不出声。`, `OK, I'll stay quiet for ${h} hours.`) : tr('好，我恢复提醒。', "OK, I'll speak up again when needed."); }
    else if (['rest', 'late', 'crash', 'rain', 'disk'].some(k => q.get(k) === '0')) msg = tr('好，这类以后不说了。想恢复在「设置 → 陪伴提醒」。', "OK, I won't mention this kind again. You can turn it back on in Settings → Companion.");
    if (q.get('clear') === '1') care.clear();
    care.apply();
    if (msg && !q.has('silent')) emit(getHome(), { type: 'ack', text: msg });
    return { ok: true, say: msg, ...care.state() };
  }
  // 第一次：聊过一阵子以后问一次要不要开（只问一次，没点就当不用）
  function careAsk() {
    const a = getHome(), c = loadConfig().care || {};
    if (!a || c.asked || c.on || !['win32', 'darwin'].includes(process.platform) || !careReady() || getSlots().some(x => x.running) || a.log.filter(e => e.type === 'user').length < 10) return;
    if (![...clients].some(ws => ws.readyState === 1 && ws.visible !== false)) return;   // 页面开着、看得到的时候才问
    saveConfig({ ...loadConfig(), care: { ...c, asked: true } });
    emit(a, { type: 'care', ask: true, ref: 'care-ask', text: tr('我可以多陪着你一点：你坐太久、比平时晚很多还没睡、或者程序闪退的时候，我说一声。平时不打扰，一天最多几次。\n这需要知道你在用哪个程序、用了多久，只看程序名，不看窗口里的内容。记录存在这台电脑上，随时能看、能清空；跟你说话时，正在用的程序名会一起发给你选的 AI。要开吗？', "I can look out for you a bit more: I'll say something when you've been sitting too long, when it's much later than your usual bedtime, or when a program crashes. Otherwise I stay quiet, a few times a day at most.\nFor this I need to know which program you're using and for how long. I only see program names, never what's in the window. The records are kept on this computer, where you can view or erase them; when we talk, the name of the program you're using is sent along to your AI provider. Turn it on?") });
  }
  setInterval(careAsk, Number(process.env.AGENT_DESK_CARE_ASK_MS) || 5 * 60e3).unref();   // 环境变量只给测试用
  setTimeout(() => care.start(), 3000).unref?.();
  // ---------------------------------------------------------------- 定时提醒（见 remind.js）
  const remind = createRemind({
    dataDir, log: m => console.log(`[提醒] ${m}`), changed: () => island?.changed(),
    notify: (r, late) => {
      const a = getHome();
      if (!a) return;
      const what = r.text || tr('时间到了', "Time's up");
      if (r.run && r.text) {   // 到点去办：交给助手，做完照常念出来 / 推到手机
        emit(a, { type: 'user', text: tr(`⏰ 定时：${r.text}`, `⏰ Scheduled: ${r.text}`) });
        const body = tr(`（这是用户之前定好、现在到点要做的事，原定${fmtWhen(r.at)}${late ? `，因为电脑没开晚了 ${span(late)}` : ''}。用户现在不一定在电脑前。直接去做，做完说结果。）\n${r.text}`, `(The user scheduled this earlier and it's now due; it was set for ${fmtWhen(r.at)}${late ? `, ${span(late)} late because the computer was off` : ''}. The user may not be at the computer. Just do it and report the result.)\n${r.text}`);
        dispatch(r.text, gameSafe(r.text, body), pickEffort(r.text, 'low'), null).catch(e => console.error('定时任务没派出去', e));
        return;
      }
      emit(a, { type: 'remind', what: r.text, text: tr(`提醒你：${what}`, `Reminder: ${what}`) + (late ? tr(`（原定${fmtWhen(r.at)}，晚了 ${span(late)}）`, ` (set for ${fmtWhen(r.at)}, ${span(late)} late)`) : '') });
    },
  });
  // 前台模型、助手（走 /api/remind）都从这里办；返回 { ok, say }，say 直接说给用户听
  function doRemind(d) {
    const items = remind.list();
    if (d.op === 'list') return { ok: true, say: items.length ? tr(`现在有 ${items.length} 个提醒：`, `You have ${items.length} reminder${items.length === 1 ? '' : 's'}: `) + items.slice(0, 8).map(r => describeRemind(r)).join(tr('；', '; ')) + (items.length > 8 ? tr('……', '…') : tr('。', '.')) : tr('现在没有提醒。', 'You have no reminders.') };
    if (d.op === 'cancel') {
      const gone = remind.cancel(d.id);
      return gone.length ? { ok: true, say: gone.length > 1 ? tr(`好，${gone.length} 个提醒都取消了。`, `OK, cancelled all ${gone.length} reminders.`) : tr(`好，取消了：${describeRemind(gone[0])}。`, `OK, cancelled: ${describeRemind(gone[0])}.`) }
        : { ok: false, err: 'none', say: items.length ? tr('没找到那个提醒。', "I couldn't find that reminder.") : tr('现在没有提醒。', 'You have no reminders.') };
    }
    const todo = Array.isArray(d.items) && d.items.length ? d.items.slice(0, 10) : [d], done = [], bad = [];
    for (const x of todo) { const r = remind.set(x); (r.ok ? done : bad).push(r); }
    const why = { past: tr('那个时间已经过了，要改成什么时候？', 'That time has already passed. When should I remind you?'), none: tr('没找到那个提醒。', "I couldn't find that reminder."), far: tr('那个时间太远了，五年以内的我才能记。', "That's too far away. I can set reminders up to five years ahead."), full: tr('提醒太多了，先取消几个吧。', 'There are too many reminders. Cancel a few first.'), bad: tr('我没听清是什么时候，再说一次时间？', "I didn't catch the time. When should I remind you?") };
    const ok = done.length ? tr('好，', 'OK, ') + done.map(({ r }) => {
      const soon = r.at - Date.now(), rel = !r.repeat && soon < 3 * 3600e3 ? tr(`（${span(soon)}后）`, ` (in ${span(soon)})`) : '';
      if (r.run && r.text) return tr(`${describeRemind({ ...r, text: '' })}${rel}我去办：${r.text}`, `${describeRemind({ ...r, text: '' })}${rel} I'll do this: ${r.text}`);
      return tr(`${describeRemind(r).split('：')[0]}${rel}提醒你${r.text ? `：${r.text}` : ''}`, `I'll remind you ${describeRemind({ ...r, text: '' })}${rel}${r.text ? `: ${r.text}` : ''}`);
    }).join(tr('；', '; ')) + tr('。', '.') : '';
    return { ok: !bad.length, ...(bad.length ? { err: bad[0].err } : {}), say: [ok, bad.length ? why[bad[0].err] : ''].filter(Boolean).join(' '), reminders: done.map(x => x.r) };
  }
  remind.start();
  // 内存快满：同一件事只占一张卡片（ref=memfull），之后只刷新上面的数字。
  // 上次提醒了、用户一直没理（没说话、没点格子），下次就说一句「我会接着盯着，之后不再播报」，从此只静默刷新数字；
  // 用户点卡片上的「恢复播报」或者跟助手说，就恢复（config.watchMemQuiet）。返回 true = 已处理，不走普通的念出来 / 推送
  const MEM_EVERY = Number(process.env.AGENT_DESK_MEM_EVERY_MS) || 3600e3;      // 播报间隔：同一次内存满，1 小时最多念一次
  const MEM_SAVE_EVERY = 10 * 60e3;   // 只刷新数字的那些，10 分钟才记进聊天记录一次（其余只发给开着的页面）
  let mem = { at: 0, saved: 0, acked: true, open: false };   // at=上次播报，acked=用户在那之后有没有回应
  function memFull(a, text, pct, quiet) {
    const now = Date.now(), cfg = loadConfig();
    const muted = !!cfg.watchMemQuiet;
    if (!muted && !quiet && now - mem.at > MEM_EVERY) {
      if (mem.at && !mem.acked) {   // 上次念了没人理：说一声就不再念
        saveConfig({ ...cfg, watchMemQuiet: true });
        const say = tr('你没回复，我会在后台继续盯着内存，之后不再播报，只在这张卡片上更新数字。想恢复播报，点下面的「恢复播报」或者跟我说一声。', "No reply, so I'll keep watching memory in the background without announcing it again; I'll just update the numbers on this card. To turn announcements back on, tap \"Resume alerts\" below or just tell me.");
        mem.saved = now;
        emit(a, { type: 'watch', ref: 'memfull', silent: true, muted: true, text: `${text}\n${say}` });
        return true;
      }
      mem = { at: now, saved: now, acked: false, open: true };
      emit(a, { type: 'watch', ref: 'memfull', text });   // 第一次 / 隔了一小时：照常念、推到手机、菜单行亮格子
      island.set('watch', { icon: '⚠', tone: 'warn', priority: 80, text: tr('内存即将用尽', 'Memory almost full'), sub: text.replace(/。要我.*$| Want me to .*$/, ''), until: now + 30 * 60e3,
        actions: [{ label: tr('排查', 'Investigate'), act: 'check' }, { label: tr('我知道了', 'Got it'), act: 'dismiss' }] });
      proactive = { text, at: now };
      speak(text, { target: '*' }); notifyPhone(cname(), text);
      return true;
    }
    // 其余时候只刷新卡片上的数字，不念、不推
    const save = now - mem.saved > MEM_SAVE_EVERY;
    if (save) mem.saved = now;
    emit(a, { type: 'watch', ref: 'memfull', silent: true, muted, text: text.replace(/。要我.*$| Want me to .*$/, tr('。', '.')) + (muted ? tr('（已停止播报）', ' (alerts paused)') : '') }, { persist: save });
    return true;
  }
  function memAck() { mem.acked = true; }

  // ---------------------------------------------------------------- 菜单行里的状态格子（见 island.js）。会话的状态顶部会话标签已经有了，这里不重复
  const runSince = new Map(); // 标签页 id → 这一轮开始的时间
  function islandDerived() {
    const out = [];
    for (const x of allPending()) {
      const who = x.t.kind === 'assistant' ? '' : `${path.basename(x.t.folder)} `;
      out.push({ id: `perm:${x.id}`, icon: '⏳', tone: 'ask', priority: 100, text: tr(`${who}请求${x.p.title || '执行操作'}`, `${who ? `${who.trim()}: ` : ''}${x.p.title || 'Run a step'}`), sub: tr('待确认', 'Awaiting approval'),
        actions: [{ label: tr('批准', 'Approve'), act: 'yes' }, { label: tr('拒绝', 'Deny'), act: 'no' }] });
    }
    const run = getSlots().filter(x => x.running);
    for (const t of getSlots()) {
      if (!t.running) { runSince.delete(t.id); continue; }
      if (!runSince.has(t.id)) runSince.set(t.id, Date.now());
      const log = getHome().log;
      const lastStep = [...log].reverse().find(e => e.type === 'step' && e.task === t.slot);
      const what = taskText.get(t.slot) || String([...log].reverse().find(e => e.type === 'user')?.text || tr('运行中', 'Running'));
      out.push({ id: `work:${t.slot}`, icon: '◌', tone: 'run', priority: 60 - t.slot,
        text: `${run.length > 1 ? tr(`任务${t.slot} · `, `Task ${t.slot} · `) : ''}${what.replace(/\s+/g, ' ').slice(0, 30)}`,
        sub: `${lastStep?.text || tr('思考中…', 'Thinking…')}${t.effort ? ` · ${EFFORT_CN[t.effort] || ''}` : ''}`, since: runSince.get(t.id), actions: [{ label: tr('停止', 'Stop'), act: 'stop' }] });
    }
    for (const r of remind.list().filter(x => x.at - Date.now() < 3600e3).slice(0, 2)) out.push({ id: `remind:${r.id}`, icon: '⏰', priority: 45, text: `${fmtWhen(r.at).replace(/^(今天|today at )/, '')} ${r.text || ''}`.trim().slice(0, 30), sub: tr('提醒', 'Reminder'),
      actions: [{ label: r.repeat ? tr('取消（以后都不提醒）', 'Cancel (all future ones)') : tr('取消', 'Cancel'), act: 'cancel' }] });
    if (taskQ.length) out.push({ id: 'queue', icon: '⏳', priority: 40, text: tr(`${taskQ.length} 个任务排队中`, `${taskQ.length} more queued`), sub: taskQ.map(x => x.text.slice(0, 12)).join(tr('、', ', ')) });
    // 示例：告诉新用户这一行放什么可以让助手自己加（点「知道了」或加过一个以后就不显示）
    if (!loadConfig().hintDone) out.push({ id: 'hint', icon: '✏️', priority: 1, text: tr('Tips: 自定义此行内容', 'Tips: Customize this row'), sub: tr('例如智能家居状态、电脑温度和负载', 'e.g. smart home status, PC temperature and load'),
      detail: tr(`除天气外，此行可显示任何你想关注的信息，例如智能家居状态、电脑温度和负载、快递进度、比赛比分。告诉${cname()}「在菜单里放 XX」即可自动添加，之后也可以让${cname()}修改或移除。`, `Besides the weather, this row can show anything you want to keep an eye on, such as smart home status, PC temperature and load, package tracking or game scores. Tell ${cname()} "put XX in the menu" to add it automatically. You can ask ${cname()} to change or remove it later.`),
      actions: [{ label: tr('立即添加', 'Add now'), act: 'add', input: tr('要显示的内容，例如：显卡温度和占用', 'What to show, e.g. GPU temperature and usage') }, { label: tr('我知道了', 'Got it'), act: 'dismiss', dismiss: true }] });
    return out;
  }
  async function islandAct(id, act, value) {
    if (id.startsWith('perm:')) {
      const x = allPending().find(y => y.id === id.slice(5));
      if (!x) return { ok: false, msg: tr('该请求已处理', 'This request has already been handled.') };
      x.p.resolve(act === 'yes', false);
      return { ok: true };
    }
    if (id.startsWith('work:') && act === 'stop') { const t = getSlots().find(x => x.slot === Number(id.slice(5))); if (t?.running) await stopTurn(t); return { ok: true }; }
    if (id === 'watch') {
      memAck();
      const it = island.list().find(x => x.id === 'watch');
      island.remove('watch');
      if (act === 'ignore' && it?.wkey) {
        const cfg = loadConfig();
        if (!(cfg.watchIgnore || []).includes(it.wkey)) saveConfig({ ...cfg, watchIgnore: [...(cfg.watchIgnore || []), it.wkey] });
        return { ok: true, msg: tr('已设为不再提醒', "You won't be reminded about this again.") };
      }
      if (act === 'check' && proactive) {
        const a = getHome();
        const body = tr(`（这是在回答你刚才主动提醒用户的：${proactive.text}）\n用户说：查一下`, `(This is a reply to the alert you just gave the user: ${proactive.text})\nThe user says: look into it`);
        proactive = null;
        emit(a, { type: 'user', text: tr('查一下', 'Look into it') });
        await dispatch(tr('查一下占用异常', 'Look into the unusual usage'), body, 'low', tr('收到，我去查。', "Got it, I'll look into it."));
      }
      return { ok: true };
    }
    if (id.startsWith('remind:')) { const r = doRemind({ op: 'cancel', id: id.slice(7) }); return { ok: r.ok, msg: r.say }; }
    if (id.startsWith('done:')) { island.remove(id); return { ok: true }; }
    if (id.startsWith('battery:')) {
      island.remove(id);
      const cfg = loadConfig();
      if (act === 'ignore' && !(cfg.watchIgnore || []).includes(id)) saveConfig({ ...cfg, watchIgnore: [...(cfg.watchIgnore || []), id] });
      return { ok: true, ...(act === 'ignore' ? { msg: tr('已设为不再提醒', "You won't be reminded about this again.") } : {}) };
    }
    if (id === 'hint') {
      saveConfig({ ...loadConfig(), hintDone: true });
      if (act === 'add' && String(value || '').trim()) {
        const want = String(value).trim().slice(0, 200);
        emit(getHome(), { type: 'user', text: tr(`在菜单里放：${want}`, `Put in the menu: ${want}`) });
        await dispatch(tr(`在菜单里放：${want}`, `Put in the menu: ${want}`), tr(`在菜单行（头像下面那一行，天气旁边）加一个状态格子：${want}。\n照你说明里「改你自己」那段写小组件：在小组件文件夹里新写一个 .js（可以参照 weather.js），数据找免费、不用注册的来源，写完看一眼格子有没有出来。`, `Add a status tile to the menu row (the row under the avatar, next to the weather): ${want}.\nWrite a widget as described in the "Changing yourself" part of your instructions: a new .js in the widgets folder (you can model it on weather.js), using a free data source that needs no sign-up, then check that the tile shows up.`), 'medium', tr('好，我来加。', "OK, I'll add it."));
        return { ok: true, msg: tr('正在添加，完成后将显示在此行', 'Adding. It will appear in this row when ready.') };
      }
      return { ok: true };
    }
    return { ok: false, msg: tr('不支持该操作', 'Unsupported action') };
  }
  const island = createIsland({ dataDir, appDir, derive: islandDerived, onAct: islandAct, isCN: directCN, log: m => console.log(`[状态格子] ${m}`) });
  island.onChange(items => push({ kind: 'island', items }));
  island.start().catch(e => console.error('状态格子启动失败', e));

  // ---------------------------------------------------------------- 云图的图片转发 + 本地缓存
  const MAP_HOSTS = { gibs: 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/', rv: 'https://tilecache.rainviewer.com/', rvapi: 'https://api.rainviewer.com/public/' };
  const MAP_DIR = path.join(dataDir, 'maptiles');
  const mapMem = new Map(); // 非图片（时间表）：url → { at, type, body }
  let mapWrites = 0;
  async function mapTile(req, res) {
    const q = new URL(req.url, 'http://x').searchParams;
    const base = MAP_HOSTS[q.get('src')], sub = q.get('p') || '';
    if (!base || !/^[\w\-./:]+$/.test(sub) || sub.includes('..')) { res.writeHead(400); res.end(); return; }
    const url = base + sub, isImg = /\.png$/.test(sub);
    const file = path.join(MAP_DIR, crypto.createHash('sha1').update(url).digest('hex') + '.png');
    if (isImg) {
      try { const b = await fs.promises.readFile(file); res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400, immutable' }); res.end(b); return; } catch { /* 没存过 */ }
    } else {
      const c = mapMem.get(url);
      if (c && Date.now() - c.at < 120e3) { res.writeHead(200, { 'content-type': c.type, 'cache-control': 'no-store' }); res.end(c.body); return; }
    }
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(isImg ? 25000 : 30000) });   // 国内连得慢，多等一会儿；没连上页面会自己再试
      const body = Buffer.from(await r.arrayBuffer());
      const type = r.headers.get('content-type') || 'application/octet-stream';
      if (!r.ok) { res.writeHead(r.status, { 'content-type': type, 'cache-control': 'no-store' }); res.end(body); return; }
      if (isImg && /image\/png/.test(type)) {
        fs.mkdirSync(MAP_DIR, { recursive: true });
        fs.writeFile(file, body, () => {});
        if (++mapWrites % 300 === 1) pruneMapTiles();
      } else if (!isImg) { mapMem.set(url, { at: Date.now(), type, body }); if (mapMem.size > 50) mapMem.delete(mapMem.keys().next().value); }
      res.writeHead(200, { 'content-type': type, 'cache-control': isImg ? 'public, max-age=86400, immutable' : 'no-store' });
      res.end(body);
    } catch (e) { res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' }); res.end(String(e.message || e)); }
  }
  function pruneMapTiles() { // 只清这个缓存文件夹里两天前的图
    fs.readdir(MAP_DIR, (e, list) => {
      if (e) return;
      const old = Date.now() - 2 * 86400e3;
      for (const f of list) if (f.endsWith('.png')) fs.stat(path.join(MAP_DIR, f), (e2, st) => { if (!e2 && st.mtimeMs < old) fs.rm(path.join(MAP_DIR, f), { force: true }, () => {}); });
    });
  }

  // ---------------------------------------------------------------- 不在电脑前时推到手机（Bark，见 push.js）
  // 人不在：5 分钟没碰键盘鼠标，而且手机 / 别的设备上也没开着页面在看。推：任务做完 / 要确认 / 出错 / 主动提醒 / 会话的这几样。
  const pusher = createPush({ loadConfig, log: m => console.log(`[推送] ${m}`) });
  const wpush = createWebPush({ dataDir, contact: () => loadConfig().pushUrl || '', log: m => console.log(`[推送] ${m}`) });
  const MACOS = process.platform === 'darwin', NSET = MACOS ? ['「系统设置 → 通知」', 'System Settings → Notifications'] : ['「设置 → 系统 → 通知」', 'Settings → System → Notifications'];
  const desk = createDeskNotify({ loadConfig, baseUrl: `http://127.0.0.1:${Number(process.env.PORT) || 3725}`, log: m => console.log(`[系统通知] ${m}`) });
  // 安卓浏览器的网页推送都经谷歌转发，通知是从这台电脑发给谷歌的：电脑连不上（比如在中国大陆），手机开了也收不到。连上记 30 分钟，连不上 2 分钟后再试
  let gp = { at: 0, ok: false };
  async function googlePush() {
    if (Date.now() - gp.at < (gp.ok ? 30 : 2) * 60e3) return gp.ok;
    const ok = await fetch(process.env.AGENT_DESK_FCM || 'https://fcm.googleapis.com/', { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(5000) }).then(() => true, () => false);
    gp = { at: Date.now(), ok };
    return ok;
  }
  const canPush = () => pusher.configured() || wpush.count() > 0;
  const AWAY_SECS = 300;
  let idleCache = { at: 0, v: null };
  const cnameZh = () => { const n = cname(); return /^[\x20-\x7e]+$/.test(n) ? ` ${n} ` : n; };   // 英文名夹在中文里前后留个空格
  const cname = () => { try { return assistant.getPack(loadConfig().character).name || tr('助手', 'Assistant'); } catch { return tr('助手', 'Assistant'); } };
  async function away() {
    if ([...clients].some(ws => ws.readyState === 1 && !ws.local && ws.visible !== false)) return false; // 别的设备上正开着页面
    if (Date.now() - idleCache.at > 20e3) { const f = await system.foreground().catch(() => null); idleCache = { at: Date.now(), v: f?.idle ?? null }; }
    if (idleCache.v == null) return ![...clients].some(ws => ws.readyState === 1 && ws.visible !== false); // 拿不到空闲时间：没有在看的页面就算不在
    return idleCache.v >= (loadConfig().awaySecs ?? AWAY_SECS);
  }
  // 通知都从这里发：电脑上窗口没在看 → 弹系统通知（桌面版，见 desknotify.js）；人不在电脑前 → 再推到手机
  // anywhere：人在电脑前也推到手机（定时提醒：可能在全屏玩游戏、人在屋里但没看屏幕）
  async function notifyPhone(title, body, { urgent = false, force = false, link = '', anywhere = false } = {}) {
    const cfg = loadConfig();
    if (!force) desk.show({ title, body, urgent, link });
    if (!canPush() || cfg.push === false) return false;
    if (!force && !anywhere && !(await away())) return false;
    const [a, b] = await Promise.all([
      pusher.configured() ? pusher.send({ title, body, urgent, url: cfg.pushUrl ? cfg.pushUrl + '/' : undefined, group: cname() }) : false,
      wpush.count() ? wpush.send({ title, body: String(body || '').slice(0, 400), url: '/' }, { urgent }) : 0,
    ]);
    const ok = a || b > 0;
    if (ok) console.log(`[推送] ${title}：${String(body).slice(0, 60)}`);
    return ok;
  }
  const pushInfo = () => ({ configured: canPush(), bark: pusher.configured(), server: pusher.server(), web: wpush.count(), webKey: wpush.publicKey(), devices: wpush.devices(), on: loadConfig().push !== false, desk: { available: desk.available(), on: desk.on() } });
  const turnText = new Map(); // 对话 → 这一轮最后一段回复 / 出过错没有
  function phoneFor(t, ev) {
    const n = cname();
    if (ev.type === 'text' && ev.text) { turnText.set(t, { ...turnText.get(t), text: ev.text }); return; }
    if (ev.type === 'perm') notifyPhone(tr(`${n}：待确认`, `${n}: approval needed`), ev.title + (ev.detail && !ev.shell ? `\n${String(ev.detail).slice(0, 200)}` : ''), { urgent: true });
    else if (ev.type === 'error') { turnText.set(t, { ...turnText.get(t), err: true }); notifyPhone(tr(`${n}：运行出错`, `${n}: error`), ev.text); }
    else if (ev.type === 'care' && !ev.ask) { if (ev.what === 'rain') notifyPhone(n, ev.text); else desk.show({ title: n, body: ev.text }); }   // 下雨：人不在电脑前也推到手机；别的只在电脑上说
    else if (ev.type === 'remind') notifyPhone(tr(`${n}：提醒`, `${n}: reminder`), ev.text, { urgent: true, anywhere: true });
    else if (ev.type === 'watch' && !ev.ref) notifyPhone(n, ev.text);
    else if (ev.type === 'sessionNote' && ev.kind) notifyPhone(tr(`「${ev.title}」`, `"${ev.title}"`) + ((tr({ done: '已完成', error: '因出错已停止', perm: '待确认' }, { done: ' completed', error: ' stopped with an error', perm: ' needs approval' }))[ev.kind] || ''), ev.text || '', { urgent: ev.kind === 'perm', link: `/session#tab=${encodeURIComponent(ev.ref)}` });
  }
  function phoneDone(t) {
    const r = turnText.get(t); turnText.delete(t);
    const stopped = t.userStopped; t.userStopped = false; // 助手这边没别处用这个标记：看完就清
    if (!r || r.err || !r.text || stopped) return; // 自己叫停的不推
    const what = String(taskText.get(t.slot) || '').slice(0, 30);
    notifyPhone(tr(`${cname()}：${what ? `「${what}」` : ''}已完成`, `${cname()}: ${what ? `"${what}" ` : ''}completed`), r.text);
  }

  // ---------------------------------------------------------------- 电脑上按住 End 说话（见 ptt.js）
  // 电脑上某个页面的光标正在小输入框里（见 public/voicein.js）：这时按说话键，认出的字填进那个框，不发给助手
  let pttField = null, pttTo = null;
  function pttFieldOpen(req, res) {
    if (!fromPC(req) || !ptt.active()) { res.writeHead(204); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' }); res.write(':\n\n');
    const f = { say: o => { try { if (!res.destroyed) res.write(`data: ${JSON.stringify(o)}\n\n`); } catch { /* 页面关了 */ } } };
    pttField = f;
    res.on('close', () => { if (pttField === f) pttField = null; });
  }
  const ptt = createPtt({
    appDir, dataDir, loadConfig, log: m => console.log(`[按键说话] ${m}`),
    onPress: () => { voice.warm(); pttTo = pttField; if (pttTo) pttTo.say({ k: 'down' }); else if (loadConfig().front !== false) front.warm(); for (const ws of clients) if (ws.local && ws.readyState === 1) ws.send(JSON.stringify({ kind: 'hush' })); },
    onDrop: why => { const f = pttTo; pttTo = null; f?.say({ k: 'done', text: '', msg: why === 'short' ? tr('录音过短，请按住久一些', 'Too short. Hold a little longer') : tr('录音过长，请分几次说', 'Too long. Try shorter pieces') }); },
    onAudio: (wav, ms) => { lastActivity = Date.now();
      const f = pttTo; pttTo = null;
      if (f) { f.say({ k: 'up' }); voiceBuf(wav, PTT_ID, { fill: true, field: true }).then(r => f.say({ k: 'done', text: r.text || '', msg: r.msg || '', need: r.need || '' })).catch(e => f.say({ k: 'done', text: '', msg: e.message })); return; }
      voiceBuf(wav, PTT_ID).then(r => console.log(`[按键说话] ${ms}ms → ${r.text || '（没听清）'}`)).catch(e => console.error(e)); },
  });
  ptt.start();

  // ---------------------------------------------------------------- 并行任务：找个空槽交给它；都在忙就排队（见 server.js 的 slots）
  const taskQ = [];               // { text, body, effort }
  const taskText = new Map();     // 槽号 → 正在做的那件事（给前台和状态格子看）
  const FRESH_IDLE_MS = Number(process.env.AGENT_DESK_FRESH_IDLE_MS) || 30 * 60e3, FRESH_TOKENS = 50000;
  // 主界面最近几轮对话（用户说的 + 助手的回复），每条最多 160 字，合计不超过 1500 字
  function recap() {
    const log = getHome()?.log || [];
    let end = log.length; while (end > 0 && log[end - 1].type !== 'user') end--;   // 不含刚说的这一句
    const out = []; let n = 0;
    for (let i = end - 2; i >= 0 && out.length < 8; i--) {
      const e = log[i]; if (e.type !== 'user' && e.type !== 'text') continue;
      const s = String(e.text || '').replace(/<[^>]+>[^<]*<\/[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 160); if (!s) continue;
      n += s.length; if (n > 1500) break;
      out.unshift((e.type === 'user' ? tr('用户：', 'User: ') : tr('你：', 'You: ')) + s);
    }
    return out.length ? tr(`[主界面最近的对话，系统自动附上供参考；跟这件事无关就忽略]\n${out.join('\n')}\n\n[这次的事]\n`, `[Recent home-screen conversation, attached automatically for reference; ignore it if unrelated]\n${out.join('\n')}\n\n[This request]\n`) : '';
  }
  function freeSlot() {
    const free = getSlots().filter(x => !x.running && !x.pending.size);
    // 优先用最近做完事的那个槽：它的对话里有上一件事的上下文，用户接着说也接得上
    return free.sort((x, y) => (y.lastActiveAt || 0) - (x.lastActiveAt || 0) || (y.sessionId ? 1 : 0) - (x.sessionId ? 1 : 0))[0] || null;
  }
  const flagship = () => flagshipOf(getProvider());
  async function dispatch(text, body, effort, say, model = null) {
    const a = getHome();
    const t = freeSlot();
    if (!t) {
      taskQ.push({ text, body, effort, model });
      say = tr(`收到，手上已经有 ${getSlots().length} 件在做，排队等着。`, `Got it. I already have ${getSlots().length} things going, so this one's queued.`);
      emit(a, { type: 'ack', text: say });
      island.changed();
      return say;
    }
    const cur = care.current();
    if (cur) body = tr(`[用户现在，系统自动附上，跟这件事无关就忽略] 在用「${cur.name}」${cur.game ? '（游戏）' : ''}，用了 ${span(cur.ms)}\n\n`, `[What the user is doing now, attached automatically; ignore if unrelated] using "${cur.name}"${cur.game ? ' (a game)' : ''} for ${span(cur.ms)}\n\n`) + body;
    const busy = getSlots().some(x => x.running);
    if (say) emit(a, { type: 'ack', text: busy && /^(收到|Got it)/.test(say) ? tr(`${say.replace(/。$/, '')}，和手上的同时做。`, `${say.replace(/\.$/, '')} — alongside the other tasks.`) : say });
    taskText.set(t.slot, text);
    // 省 token：干活位的对话会一直接着用，不相干的事越攒越长，每次请求都要把之前所有内容再发一遍。
    // 闲了 30 分钟以上（缓存也差不多过期了），或已经攒到 5 万 token，就换新对话，附上主界面最近几句，用户说"接着刚才那个"也接得上
    if (!t.sessionId) t.freshNext = false;
    if (t.sessionId && (t.freshNext || Date.now() - (t.lastActiveAt || 0) > FRESH_IDLE_MS || (t.contextTokens || 0) > FRESH_TOKENS)) {
      console.log(`[省 token] 任务${t.slot} 换新对话（${t.freshNext ? '换了角色或语言' : `闲置 ${Math.round((Date.now() - (t.lastActiveAt || 0)) / 60e3)} 分钟，${t.contextTokens || 0} token`}）`);
      freshSlot(t);
      t.freshNext = false;
      const r = recap();
      if (r) body = r + body;
    }
    await sendMessage(t, body, { silentUser: true, effort, model, title: text });
    return say;
  }
  // ---------------------------------------------------------------- 项目（= 会话）：属于某个项目的事交给它自己的对话
  function findProject(name) {
    const n = String(name).trim().toLowerCase();
    const all = getSessions();
    return all.find(t => (t.name || path.basename(t.folder)).toLowerCase() === n)
      || all.find(t => path.basename(t.folder).toLowerCase() === n) || null;
  }
  async function dispatchProject(t, text, body, effort, model = null, noFlag = false) {
    const a = getHome(), nm = t.name || path.basename(t.folder);
    if (t.running) {   // 同一个项目同时只做一件：正在做就补给它
      t.homeTask = true;
      const ok = model ? false : await injectMessage(t, body);   // 指定了 Fable：不能并进正在用别的模型做的这一轮，排在后面
      const say = ok ? tr(`「${nm}」正在做事，我把这件也交给它。`, `"${nm}" is busy, so I've passed this on to it too.`)
        : tr(`「${nm}」正在做事，等它这一步做完就接着做这件。`, `"${nm}" is busy; it'll do this right after the current step.`);
      if (!ok) await sendMessage(t, body, { effort, model, title: text });   // 发不进去就排在它后面
      emit(a, { type: 'ack', text: say });
      return say;
    }
    const say = model ? tr(`收到，交给「${nm}」项目，用 Fable 来办。`, `Got it, handing this to the "${nm}" project with Fable.`) : noFlag ? tr(`现在选的 AI 服务没有 Fable，先让「${nm}」项目用平时的模型来办。`, `Your current AI provider doesn't have Fable, so the "${nm}" project will use the usual model.`) : tr(`收到，交给「${nm}」项目去办。`, `Got it, handing this to the "${nm}" project.`);
    emit(a, { type: 'ack', text: say });
    t.homeTask = true; t.turnTexts = [];
    await sendMessage(t, body, { effort, model, title: text });
    island.changed();
    return say;
  }
  function nextQueued() {
    if (!taskQ.length || !freeSlot()) return;
    const x = taskQ.shift();
    dispatch(x.text, x.body, x.effort, null, x.model).catch(e => console.error(e));
  }

  // 这件事要改游戏（前台模型判断，关键词兜底）：任务前面附上硬规矩，见 games.js
  const gameSafe = (text, body, flag = false) => (flag || wantsGameEdit(text, !!care.current()?.game) ? gameRules(assistant.guideFile, Number(process.env.PORT) || 3725) + body : body);

  // ---------------------------------------------------------------- 前台快速应答（见 front.js）
  function allPending() {
    const out = [];
    for (const t of [...getSlots(), ...getSessions()]) if (t) for (const [id, p] of t.pending) out.push({ t, id, p });
    return out;
  }
  function statusText(a) {
    const lines = [];
    const lastText = [...a.log].reverse().find(e => e.type === 'text');
    const run = getSlots().filter(x => x.running);
    if (!run.length) lines.push(tr('后台任务：没有在跑的', 'Background tasks: none running'));
    for (const t of run) {
      const lastStep = [...a.log].reverse().find(e => e.type === 'step' && e.task === t.slot);
      lines.push(tr(`任务${t.slot}（${EFFORT_CN[t.effort] || '默认档'}）：正在做「${String(taskText.get(t.slot) || '').slice(0, 60)}」${lastStep ? `，最近一步：${lastStep.text}` : ''}`, `Task ${t.slot} (${EFFORT_CN[t.effort] || 'default'}): working on "${String(taskText.get(t.slot) || '').slice(0, 60)}"${lastStep ? `, latest step: ${lastStep.text}` : ''}`));
    }
    if (taskQ.length) lines.push(tr(`排队等着的：${taskQ.map(x => `「${x.text.slice(0, 30)}」`).join('、')}`, `Queued: ${taskQ.map(x => `"${x.text.slice(0, 30)}"`).join(', ')}`));
    for (const r of getResumes()) if (r.t.kind === 'assistant') lines.push(tr(`任务${r.t.slot} 没做完、等文件空出来自动接着做的：「${r.title.slice(0, 40)}」`, `Task ${r.t.slot}, unfinished, will continue automatically when its file is free: "${r.title.slice(0, 40)}"`));
    if (lastText) lines.push(tr('助手上一条回复：', "Assistant's last reply: ") + String(lastText.text).replace(/\s+/g, ' ').slice(0, 80));
    const pend = allPending();
    lines.push(pend.length ? tr('等用户确认：', 'Waiting for user approval: ') + pend.map(x => tr(`${x.t.kind === 'assistant' ? '助手' : `会话「${path.basename(x.t.folder)}」`}要${x.p.title || '做一步操作'}`, `${x.t.kind === 'assistant' ? 'assistant' : `session "${path.basename(x.t.folder)}"`} wants to ${x.p.title || 'do a step'}`)).join(tr('；', '; ')) : tr('等用户确认：无', 'Waiting for user approval: none'));
    if (proactive && Date.now() - proactive.at < 30 * 60e3) lines.push(`[刚才主动提醒用户、在等用户回复]` + tr(`（${Math.round((Date.now() - proactive.at) / 60e3)} 分钟前）`, ` (${Math.round((Date.now() - proactive.at) / 60e3)} min ago) `) + proactive.text);
    const cur = care.current();
    if (cur) lines.push(tr(`用户现在：在用「${cur.name}」${cur.game ? '（游戏）' : ''}，用了 ${span(cur.ms)}`, `User right now: using "${cur.name}"${cur.game ? ' (a game)' : ''} for ${span(cur.ms)}`));
    const rs = remind.list();
    if (rs.length) lines.push(tr('提醒：', 'Reminders: ') + rs.slice(0, 12).map(r => `[${r.id}] ${describeRemind(r)}`).join(tr('；', '; ')));
    const ss = sessionList();
    if (ss.length) lines.push(tr('会话：', 'Sessions: ') + ss.map(s => tr(`「${s.title}」${s.state}${s.last ? `（最近：${s.last.slice(0, 40)}）` : ''}`, `"${s.title}" ${s.state}${s.last ? ` (latest: ${s.last.slice(0, 40)})` : ''}`)).join(tr('；', '; ')));
    return lines.join('\n');
  }
  async function frontRoute(a, text, b, fromVoice = false) {
    const t0 = Date.now();
    memAck();   // 用户说话了：算回应过内存提醒
    const pend = allPending();
    let d;
    if (pend.length && YES_RE.test(b)) d = { route: 'approve', say: tr('好的，已批准。', 'OK, approved.') };
    else if (pend.length && NO_RE.test(b)) d = { route: 'deny', say: tr('好，不做这一步。', 'OK, skipping that step.') };
    else {
      const uev = { type: 'user', text };
      emit(a, uev); // 先显示用户这句，前台想的这一两秒页面上已经有了
      const fix = fromVoice && loadConfig().voiceFix !== false;
      const raw = await front.ask(`[现在] ${nowLine()}\n[状态]\n${statusText(a)}\n${fix ? voiceHints(a) : ''}[用户] ${text}`).catch(() => null);
      const pr = raw == null ? null : parseRoute(raw);
      const fixed = pr && fix ? acceptFix(text, pr.fixed) : '';
      if (fixed) {   // 前台顺手把识别错的字改了：页面上那句换成改好的，之后都按改好的办
        emit(a, { type: 'userFix', ref: uev.eid, text: fixed, orig: text });
        console.log(`[语音修正] ${text} → ${fixed}`);
        text = fixed; b = skills.bare(fixed, [cname()]);
      }
      d = pr == null ? { route: 'task', say: tr('收到，我去办。', 'Got it, on it.') } : sanitize(pr, text, cname());
      d.shown = true;
    }
    // 用户点名要 Fable：只管这一件。当前服务商没有就用平时的模型做，说一声
    const askFlag = wantsFlagship(text), flag = askFlag ? flagship() : '';
    if (askFlag && ['add', 'chat', 'clarify', 'status'].includes(d.route)) d = { ...d, route: 'task', text: '' };   // 补给正在做的那件会用错模型：当成新的一件
    if (askFlag && d.route === 'task') d.say = flag ? tr('收到，这件事用 Fable 来办。', 'Got it. Using Fable for this one.') : tr('现在选的 AI 服务没有 Fable，我先用平时的模型来办。', "Your current AI provider doesn't have Fable, so I'll use the usual model.");
    const run = getSlots().filter(x => x.running);
    const prun = getSessions().filter(x => x.running && x.homeTask);   // 主界面派给项目、还在做的
    const slotOf = n => run.find(x => x.slot === n);
    if ((d.route === 'approve' || d.route === 'deny') && !pend.length) d = { ...d, route: 'task', say: tr('收到，我去办。', 'Got it, on it.') };
    if (d.route === 'cancel' && !run.length && !prun.length) { const n = taskQ.length + cancelResumes(r => (d.task ? r.t.slot === d.task : true)); taskQ.length = 0; island.changed(); d = { ...d, route: 'chat', say: n ? tr('好，等着的也不做了。', 'OK, cancelled what was waiting too.') : tr('现在没有在做的事。', "Nothing's running right now.") }; }
    if (d.route === 'add' && !run.length) d = { ...d, route: 'task', say: tr('收到，我去办。', 'Got it, on it.'), text: '' }; // 没有在跑的：当成新任务
    if (d.route === 'add' && !slotOf(d.task) && run.length > 1) d = { ...d, route: 'clarify', say: tr(`要加到哪个？${run.map(x => `任务${x.slot}「${String(taskText.get(x.slot) || '').slice(0, 10)}」`).join('、')}`, `Add it to which one? ${run.map(x => `Task ${x.slot} "${String(taskText.get(x.slot) || '').slice(0, 10)}"`).join(', ')}`) };
    if (d.route === 'cancel' && d.task && !slotOf(d.task) && cancelResumes(r => r.t.slot === d.task)) d = { ...d, route: 'chat', say: tr('好，不接着做了。', "OK, it won't continue.") };
    if (d.route === 'cancel' && d.task && !slotOf(d.task)) d = { ...d, route: 'chat', say: tr(`没有在跑的任务${d.task}。`, `There's no running task ${d.task}.`) };
    if (d.route === 'cancel' && !d.task && run.length > 1 && !/都|全部|所有|\b(all|both|every(thing)?)\b/i.test(text)) d = { ...d, route: 'clarify', say: tr(`现在有${run.map(x => `任务${x.slot}「${String(taskText.get(x.slot) || '').slice(0, 10)}」`).join('、')}，停哪个，还是都停？`, `Running now: ${run.map(x => `Task ${x.slot} "${String(taskText.get(x.slot) || '').slice(0, 10)}"`).join(', ')}. Which one should I stop, or all of them?`) };
    if (!d.shown) emit(a, { type: 'user', text });
    if (d.route === 'approve' || d.route === 'deny') {
      const x = pend.find(y => y.t.kind === 'assistant') || pend[0]; // 先点助手自己的，再点会话的
      x.p.resolve(d.route === 'approve', false);
    } else if (d.route === 'cancel') {
      if (!d.task && /都|全部|所有|\b(all|both|every(thing)?)\b/i.test(text)) cancelResumes(r => r.t.kind === 'assistant' || r.homeTask);
      for (const t of d.task ? [slotOf(d.task)] : [...run, ...prun]) await stopTurn(t);
      island.changed();
    } else if (d.route === 'add') {
      const t = slotOf(d.task) || run[0];
      const ok = await injectMessage(t, gameSafe(text, d.text || text, d.game));
      d.say = ok ? (run.length > 1 ? tr(`好，跟任务${t.slot}说了。`, `OK, passed that on to task ${t.slot}.`) : tr('好，我跟它说。', "OK, I'll pass that on.")) : tr(`好，等任务${t.slot}这一步做完就跟它说。`, `OK, I'll pass it on to task ${t.slot} once its current step is done.`);
    } else if (d.route === 'remind') {
      d.say = doRemind(d).say;
    } else if (d.route === 'task') {
      let body = text;
      // 用户在回刚才的主动提醒（"好，查一下"）：带上提醒的内容交给助手，它才知道说的是什么
      if (proactive && Date.now() - proactive.at < 30 * 60e3 && (d.reply === true || SHORT_REPLY_RE.test(b))) {
        body = tr(`（这是在回答你刚才主动提醒用户的：${proactive.text}）\n用户说：${text}`, `(This is a reply to the alert you just gave the user: ${proactive.text})\nThe user says: ${text}`);
        proactive = null;
      }
      if (askFlag) body = dropFlagship(body);   // 模型由系统换，话里留着「用 Fable」干活的 AI 会去找叫 Fable 的工具
      body = gameSafe(text, body, d.game);
      const proj = d.project && findProject(d.project);
      if (proj) {   // 这件事属于某个项目：直接交给那个项目自己的对话（在它的文件夹里，接着之前的进度）
        const say = await dispatchProject(proj, text, body, d.effort || pickEffort(text, 'low'), flag || null, askFlag && !flag);
        console.log(`[前台] ${Date.now() - t0}ms → 项目「${proj.name || path.basename(proj.folder)}」 ${d.effort || ''}`);
        return { route: 'model', say };
      }
      const say = await dispatch(text, body, d.effort || pickEffort(text, 'low'), d.say, flag || null);
      console.log(`[前台] ${Date.now() - t0}ms → task ${d.effort || ''}`);
      return { route: 'model', say };
    }
    emit(a, { type: 'ack', text: d.say });
    console.log(`[前台] ${Date.now() - t0}ms → ${d.route}`);
    return { route: d.route, say: d.say };
  }
  function quickCtx(a) {
    return {
      screenOff: async () => (await system.screenOff()).ok ? tr('好，显示器关了。动一下键盘或鼠标就会亮。', 'OK, display off. Move the mouse or press a key to wake it.') : tr('这台电脑上关不了显示器。', "I can't turn off the display on this computer."),
      lock: async () => (await system.lock()).ok ? tr('锁好了。', 'Locked.') : tr('这台电脑上锁不了屏。', "I can't lock the screen on this computer."),
      screenshot: async () => {
        const r = await system.screenshot();
        if (!r.ok) return tr(`截屏失败：${r.error}`, `Screenshot failed: ${r.error}`);
        setTimeout(() => emit(a, { type: 'shot', name: r.name, text: tr(`屏幕截图（${r.size}）`, `Screenshot (${r.size})`) }), 50);
        return tr('截好了。', 'Got the screenshot.');
      },
      volume: async ({ vol, delta, mute }) => {
        const cfg = loadConfig();
        let v = cfg.volume ?? 100;
        if (vol != null) v = vol; if (delta) v += delta;
        v = Math.max(5, Math.min(100, Math.round(v / 5) * 5));
        const mu = mute ?? false;
        saveConfig({ ...cfg, volume: v, mute: mu });
        push({ id: nid(), kind: 'volume', vol: v, mute: mu });
        return mute ? tr('好，先不出声了。', "OK, I'll stay quiet.") : mute === false ? tr('好，声音开了。', 'OK, sound is back on.') : tr(`音量调到 ${v}。`, `Volume set to ${v}.`);
      },
      procsBrief: async () => {
        const r = await system.procs();
        const G = b => (b / 2 ** 30).toFixed(1);
        return tr(`内存用了 ${G(r.mem[0])}/${G(r.mem[1])}G${r.gpu ? `，显存 ${G(r.gpu[0])}/${G(r.gpu[1])}G` : ''}。占得最多的是：`, `Memory: ${G(r.mem[0])}/${G(r.mem[1])} GB${r.gpu ? `, VRAM: ${G(r.gpu[0])}/${G(r.gpu[1])} GB` : ''}. Biggest users: `) +
          r.rows.slice(0, 3).map(x => `${x.label} ${G(x.mem + x.gpu)}G`).join(tr('、', ', ')) + tr('。要关哪个可以点「占用」。', '. To close one, tap "Usage".');
      },
      skillsCmd,
    };
  }
  async function skillsCmd(act, n) {
    const a = getHome();
    if (act === 'mine') {
      (async () => {
        const k = await skills.mine();
        const msg = { [-1]: tr('已经在整理了。', "I'm already on it."), [-2]: tr('整理快捷指令出错了。', 'Something went wrong while finding Shortcuts.'), 0: tr('看了一遍，暂时没有适合变成快捷指令的。', 'I looked through everything — nothing worth turning into a Shortcut yet.') }[k] ??
          tr(`整理好了，新增 ${k} 个候选快捷指令，在「快捷指令」页看看要不要留，或者说「看看新的快捷指令」。`, `Done — ${k} new Shortcut suggestion${k === 1 ? '' : 's'}. Check the Shortcuts page to keep or drop them, or say "show new shortcuts".`);
        if (a) emit(a, { type: 'text', text: msg });
      })();
      return tr('好，我去翻翻你最近常让我做什么。', "OK, I'll look at what you've been asking me to do lately.");
    }
    if (act === 'list') return skills.listText();
    const id = skills.cn2int(n) || 0;
    const hit = skills.setStatus(id, act === 'keep' ? 'active' : 'rejected');
    if (!hit) return tr(`没有第${id}个快捷指令。`, `There's no Shortcut #${id}.`);
    return act === 'keep' ? tr(`好，留下「${hit.name}」，以后直接办。`, `OK, keeping "${hit.name}". I'll just do it from now on.`) : tr(`好，不要「${hit.name}」了。`, `OK, dropped "${hit.name}".`);
  }
  // 闲下来时（30 分钟没说话、助手没在干活）每天最多整理一次快捷指令；有新候选就说一声
  setInterval(async () => {
    const a = getHome();
    if (!a || getSlots().some(x => x.running) || Date.now() - lastActivity < 30 * 60e3 || Date.now() - (skills.state().last || 0) < 86400e3) return;
    if (!loadConfig().ready && !a.everSent) return;
    const k = await skills.mine();
    if (k > 0) emit(a, { type: 'text', text: tr(`我看了最近常让我做的事，整理出 ${k} 个可以变成快捷指令的，在「快捷指令」页看看要不要留。`, `I looked at what you've been asking me to do lately and found ${k} thing${k === 1 ? '' : 's'} that could become Shortcuts. Check the Shortcuts page to decide which to keep.`) });
  }, 30 * 60e3).unref();

  // ---------------------------------------------------------------- 语音输入
  async function voiceIn(req, url) {
    let form;
    try { form = await readMultipart(req); } catch (e) { return { text: '', route: 'none', error: e.message }; }
    return voiceBuf(form.audio, String(form.client || ''), { fill: url && url.searchParams.has('fill'), field: url && url.searchParams.has('field') });
  }
  // 用户发来的话带着附件（页面输入框里的 ＋ 或拖进来的文件，已经存在工作目录里）：
  // 只有文件没说话 = 就是要存下来，不用找 AI，直接出一张「已保存」卡片；带了话就交给助手（追问内容、或者让它存到别处）
  async function withFiles(text, att, client) {
    const a = getHome();
    if (!a) return;
    origin = client || origin; lastActivity = Date.now();
    const pubs = att.map(({ path: _p, ...rest }) => rest);
    emit(a, { type: 'user', text, files: pubs });
    if (!text) {
      emit(a, { type: 'folder', path: path.dirname(att[0].path), saved: att.map(x => x.name) });
      return;
    }
    const list = att.map(x => `- ${x.path}（${x.sizeText}）`).join('\n');
    const body = tr(`[用户附上的文件，已保存在你的工作目录里]\n${list}\n\n${text}`, `[Files the user attached, already saved in your working folder]\n${list}\n\n${text}`);
    const flag = wantsFlagship(text) ? flagship() : '';
    await dispatch(text, gameSafe(text, body), pickEffort(text, 'low'), flag ? tr('收到，这件事用 Fable 来办。', 'Got it. Using Fable for this one.') : tr('收到，我去看看。', 'Got it, taking a look.'), flag || null);
  }
  // 边说边出字：页面按住说话时每半秒左右送来新录到的一段（16kHz、16 位 PCM），这里把这次按键到目前为止的整段
  // 重新识别一遍，回给页面显示成灰字。松手后照旧上传整段（/api/voice）做最终识别，不靠这里的结果。
  const partials = new Map();   // 每次按键一个 sid → { chunks, n, seq, at, text }
  async function voicePartial(req, url) {
    const sid = String(url.searchParams.get('sid') || '').slice(0, 40), seq = Number(url.searchParams.get('seq')) || 0;
    const bufs = []; let size = 0;
    for await (const c of req) { bufs.push(c); size += c.length; if (size > 4e6) return { text: '' }; }
    for (const [k, v] of partials) if (Date.now() - v.at > 90e3) partials.delete(k);
    if (!sid || !voice.modelReady()) return { text: '' };
    let s = partials.get(sid);
    if (!s) { if (seq !== 0) return { text: '', resync: true }; s = { chunks: [], n: 0, seq: 0, text: '' }; partials.set(sid, s); }
    if (seq !== s.seq) return { text: s.text, resync: true };   // 丢了一段：这次就不更新了，松手后的整段识别不受影响
    const raw = Buffer.concat(bufs), pcm = new Int16Array(raw.buffer, raw.byteOffset, raw.length >> 1);
    const f = new Float32Array(pcm.length); for (let i = 0; i < pcm.length; i++) f[i] = pcm[i] / 32768;
    s.chunks.push(f); s.n += f.length; s.seq++; s.at = Date.now();
    if (s.n > 16000 * 120) return { text: s.text };   // 太长就不再边说边认了
    const all = new Float32Array(s.n); let o = 0; for (const c of s.chunks) { all.set(c, o); o += c.length; }
    let peak = 0; for (let i = 0; i < all.length; i += 4) { const v = Math.abs(all[i]); if (v > peak) peak = v; }
    if (peak < 0.003) return { text: '' };
    try {
      const t = await voice.transcribeSamples(all, 16000);
      if (s.n >= 16000 * 0.8 || /\p{Script=Han}/u.test(t)) s.text = t;   // 开头不到 0.8 秒、又没认出汉字的（噪声被认成"I."之类）先不显示
    } catch { /* 识别出错就不显示，松手后照常 */ }
    return { text: s.text };
  }
  // 一段录音（WAV）：识别成文字，当成用户说的话
  // fill=true：页面上按住说话，认出的字填进输入框、不直接发送（出错也只把原因回给页面，不出消息、不念）
  // field=true：填的是设置、卡片里的小输入框（public/voicein.js），没下载模型时提示就显示在那个框旁边
  async function voiceBuf(wav, client, { fill = false, field = false } = {}) {
    if (field && !voice.modelReady()) return voice.isDownloading() ? { text: '', msg: tr('语音识别模型下载中，完成后即可使用', 'Downloading the speech model. Voice input will work when it finishes') }
      : { text: '', need: 'model', msg: tr('首次使用语音需下载识别模型（约 240 MB，识别在本机完成）', 'Voice input needs a speech model (about 240 MB, runs on this computer)') };
    if (!field) origin = client || origin;
    if (!voice.modelReady()) {
      push({ id: 'voicemodel', t: Date.now() / 1000, kind: 'notice', text: voice.isDownloading() ? tr('语音识别模型下载中，完成后即可使用语音输入。', 'Downloading the speech recognition model. Voice input will be available when it finishes.') : tr('首次使用语音需下载语音识别模型（约 240MB，仅需下载一次）。识别在本机完成，录音不会上传。', 'Voice input requires a one-time download of the speech recognition model (about 240 MB). Recognition runs on this computer; recordings are never uploaded.'),
        button: voice.isDownloading() ? null : { label: tr('下载', 'Download'), post: '/api/voice/model' } });
      return { text: '', route: 'none' };
    }
    // 录到的几乎没声音：不去识别（识别模型对着静音会瞎编出"그."之类的字），直接说
    const lvl = level(wav);
    if (fill && lvl.peak < 0.003) return { text: '', msg: tr('未录到声音，麦克风可能已静音', 'No sound recorded. The mic may be muted') };
    if (lvl.peak < 0.003) {
      const why = client === PTT_ID ? tr(`未录到声音（${ptt.state().micUsed || '麦克风'}）。麦克风可能已静音、未连接，或选错了录音设备。`, `No sound recorded (${ptt.state().micUsed || 'microphone'}). The mic may be muted or unplugged, or the wrong input device is selected.`) : tr('未录到声音，麦克风可能已静音。', 'No sound recorded. The mic may be muted.');
      push({ id: nid(), t: Date.now() / 1000, kind: 'ack', text: why });
      speak(tr('没录到声音。', "I didn't hear anything."), { target: client });
      return { text: '', route: 'none' };
    }
    let text = '';
    try { text = await voice.transcribe(wav); } catch (e) {
      if (fill) return { text: '', msg: tr(`语音识别失败：${e.message}`, `Speech recognition failed: ${e.message}`) };
      push({ id: nid(), t: Date.now() / 1000, kind: 'error', text: tr(`语音识别失败：${e.message}`, `Speech recognition failed: ${e.message}`) });
      return { text: '', route: 'none' };
    }
    const junk = !/[\p{L}\p{N}]/u.test(text) || (lvl.loud < 0.15 && /^[^\p{Script=Han}]?$/u.test(text.replace(/[\p{P}\s]/gu, '')));
    if (fill) return junk ? { text: '', msg: tr('没听清，请再说一遍', "Didn't catch that. Say it again") } : { text };
    if (junk) { // 没字，或基本没声音时只认出一个非汉字（噪声被识别成"그"之类）；"好""停"这种单字照常
      push({ id: nid(), t: Date.now() / 1000, kind: 'ack', text: tr('没听清，再说一遍？', "Sorry, I didn't catch that. Say it again?") });
      speak(tr('没听清，再说一遍？', "Sorry, I didn't catch that. Say it again?"), { target: client });
      return { text, route: 'none' };
    }
    return { text, ...(await utterance(text, client, { voice: true })) };
  }
  function downloadModel() {
    if (voice.isDownloading() || voice.modelReady()) return;
    const show = (text, extra = {}) => push({ id: 'voicemodel', t: Date.now() / 1000, kind: 'notice', text, ...extra });
    show(tr('正在准备下载语音识别模型…', 'Preparing to download the speech model…'));
    voice.downloadModel((f, got, total) => show(tr('正在下载语音识别模型：', 'Downloading the speech model: ') + `${(got / 2 ** 20).toFixed(0)}${total ? ` / ${(total / 2 ** 20).toFixed(0)}` : ''} MB`))
      .then(() => show(tr('✓ 语音识别模型已就绪，按住「按住说话」即可语音输入。', '✓ Speech model ready. Press and hold "Hold to talk" to speak.')))
      .catch(e => show(tr(`下载失败：${e.message}`, `Download failed: ${e.message}`), { button: { label: tr('重试', 'Retry'), post: '/api/voice/model' } }));
  }

  // ---------------------------------------------------------------- iOS 快捷指令
  async function shortcut(req, res) {
    const b = await readJson(req);
    const text = String(b.text || '').trim(), cid = String(b.client || 'iphone');
    const wait = Math.min(Number(b.wait) || (b.format === 'audio' ? 40 : 50), 110) * 1000;
    if (!text) return send(res, 200, { say: tr('没听清。', "I didn't catch that.") });
    let say;
    const got = new Promise(resolve => { const f = s => resolve(s); shortcutWait.set(cid, f); });
    try {
      const r = await utterance(text, cid);
      if (r.route === 'quick') say = r.say;
      else if (r.route === 'model') say = await Promise.race([got, new Promise(r2 => setTimeout(() => r2(null), wait))]) || tr('还在做，做完会在网页上告诉你。', "Still working on it. I'll let you know on the web page when it's done.");
      else say = r.say || tr('好的。', 'OK.');
    } finally { shortcutWait.delete(cid); }
    say = speakable(say, 300);
    if (b.format === 'audio') {
      const parts = [];
      for (const s of splitSentences(say)) { const u = await voice.synth(s); const x = u && voice.audio(u.slice(7)); if (x) parts.push(x); }
      if (parts.length && parts.every(x => x.mime === parts[0].mime) && parts[0].mime === 'audio/mpeg') {
        const data = Buffer.concat(parts.map(x => x.data)); // mp3 可以直接首尾相接
        res.writeHead(200, { 'content-type': 'audio/mpeg', 'x-say': encodeURIComponent(say) });
        return res.end(data);
      }
      if (parts.length === 1) { res.writeHead(200, { 'content-type': parts[0].mime, 'x-say': encodeURIComponent(say) }); return res.end(parts[0].data); }
    }
    return send(res, 200, { say });
  }

  // 程序自带的主界面更新了，但可改层被改过：提示用户换不换
  // 第一次用（还没说过话）：开头说明自动模式和菜单行
  function welcome(a) {
    if (a && a.log.some(e => e.type === 'user')) return [];
    const n0 = cname(), n = /^[\x20-\x7e]+$/.test(n0) ? ` ${n0} ` : n0;   // 英文名夹在中文里前后留个空格
    const ap = loadConfig().autoPicked, apName = ap === 'codex' ? 'Codex' : 'Claude Code';   // 启动时自动选上了电脑上已登录的那个
    const apZh = ap ? `• 已自动使用本机已登录的 ${apName}，无需配置。如需更换，点击右上角 ⚙ 设置中的「选择 AI 服务提供商」。\n` : '';
    const apEn = ap ? `• Using the ${apName} you're signed in to on this computer. No setup needed. To switch, open ⚙ Settings at the top right and click "Choose AI provider".\n` : '';
    if (lang() === 'en') return [{ id: 'welcome', t: Date.now() / 1000, kind: 'notice', text: `Welcome. Before you start:\n` + apEn
      + `• Auto mode is on (indicated by the rotating AUTO ring around the avatar). While ${n0} runs, routine steps proceed automatically. Deleting or moving files and actions involving passwords or keys still require your approval (see "Double-click avatar: Auto mode" in the menu for the full list). To approve every step yourself, double-click the avatar to turn Auto mode off; double-click again to turn it back on.\n`
      + `• The row under the avatar can show anything you want to keep an eye on, such as smart home status or PC temperature and load. Tell ${n0} what to add.\n`
      + `• Keep this computer on (not shut down or asleep) whenever you want ${n0} to work or reply. To just turn the screen off and save power, open "Tasks" at the top right → "Turn off display".\n`
      + `Type a message, or press and hold "Hold to talk" to speak.` }];
    return [{ id: 'welcome', t: Date.now() / 1000, kind: 'notice', text: `欢迎使用。开始前请了解以下事项：\n` + apZh
      + `• 当前为自动模式（头像外圈显示旋转的 AUTO）：${n}运行时，常规步骤自动执行；删除或移动文件、涉及密码和密钥等操作仍需你确认（完整清单见菜单中的「双击头像：自动模式」）。如需逐步确认，双击头像即可关闭，再次双击重新开启。\n`
      + `• 头像下方一行可显示任何你想关注的信息，例如智能家居状态、电脑温度和负载。告诉${n}即可添加。\n`
      + `• 使用期间请保持这台电脑开机。关机或睡眠后，${n}无法执行任务或回复。如只需关闭屏幕以节省电量，请点右上角「任务」→「关闭显示器」。\n`
      + `输入文字，或按住「按住说话」进行语音输入。` }];
  }
  function upgradeNotice() {
    const ups = ui().upgrades();
    if (!ups.length) return [];
    return [{ id: `uiupgrade${APP_VERSION}`, t: Date.now() / 1000, kind: 'notice', text: tr(`内置界面（${ups.join('、')}）有新版本。由于你的版本已自定义，未自动替换。可切换到新版（当前版本将备份到 ui_history），也可以让${cnameZh()}将新版改动合并到你的版本。`, `A new version of the built-in interface (${ups.join(', ')}) is available. Yours has been customized, so it wasn't replaced automatically. Switch to the new version (yours will be backed up to ui_history), or ask ${cname()} to merge the changes into your version.`),
      buttons: [{ label: tr(`让${cnameZh()}合并`, `Let ${cname()} merge`), post: '/api/ui/merge' }, { label: tr('切换到新版', 'Use new version'), post: '/api/ui/upgrade' }] }];
  }

  // 用户改过程序，更新时没能自动加到新版：让他选（见 mine.js）
  function mineNotice() {
    const m = globalThis.__sacMine, k = m && !m.dev && m.state().parked; if (!k) return [];
    const what = k.conflicts?.length ? tr('新版修改了同样的位置', 'the new version changed the same places') : tr('合并后的代码无法启动', "the merged code couldn't start");
    return [{ id: `mine${k.at}`, t: k.at / 1000, kind: 'notice', text: tr(`你之前对程序的改动（${k.files.length} 个文件）没能自动加到 v${k.to}：${what}。目前使用官方原版，改动已完整保存。可以让${cnameZh()}按照记录在新版上重做。`,
      `Your earlier changes to the program (${k.files.length} file${k.files.length > 1 ? 's' : ''}) couldn't be carried over to v${k.to}: ${what}. You're on the official version for now and your changes are saved in full. ${cname()} can redo them on the new version.`),
      buttons: [{ label: tr(`让${cnameZh()}重做`, `Let ${cname()} redo them`), post: '/api/mine?do=redo' }, { label: tr('不需要了', 'Not needed'), post: '/api/mine?do=drop' }] }];
  }

  function memItems() {
    return assistant.loadMemory().map(x => ({ id: x.id, t: (x.at || 0) / 1000, text: x.text, status: x.seen ? '' : 'new' }));
  }

  const hello = text => emit(getHome(), { type: 'ack', text });   // 刚接上 AI 时的第一句
  return { hello, wss, handle, onEmit, onTurnEnd, pushSessions, push, toHomeEvent, utterance, noteTask: (slot, text) => { taskText.set(slot, text); island.changed(); } };
}
