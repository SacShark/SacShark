// 版本升级：新版程序第一次启动时，在读任何数据之前先跑这里。
// 数据（配置、角色、菜单、会话、记忆、聊天记录……）一直都在数据目录（默认 ~/.agent-desk），
// 程序装在别处，换程序本身不碰数据。这里管的是"新版要改数据格式"和"万一出事能退回"：
//   1. 程序版本变了（或者要改数据格式）：先把数据目录里的"状态"整份拷一份到 upgrade-backups/<旧版>-to-<新版>-<时间>/
//      （缓存、地图图片、隧道程序、Office 存档、工作目录这些大的、能重新生成的不拷），只留最近 5 份。
//   2. 按顺序跑数据格式迁移（MIGRATIONS）。哪一步出错，就把刚才的备份原样放回去，按旧数据继续跑，并告诉用户。
//   3. 数据是更新版本的程序写的（用户装回了旧版）：不迁移、不改，只提醒。
// 以后要改数据格式：DATA_VERSION 加 1，在 MIGRATIONS 里加一项 { to: 新版本号, name, run(dataDir, log) }。
// 迁移要能重复跑（跑到一半断电，下次还会再跑一遍）。
import fs from 'node:fs';
import path from 'node:path';
import { rmx } from './fsx.js';

export const DATA_VERSION = 1;
const MIGRATIONS = [
  // { to: 2, name: '会话改成项目', run(dataDir, log) { ... } },
];

// 不进备份的：大的、能重新生成的、别的程序自己管的（claude/ 里是自带 Claude Code 的登录和缓存，不去拷）
// app/ 是自动更新下载的程序文件（自带依赖的版本有几百 MB），拷进来会占满 TOTAL_CAP，把真正的数据挤掉
const SKIP = new Set(['app', 'mine', 'upgrade-backups', 'backups', 'core', 'maptiles', 'tunnel', 'ui_history', 'voice_cache', 'shots', 'scratch',
  'office-history', 'models', 'claude', 'electron', 'node_modules']);
const FILE_CAP = 20 * 1024 ** 2, TOTAL_CAP = 300 * 1024 ** 2, KEEP = 5;

function copyState(from, to) {
  let total = 0; const skipped = [];
  const walk = (src, dst, top) => {
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
      if (top && SKIP.has(e.name)) continue;
      const s = path.join(src, e.name), d = path.join(dst, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) { walk(s, d, false); continue; }
      const size = fs.statSync(s).size;
      if (size > FILE_CAP || total + size > TOTAL_CAP) { skipped.push(path.relative(from, s)); continue; }
      fs.mkdirSync(dst, { recursive: true });
      fs.copyFileSync(s, d); total += size;
    }
  };
  walk(from, to, true);
  return { total, skipped };
}
// 把备份放回去：备份里有的顶层项整个换回备份的样子；迁移期间顶层新冒出来的（不在 before 里、也不是不备份的那些）删掉
function restoreState(snap, dataDir, before) {
  for (const n of fs.readdirSync(dataDir)) if (before && !before.has(n) && !SKIP.has(n)) rmx(path.join(dataDir, n), { recursive: true });
  for (const e of fs.readdirSync(snap, { withFileTypes: true })) {
    if (e.name === 'upgrade.json') continue;
    const dst = path.join(dataDir, e.name);
    rmx(dst, { recursive: true });
    const walk = (s, d) => {
      if (fs.statSync(s).isDirectory()) { fs.mkdirSync(d, { recursive: true }); for (const n of fs.readdirSync(s)) walk(path.join(s, n), path.join(d, n)); }
      else fs.copyFileSync(s, d);
    };
    walk(path.join(snap, e.name), dst);
  }
}

export function runMigrations({ dataDir, appVersion, log = () => {} }) {
  const vf = path.join(dataDir, 'version.json');
  let v = null;
  try { v = JSON.parse(fs.readFileSync(vf, 'utf8')); } catch { /* 第一次，或者是加这个文件之前的版本 */ }
  const fresh = !v && !fs.existsSync(path.join(dataDir, 'config.json'));   // 全新安装：没有旧数据
  const fromData = v ? Number(v.data) || 1 : 1;
  const fromApp = v ? String(v.app || '') : (fresh ? '' : 'unknown');
  const out = { from: fromApp, to: appVersion, upgraded: false, backup: '', error: '', newerData: false };
  if (fromData > DATA_VERSION) {   // 装回了旧版：数据是新版写的，不碰
    out.newerData = true;
    log(`数据是更新版本（数据格式 ${fromData}，本程序认识到 ${DATA_VERSION}）的程序写的，不做迁移`);
    return out;
  }
  const appChanged = !fresh && fromApp !== appVersion, needMig = fromData < DATA_VERSION;
  if (appChanged || needMig) {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);
    const root = path.join(dataDir, 'upgrade-backups');
    const snap = path.join(root, `${fromApp || 'old'}-to-${appVersion}-${stamp}`.replace(/[^\w.\-]/g, '_'));
    try {
      const r = copyState(dataDir, snap);
      fs.writeFileSync(path.join(snap, 'upgrade.json'), JSON.stringify({ from: fromApp, to: appVersion, fromData, toData: DATA_VERSION, at: Date.now(), bytes: r.total, skipped: r.skipped }, null, 1));
      out.backup = snap;
      log(`升级 ${fromApp} → ${appVersion}：升级前的数据已备份到 ${snap}（${(r.total / 1024).toFixed(0)} KB${r.skipped.length ? `，${r.skipped.length} 个大文件没拷` : ''}）`);
      const old = fs.readdirSync(root).filter(n => fs.existsSync(path.join(root, n, 'upgrade.json'))).sort();
      for (const n of old.slice(0, Math.max(0, old.length - KEEP))) rmx(path.join(root, n), { recursive: true });
    } catch (e) {
      // 备份不成就不迁移（数据格式不变时照常用，只是这次没有备份）
      log(`升级前备份失败：${e.message}`);
      if (needMig) { out.error = `升级前备份失败，没有做数据迁移：${e.message}`; return out; }
    }
    let at = fromData;
    const before = new Set(fs.readdirSync(dataDir));
    for (const m of MIGRATIONS.filter(x => x.to > fromData && x.to <= DATA_VERSION).sort((a, b) => a.to - b.to)) {
      try { m.run(dataDir, log); at = m.to; log(`数据迁移完成：${m.name}（→ ${m.to}）`); }
      catch (e) {
        log(`数据迁移失败：${m.name}：${e.stack || e.message}`);
        try { if (out.backup) restoreState(out.backup, dataDir, before); log('已把升级前的备份放回去'); } catch (e2) { log(`放回备份也失败了：${e2.message}`); }
        out.error = `数据迁移「${m.name}」失败，已恢复升级前的数据：${e.message}`;
        return out;   // version.json 不写：下次启动再试
      }
    }
    out.upgraded = appChanged;
    fs.writeFileSync(vf, JSON.stringify({ app: appVersion, data: at, prevApp: fromApp || undefined, upgradedAt: Date.now() }, null, 1));
    return out;
  }
  if (!v || fresh) fs.writeFileSync(vf, JSON.stringify({ app: appVersion, data: DATA_VERSION, installedAt: Date.now() }, null, 1));
  return out;
}
