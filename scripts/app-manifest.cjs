// 生成自动更新用的程序文件清单：node scripts/app-manifest.cjs <打包后的 app 目录> <Electron 版本> > manifest.json
// app 目录：Windows 是 dist/win-unpacked/resources/app。compat 的算法和用户机器上的一样（appver.cjs）。
const path = require('node:path');
const fs = require('node:fs');
const av = require('../appver.cjs');
const [dir, electron] = process.argv.slice(2);
if (!dir || !electron) { console.error('用法：node scripts/app-manifest.cjs <app目录> <Electron版本>'); process.exit(1); }
const files = {};
for (const n of av.listFiles(dir)) {
  const f = path.join(dir, ...n.split('/'));
  files[n] = { sha256: av.sha256File(f), size: fs.statSync(f).size };
}
process.stdout.write(JSON.stringify({
  version: av.verOf(dir), compat: av.compatKey(dir, electron),
  blobs: 'https://dl.sacshark.com/app/blobs/', files,
}, null, 1));
