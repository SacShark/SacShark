// 更新官网的版本信息（site/version.json）：版本号、下载地址、自动更新用的清单和完整安装包校验值。更新说明另外用 release-notes.mjs --site 写。
// 改完（包括更新说明）最后要签名：node scripts/sign.mjs sign，不签名的话用户的软件不会更新。
// 用法：node scripts/site-feed.mjs <版本> <日期> win-x64=<安装包>,<清单.json> mac-arm64=<dmg>,<清单.json>
//
// 让旧版也能自动升上来：
//   0.2.3、0.2.4 只会换程序文件，第三方组件和 Electron 必须和它们自带的一样（compat = OLD），不一样就只能让用户重装。
//   所以尽量别加第三方组件：小的直接放进 vendor/（像 zod）。真要变的时候加 --step：
//   version.json 外层停在现在这一版，最新版写进 next。旧版先升到外层这一版，0.2.8 起的程序认识 next，会接着升到最新版。
//   用过一次 --step 以后，外层就不再动了，以后每版都自动写进 next。外层那一版的清单和文件不能从 R2 删。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { shaOf } from '../big.js';

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'site', 'version.json');
const OLD = '7a70179dbcc3cf95';
const step = process.argv.includes('--step'), [ver, date, ...plats] = process.argv.slice(2).filter(x => x !== '--step');
if (!/^\d+\.\d+\.\d+$/.test(ver || '') || !/^\d{4}-\d\d-\d\d$/.test(date || '') || !plats.length) { console.error('用法见文件开头'); process.exit(1); }
const feed = JSON.parse(fs.readFileSync(FILE, 'utf8')); delete feed.sig;
if (step && !feed.next) {
  if (Object.values(feed.app).some(a => a.compat !== OLD)) { console.error(`外层这一版（${feed.version}）旧版自己也升不上去，不能拿它过渡`); process.exit(1); }
  feed.next = { page: feed.page };
}
const j = feed.next || feed;
j.version = ver; j.date = date; j.notes_url = `https://github.com/SacShark/SacShark/releases/tag/v${ver}`; j.downloads = {}; j.app = {};
for (const p of plats) {
  const m = /^([\w-]+)=(.+),(.+)$/.exec(p); if (!m) throw new Error('参数不对：' + p);
  const [, plat, file, man] = m, M = JSON.parse(fs.readFileSync(man, 'utf8'));
  if (M.version !== ver) throw new Error(`${plat} 的清单是 ${M.version}，不是 ${ver}`);
  if (!M.deps) { console.error(`${plat} 的清单里没有第三方组件（deps）：app-manifest.cjs 要给压缩文件目录，不然 0.2.7 的用户只能下载完整安装包`); process.exit(1); }
  if (j === feed && M.compat !== OLD) { console.error(`${plat}：第三方组件或 Electron 变了，0.2.3、0.2.4 的用户升不到这一版。能不加组件就不加，要变就加 --step（说明见文件开头）`); process.exit(1); }
  const url = `https://dl.sacshark.com/releases/v${ver}/${path.basename(file)}`;
  j.downloads[plat] = url;
  j.app[plat] = { manifest: `https://dl.sacshark.com/app/manifests/${ver}-${plat}.json`, manifestSha: await shaOf(man), compat: M.compat, electron: M.electron,
    installer: { url, sha256: await shaOf(file), size: fs.statSync(file).size } };
}
fs.writeFileSync(FILE, JSON.stringify(feed, null, 2) + '\n');
console.log(JSON.stringify(j.app, null, 1));
