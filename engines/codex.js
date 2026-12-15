// Codex 引擎：驱动用户自己装好、自己登录（ChatGPT 订阅或 OpenAI Key）的官方 Codex。
// 通过 `codex app-server`（一行一条 JSON 的 JSON-RPC）通信；一个标签页一个进程。
// 对外提供和 Claude 引擎相同的几个方法，server.js 不用关心底下是哪个。

import { spawn } from 'node:child_process';
import readline from 'node:readline';
import path from 'node:path';
import { tr } from '../i18n.js';
import { APP_NAME } from '../brand.js';

// 界面上的权限模式 → Codex 的审批方式 + 沙箱
//   auto：每条命令都先交给我们（untrusted），我们自己放行一般的，删除/移动/碰密钥这类、以及越界（写别处、联网，
//         Codex 会附上理由）才真的问用户。批准后的命令仍然在沙箱里跑（12-13 实测：写工作文件夹外面照样被拒）
//   default：每一步都问（只读沙箱，任何修改都要确认）
//   acceptEdits：改文件不问，运行命令要问
//   bypassPermissions：全部放行
export function codexPolicy(mode, writableRoots = []) {
  const ws = { type: 'workspaceWrite', writableRoots, networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false };
  switch (mode) {
    case 'default': return { approvalPolicy: 'untrusted', sandboxPolicy: { type: 'readOnly', networkAccess: false } };
    case 'acceptEdits': return { approvalPolicy: 'untrusted', sandboxPolicy: ws };
    case 'bypassPermissions': return { approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } };
    default: return { approvalPolicy: 'untrusted', sandboxPolicy: ws };
  }
}
const SANDBOX_MODE = { workspaceWrite: 'workspace-write', readOnly: 'read-only', dangerFullAccess: 'danger-full-access' };

