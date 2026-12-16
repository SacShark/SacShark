// 打包前检查：安装包里不能带个人的东西。`npm run dist:win` / `dist:mac` 之前自动跑（predist:*），查出来就不让打包。
//
// 个人的东西一律放在数据文件夹（默认 ~/.agent-desk/）：配置、角色（头像 / 声音 / 人设）、自己改过的界面（ui/）、
// 自己的格子（islands/）、记忆、聊天记录、模型……这个文件夹本来就不在打包范围里。这里防的是"不小心写进了程序代码"。
//
// 查三样：
//   1. 程序文件夹里出现了图片 / 音频 / 模型等素材（只许白名单里的，比如默认角色的 svg 头像）
//   2. characters/ 里除了 default 还有别的角色
//   3. 文本里出现个人信息：通用的（本机用户目录的绝对路径、具体的 Tailscale 机器名、邮箱），
//      加上你自己列的词：<数据文件夹>/private-words.txt，一行一个（这个清单本身是个人的，不进仓库）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = process.env.AGENT_DESK_DATA_DIR || path.join(os.homedir(), '.agent-desk');
const MEDIA = /\.(png|jpe?g|gif|webp|bmp|ico|icns|mp3|wav|ogg|flac|m4a|mp4|webm|onnx|pt|pth|ckpt|safetensors|bin|gguf|zip|7z)$/i;
const MEDIA_OK = new Set(['characters/default/avatar.svg', 'characters/default/avatar.jpg',   // 默认角色 Iris 的头像（作者用 ChatGPT 生成，见 brand/README.md）
  'characters/sacshark/avatar.jpg',   // 吉祥物 SacShark：就是程序图标（brand/icon-1024.png）
  'build/icon.png']);   // 程序图标（托盘图标用它）
const BUILTIN_CHARS = /^characters\/(default|sacshark)\//;   // 软件自带的角色；用户自己的角色在数据文件夹里，不进程序
const TEXT = /\.(js|cjs|mjs|json|html|css|md|txt|ps1|sh|svg|yml|yaml)$/i;

// 打包范围 = package.json 里 build.files 列的那些（照磁盘上真实存在的文件查，没进 git 的也算）；node_modules 是第三方库，不查
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const pats = (pkg.build?.files || []).filter(p => !p.startsWith('!') && !p.startsWith('node_modules'))
  .map(p => new RegExp('^' + p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*') + '$'));
const files = [];
(function walk(dir, rel) {
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? rel + '/' + d.name : d.name;
    if (d.isDirectory()) { if (!['node_modules', '.git', 'dist'].includes(d.name)) walk(path.join(dir, d.name), r); }
    else if (pats.some(re => re.test(r))) files.push(r);
  }
})(ROOT, '');

const generic = [
  [/\b[A-Z]:[\\/]+Users[\\/]+(?!Public\b|Default\b|<)[A-Za-z0-9._-]+/i, '本机用户目录的绝对路径'],
  [/\/(Users|home)\/(?!<|runner\b|user\b|me\b)[a-z0-9._-]+\//, '本机用户目录的绝对路径'],
  [/[a-z0-9-]+\.tail[a-z0-9]+\.ts\.net/i, '具体的 Tailscale 机器名'],
  [/[A-Za-z0-9._%+-]+@(gmail|qq|163|126|outlook|hotmail|icloud|yahoo|foxmail)\.com/i, '邮箱'],
];
let words = [];
try {
  words = fs.readFileSync(path.join(DATA, 'private-words.txt'), 'utf8').split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#'));
} catch { /* 没有清单就只查通用的 */ }

const bad = [];
for (const f of files) {
  if (MEDIA.test(f) && !MEDIA_OK.has(f)) bad.push(`${f}：素材文件不该在程序里（放到数据文件夹的角色目录）`);
  if (/^characters\//.test(f) && !BUILTIN_CHARS.test(f)) bad.push(`${f}：characters/ 里只能有软件自带的角色`);
  if (!TEXT.test(f)) continue;
  let s; try { s = fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch { continue; }
  const lines = s.split(/\r?\n/);
  lines.forEach((line, i) => {
    const g = generic.find(([re]) => re.test(line)); if (g) bad.push(`${f}:${i + 1}：${g[1]} → ${line.trim().slice(0, 100)}`);
    for (const w of words) if (line.toLowerCase().includes(w.toLowerCase())) bad.push(`${f}:${i + 1}：个人词「${w}」 → ${line.trim().slice(0, 100)}`);
  });
}

// 没有公钥的安装包发出去，用户以后就收不到自动更新（见 updatesig.js、scripts/sign.mjs）
if (pkg.updateFeed && !/^[A-Za-z0-9+/]{43}=$/.test(pkg.updateKey || '')) { console.error('\n✗ package.json 里没有更新签名的公钥（updateKey）。先运行 node scripts/sign.mjs new\n'); process.exit(1); }

if (bad.length) {
  console.error(`\n✗ 打包前检查没过：程序里有 ${bad.length} 处个人的东西，先挪到数据文件夹（${DATA}）再打包。\n`);
  for (const b of bad.slice(0, 60)) console.error('  ' + b);
  if (bad.length > 60) console.error(`  ……还有 ${bad.length - 60} 处`);
  process.exit(1);
}
console.log(`✓ 打包前检查通过：查了 ${files.length} 个文件${words.length ? `，个人词 ${words.length} 个` : '（没有 private-words.txt，只查了通用项）'}。`);
