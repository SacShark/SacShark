// 无线设备电量低提醒：每 5 分钟看一次，电量 ≤10% 时每台设备说一次；充到 20% 以上才重新算（不会在 10% 附近反复提醒）。
// 两个来源（都只读，不改任何设置）：
//   1. 蓝牙设备：Windows 自己记的电量（tools/bt_battery.ps1），只看正连着的——断开后 Windows 还留着旧数字，会误报
//   2. 罗技无线设备（用自带接收器，不走蓝牙）：问正在运行的 G HUB 要实时电量（本机 127.0.0.1:9010）。
//      这个接口罗技没有公开文档，G HUB 没装 / 没开 / 以后改了接口，就当没有这类设备，不报错
// 用「≤10」不用「<10」：不少蓝牙耳机按 10% 一格上报，会从 10 直接跳到 0。
// 目前只做 Windows。关掉：config.battery=false；某台设备不再提醒：和占用提醒共用 config.watchIgnore（键是 battery:<设备>）。
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { tr } from './i18n.js';
import { isGaming } from './watch.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EVERY = Number(process.env.AGENT_DESK_BATTERY_MS) || 5 * 60e3;   // 测试时可以调短
const LOW = 10, REARM = 20;
const GHUB = process.env.AGENT_DESK_GHUB || 'ws://127.0.0.1:9010';   // 测试时可以指到假的

// 蓝牙脚本的输出 → [{ key, name, pct, charging }]。同一台设备可能有几条（通话、音乐各一条）：按地址合并，取最低的
export function parseBluetooth(out) {
  const by = new Map();
  for (const line of String(out || '').split(/\r?\n/)) {
    const [id, pct, b64] = line.split('\t');
    if (!id || !/^\d+$/.test(pct || '') || Number(pct) > 100) continue;
    const addr = (/(?:DEV_|_|&)([0-9A-F]{12})(?:[_\\&]|$)/i.exec(id) || [])[1] || id;
    const name = Buffer.from(b64 || '', 'base64').toString('utf8').trim().replace(/ Hands-Free( AG| HF)?$/i, '') || tr('蓝牙设备', 'Bluetooth device');
    const key = `battery:bt:${addr.toUpperCase()}`, old = by.get(key);
    if (!old || Number(pct) < old.pct) by.set(key, { key, name, pct: Number(pct), charging: false });
  }
  return [...by.values()];
}

function readBluetooth() {
  return new Promise((resolve, reject) => execFile('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(HERE, 'tools', 'bt_battery.ps1')],
    { timeout: 30000, windowsHide: true, encoding: 'utf8' }, (e, out, err) => e ? reject(new Error(String(err || e.message).trim().slice(0, 200))) : resolve(parseBluetooth(out))));
}

// 问 G HUB：先要设备列表，再逐个要电量。连不上、超时、格式不认识 → 返回已经拿到的
export function readGhub({ url = GHUB, timeout = 4000 } = {}) {
  return new Promise(resolve => {
    const got = [], wait = new Map();
    let ws, over = false;
    const end = () => { if (over) return; over = true; clearTimeout(t); try { ws?.terminate(); } catch { /* 没连上 */ } resolve(got); };
    const t = setTimeout(end, timeout);
    try { ws = new WebSocket(url, 'json', { headers: { Origin: 'file://' }, handshakeTimeout: timeout, perMessageDeflate: false }); } catch { return end(); }
    const ask = p => ws.send(JSON.stringify({ msgId: '', verb: 'GET', path: p }));
    ws.on('error', end); ws.on('close', end);
    ws.on('open', () => ask('/devices/list'));
    ws.on('message', raw => {
      if (over) return;
      let j; try { j = JSON.parse(String(raw)); } catch { return; }
      if (j.path === '/devices/list') {
        for (const d of Array.isArray(j.payload?.deviceInfos) ? j.payload.deviceInfos : []) {
          if (!d?.id || !d.capabilities?.hasBatteryStatus || d.state !== 'ACTIVE') continue;   // 没电池的、关着的
          if (/BLUETOOTH|BLE/i.test(d.connectionType || '')) continue;                          // 走蓝牙的上面那条已经读了，别提醒两遍
          wait.set(`/battery/${d.id}/state`, String(d.extendedDisplayName || d.displayName || 'Logitech'));
        }
        if (!wait.size) return end();
        for (const p of wait.keys()) ask(p);
      } else if (wait.has(j.path)) {
        const name = wait.get(j.path), pct = j.payload?.percentage; wait.delete(j.path);
        if (Number.isFinite(pct) && pct >= 0 && pct <= 100) got.push({ key: `battery:logi:${name}`, name, pct: Math.round(pct), charging: !!j.payload.charging });
        if (!wait.size) end();
      }
    });
  });
}

