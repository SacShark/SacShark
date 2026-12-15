// 更新记录（patchnotes.json）：每个版本一句简述 + 详细列表，中英文各一份。
// 更新完成后在主界面显示（between），发版时生成 GitHub 版本说明和官网 version.json 里的说明（scripts/release-notes.mjs）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { newer } from './update.js';

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'patchnotes.json');

export function loadNotes() {
  try { const j = JSON.parse(fs.readFileSync(FILE, 'utf8')); delete j._说明; return j; } catch { return {}; }
}

// from（不含）到 to（含）之间每个版本的说明，新的在前。from 为空时只取 to 这一版。
// 返回 { zh: { summary, groups: [{ v, items }] }, en: {...} }；没有说明时返回 null
export function between(from, to, notes = loadNotes()) {
  const vs = Object.keys(notes).filter(v => from ? (v === to || newer(to, v)) && newer(v, from) : v === to)
    .sort((a, b) => (newer(a, b) ? -1 : newer(b, a) ? 1 : 0));
  if (!vs.length) return null;
  const pick = lang => ({
    summary: String((notes[vs[0]][lang] || notes[vs[0]].zh || {}).summary || ''),
    groups: vs.map(v => ({ v, items: ((notes[v][lang] || notes[v].zh || {}).items || []).map(String) })).filter(g => g.items.length),
  });
  return { zh: pick('zh'), en: pick('en') };
}
