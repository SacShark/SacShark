// 快捷指令：把常让助手做、做法又固定的事变成"一句话 → 一条命令"，以后不过大模型直接办。
//
// 1. 闲下来时（或在 /skills 页点「现在整理一次」），把最近两周在主界面让她做的事（原话 + 实际跑的命令 + 回复）
//    交给模型，找出"说法相近、做法固定、反复出现"的，写成候选：正则 + 一条命令 + 回复。
// 2. 候选存 <数据目录>/skills.json，用户在 /skills 页决定留不留（会改东西的命令标红）。
// 3. 留下的：主界面每句话先拿去匹配，命中就直接在本机跑命令，跑失败才交给模型。
// 另外有一组内置口令（关显示器、截屏、锁屏、音量……），见 QUICK。

import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { lang, tr } from './i18n.js';

const WIN = process.platform === 'win32';
const SHELL = WIN ? 'Windows PowerShell' : 'macOS / Linux 的 zsh/bash';
const SHELL_EN = WIN ? 'Windows PowerShell' : 'macOS / Linux zsh/bash';

// 英文界面用英文版（按调用时的语言取）
const minePrompt = () => (lang() === 'en' ? MINE_PROMPT_EN : MINE_PROMPT);
const MINE_PROMPT_EN = `You're helping a desktop assistant get faster: find things the user asks her to do repeatedly, always done the same way, and turn them into "Shortcuts" that the program runs directly from now on, without going through the AI model.
You get the recent task log; each entry: date, the user's exact words, the tools/commands actually used, and the final reply. You also get existing Shortcuts and ones the user rejected — don't suggest those again.

Only pick ones that meet ALL of these:
1. Appears ≥2 times with similar wording (speech recognition may introduce typos);
2. Can be done reliably with [one ${SHELL_EN} command], with no need to look at the screen or make judgment calls; hard-code the specific paths/programs in the command;
3. Is an open/launch/query action, or a clearly harmless fixed operation. Nothing that deletes, kills processes, installs, pays or sends messages.
For each candidate output:
- name: a short name (a few words)
- why: the evidence (which times, how many)
- examples: 3-6 ways the user might say it (including the original wording), in the user's language
- pattern: a JavaScript regex (no slashes) that matches the whole utterance after trimming leading/trailing punctuation and filler words; it must cover the examples without being so broad that it catches unrelated requests
- kind: "action" (reply with a fixed sentence when done) or "query" (have the model summarize the command output into a one- or two-sentence reply)
- command: the ${SHELL_EN} command (one line; you may chain steps with ;)
- reply: for kind=action, the reply (≤ 8 words, in the user's language); for kind=query, a hint on what to summarize (e.g. "only say the remaining battery percentage")
If nothing fits, output []. Output only the JSON array, no other text.`;

const MINE_PROMPT = `你在帮桌面助手变快：找出用户反复让她做、做法又固定的事，写成"快捷指令"，以后由程序直接执行，不再过大模型。
给你最近的任务记录，每条：日期、用户原话、实际调用的工具/命令、最后的回复。还会给你已有的和用户拒绝过的，别重复提。

只挑同时满足这些的：
1. 出现 ≥2 次，用户说法相近（语音识别会有错字）；
2. 能用【一条 ${SHELL} 命令】稳定完成，不需要看屏幕、不需要判断；命令里写死具体路径/程序；
3. 是打开/启动/查询类，或者明显无害的固定操作。删除、结束进程、安装、付款、发消息这类不要。
每个候选输出：
- name：几个字的名字
- why：依据（哪几次、几次）
- examples：3-6 句用户可能的说法（含原话）
- pattern：JavaScript 正则（不带斜杠），对去掉首尾标点和语气词的原话做整句匹配，要覆盖 examples，又不能宽到误伤别的话
- kind："action"（做完回一句固定的话）或 "query"（把命令输出交给模型总结成一两句回复）
- command：${SHELL} 命令（一条，可以用 ; 串几步）
- reply：kind=action 时回的话（≤15 字）；kind=query 时写总结要点的提示（如"只说剩余电量百分比"）
没有合适的就输出 []。只输出 JSON 数组，不要别的文字。`;

