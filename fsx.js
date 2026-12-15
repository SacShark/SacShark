// 删除文件或文件夹。不用 fs.rmSync：Node 24 在 Windows 上，路径里有中文时 rmSync 不报错但什么也没删
// （2026-12 实测 v24.13：中文文件夹里的文件、整个中文文件夹都删不掉）。中文用户名的电脑上数据目录就带中文，所以统一走这里。
// 目录链接（junction、符号链接）只删链接本身，不进去删里面的东西。
import fs from 'node:fs';
import path from 'node:path';

export function rmx(p, { recursive = false } = {}) {
  let st;
  try { st = fs.lstatSync(p); } catch { return; }   // 本来就没有
  if (st.isSymbolicLink()) { try { fs.unlinkSync(p); } catch { fs.rmdirSync(p); } return; }
  if (st.isDirectory()) {
    if (!recursive) throw Object.assign(new Error(`${p} is a directory`), { code: 'EISDIR' });
    for (const n of fs.readdirSync(p)) rmx(path.join(p, n), { recursive });
    fs.rmdirSync(p);
    return;
  }
  fs.unlinkSync(p);
}
