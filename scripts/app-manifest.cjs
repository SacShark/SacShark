// 生成自动更新用的文件清单：node scripts/app-manifest.cjs <打包后的 app 目录> <Electron 版本> [压缩文件存放目录] > manifest.json
// app 目录：Windows 是 dist/win-unpacked/resources/app；Mac 是 SacShark.app/Contents/Resources/app。
// files：程序文件；deps：第三方依赖（只有依赖变了的版本才会用到）。依赖里有几百 MB 的文件，压缩成 <sha256>.br 再传；
// 给了存放目录才会压缩（已经压过的跳过），并把压缩后的大小写进清单。compat 的算法和用户机器上的一样（appver.cjs）。
const path = require('node:path');
const fs = require('node:fs');
const zlib = require('node:zlib');
const { pipeline } = require('node:stream/promises');
const av = require('../appver.cjs');
const [dir, electron, brDir] = process.argv.slice(2);
if (!dir || !electron) { console.error('用法：node scripts/app-manifest.cjs <app目录> <Electron版本> [压缩文件目录]'); process.exit(1); }
const info = n => { const f = path.join(dir, ...n.split('/')); return { sha256: av.sha256File(f), size: fs.statSync(f).size }; };
(async () => {
  const files = {}, deps = {};
  for (const n of av.listFiles(dir)) files[n] = info(n);
  if (brDir) {
    fs.mkdirSync(brDir, { recursive: true });
    for (const n of av.listDeps(dir)) {
      const d = deps[n] = info(n), src = path.join(dir, ...n.split('/')), out = path.join(brDir, d.sha256 + '.br');
      if (!fs.existsSync(out)) {
        const P = zlib.constants, params = { [P.BROTLI_PARAM_QUALITY]: d.size > 20e6 ? 9 : 11, [P.BROTLI_PARAM_LGWIN]: 24, [P.BROTLI_PARAM_SIZE_HINT]: d.size };
        await pipeline(fs.createReadStream(src), zlib.createBrotliCompress({ params }), fs.createWriteStream(out + '.tmp'));
        fs.renameSync(out + '.tmp', out);
      }
      d.br = fs.statSync(out).size;
      if (process.platform !== 'win32' && fs.statSync(src).mode & 0o100) d.x = 1;
    }
  }
  process.stdout.write(JSON.stringify({ version: av.verOf(dir), compat: av.compatKey(dir, electron), electron,
    blobs: 'https://dl.sacshark.com/app/blobs/', files, ...(brDir ? { deps } : {}) }, null, 1));
})();