// told：已经提醒过的设备。返回这次要提醒的；充到 REARM 以上的从 told 里拿掉
export function decide(items, told, ignore = new Set()) {
  const due = [];
  for (const it of items) {
    if (it.pct >= REARM) told.delete(it.key);
    else if (it.pct <= LOW && !it.charging && !told.has(it.key) && !ignore.has(it.key)) due.push(it);
  }
  return due;
}

export function createBattery({ dataDir, system, loadConfig, notify, log = () => {}, sources = [['蓝牙', readBluetooth], ['G HUB', readGhub]], on = process.platform === 'win32' }) {
  const FILE = path.join(dataDir, 'battery_told.json');   // 存盘：重启后不会再提醒一遍
  let told = new Set(), timer = null, busy = null, lastErr = '';
  try { told = new Set(JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch { /* 第一次 */ }

  async function read() {
    if (!on) return [];
    const rs = await Promise.allSettled(sources.map(([, f]) => f()));
    const err = rs.map((r, i) => r.status === 'rejected' ? `${sources[i][0]}：${r.reason?.message}` : '').filter(Boolean).join('；');
    if (err && err !== lastErr) log(`读电量出错：${err}`);   // 同样的错只记一次
    lastErr = err;
    return rs.flatMap(r => r.status === 'fulfilled' ? r.value : []);
  }
  // 在玩游戏 / 全屏：先不说，也不算提醒过，下次检查再看
  async function gaming(cfg) {
    if (cfg.watchWhileGaming === true || !system?.foreground) return '';
    const [fg, p] = await Promise.all([system.foreground().catch(() => ({ state: 0 })), system.procs().catch(() => ({ rows: [] }))]);
    return isGaming(fg, p.rows || []);
  }
  async function run() {
    const cfg = loadConfig();
    if (cfg.battery === false) return;
    const before = JSON.stringify([...told]);
    const due = decide(await read(), told, new Set(cfg.watchIgnore || []));
    if (due.length) {
      const why = await gaming(cfg);
      if (why) log(`${due.map(d => `${d.name} ${d.pct}%`).join('、')} 要提醒，但${why}，先不打扰`);
      else for (const d of due) {
        told.add(d.key);
        log(`电量低：${d.name} ${d.pct}%`);
        notify({ key: d.key, label: d.name, pct: d.pct, text: tr(`「${d.name}」电量只剩 ${d.pct}%，该充电了。`, `"${d.name}" is down to ${d.pct}% battery. Time to charge it.`) });
      }
    }
    if (JSON.stringify([...told]) !== before) fs.writeFileSync(FILE, JSON.stringify([...told]));
  }
  const check = () => busy ||= run().catch(e => log(`电量检查出错：${e.message}`)).finally(() => { busy = null; });
  function start() {
    if (timer || !on) return;
    timer = setInterval(check, EVERY); timer.unref?.();
    setTimeout(check, Math.min(EVERY, 60e3)).unref?.();
  }
  return { start, check, read };
}
