// 打包前检查：程序里用到的第三方组件都写进了 package.json 的 dependencies，自己的 .js 文件都列进了打包清单（build.files）。
// 漏了的话，在源码文件夹里跑一切正常（会借用旁边的 node_modules），装到别人电脑上却打不开。
import fs from 'node:fs';
import path from 'node:path';
import { builtinModules } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const listed = pkg.build.files.filter(f => typeof f === 'string');
const js = d => fs.readdirSync(path.join(ROOT, d)).filter(f => /\.c?js$/.test(f)).map(f => (d ? `${d}/${f}` : f));
const inPkg = f => listed.some(x => x === f || x === `${f.split('/')[0]}/**/*` || x === `${f.split('/')[0]}/**` || x === f.split('/')[0]);
const errs = [];
const todo = js('').filter(f => listed.includes(f)), seen = new Set();
for (const d of ['engines', 'islands']) if (fs.existsSync(path.join(ROOT, d))) todo.push(...js(d));
while (todo.length) {
  const f = todo.pop(); if (seen.has(f)) continue; seen.add(f);
  const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
  for (const m of src.matchAll(/(?:\bfrom\s+|\bimport\(\s*|\brequire\(\s*|^import\s+)['"]([^'"\n]+)['"]/gm)) {
    const n = m[1];
    if (n.startsWith('.')) {
      const t = path.posix.normalize(path.posix.join(path.posix.dirname(f), n));
      if (!/\.c?js$/.test(t) || !fs.existsSync(path.join(ROOT, t))) continue;
      if (!inPkg(t)) errs.push(`${f} 用到了 ${t}，但它没列进 package.json 的 build.files`);
      else todo.push(t);
      continue;
    }
    const name = n.startsWith('@') ? n.split('/').slice(0, 2).join('/') : n.split('/')[0];
    if (n.startsWith('node:') || builtinModules.includes(name) || name === 'electron') continue;
    if (!/^(@[\w.-]+\/)?[\w.-]+$/.test(name)) continue;
    if (!pkg.dependencies[name]) errs.push(`${f} 用到了 ${name}，但它没写进 package.json 的 dependencies`);
  }
}
if (errs.length) { console.error('✗ 打包前检查没通过：\n' + [...new Set(errs)].map(e => '  ' + e).join('\n')); process.exit(1); }
console.log(`✓ 依赖检查通过：查了 ${seen.size} 个文件。`);
