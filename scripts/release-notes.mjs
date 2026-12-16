// 从 patchnotes.json 生成发版用的说明。
//   node scripts/release-notes.mjs <版本> --md    → GitHub 版本说明（中英文：简述 + 默认收起的详细列表 + 下载说明）
//   node scripts/release-notes.mjs <版本> --site  → 把说明写进 site/version.json（notes 给旧版程序看，patch 给 0.2.5 起的程序看）
import fs from 'node:fs';
import { loadNotes } from '../patchnotes.js';

const [ver, mode] = process.argv.slice(2);
const N = loadNotes(), e = N[ver];
if (!e || !e.zh || !e.en) { console.error(`patchnotes.json 里没有 ${ver} 的中英文说明`); process.exit(1); }
const list = items => items.map(i => `- ${i}`).join('\n');

if (mode === '--md') {
  const exe = `SacShark-Setup-${ver}.exe`, dmg = `SacShark-${ver}-arm64.dmg`;
  process.stdout.write(`${e.zh.summary}

<details><summary>更新内容（${e.zh.items.length} 项）</summary>

${list(e.zh.items)}

</details>

**更新方式**：已装 0.2.3 及以上版本的会自动更新（只下载变化的文件），空闲时换上，可在「设置 → 版本」回滚。0.2.2 及更早的版本，请下载安装包覆盖安装一次，设置和聊天记录都会保留。

**下载**：Windows 用 \`${exe}\`；Mac（M 系列芯片）用 \`${dmg}\`。也可以到 https://sacshark.com 下载。安装包没有代码签名：Windows 提示「Windows 已保护你的电脑」时，点「更多信息」→「仍要运行」；Mac 第一次打开时，在「访达」里右键点程序 →「打开」。

---

${e.en.summary}

<details><summary>What's new (${e.en.items.length})</summary>

${list(e.en.items)}

</details>

**Updating** — 0.2.3 and later update automatically (only changed files) and install while you're away; you can roll back in Settings → Version. On 0.2.2 or earlier, install this release once over the top. Your settings and chats are kept.

**Downloads** — Windows \`${exe}\`; Mac (Apple silicon) \`${dmg}\`, or from https://sacshark.com. The installers aren't code-signed yet: on Windows choose **More info → Run anyway**; on Mac, right-click the app in Finder and choose **Open**.
`);
} else if (mode === '--site') {
  const p = new URL('../site/version.json', import.meta.url), f = JSON.parse(fs.readFileSync(p, 'utf8')), v = f.next || f;
  if (v.version !== ver) { console.error(`site/version.json 是 ${v.version}，不是 ${ver}`); process.exit(1); }
  v.notes = { zh: e.zh.summary, en: e.en.summary };
  v.patch = { zh: { summary: e.zh.summary, groups: [{ v: ver, items: e.zh.items }] }, en: { summary: e.en.summary, groups: [{ v: ver, items: e.en.items }] } };
  delete f.sig;
  fs.writeFileSync(p, JSON.stringify(f, null, 2) + '\n');
  console.log(`已写入 site/version.json：${ver}。别忘了签名：node scripts/sign.mjs sign`);
} else { console.error('用法：node scripts/release-notes.mjs <版本> --md | --site'); process.exit(1); }
