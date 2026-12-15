// Office 文档自动存档：Word / Excel / PowerPoint 开着的时候，每分钟看一眼它们打开了哪些本地文件，
// 文件一被保存（修改时间变了、内容也真变了）就复制一份到 <数据目录>/office-history/。Office 没开就什么都不做。
// 每个文档：打开时先存一份原样；之后 10 份滚动 + 最多 5 份"关键版本"（某次保存后字数少了 20% 以上或变化超过一半，
// 就把改之前那一份钉住，不参与滚动）。总量超过上限（默认 5GB）先删最旧的滚动版本。
// 只复制已经存盘的文件，不碰 Office 里没保存的内容（崩溃那种情况 Office 自己的自动恢复会管）。
// Windows：用 Office 自己的接口只读地列出打开的文档（不保存、不改文档）；Mac：用 lsof 看 Word/Excel/PowerPoint 打开的文件。
import fs from 'node:fs';
import { rmx } from './fsx.js';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';

const WIN = process.platform === 'win32', MAC = process.platform === 'darwin';
const EXT = /\.(docx|docm|doc|xlsx|xlsm|xls|pptx|pptm|ppt)$/i;
const ROLL = 10, PIN = 5, MAX_FILE = 300 * 1024 ** 2;

function run(cmd, args, timeout = 20000) {
  return new Promise(resolve => execFile(cmd, args, { timeout, windowsHide: true, encoding: 'utf8', maxBuffer: 8 << 20 },
    (err, out) => resolve(err ? null : String(out || ''))));
}

// ---- 打开着的 Office 文档（完整路径）
const PS_LIST = `[Console]::OutputEncoding=[Text.Encoding]::UTF8
$o=@()
foreach($p in @(@('Word.Application','Documents'),@('Excel.Application','Workbooks'),@('PowerPoint.Application','Presentations'))){
  try{ $a=[Runtime.InteropServices.Marshal]::GetActiveObject($p[0]); foreach($d in $a.($p[1])){ try{ $o+=[string]$d.FullName }catch{} } }catch{}
}
ConvertTo-Json -Compress -InputObject @($o)`;
async function openDocs() {
  if (WIN) {
    const tl = await run('tasklist.exe', ['/NH', '/FO', 'CSV'], 10000);
    if (!tl || !/"(WINWORD|EXCEL|POWERPNT)\.EXE"/i.test(tl)) return [];
    const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PS_LIST]);
    try { return [].concat(JSON.parse(String(out || '').trim().replace(/^﻿/, '') || '[]')); } catch { return []; }
  }
  if (MAC) {
    const out = await run('lsof', ['-c', 'Microsoft', '-Fn'], 10000);
    if (!out) return [];
    return out.split('\n').filter(l => l.startsWith('n/')).map(l => l.slice(1));
  }
  return [];
}

// ---- 文档里大概有多少字：docx/xlsx/pptx 是 zip，读出正文 xml、去掉标签数字数；老格式就用文件大小
function zipEntries(buf) {
  let e = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) if (buf.readUInt32LE(i) === 0x06054b50) { e = i; break; }
  if (e < 0) return [];
  const n = buf.readUInt16LE(e + 10); let p = buf.readUInt32LE(e + 16);
  const out = [];
  for (let k = 0; k < n && p + 46 <= buf.length && buf.readUInt32LE(p) === 0x02014b50; k++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    out.push({ name: buf.toString('utf8', p + 46, p + 46 + nl), method, csize, off });
    p += 46 + nl + xl + cl;
  }
  return out.map(x => ({ ...x, read() {
    const o = x.off; if (buf.readUInt32LE(o) !== 0x04034b50) return '';
    const s = o + 30 + buf.readUInt16LE(o + 26) + buf.readUInt16LE(o + 28), d = buf.subarray(s, s + x.csize);
    try { return (x.method === 8 ? zlib.inflateRawSync(d) : d).toString('utf8'); } catch { return ''; }
  } }));
}
export function textSize(file) {
  try {
    const st = fs.statSync(file);
    if (!/x$|m$/i.test(path.extname(file)) || st.size > 60 * 1024 ** 2) return st.size;
    const want = /^(word\/document\.xml|xl\/sharedStrings\.xml|xl\/worksheets\/sheet\d+\.xml|ppt\/slides\/slide\d+\.xml)$/;
    let n = 0;
    for (const e of zipEntries(fs.readFileSync(file))) if (want.test(e.name)) n += e.read().replace(/<[^>]+>/g, '').replace(/\s+/g, '').length;
    return n;
  } catch { return 0; }
}