// 命令看起来会不会改东西（会的也能留，但页面上标红让用户看清楚）
const SENSITIVE_RE = /\b(Remove-Item|rm|rmdir|del|erase|rd|Stop-Process|taskkill|kill|pkill|Format-|Clear-|Set-ItemProperty|Set-Content|Out-File|Move-Item|Rename-Item|Copy-Item|New-Item|reg\s+(add|delete)|shutdown|Restart-Computer|Stop-Computer|Invoke-WebRequest|Invoke-RestMethod|curl|wget|Install-|Uninstall-|winget|choco|npm|pip|git\s+push|sudo|chmod|chown|mv|cp)\b|>|\|\s*iex|Invoke-Expression/i;

export function cn2int(s) {
  s = String(s || '').trim().replace(/^#/, '');
  if (/^\d+$/.test(s)) return Number(s);
  const D = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  if (s === '十') return 10;
  if (/^[一]?百$/.test(s)) return 100;
  let m = /^([一二两三四五六七八九])?十([一二三四五六七八九])?$/.exec(s);
  if (m) return (m[1] ? D[m[1]] : 1) * 10 + (m[2] ? D[m[2]] : 0);
  if (s.length === 1 && s in D) return D[s];
  return null;
}
const NUM = '(\\d{1,3}|一?百|[零一二两三四五六七八九十]{1,3})';

export function createSkills({ dataDir, logFile, oneShot, log = console.log }) {
  const store = path.join(dataDir, 'skills.json');
  const stateFile = path.join(dataDir, 'skills_state.json');
  const load = () => { try { return JSON.parse(fs.readFileSync(store, 'utf8')); } catch { return []; } };
  const save = items => fs.writeFileSync(store, JSON.stringify(items, null, 1));
  const state = () => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return {}; } };
  const setState = kw => fs.writeFileSync(stateFile, JSON.stringify({ ...state(), ...kw }));

  function bare(text, names = []) {
    let s = String(text || '').trim().replace(/[\s，。！？,.!?~～吧呀啊哈嗯的]+$/, '');
    for (const n of names) if (n) s = s.replace(new RegExp(`^(?:${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})[，,\\s]*`, 'i'), '');
    return s;
  }
  function match(b) {
    for (const s of load()) {
      if (s.status !== 'active') continue;
      try { if (new RegExp(`^(?:${s.pattern})$`).test(b)) return s; } catch { /* 坏正则跳过 */ }
    }
    return null;
  }
  function setStatus(id, st) {
    const items = load(); const hit = items.find(s => s.id === id);
    if (hit) { hit.status = st; save(items); }
    return hit || null;
  }
  function remove(id) { const items = load(); const keep = items.filter(s => s.id !== id); save(keep); return keep.length !== items.length; }
  function used(id) { const items = load(); const s = items.find(x => x.id === id); if (s) { s.uses = (s.uses || 0) + 1; s.last_used = Date.now() / 1000; save(items); } }

  function shell(cmd, timeout = 60000) {
    return new Promise(resolve => {
      const [exe, args] = WIN
        ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8;' + cmd]]
        : [process.env.SHELL || '/bin/sh', ['-lc', cmd]];
      execFile(exe, args, { timeout, windowsHide: true, maxBuffer: 8 << 20, encoding: 'utf8' }, (err, out, errOut) =>
        resolve({ ok: !err, out: String(out || '').trim(), err: String(errOut || err?.message || '').trim() }));
    });
  }

  // 命中的快捷指令：在本机跑。失败返回 null（交给模型照常处理）
  async function run(sk, text, note) {
    const r = await shell(sk.command);
    if (!r.ok) { log(`快捷指令「${sk.name}」失败：${r.err.slice(0, 200)}`); return null; }
    used(sk.id);
    note?.(`快捷指令「${sk.name}」：${sk.command.slice(0, 80)}`);
    if (sk.kind === 'action') return sk.reply || tr('好了。', 'Done.');
    const say = await (lang() === 'en'
      ? oneShot('You are a desktop assistant. Answer briefly and conversationally, in the language the user asked in.', `The user asked "${text}". Below is the output of a query command. Answer in 1-2 short sentences (under 30 words). ${sk.reply || ''}\n${r.out.slice(0, 3000)}`)
      : oneShot('你是桌面助手，用口语简短回答。', `用户问「${text}」。下面是查询命令的输出，用1-2句、不超过40字回答，${sk.reply || ''}\n${r.out.slice(0, 3000)}`)).catch(() => '');
    return say.trim() || r.out.slice(0, 200) || tr('查好了。', 'Done.');
  }

  // ---------------------------------------------------------------- 整理候选
  function tasks(days = 14) {
    const since = Date.now() - days * 86400e3, out = [];
    let cur = null;
    let lines = [];
    try { lines = fs.readFileSync(logFile, 'utf8').split('\n'); } catch { return out; }
    for (const ln of lines) {
      let e; try { e = JSON.parse(ln); } catch { continue; }
      if (e.type === 'user') { cur = { t: e.ts || 0, text: String(e.text || '').slice(0, 200), calls: [], say: '' }; if (cur.t >= since) out.push(cur); }
      else if (cur && e.type === 'step' && e.cmd) cur.calls.push(e.cmd);
      else if (cur && e.type === 'text') cur.say = String(e.text || '').replace(/\s+/g, ' ').slice(0, 80);
    }
    return out;
  }
  function digest(ts, limit = 30000) {
    const f = t => { const d = new Date(t); return `${d.getMonth() + 1}-${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
    return ts.map(x => `${f(x.t)}「${x.text.slice(0, 80)}」→ ${x.calls.slice(0, 8).join('；') || tr('（没调用工具）', '(no tools used)')} ⇒ ${x.say}`).join('\n').slice(-limit);
  }
  function addCandidates(cands) {
    const items = load(), added = [];
    let nid = Math.max(0, ...items.map(s => s.id)) + 1;
    const known = new Set(items.map(s => s.pattern));
    for (const c of Array.isArray(cands) ? cands : []) {
      try {
        const pat = String(c.pattern || '').trim(), cmd = String(c.command || '').trim();
        const rx = new RegExp(`^(?:${pat})$`);
        const exs = (c.examples || []).filter(e => typeof e === 'string');
        if (!cmd || !pat || known.has(pat) || !exs.length || !exs.every(e => rx.test(e))) continue;
        const s = { id: nid++, t: Date.now() / 1000, status: 'new', name: String(c.name || '').slice(0, 20), why: String(c.why || '').slice(0, 200),
          examples: exs.slice(0, 6), pattern: pat, kind: c.kind === 'query' ? 'query' : 'action', command: cmd, reply: String(c.reply || '').slice(0, 60),
          risky: SENSITIVE_RE.test(cmd), uses: 0 };
        items.push(s); added.push(s); known.add(pat);
      } catch { /* 坏的跳过 */ }
    }
    save(items);
    return added;
  }
  let mining = false;
  async function mine() {
    if (mining) return -1;
    mining = true;
    try {
      const ts = tasks();
      if (ts.length < 3) { setState({ last: Date.now(), tasks: ts.length }); return 0; }
      const rej = load().map(s => `${s.name}（${s.pattern}）`);
      const q = lang() === 'en'
        ? `[Existing or rejected Shortcuts — don't repeat] ${rej.join('; ') || 'none'}\n[Recent tasks]\n${digest(ts)}`
        : `[已有或被拒绝的快捷指令，不要重复] ${rej.join('；') || '无'}\n[最近的任务]\n${digest(ts)}`;
      const out = await oneShot(minePrompt(), q);
      const m = /\[[\s\S]*\]/.exec(out || '');
      const added = addCandidates(m ? JSON.parse(m[0]) : []);
      setState({ last: Date.now(), tasks: ts.length });
      log(`整理快捷指令：${ts.length} 条任务 → 新增 ${added.length} 个候选`);
      return added.length;
    } catch (e) {
      log(`整理快捷指令出错：${e.message}`);
      return -2;
    } finally { mining = false; }
  }

  // ---------------------------------------------------------------- 内置口令（ctx 由主界面提供：关屏、截屏、音量……）
  const QUICK = [
    [/^(?:请|帮我)?(?:把)?(?:显示器|屏幕|显示屏)(?:关(?:掉|了|上)?|关闭|熄(?:掉|了)?|休眠)$|^(?:请|帮我)?(?:关(?:掉|闭|上)?|熄掉)(?:一下)?(?:显示器|屏幕|显示屏)$/, c => c.screenOff()],
    [/^(?:请|帮我)?(?:截(?:个|一张|张)?(?:屏|图)|屏幕截图|看看(?:我的)?(?:电脑)?屏幕|看一下(?:电脑)?屏幕)$/, c => c.screenshot()],
    [/^(?:请|帮我)?(?:锁屏|锁(?:一下|上)?(?:电脑|屏幕))$/, c => c.lock()],
    [new RegExp(`^(?:请|帮我)?(?:把)?(?:你的)?(?:音量|声音)(?:调到|调成|调|设为|设成|设到|改成|改到|开到|到|放到)\\s*(?:百分之)?${NUM}(?:%|％)?$`), (c, m) => c.volume({ vol: cn2int(m[1]) })],
    [/^(?:请|帮我)?(?:把)?(?:你的)?(?:音量|声音)(?:再)?(?:调|开|放|弄)?(?:大|高)(?:一点|一些|点)?$|^(?:再)?大声(?:一)?点$/, c => c.volume({ delta: 15 })],
    [/^(?:请|帮我)?(?:把)?(?:你的)?(?:音量|声音)(?:再)?(?:调|开|放|弄)?(?:小|低)(?:一点|一些|点)?$|^(?:再)?小声(?:一)?点$/, c => c.volume({ delta: -15 })],
    [/^(?:请|帮我)?(?:你)?(?:先)?(?:静音|把声音关(?:掉|了|上)?|声音关(?:掉|了|上)?)$/, c => c.volume({ mute: true })],
    [/^(?:请|帮我)?(?:取消静音|解除静音|打开声音|把声音(?:打)?开(?:开|起来)?|恢复声音)$/, c => c.volume({ mute: false })],
    [/^(?:看看|查一下|查查|看下|看一下)?(?:电脑)?(?:内存|显存)(?:占用|使用|情况)?(?:怎么样|多少)?$|^(?:看看)?(?:谁|什么)(?:在)?占(?:着)?(?:内存|显存)$/, c => c.procsBrief()],
    [/^(?:帮我)?(?:整理|总结)(?:一下)?(?:新的)?(?:快捷指令|我最近常做(?:什么|的事)|我最近老让你做(?:什么|的事))$/, c => c.skillsCmd('mine')],
    [/^(?:看看|说说|念一下)?(?:有)?(?:哪些)?(?:新的?)?快捷指令(?:有哪些)?$/, c => c.skillsCmd('list')],
    [new RegExp(`^(?:留下|保留|要|启用|通过)(?:第)?${NUM}(?:个|号)(?:快捷指令)?$`), (c, m) => c.skillsCmd('keep', m[1])],
    [new RegExp(`^(?:不要|删掉|删除|去掉|拒绝)(?:第)?${NUM}(?:个|号)快捷指令$`), (c, m) => c.skillsCmd('drop', m[1])],
    // 英文说法（常见的几种）
    [/^(?:please\s+)?(?:turn|switch|shut)\s+off\s+(?:the\s+|my\s+)?(?:screen|display|monitor)s?(?:,?\s*please)?$|^(?:screen|display|monitor)\s+off$/i, c => c.screenOff()],
    [/^(?:please\s+)?(?:take\s+a\s+)?screen\s?shot(?:,?\s*please)?$/i, c => c.screenshot()],
    [/^(?:please\s+)?lock\s+(?:the\s+|my\s+)?(?:screen|computer|pc)(?:,?\s*please)?$/i, c => c.lock()],
    [/^(?:please\s+)?(?:set\s+)?(?:the\s+)?volume\s+(?:to\s+)?#?(\d{1,3})\s*%?$/i, (c, m) => c.volume({ vol: Number(m[1]) })],
    [/^(?:volume\s+up|louder|turn\s+(?:it|the\s+volume)\s+up)$/i, c => c.volume({ delta: 15 })],
    [/^(?:volume\s+down|quieter|turn\s+(?:it|the\s+volume)\s+down)$/i, c => c.volume({ delta: -15 })],
    [/^(?:please\s+)?mute(?:\s+(?:yourself|the\s+sound))?$/i, c => c.volume({ mute: true })],
    [/^(?:unmute|sound\s+on|turn\s+(?:the\s+)?sound\s+(?:back\s+)?on)$/i, c => c.volume({ mute: false })],
    [/^(?:check\s+|show\s+)?(?:my\s+|the\s+)?(?:memory|ram|vram)\s+usage$|^what'?s\s+using\s+(?:my\s+|the\s+)?(?:memory|ram|vram)$/i, c => c.procsBrief()],
    [/^(?:find|suggest|organi[sz]e)\s+(?:new\s+)?shortcuts$/i, c => c.skillsCmd('mine')],
    [/^(?:show|list)\s+(?:new\s+|my\s+)?shortcuts$/i, c => c.skillsCmd('list')],
    [/^keep\s+(?:shortcut\s+)?(?:number\s+|#)?(\d{1,3})$/i, (c, m) => c.skillsCmd('keep', m[1])],
    [/^(?:drop|remove|delete)\s+shortcut\s+(?:number\s+|#)?(\d{1,3})$/i, (c, m) => c.skillsCmd('drop', m[1])],
  ];
  async function quick(b, ctx) {
    for (const [rx, act] of QUICK) {
      const m = rx.exec(b);
      if (m) { const say = await act(ctx, m); if (say) return say; }
    }
    return null;
  }
  function listText() {
    const items = load(), neu = items.filter(s => s.status === 'new');
    if (!neu.length) { const k = items.filter(s => s.status === 'active').length; return k ? tr(`没有新的候选。现在留着${k}个快捷指令。`, `No new suggestions. You have ${k} Shortcut${k === 1 ? '' : 's'} kept.`) : tr('还没有快捷指令候选，可以说「整理一下快捷指令」。', 'No Shortcut suggestions yet. You can say "find new shortcuts".'); }
    if (lang() === 'en') return `${neu.length} suggestion${neu.length === 1 ? '' : 's'}: ` + neu.slice(0, 4).map(s => `#${s.id}, ${s.name}, e.g. "${s.examples[0]}"`).join('; ') + '. Say "keep 2" to keep one, or "drop shortcut 2" to drop it.';
    return `有${neu.length}个候选：` + neu.slice(0, 4).map(s => `第${s.id}个，${s.name}，比如说「${s.examples[0]}」`).join('；') + '。要的说「留下第几个」，不要的说「不要第几个快捷指令」。';
  }

  return { load, save, state, bare, match, run, mine, isMining: () => mining, setStatus, remove, quick, listText, cn2int };
}