// 把 Windows 上 "powershell.exe -Command ..." 这种外壳去掉，只留真正的命令，给人看
export function shortCommand(cmd) {
  let s = String(cmd || '').trim();
  const m = s.match(/^"?[^"]*?(?:powershell|pwsh)(?:\.exe)?"?\s+(?:-NoProfile\s+)?-Command\s+([\s\S]+)$/i)
    || s.match(/^"?[^"]*?(?:bash|sh|zsh)(?:\.exe)?"?\s+-l?c\s+([\s\S]+)$/i);
  if (m) s = m[1].trim().replace(/^(['"])([\s\S]*)\1$/, '$2');
  return s;
}

// 套餐额度用完：告诉用户还有别的路
const outHint = m => (/usage limit|out of credits|quota/i.test(String(m || '')) ? tr('\n可以等额度恢复，或者在 ⚙ 设置里换一个有免费额度的 AI 提供商接着做。', '\nWait for it to reset, or switch to another AI provider with free quota in ⚙ Settings.') : '');

function describeItem(it) {
  const base = p => (p ? path.basename(String(p)) : '');
  switch (it.type) {
    case 'commandExecution': {
      const c = shortCommand(it.command);
      return tr('运行命令：', 'Running: ') + (c.length > 60 ? c.slice(0, 60) + '…' : c);
    }
    case 'fileChange': {
      const files = (it.changes || []).map(c => base(c.path));
      return files.length === 1 ? tr(`修改「${files[0]}」`, `Editing "${files[0]}"`) : tr(`修改 ${files.length} 个文件`, `Editing ${files.length} files`);
    }
    case 'webSearch': return tr('搜索：', 'Searching: ') + (it.query || '');
    case 'mcpToolCall': return tr('使用 ', 'Using ') + `${it.server || ''}${it.tool ? '.' + it.tool : ''}`;
    case 'imageView': return tr('查看图片', 'Viewing an image');
    case 'contextCompaction': return tr('已把之前的对话压缩成摘要', 'Summarized the earlier conversation');
    default: return null; // reasoning、plan、userMessage 等不显示成步骤
  }
}

/**
 * 启动一个 Codex 会话。
 * opts:  { exe, args（启动参数；用 ChatGPT 账号直接登录时由 chatgpt.js 给，不给就是普通的 app-server）, cwd, model, mode, threadId, instructions, env, writableRoots, guard(cmd) → 要问的原因或 '',
 *          protect() → 工作文件夹里要设成只读的文件（相对路径），自动模式用；guardFiles(paths) → 要问的原因或 '' }
 * hooks: { emit(ev), ask({title, detail, canAlways}) → Promise<{allow, always}>,
 *          onThreadId(id), onTurnEnd(), onCommand(itemId, 命令；null = 跑完了), log(msg) }
 * opts.claimFiles(files) / opts.claimCommand(cmd, cwd)：别的任务正在改同一个文件时返回要告诉它的话（先等一会儿），可以改返回 ''
 */
export async function startCodex(opts, hooks) {
  const proc = spawn(opts.exe, opts.args || ['app-server'], { cwd: opts.cwd, env: opts.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const rl = readline.createInterface({ input: proc.stdout });
  let nextId = 1, closed = false, killed = false, interruptPending = false;
  const waiting = new Map();
  const items = new Map(); // itemId → 最近一次看到的条目（审批时用来说明在改哪些文件）
  let threadId = opts.threadId || null;
  let model = opts.model || null;
  let mode = opts.mode;
  let turnId = null, running = false;
  let usage = null; // { used, window }
  const queue = [];

  const send = obj => { if (!closed) proc.stdin.write(JSON.stringify(obj) + '\n'); };
  const req = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    send({ id, method, params });
  });

  proc.stderr.on('data', d => hooks.log?.(String(d)));
  proc.on('exit', code => {
    closed = true;
    for (const [, w] of waiting) w.reject(new Error(tr(`Codex 进程退出了（${code}）`, `The Codex process exited (${code})`)));
    waiting.clear();
    if (running && !killed) { running = false; hooks.emit({ type: 'error', text: tr('Codex 意外退出了，再发一次消息会自动重新接上。', 'Codex quit unexpectedly. Send another message and it will reconnect automatically.') }); hooks.onTurnEnd(); }
    hooks.onExit?.();
  });
  proc.on('error', e => hooks.log?.(`启动 Codex 失败：${e.message}`));

  // 拒绝这一步，并把原因插进正在跑的这一轮（拒绝本身带不了话）
  function refuse(reply, why) {
    reply({ decision: 'decline' });
    if (running && turnId) req('turn/steer', { threadId, expectedTurnId: turnId, input: [{ type: 'text', text: tr('[系统提示，不是用户说的] ', '[System note, not from the user] ') + why, text_elements: [] }] }).catch(e => hooks.log?.(`插话失败：${e.message}\n`));
  }
  async function onServerRequest(m) {
    const p = m.params || {};
    const reply = result => send({ id: m.id, result });
    if (m.method === 'item/commandExecution/requestApproval' || m.method === 'execCommandApproval') {
      const cmd = shortCommand(p.command || (Array.isArray(p.command) ? p.command.join(' ') : ''));
      const held = await opts.claimCommand?.(cmd, p.cwd);
      if (held) return refuse(reply, held);
      // 自动模式：没申请越界、没要联网、也不是删除/碰密钥这类 → 直接放行（仍在沙箱里跑）
      const why = mode === 'auto' ? (opts.guard?.(cmd) || '') : '';
      if (mode === 'auto' && !why && !p.reason && !p.networkApprovalContext) return reply({ decision: 'accept' });
      if (why) hooks.log?.(`[自动模式] 要先问：${why}｜${cmd.slice(0, 120)}\n`);
      const title = why ? tr(`运行一条命令（自动模式也要先问：${why}）`, `Run a command (asks even in Auto mode: ${why})`) : tr(`运行一条命令${p.reason ? `（${p.reason}）` : ''}`, `Run a command${p.reason ? ` (${p.reason})` : ''}`);
      const r = await hooks.ask({ title, detail: cmd, canAlways: true, shell: true });
      return reply({ decision: r.allow ? (r.always ? 'acceptForSession' : 'accept') : 'decline' });
    }
    if (m.method === 'item/fileChange/requestApproval' || m.method === 'applyPatchApproval') {
      const it = items.get(p.itemId);
      const files = (it?.changes || []).map(c => c.path);
      const held = files.length ? await opts.claimFiles?.(files) : '';
      if (held) return refuse(reply, held);
      // 自动模式：改的都在工作文件夹（或额外允许的文件夹）里、又不是密钥类文件 → 直接放行
      if (mode === 'auto' && files.length && !p.reason) {
        const roots = [opts.cwd, ...(opts.writableRoots || [])].map(r => path.resolve(r).toLowerCase() + path.sep);
        const inside = files.every(f => roots.some(r => (path.resolve(opts.cwd, f).toLowerCase() + path.sep).startsWith(r)));
        const why = opts.guardFiles?.(files) || '';
        if (inside && !why) return reply({ decision: 'accept' });
        if (why) hooks.log?.(`[自动模式] 改文件要先问：${why}｜${files.join(', ').slice(0, 120)}\n`);
      }
      const title = files.length === 1 ? tr(`修改文件「${path.basename(files[0])}」`, `Edit file "${path.basename(files[0])}"`) : tr(`修改 ${files.length || ''} 个文件`, `Edit ${files.length || ''} files`);
      const detail = (it?.changes || []).map(c => `${c.path}\n${c.diff || ''}`).join('\n\n').slice(0, 4000) || p.reason || '';
      const r = await hooks.ask({ title, detail, canAlways: true });
      return reply({ decision: r.allow ? (r.always ? 'acceptForSession' : 'accept') : 'decline' });
    }
    if (m.method === 'item/permissions/requestApproval') {
      const r = await hooks.ask({ title: tr(`给它更多权限${p.reason ? `：${p.reason}` : ''}`, `Give it more permissions${p.reason ? `: ${p.reason}` : ''}`), detail: JSON.stringify(p.permissions, null, 2), canAlways: false });
      return reply(r.allow ? { permissions: p.permissions, scope: 'turn' } : { permissions: {}, scope: 'turn' });
    }
    // 其它请求（提问、MCP 表单等）暂不支持：明确拒绝，免得 Codex 一直等
    send({ id: m.id, error: { code: -32601, message: 'not supported by this client' } });
  }

  function onNotification(m) {
    const p = m.params || {};
    switch (m.method) {
      case 'thread/started': if (p.thread?.id && p.thread.id !== threadId) { threadId = p.thread.id; hooks.onThreadId(threadId); } break;
      case 'item/started': {
        const it = p.item || {};
        items.set(it.id, it);
        if (it.type === 'commandExecution') hooks.onCommand?.(it.id, it.command || '');
        const s = describeItem(it);
        // cmd：实际跑的命令（不显示，整理"快捷指令"时用）
        const cmd = it.type === 'commandExecution' ? `shell: ${shortCommand(it.command).slice(0, 200)}` : it.type === 'fileChange' ? `edit: ${(it.changes || []).map(c => c.path).join(', ').slice(0, 120)}` : undefined;
        if (s && it.type !== 'contextCompaction') hooks.emit({ type: 'step', text: s, cmd });
        break;
      }
      case 'item/completed': {
        const it = p.item || {};
        items.set(it.id, it);
        if (it.type === 'commandExecution') hooks.onCommand?.(it.id, null);
        if (it.type === 'agentMessage' && it.text?.trim()) hooks.emit({ type: 'text', text: it.text });
        if (it.type === 'contextCompaction') hooks.emit({ type: 'step', text: tr('已把之前的对话压缩成摘要', 'Summarized the earlier conversation') });
        break;
      }
      case 'turn/started':
        if (p.turn?.id) { turnId = p.turn.id; if (interruptPending) doInterrupt(); }
        break;
      case 'account/rateLimits/updated': hooks.onLimits?.(p.rateLimits); break;
      case 'thread/tokenUsage/updated': {
        const u = p.tokenUsage || {};
        const used = u.last?.inputTokens != null ? (u.last.inputTokens + (u.last.outputTokens || 0)) : null;
        if (used != null) usage = { used, window: u.modelContextWindow || null };
        break;
      }
      case 'error':
        if (!p.willRetry) hooks.emit({ type: 'error', text: tr('Codex 出错了：', 'Codex error: ') + (p.error?.message || tr('未知错误', 'unknown error')) + outHint(p.error?.message), detail: p.error?.additionalDetails || '' });
        break;
      case 'turn/completed': {
        const t = p.turn || {};
        if (t.status === 'failed' && t.error) hooks.emit({ type: 'error', text: tr('Codex 出错了：', 'Codex error: ') + t.error.message + outHint(t.error.message), detail: t.error.additionalDetails || '' });
        running = false; turnId = null; interruptPending = false;
        hooks.onTurnEnd();
        if (restartAfterTurn) { queue.length = 0; return closeQuietly(); }
        if (queue.length) startTurn(queue.shift());
        break;
      }
    }
  }

  rl.on('line', line => {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    if (m.id != null && !m.method) {
      const w = waiting.get(m.id);
      if (!w) return;
      waiting.delete(m.id);
      m.error ? w.reject(new Error(m.error.message || JSON.stringify(m.error))) : w.resolve(m.result);
    } else if (m.id != null && m.method) {
      onServerRequest(m).catch(e => send({ id: m.id, error: { code: -32603, message: String(e.message || e) } }));
    } else if (m.method) {
      onNotification(m);
    }
  });

  await req('initialize', { clientInfo: { name: opts.args ? APP_NAME : 'agent_desk', title: APP_NAME, version: '0.1.0' }, capabilities: { experimentalApi: false, requestAttestation: false } });
  send({ method: 'initialized', params: {} });

  const pol = () => codexPolicy(mode, opts.writableRoots || []);
  // 自动模式用 Codex 的权限档案代替旧沙箱设置：和 workspaceWrite 一样，但把工作文件夹里的密钥类文件钉成只读，
  // Codex 直接改它们（不走命令）时也会来问。Windows 的 unelevated 沙箱只支持"精确路径只读"，所以开会话时列出具体文件
  const profiled = mode === 'auto' && !!opts.protect;
  const autoConfig = () => {
    const ws = { '.': 'write' };
    for (const rel of opts.protect() || []) ws[rel] = 'read';
    const fsys = { ':workspace_roots': ws, ':tmpdir': 'write' };
    for (const r of opts.writableRoots || []) fsys[r] = 'write';
    return { default_permissions: 'agentdesk_auto', permissions: { agentdesk_auto: { extends: ':workspace', filesystem: fsys } } };
  };
  const threadParams = () => ({
    cwd: opts.cwd, model: model || undefined, approvalPolicy: pol().approvalPolicy,
    ...(profiled ? { config: autoConfig() } : { sandbox: SANDBOX_MODE[pol().sandboxPolicy.type] }),
    developerInstructions: opts.instructions || undefined,
  });
  const turnPolicy = () => (profiled ? { approvalPolicy: pol().approvalPolicy } : pol());
  let restartAfterTurn = false;
  let r;
  if (threadId) {
    try { r = await req('thread/resume', { threadId, ...threadParams() }); }
    catch (e) { hooks.log?.(`接不上之前的 Codex 会话，开新的：${e.message}`); threadId = null; }
  }
  if (!threadId) r = await req('thread/start', threadParams());
  if (r?.thread?.id && r.thread.id !== opts.threadId) { threadId = r.thread.id; hooks.onThreadId(threadId); }
  if (r?.model) model = r.model;

  req('account/rateLimits/read', {}).then(x => hooks.onLimits?.(x?.rateLimits), () => {});   // 订阅额度；旧版没有这个接口就算了

  async function startTurn(text, effort) {
    running = true;
    const eff = effort || opts.effort;
    try {
      const res = await req('turn/start', {
        threadId, input: [{ type: 'text', text, text_elements: [] }],
        model: model || undefined, ...turnPolicy(), ...(eff ? { effort: eff } : {}),
      });
      if (!turnId) turnId = res?.turn?.id || null;
      if (interruptPending && turnId) doInterrupt();
    } catch (e) {
      running = false;
      hooks.emit({ type: 'error', text: tr('Codex 没能开始这一轮：', "Codex couldn't start this turn: ") + e.message });
      hooks.onTurnEnd();
    }
  }

  function doInterrupt() {
    interruptPending = false;
    return req('turn/interrupt', { threadId, turnId }).catch(() => {});
  }

  return {
    engine: 'codex',
    get threadId() { return threadId; },
    get model() { return model; },
    push(text, effort) { if (running) queue.push(text); else startTurn(text, effort); },
    // 干活中途补一句：并进正在跑的这一轮（turn/steer）；不行就排到这一轮后面
    async steer(text) {
      if (!running || !turnId) { queue.push(text); return false; }
      try { await req('turn/steer', { threadId, expectedTurnId: turnId, input: [{ type: 'text', text, text_elements: [] }] }); return true; }
      catch { queue.push(text); return false; }
    },
    async interrupt() {
      queue.length = 0;
      if (!running) return;
      if (turnId) await doInterrupt(); else interruptPending = true; // 这一轮还没真正开始，开始后马上停
    },
    async setModel(m) { model = m; },
    // 进出自动模式要换沙箱的写法（权限档案 ↔ 旧设置），一个会话里换不了：关掉进程，下一句话自动接上同一个对话
    async setPermissionMode(m) {
      const cross = (m === 'auto') !== (mode === 'auto') && !!opts.protect;
      mode = m;
      if (!cross) return;
      if (running) restartAfterTurn = true; else closeQuietly();
    },
    async getContextUsage() {
      if (!usage) return null;
      return { totalTokens: usage.used, percentage: usage.window ? (usage.used / usage.window) * 100 : undefined };
    },
    close: closeQuietly,
  };
  function closeQuietly() { killed = true; if (!closed) { closed = true; try { proc.stdin.end(); } catch { /* ignore */ } proc.kill(); } }
}

// 不开会话，只查一下：有没有登录、什么套餐、有哪些模型
export async function probeCodex(exe, env) {
  return new Promise(resolve => {
    let done = false;
    const finish = v => { if (done) return; done = true; try { proc.kill(); } catch { /* ignore */ } resolve(v); };
    const proc = spawn(exe, ['app-server'], { env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    proc.on('error', () => finish(null));
    const rl = readline.createInterface({ input: proc.stdout });
    let id = 0;
    const waiting = new Map();
    const req = (method, params) => new Promise(res => { const i = ++id; waiting.set(i, res); proc.stdin.write(JSON.stringify({ id: i, method, params }) + '\n'); });
    rl.on('line', line => {
      try { const m = JSON.parse(line); if (m.id != null && waiting.has(m.id)) { waiting.get(m.id)(m.result || null); waiting.delete(m.id); } } catch { /* ignore */ }
    });
    setTimeout(() => finish(null), 20000);
    (async () => {
      await req('initialize', { clientInfo: { name: 'agent_desk', title: APP_NAME, version: '0.1.0' }, capabilities: { experimentalApi: false, requestAttestation: false } });
      proc.stdin.write(JSON.stringify({ method: 'initialized', params: {} }) + '\n');
      const acct = await req('account/read', {});
      const models = await req('model/list', {});
      const list = (models?.data || []).filter(m => !m.hidden).map(m => m.model || m.id);
      // 只取登录方式和套餐，不取邮箱
      finish({ loggedIn: !!acct?.account, authMethod: acct?.account?.type || null, plan: acct?.account?.planType || null, models: list });
    })().catch(() => finish(null));
  });
}
