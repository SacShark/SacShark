// 多件事同时做时，谁在改哪个文件（主界面的 3 个任务 + 各会话共用一份）：
//   1. 改文件前先登记，一直占到这一轮做完。别人也要改它就先等；等不到就告诉它先做别的，稍后再来。
//   2. 记下每一轮改过哪些文件、命令是几点到几点跑的。一轮做完时用来分清文件夹里的改动是谁的，
//      这样「撤销」只退自己改的，不会把同时在做的另一件事也退掉。
// 用命令改文件（sed、Python 脚本…）没法事先知道会动哪些文件：只有命令里明写了别人正占着的文件、又像是要写入时才拦；
// 其余的靠时间对，分不清的标成 unsure（列出来，但撤销时不动它）。
//   3. 便条：同时在做的另一件事刚改过这个文件、现在轮到我改时，把它改了什么带给我（去掉 / 加上了哪几行 + 它做完时说的话）。
//      单向的：只在真撞上同一个文件时给一次，不能回。
// 这里不碰界面和模型，只管账。owner = server.js 里的标签 / 任务槽对象。

import fs from 'node:fs';
import path from 'node:path';

const FOLD = process.platform === 'win32' || process.platform === 'darwin';   // 这两个系统的文件名不分大小写
const SLACK = 50;   // 文件时间和我们记的时间之间允许差几毫秒

// 同一个文件只有一个键：绝对路径、解开链接和 8.3 短名、不分大小写
export function fileKey(file) {
  let p = path.resolve(String(file));
  try { p = fs.realpathSync.native(p); }
  catch { try { p = path.join(fs.realpathSync.native(path.dirname(p)), path.basename(p)); } catch { /* 上级文件夹也还没建 */ } }
  return FOLD ? p.toLowerCase() : p;
}

const NOTE_MAX = 200 * 1024;   // 再大的文件不比内容，只看有没有变
function peek(file, secret) {
  try {
    const st = fs.statSync(file), sig = `${st.size}:${st.mtimeMs}`;
    if (secret || st.size > NOTE_MAX) return { sig, text: null };
    const b = fs.readFileSync(file);
    return { sig, text: b.includes(0) ? null : b.toString('utf8') };
  } catch { return { sig: '', text: '' }; }   // 还没有这个文件
}
// 改前改后比一下：各挑几行去掉的、加上的（给便条用，不求完整）
function lineDiff(a, b) {
  const pick = (x, y) => {
    const left = new Map();
    for (const l of y.split(/\r?\n/)) { const k = l.trim(); left.set(k, (left.get(k) || 0) + 1); }
    const out = [];
    for (const l of x.split(/\r?\n/)) { const k = l.trim(); if (left.get(k) > 0) left.set(k, left.get(k) - 1); else if (k) out.push(k.length > 120 ? k.slice(0, 120) + '…' : k); }
    return { lines: out.slice(0, 4), more: Math.max(0, out.length - 4) };
  };
  return { removed: pick(a, b), added: pick(b, a) };
}

// 看起来会写文件的命令（只用来判断"提到了别人正占着的文件"时要不要拦）
const WRITE_RE = new RegExp([
  '(^|[^0-9&=-])[12]?>{1,2}(?!\\s*(&|/dev/null|\\$null|nul\\b))', '\\bsed\\b[^|;&\\n]*\\s-[a-z]*i', '\\bperl\\b[^|;&\\n]*\\s-[a-z]*i', '\\btee\\b',
  '\\b(set|add|clear)-content\\b', '\\bout-file\\b', '\\b(copy|move|rename|remove|new)-item\\b', '\\b(cp|mv|rm|del|copy|move|ren|patch|truncate)\\s',
  '\\b(delete|move|rename|copy)(file|directory)\\b', '\\bosascript\\b[\\s\\S]*\\b(delete|move)\\b', '(^|[;&|(]\\s*)(/usr/bin/)?trash\\s',   // 移到回收站 / 废纸篓（见 service.js binSection）
  'write_?(all)?_?(text|lines|bytes|file)', '\\bopen\\([^)]*[\'"][rwax]?b?[wax+]', '\\bgit\\s+(checkout|restore|apply)\\b', '\\.save\\(', '\\.to_(csv|excel|json)\\(',
].join('|'), 'i');