const sha1 = f => crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex');
const stamp = t => { const d = new Date(t), z = n => String(n).padStart(2, '0'); return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`; };

export function createOfficeKeep({ dataDir, loadConfig, log = () => {} }) {
  const root = path.join(dataDir, 'office-history');
  const idxFile = path.join(root, 'index.json');
  let idx = { docs: {} };
  try { idx = JSON.parse(fs.readFileSync(idxFile, 'utf8')); } catch { /* 第一次 */ }
  const save = () => { fs.mkdirSync(root, { recursive: true }); fs.writeFileSync(idxFile, JSON.stringify(idx, null, 1)); };
  const enabled = () => loadConfig().officeBackup !== false;
  const capBytes = () => (Number(loadConfig().officeBackupCapGB) || 5) * 1024 ** 3;
  const rm = (doc, v) => fs.rm(path.join(root, doc.id, v.f), { force: true }, () => {});

  function snapshot(file, kind) {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > MAX_FILE || Date.now() - st.mtimeMs < 3000) return;   // 正在写的先不碰，下一轮再看
    const id = crypto.createHash('sha1').update(file.toLowerCase()).digest('hex').slice(0, 16);
    const doc = idx.docs[id] || (idx.docs[id] = { id, path: file, name: path.basename(file), versions: [] });
    doc.path = file; doc.name = path.basename(file);
    const last = doc.versions.at(-1);
    if (last && last.mtime === st.mtimeMs) return;
    const dir = path.join(root, id); fs.mkdirSync(dir, { recursive: true });
    const f = `${stamp(Date.now())}${path.extname(file)}`, dest = path.join(dir, f);
    fs.copyFileSync(file, dest);
    const h = sha1(dest);
    if (last && last.hash === h) { last.mtime = st.mtimeMs; rmx(dest); save(); return; }   // 只是"另存"了一下，内容没变
    const v = { f, at: Date.now(), mtime: st.mtimeMs, size: st.size, text: textSize(dest), hash: h, kind: last ? kind : 'open' };
    // 关键版本：这次字数少了 20% 以上，或者变化超过一半 → 把改之前那一份钉住
    if (last && !last.pinned && last.text > 200) {
      const d = (v.text - last.text) / last.text;
      if (d <= -0.2 || Math.abs(d) >= 0.5) { last.pinned = true; last.why = d <= -0.2 ? 'shrink' : 'bigchange'; }
    }
    doc.versions.push(v);
    const pins = doc.versions.filter(x => x.pinned);
    for (const x of pins.slice(0, Math.max(0, pins.length - PIN))) { rm(doc, x); x.gone = true; }
    const rolls = doc.versions.filter(x => !x.pinned && !x.gone);
    for (const x of rolls.slice(0, Math.max(0, rolls.length - ROLL))) { rm(doc, x); x.gone = true; }
    doc.versions = doc.versions.filter(x => !x.gone);
    log(`存档：${doc.name}（第 ${doc.versions.length} 份${last ? '' : '，打开时的原样'}）`);
    trim(); save();
  }
  // 总量超上限：先删最旧的滚动版本，再删最旧的关键版本（每个文档至少留最新一份）
  function trim() {
    const all = () => Object.values(idx.docs).flatMap(d => d.versions.map(v => ({ d, v })));
    let total = all().reduce((s, x) => s + x.v.size, 0);
    if (total <= capBytes()) return;
    const order = all().filter(x => x.v !== x.d.versions.at(-1)).sort((a, b) => (a.v.pinned - b.v.pinned) || (a.v.at - b.v.at));
    for (const { d, v } of order) {
      if (total <= capBytes()) break;
      rm(d, v); d.versions = d.versions.filter(x => x !== v); total -= v.size;
    }
  }

  let busy = false;
  async function tick() {
    if (busy || !enabled()) return;
    busy = true;
    try {
      const docs = [...new Set((await openDocs()).filter(p => typeof p === 'string' && /^([A-Za-z]:\\|\/)/.test(p) && EXT.test(p) && !path.basename(p).startsWith('~$')))];
      for (const p of docs) { try { if (fs.existsSync(p)) snapshot(p, 'save'); } catch (e) { log(`存档失败：${path.basename(p)}：${e.message}`); } }
    } finally { busy = false; }
  }
  setTimeout(() => { tick(); setInterval(tick, 60e3).unref?.(); }, 20e3).unref?.();

  function dirSize() { return Object.values(idx.docs).reduce((s, d) => s + d.versions.reduce((a, v) => a + v.size, 0), 0); }
  function state() {
    const docs = Object.values(idx.docs).filter(d => d.versions.length);
    return { enabled: enabled(), docs: docs.length, versions: docs.reduce((s, d) => s + d.versions.length, 0), bytes: dirSize(), dir: root, capGB: capBytes() / 1024 ** 3 };
  }
  // 清空存档（用户在设置里点的）
  function clear() { rmx(root, { recursive: true }); idx = { docs: {} }; log('Office 存档已清空'); }
  return { tick, state, clear, root, indexFile: idxFile };
}
