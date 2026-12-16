// 程序的入口：决定跑哪一份，再把服务（service.js）拉起来。
// 平时就是旁边的 service.js。桌面版里，用户让助手改过程序的话，跑他自己那份（<数据目录>/mine/run，见 mine.js）；
// 他那份起不来就换回能用的，再重启。这个文件总是用官方的，用户那份里的同名文件不会被用到。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// 自动更新的版本上次没起来、这是第二次：再不行外壳就会退回旧版（appver.cjs 的 pickRoot）。旧版不认识加密的 Key，先换回明文；
// 这次起来了的话，一分钟后会重新加密。放在最前面：service.js 一加载就出错时也来得及
if (globalThis.__sacApp?.version) {
  try {
    const sh = globalThis.__sacApp, av = (await import('./appver.cjs')).default, s = av.loadState();
    if (s.boot?.v === sh.version && s.boot.tries >= 2 && [s.prev && av.dirOf(s.prev), sh.bundled].some(d => d && fs.existsSync(d) && !fs.existsSync(path.join(d, 'vault.js')))) (await import('./vault.js')).unsealFile(av.DATA);
  } catch (e) { console.error('[Key 加密]', e.message); }
}
const STABLE = Number(process.env.AGENT_DESK_MINE_STABLE) || 20e3;   // 页面能打开以后，再稳定跑这么久才算能用（测试时可以调短）
let dir = null, mine = null;
// globalThis.__sacApp 只有桌面版才有；浏览器版由 core.js 管重启和退回
if (globalThis.__sacApp && !process.env.AGENT_DESK_CORE) {
  try {
    mine = globalThis.__sacMine = (await import('./mine.js')).createMine({ official: HERE });
    dir = mine.decide();
  } catch (e) { console.error('[我的改动] 用不了，跑官方原版', e); dir = null; }
}

if (!dir) {
  await import('./service.js');
} else {
  let up = false, over = false;
  // 没起来：换回能用的，重启整个程序
  const bad = why => {
    if (over) return; over = true;
    console.error('[我的改动] 没能启动', why);
    try { mine.fail(why?.message || why); } finally { globalThis.__sacRelaunch ? globalThis.__sacRelaunch() : process.exit(1); }
  };
  const crash = e => bad(e);
  process.on('uncaughtException', crash);
  process.on('exit', code => { if (!over && !code) { over = true; try { mine.quit(); } catch { /* ignore */ } } });   // 用户自己关的，不算失败
  const told = globalThis.__wjzsOnReady;
  globalThis.__wjzsOnReady = url => {
    up = true; mine.ready();
    setTimeout(() => { process.off('uncaughtException', crash); if (!over) { mine.stable(); over = true; } }, STABLE).unref?.();
    told?.(url);
  };
  const slow = setTimeout(() => { if (!up) bad('timeout'); }, 60e3);
  try { await import(pathToFileURL(path.join(dir, 'service.js')).href); } catch (e) { bad(e); await new Promise(() => {}); }   // 正在重启，别再往下走
  clearTimeout(slow); setTimeout(() => { if (!up) bad('timeout'); }, 16e3).unref?.();
}
