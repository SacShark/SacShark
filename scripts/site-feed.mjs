// 更新官网的版本信息（site/version.json）：版本号、下载地址、自动更新用的清单和完整安装包校验值。更新说明另外用 release-notes.mjs --site 写。
// 改完（包括更新说明）最后要签名：node scripts/sign.mjs sign，不签名的话用户的软件不会更新。
// 用法：node scripts/site-feed.mjs <版本> <日期> win-x64=<安装包>,<清单.json> mac-arm64=<dmg>,<清单.json>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { shaOf } from '../big.js';

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'site', 'version.json');
const [ver, date, ...plats] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+$/.test(ver || '') || !/^\d{4}-\d\d-\d\d$/.test(date || '') || !plats.length) { console.error('用法见文件开头'); process.exit(1); }
const j = JSON.parse(fs.readFileSync(FILE, 'utf8'));
j.version = ver; j.date = date; j.notes_url = `https://github.com/SacShark/SacShark/releases/tag/v${ver}`; j.downloads = {}; j.app = {}; delete j.sig;
for (const p of plats) {
  const m = /^([\w-]+)=(.+),(.+)$/.exec(p); if (!m) throw new Error('参数不对：' + p);
  const [, plat, file, man] = m, M = JSON.parse(fs.readFileSync(man, 'utf8'));
  if (M.version !== ver) throw new Error(`${plat} 的清单是 ${M.version}，不是 ${ver}`);
  const url = `https://dl.sacshark.com/releases/v${ver}/${path.basename(file)}`;
  j.downloads[plat] = url;
  j.app[plat] = { manifest: `https://dl.sacshark.com/app/manifests/${ver}-${plat}.json`, manifestSha: await shaOf(man), compat: M.compat, electron: M.electron,
    installer: { url, sha256: await shaOf(file), size: fs.statSync(file).size } };
}
fs.writeFileSync(FILE, JSON.stringify(j, null, 2) + '\n');
console.log(JSON.stringify(j.app, null, 1));