// 命令里提到的、以 base 结尾的路径
function pathsIn(cmd, base) {
  const out = [], low = cmd.toLowerCase(), b = base.toLowerCase();
  for (let i = low.indexOf(b); i >= 0; i = low.indexOf(b, i + 1)) {
    const next = cmd[i + b.length];
    if (next && !/[\s"'`),;|&>\]}]/.test(next)) continue;
    const line = cmd.slice(cmd.lastIndexOf('\n', i) + 1, i);
    const q = /^["']/.test(next || '') ? line.lastIndexOf(next) : -1;   // 带引号的路径可以有空格
    const head = q >= 0 ? line.slice(q + 1) : /[^\s"'`(,;|&><=]*$/.exec(line)[0];
    if (head && !/[\\/]$/.test(head)) continue;   // 只是名字的后半截（myhome.html 里的 home.html）
    out.push(head + cmd.slice(i, i + b.length));
  }
  return out;
}

export function createClaims({ label = o => o.id, asking = () => false, firstWait = 30e3, laterWait = 300e3, secret = () => false } = {}) {
  const runs = [];             // 每一轮：{ owner, start, end, info, claims: Map(key → { file, from, before, change }), blocked: Map(key → { file, holder }), cmds: [{ id, text, from, to }], tries: Map(key → 次数) }
  const waits = new Map();     // 正在等的：owner → { key, stop }

  const active = o => runs.find(r => r.owner === o && !r.end);
  const holding = (key, except) => runs.find(r => !r.end && r.owner !== except && r.claims.has(key));
  // 和 me 这一轮时间上有重叠的别人
  const others = me => runs.filter(r => r.owner !== me.owner && (!r.end || r.end >= me.start));

  function prune() {
    const live = runs.filter(r => !r.end);
    const first = live.length ? Math.min(...live.map(r => r.start)) : Infinity;
    for (let i = runs.length - 1; i >= 0; i--) if (runs[i].end && runs[i].end < first) runs.splice(i, 1);
  }
  function begin(owner) {
    end(owner);
    runs.push({ owner, start: Date.now(), end: 0, info: {}, claims: new Map(), blocked: new Map(), cmds: [], tries: new Map() });
  }
  // 这一轮做完了（或被关掉、清空）：放开所有文件，叫醒在等的
  // info：{ doing, summary }，写进便条。返回它真正改过的文件 [{ key, file, change, owner, info }]
  function end(owner, info = {}) {
    cancel(owner);
    const r = active(owner);
    if (!r) return [];
    r.end = Date.now(); r.info = info;
    const changed = [];
    for (const [key, c] of r.claims) {
      const now = peek(c.file, secret(c.file));
      if (now.sig !== c.before.sig) {
        c.change = c.before.text != null && now.text != null ? lineDiff(c.before.text, now.text) : {};
        changed.push({ key, file: c.file, change: c.change, owner, info });
      }
      c.before = null;
    }
    for (const c of r.cmds) if (!c.to) c.to = r.end;
    prune();
    for (const w of [...waits.values()]) w.check();
    return changed;
  }
  // 我这一轮期间，别人做完的、改过这个文件的（按先后）
  function notesOn(owner, key) {
    const me = active(owner);
    if (!me) return [];
    return others(me).filter(r => r.end && r.claims.get(key)?.change).sort((a, b) => a.end - b.end)
      .map(r => ({ key, file: r.claims.get(key).file, change: r.claims.get(key).change, owner: r.owner, info: r.info }));
  }
  function cancel(owner) { waits.get(owner)?.stop(); }

  // owner 等 key 会不会成环（占着它的人正在等 owner 占着的文件）
  function circular(owner, key) {
    const seen = new Set();
    for (let r = holding(key, owner); r && !seen.has(r.owner); ) {
      seen.add(r.owner);
      const w = waits.get(r.owner);
      if (!w) return false;
      const next = holding(w.key, r.owner);
      if (next?.owner === owner) return true;
      r = next;
    }
    return false;
  }

  // 要改这个文件：没人占就登记；有人占就等。第一次等得短（好让它先去做别的），同一个文件再来就多等一会儿。
  // 返回 { ok:true, first, waitedFor?, notes:[刚改过它的别人，只在第一次给] } 或 { ok:false, holder, why:'busy'|'circular'|'stopped', asking, waited }
  async function want(owner, file, { signal, onWait, wait } = {}) {
    const key = fileKey(file), me = active(owner);
    let from = holding(key, owner);
    const holder = from?.owner;
    if (from) {
      const n = me ? (me.tries.get(key) || 0) : 0;
      me?.tries.set(key, n + 1);
      const ms = wait ?? (n ? laterWait : firstWait);
      const no = why => { const h = holding(key, owner)?.owner || holder; if (why !== 'stopped') me?.blocked.set(key, { key, file: path.resolve(String(file)), holder: h }); return { ok: false, why, holder: h, asking: asking(holder), waited: ms }; };
      if (circular(owner, key)) return no('circular');
      if (ms <= 0) return no('busy');
      if (waits.has(owner)) return { ...no('busy'), waited: 0 };   // 同一轮里同时改好几个文件：一次只等一个
      onWait?.(holder);
      const got = await new Promise(res => {
        const done = v => { clearTimeout(timer); waits.delete(owner); signal?.removeEventListener('abort', stop); res(v); };
        const stop = () => done('stopped');
        const timer = setTimeout(() => done('busy'), ms);
        waits.set(owner, { key, stop, check: () => { if (!holding(key, owner)) done('ok'); } });
        if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, { once: true });
      });
      if (got !== 'ok' || holding(key, owner)) return no(got === 'stopped' ? 'stopped' : 'busy');
    }
    if (me && me.end) return { ok: false, why: 'stopped', holder };
    const first = !!me && !me.claims.has(key);
    me?.blocked.delete(key);
    const abs = path.resolve(String(file));
    if (first) me.claims.set(key, { file: abs, from: Date.now(), before: peek(abs, secret(abs)) });
    return { ok: true, first, notes: first ? notesOn(owner, key) : [], ...(holder ? { waitedFor: holder } : {}) };
  }

  // 命令里明写了别人正占着的文件、又像是要写入：返回那个文件
  function commandTarget(owner, command, cwd) {
    const cmd = String(command || '');
    if (!WRITE_RE.test(cmd)) return null;
    const moved = /(^|[\s;&|(])(cd|pushd|set-location|sl|push-location)\s/i.test(cmd);
    for (const r of runs) {
      if (r.end || r.owner === owner) continue;
      for (const [key, c] of r.claims) {
        for (const raw of pathsIn(cmd, path.basename(c.file))) {
          const p = raw.replace(/^\/(?:mnt\/)?([a-z])\//i, process.platform === 'win32' ? '$1:/' : '$&');   // Git Bash 的 /c/…
          if (path.isAbsolute(p)) { if (fileKey(p) === key) return c.file; continue; }
          if (!/^[~$%]/.test(p) && fileKey(path.resolve(cwd || '.', p)) === key) return c.file;
          // 带变量、或者前面先 cd 了：只能比结尾
          const tail = path.normalize(p.replace(/^[~$%][^\\/]*[\\/]?/, '').replace(/^(\.{1,2}[\\/])+/, ''));
          if ((moved || /^[~$%]/.test(p)) && key.endsWith(path.sep + (FOLD ? tail.toLowerCase() : tail))) return c.file;
        }
      }
    }
    return null;
  }
  function cmdStart(owner, id, text = '') { active(owner)?.cmds.push({ id, text: String(text).toLowerCase(), from: Date.now(), to: 0 }); }
  // ms：命令实际跑了多久（不含等用户确认的时间）。background：命令转到后台了，一直算到这一轮结束
  function cmdEnd(owner, id, { ms, background } = {}) {
    const c = active(owner)?.cmds.find(x => x.id === id && !x.to);
    if (!c || background) return;
    c.to = Date.now();
    if (ms >= 0) c.from = Math.max(c.from, c.to - ms - SLACK);
  }

  // 文件夹里这个文件变了，是不是 owner 这一轮改的：'mine' | 'other' | 'unsure'。mtimeMs 不给 = 文件被删了
  function whose(owner, file, mtimeMs) {
    const me = active(owner);
    if (!me) return 'mine';
    const key = fileKey(file), rest = others(me);
    if (me.claims.has(key) || !rest.length) return 'mine';
    const during = r => r.cmds.some(c => mtimeMs >= c.from - SLACK && mtimeMs <= (c.to || Infinity) + SLACK);
    const named = r => r.cmds.some(c => c.text.includes(path.basename(file).toLowerCase()) && (mtimeMs == null || (mtimeMs >= c.from - SLACK && mtimeMs <= (c.to || Infinity) + SLACK)));
    // 两边都在跑命令：只有一边的命令里写了这个文件名，就算那一边的
    const byName = () => { const a = named(me), b = rest.some(named); return a && !b ? 'mine' : b && !a ? 'other' : 'unsure'; };
    const busy = rest.some(r => r.cmds.length);
    const theirs = rest.filter(r => r.claims.has(key));
    if (mtimeMs == null) {
      if (!busy && !theirs.length) return 'mine';
      return me.cmds.length ? (theirs.length ? 'unsure' : byName()) : 'other';
    }
    if (theirs.some(r => mtimeMs <= (r.end || Infinity) + SLACK)) return during(me) ? 'unsure' : 'other';
    if (!busy) return 'mine';
    const a = during(me), b = rest.some(during);
    return a && !b ? 'mine' : b && !a ? 'other' : a && b ? byName() : 'unsure';
  }
  // 我这一轮开始以后，这个文件在我动手之前有没有可能被别人改过（改之前要重新备份一次）
  function changedByOthers(owner, file) {
    const me = active(owner);
    if (!me) return false;
    const key = fileKey(file), rest = others(me);
    return rest.some(r => r.claims.has(key)) || (!me.cmds.length && rest.some(r => r.cmds.length));
  }

  return {
    begin, end, cancel, want, notesOn,
    blocked: owner => [...(active(owner)?.blocked.values() || [])],   // 这一轮想改、到现在也没轮到的
    busy: key => holding(key)?.owner || null,
    holds: (owner, key) => !!active(owner)?.claims.has(key),
    commandTarget, cmdStart, cmdEnd, whose, changedByOthers,
    held: owner => [...(active(owner)?.claims.values() || [])].map(c => c.file),
    running: except => runs.filter(r => !r.end && r.owner !== except).map(r => r.owner),
    label,
  };
}
