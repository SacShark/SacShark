// 远程操控本机的基本功能（主界面「任务」菜单、「占用」面板、快捷口令都用这里）：
// 关显示器（守着，只有真的动键鼠才亮）、截屏、锁屏、睡眠、看哪些程序占内存/显存并结束它们。
// Windows 为主；macOS 能做的也做了，做不了的返回 { ok:false, error }。

import fs from 'node:fs';
import { rmx } from './fsx.js';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tr } from './i18n.js';

const APP = path.dirname(fileURLToPath(import.meta.url));
const WIN = process.platform === 'win32', MAC = process.platform === 'darwin';

function run(cmd, args, { timeout = 30000, maxBuffer = 64 << 20 } = {}) {
  return new Promise(resolve => {
    execFile(cmd, args, { timeout, maxBuffer, windowsHide: true, encoding: 'utf8' }, (err, stdout, stderr) =>
      resolve({ ok: !err, code: err?.code ?? 0, out: String(stdout || ''), err: String(stderr || err?.message || '') }));
  });
}
function ps(script, opts) {
  return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
    '[Console]::OutputEncoding=[Text.Encoding]::UTF8;' + script], opts);
}
function psFile(file, args, opts) {
  return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(APP, 'tools', file), ...args], opts);
}

export function createSystem({ dataDir, log = console.log }) {
  const shotDir = path.join(dataDir, 'shots');

  // 关显示器：Windows 起一个守护（tools/screen_off.ps1），1 秒后关，等点按钮的那下触摸/鼠标先过去
  async function screenOff() {
    if (WIN) {
      // 不能用 detached: true：那样 PowerShell 没有控制台，脚本一行都不跑就退出，退出码还是 0（2026-12-15 实测）
      const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File',
        path.join(APP, 'tools', 'screen_off.ps1'), '-Delay', '1', '-Log', path.join(dataDir, 'screen_off.log')], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      return new Promise(resolve => {
        let out = '', err = '', done = false;
        const end = r => { if (done) return; done = true; clearTimeout(timer); if (!r.ok) log('关显示器失败：' + r.error); p.unref(); p.stdout.unref?.(); p.stderr.unref?.(); resolve(r); };
        const fail = why => end({ ok: false, error: (why || tr('关屏脚本没有启动', "The display-off script didn't start")).slice(0, 300) });
        const timer = setTimeout(() => { fail(tr('关屏脚本启动超时', 'The display-off script timed out')); p.kill(); }, 15000);
        p.stdout.on('data', d => { out = (out + d).slice(-2000); if (/\bready\b/.test(out)) end({ ok: true }); });   // 脚本编译好、马上要关屏时输出 ready
        p.stderr.on('data', d => { err = (err + d).slice(-2000); });
        p.on('error', e => fail(e.message));
        p.on('close', () => fail(err.trim()));
      });
    }
    if (MAC) { const r = await run('pmset', ['displaysleepnow']); return r.ok ? { ok: true } : { ok: false, error: r.err }; }
    const r = await run('xset', ['dpms', 'force', 'off']);
    return r.ok ? { ok: true } : { ok: false, error: tr('这个系统上关不了显示器', "Can't turn off the display on this system") };
  }

  // 截屏：存到 <数据目录>/shots/，只留最近 30 张
  async function screenshot() {
    fs.mkdirSync(shotDir, { recursive: true });
    const name = new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15) + '.jpg';
    const file = path.join(shotDir, name);
    let r;
    if (WIN) r = await psFile('screenshot.ps1', ['-Out', file]);
    else if (MAC) r = await run('screencapture', ['-x', '-t', 'jpg', file]);
    else return { ok: false, error: tr('这个系统上还不能截屏', "Screenshots aren't supported on this system yet") };
    if (!fs.existsSync(file)) return { ok: false, error: (r.err || tr('截屏失败', 'Screenshot failed')).slice(0, 300) };
    const all = fs.readdirSync(shotDir).filter(f => f.endsWith('.jpg')).sort();
    for (const f of all.slice(0, -30)) rmx(path.join(shotDir, f)); // 自己截的图，留最近 30 张
    return { ok: true, name, size: r.out.trim() };
  }
  function shotFile(name) {
    if (!/^[\w.-]+\.jpg$/.test(name)) return null;
    const f = path.join(shotDir, name);
    return fs.existsSync(f) ? f : null;
  }

  async function lock() {
    if (WIN) { await run('rundll32.exe', ['user32.dll,LockWorkStation']); return { ok: true }; }
    if (MAC) { const r = await run('pmset', ['displaysleepnow']); return r.ok ? { ok: true } : { ok: false, error: r.err }; }
    const r = await run('loginctl', ['lock-session']);
    return r.ok ? { ok: true } : { ok: false, error: tr('这个系统上锁不了屏', "Can't lock the screen on this system") };
  }

  // 睡眠：先回话，2 秒后再睡（不然网页收不到结果）
  function sleep() {
    setTimeout(() => {
      if (WIN) ps("Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)");
      else if (MAC) run('pmset', ['sleepnow']);
      else run('systemctl', ['suspend']);
    }, 2000);
    return { ok: true };
  }

  // ---------------------------------------------------------------- 占用：按程序合并的内存 / 显存
  // 显示名：[中文, English]（只有一个就两种语言都用它）
  const NICE_ = { 'msedge': ['Edge 浏览器', 'Edge'], 'chrome': ['Chrome 浏览器', 'Chrome'], 'firefox': ['Firefox'], 'code': ['VS Code'], 'explorer': ['文件资源管理器', 'File Explorer'],
    'vmmemwsl': ['WSL（Linux 子系统）', 'WSL (Linux subsystem)'], 'vmmem': ['WSL / 虚拟机', 'WSL / virtual machine'], 'steam': ['Steam'], 'steamwebhelper': ['Steam'], 'discord': ['Discord'], 'telegram': ['Telegram'],
    'wechat': ['微信', 'WeChat'], 'weixin': ['微信', 'WeChat'], 'qq': ['QQ'], 'dwm': ['桌面窗口管理器', 'Desktop Window Manager'], 'searchhost': ['Windows 搜索', 'Windows Search'] };
  const nice = low => (NICE_[low] ? tr(...NICE_[low]) : null);
  const SYSTEM = new Set(['system', 'idle', 'registry', 'smss', 'csrss', 'wininit', 'services', 'lsass', 'winlogon', 'fontdrvhost', 'memory compression', 'secure system']);
  const HOSTS = new Set(['python', 'pythonw', 'node', 'java', 'javaw']);

  // CPU 使用率：和上次调用之间的平均（每分钟检查一次，就是这一分钟的平均）
  let cpuPrev = null;
  function cpuPct() {
    const now = os.cpus().reduce((a, c) => { const t = c.times; a.idle += t.idle; a.all += t.user + t.nice + t.sys + t.idle + t.irq; return a; }, { idle: 0, all: 0 });
    const prev = cpuPrev; cpuPrev = now;
    if (!prev || now.all <= prev.all) return null;
    return Math.round(100 * (1 - (now.idle - prev.idle) / (now.all - prev.all)));
  }
  async function procs() {
    if (!WIN) return procsUnix();
    const script = `
$p = Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Where-Object { $_.IDProcess -gt 4 } | Select-Object IDProcess, Name, WorkingSetPrivate
$g = @(); try { $g = Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUProcessMemory -ErrorAction Stop | Select-Object Name, DedicatedUsage } catch {}
$w = Get-CimInstance Win32_Process | Select-Object ProcessId, Name, CommandLine
$o = Get-CimInstance Win32_OperatingSystem | Select-Object TotalVisibleMemorySize, FreePhysicalMemory
$t = @(); foreach ($ns in 'root/LibreHardwareMonitor', 'root/OpenHardwareMonitor') { try { $t += Get-CimInstance -Namespace $ns -ClassName Sensor -ErrorAction Stop | Where-Object { $_.SensorType -eq 'Temperature' } | Select-Object Name, Value, Identifier } catch {} }
@{ p = @($p); g = @($g); w = @($w); o = $o; t = @($t) } | ConvertTo-Json -Depth 3 -Compress`;
    // CPU 温度：Windows 不用管理员读不到，只有用户开着 LibreHardwareMonitor / OpenHardwareMonitor 时从它们的 WMI 读
    const [r, smi] = await Promise.all([ps(script, { timeout: 30000 }), run('nvidia-smi', ['--query-gpu=memory.used,memory.total,temperature.gpu,utilization.gpu,power.draw', '--format=csv,noheader,nounits'], { timeout: 8000 })]);
    if (!r.ok) throw new Error(r.err.slice(0, 300));
    const j = JSON.parse(r.out.trim().replace(/^﻿/, ''));
    const cmdOf = new Map((j.w || []).map(x => [x.ProcessId, x]));
    const gpu = new Map();
    for (const x of j.g || []) { const pid = Number(/pid_(\d+)/.exec(x.Name)?.[1]); if (pid) gpu.set(pid, (gpu.get(pid) || 0) + Number(x.DedicatedUsage || 0)); }
    const me = process.pid, parent = process.ppid;
    const groups = new Map();
    for (const x of j.p || []) {
      const pid = x.IDProcess;
      if (pid === me || pid === parent || x.Name === '_Total') continue;
      const w = cmdOf.get(pid);
      const exe = (w?.Name || x.Name.replace(/#\d+$/, '') + '.exe').replace(/\.exe$/i, '');
      const low = exe.toLowerCase();
      if (SYSTEM.has(low)) continue;
      const mem = Number(x.WorkingSetPrivate || 0), g = gpu.get(pid) || 0;
      let key = low, label = nice(low) || exe;
      if (HOSTS.has(low) && w?.CommandLine) {
        const script = (w.CommandLine.match(/[^\s"']+\.(?:py|pyw|js|mjs|cjs|jar)\b/i) || [])[0];
        if (script) { const b = path.basename(script); key = `${low} ${b.toLowerCase()}`; label = `${exe} ${b}`; }
      }
      if (/^claude(\.exe)?/.test(low)) { key = 'claude'; label = tr('Claude Code（含正在用的会话）', 'Claude Code (incl. active sessions)'); }
      if (low === 'vmwp' || low === 'vmmem') { key = 'vmmemwsl'; label = nice('vmmemwsl'); } // WSL 虚拟机的显存记在 vmwp 上
      const e = groups.get(key) || { key, label, mem: 0, gpu: 0, pids: [] };
      e.mem += mem; e.gpu += g; e.pids.push(pid);
      groups.set(key, e);
    }
    let gpuTotal = null;
    const hw = { cpu: cpuPct(), cpuTemp: null, gpu: null, gpuTemp: null, gpuPower: null };
    const cpuT = (j.t || []).filter(x => /\/(intelcpu|amdcpu|cpu)\//i.test(x.Identifier || '') || /cpu/i.test(x.Name || ''));
    const pick = cpuT.find(x => /package|tctl|tdie/i.test(x.Name)) || cpuT.find(x => /core/i.test(x.Name)) || cpuT[0];
    if (pick && Number(pick.Value) > 0) hw.cpuTemp = Math.round(Number(pick.Value));
    if (smi.ok) {
      const f = smi.out.trim().split('\n')[0].split(',').map(n => Number(n));
      if (Number.isFinite(f[2])) hw.gpuTemp = f[2];
      if (Number.isFinite(f[3])) hw.gpu = f[3];
      if (Number.isFinite(f[4])) hw.gpuPower = Math.round(f[4]);
      const [used, total] = f.slice(0, 2).map(n => n * 2 ** 20);
      if (total) {
        gpuTotal = [used, total];
        const seen = [...groups.values()].reduce((a, e) => a + e.gpu, 0);
        const wsl = groups.get('vmmemwsl');
        if (wsl && used - seen > 2 ** 30) { wsl.gpu += used - seen; wsl.est = true; } // WSL 里用的显存 Windows 计数器看不到，差额记到它头上
      }
    }
    const rows = [...groups.values()].filter(e => e.mem + e.gpu >= 100 * 2 ** 20).sort((a, b) => b.mem + b.gpu - a.mem - a.gpu).slice(0, 20);
    const total = Number(j.o.TotalVisibleMemorySize) * 1024, free = Number(j.o.FreePhysicalMemory) * 1024;
    return { rows, mem: [total - free, total], gpu: gpuTotal, hw };
  }
  async function procsUnix() {
    // Mac：comm 是完整路径；同一个 .app 里的主程序和各种 Helper 合成一行（按最外层的 .app 名）。
    // 只列当前用户的进程：别的用户 / 系统的进程不用管理员权限结束不了，列出来也只会报错
    const r = await run('ps', ['-axo', 'pid=,rss=,uid=,comm=']);
    const me = typeof process.getuid === 'function' ? process.getuid() : null;
    const groups = new Map();
    for (const line of r.out.split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/.exec(line);
      if (!m || Number(m[1]) === process.pid || Number(m[1]) === process.ppid) continue;
      if (me != null && Number(m[3]) !== me) continue;
      const full = m[4].trim(), app = /\/([^/]+)\.app\//.exec(full);
      const exe = app ? app[1] : path.basename(full), key = exe.toLowerCase();
      const e = groups.get(key) || { key, label: exe, mem: 0, gpu: 0, pids: [] };
      e.mem += Number(m[2]) * 1024; e.pids.push(Number(m[1])); groups.set(key, e);
    }
    const rows = [...groups.values()].filter(e => e.mem >= 100 * 2 ** 20).sort((a, b) => b.mem - a.mem).slice(0, 20);
    return { rows, mem: [os.totalmem() - os.freemem(), os.totalmem()], gpu: null, hw: { cpu: cpuPct(), cpuTemp: null, gpu: null, gpuTemp: null, gpuPower: null } };
  }

  // 结束一组进程（连子进程）。网页那边已经确认过；这里再核对一遍 PID 还是不是这个程序（防止拿旧列表误杀）
  async function kill(key, pids) {
    key = String(key || '');
    if (key === 'vmmemwsl') { const r = await run('wsl.exe', ['--shutdown']); return { ok: r.ok ? 1 : 0, err: r.ok ? [] : [r.err.slice(0, 200)] }; }
    pids = (pids || []).map(Number).filter(p => p > 4 && p !== process.pid && p !== process.ppid);
    if (!pids.length) return { ok: 0, err: [tr('没有可以结束的进程', 'No processes to end')] };
    const cur = await procs();
    const row = cur.rows.find(r => r.key === key);
    const still = new Set(row?.pids || []);
    pids = pids.filter(p => still.has(p));
    if (!pids.length) return { ok: 0, err: [tr('列表过期了，刷新一下再试', 'The list is out of date. Refresh and try again.')] };
    let ok = 0; const err = [];
    for (const pid of pids) {
      const r = WIN ? await run('taskkill.exe', ['/T', '/F', '/PID', String(pid)]) : await run('kill', ['-9', String(pid)]);
      if (r.ok) ok++; else err.push(`${pid}${tr('：', ': ')}${/拒绝|denied/i.test(r.err + r.out) ? tr('需要管理员权限', 'needs admin rights') : /not permitted/i.test(r.err + r.out) ? tr('没有权限（是系统或别的用户的进程）', "no permission (it's a system or another user's process)") : /no such process/i.test(r.err + r.out) ? tr('已经结束了', 'already ended') : (r.err || r.out).trim().slice(0, 80)}`);
    }
    log(`网页：结束 ${key} ${ok} 个进程${err.length ? `，失败 ${err.length}` : ''}`);
    return { ok, err };
  }

  // 用户是不是在玩游戏 / 全屏看东西：Windows 的"请勿打扰"判断（全屏程序、D3D 全屏游戏、演示模式），再加上前台窗口是哪个进程；
  // idle = 多少秒没碰键盘鼠标（判断人在不在电脑前）。
  // 只在要提醒的时候才查（要编译一小段 C#，约 1 秒），不是每分钟都跑。
  async function foreground() {
    if (MAC) return macForeground();
    if (!WIN) return { state: 0, pid: 0, name: '', idle: null };
    const script = `
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class AdFg {
  [DllImport("shell32.dll")] public static extern int SHQueryUserNotificationState(out int s);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [StructLayout(LayoutKind.Sequential)] public struct LII { public uint cb; public uint t; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LII i);
  public static long Idle() { var i = new LII(); i.cb = 8; if (!GetLastInputInfo(ref i)) return -1; return ((long)(uint)Environment.TickCount - i.t) & 0xFFFFFFFF; }
}
"@
$s = 0; [void][AdFg]::SHQueryUserNotificationState([ref]$s)
$p = [uint32]0; [void][AdFg]::GetWindowThreadProcessId([AdFg]::GetForegroundWindow(), [ref]$p)
$n = ''; try { $n = (Get-Process -Id $p -ErrorAction Stop).ProcessName } catch {}
@{ state = $s; pid = $p; name = $n; idle = [AdFg]::Idle() } | ConvertTo-Json -Compress`;
    const r = await ps(script, { timeout: 20000 });
    if (!r.ok) return { state: 0, pid: 0, name: '', idle: null };
    try { const j = JSON.parse(r.out.trim().replace(/^\uFEFF/, '')); return { state: Number(j.state) || 0, pid: Number(j.pid) || 0, name: String(j.name || ''), idle: j.idle >= 0 ? Math.round(j.idle / 1000) : null }; } catch { return { state: 0, pid: 0, name: '', idle: null }; }
  }

  // 最近几分钟里这个程序崩溃 / 卡死过没有（读 Windows 自己写的应用程序日志）。没有就返回 null
  async function crashes(exe, minutes = 3) {
    if (!WIN || !/^[\w .\-()\[\]+&']{1,80}$/.test(exe)) return null;
    const r = await ps(`$e = Get-WinEvent -FilterHashtable @{LogName='Application'; Id=1000,1002; StartTime=(Get-Date).AddMinutes(-${Number(minutes) || 3})} -ErrorAction SilentlyContinue | Where-Object { $_.Properties[0].Value -like '${exe.replace(/'/g, "''").replace(/[[\]]/g, '?')}*' } | Select-Object -First 1
if ($e) { @{ id = $e.Id; module = [string]$e.Properties[3].Value } | ConvertTo-Json -Compress }`, { timeout: 15000 });
    try { const j = JSON.parse(r.out.trim().replace(/^\uFEFF/, '')); return { hang: j.id === 1002, module: j.id === 1000 ? j.module : '' }; } catch { return null; }
  }

  // Mac：空闲时间读 IOHIDSystem 的 HIDIdleTime（纳秒），前台程序用 lsappinfo；都是系统自带命令，不用申请任何权限。
  // 锁屏时前台是 loginwindow，直接当成人不在。Mac 上没有 Windows 那种"请勿打扰"状态，state 恒为 0。
  async function macForeground() {
    const [io, fr] = await Promise.all([
      run('ioreg', ['-c', 'IOHIDSystem', '-d', '4'], { timeout: 8000 }),
      run('lsappinfo', ['front'], { timeout: 5000 }),
    ]);
    const m = /"HIDIdleTime"\s*=\s*(\d+)/.exec(io.out);
    let idle = m ? Math.floor(Number(m[1]) / 1e9) : null;
    let name = '';
    const asn = fr.out.trim();
    if (asn) {
      const n = await run('lsappinfo', ['info', '-only', 'name', asn], { timeout: 5000 });
      name = (/"(?:LSDisplayName|name)"\s*=\s*"([^"]*)"/.exec(n.out) || [])[1] || '';
    }
    if (name === 'loginwindow') idle = Math.max(idle ?? 0, 24 * 3600);
    return { state: 0, pid: 0, name, idle };
  }

  return { screenOff, screenshot, shotFile, lock, sleep, procs, kill, foreground, crashes };
}
