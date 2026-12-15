// 主界面菜单行里的"状态格子"（和菜单格子同一个样式，排在最前面）：等确认、在干活、占用提醒、天气等小组件。
// 每一个格子（item）长这样：
//   { id, icon, text, sub?, detail?, tone?: 'ask'|'warn'|'ok'|'run', priority, progress?: 0~1, since?: 毫秒时间戳（显示已过多久）,
//     until?: 毫秒时间戳（到点自动消失）, link?: 点了跳到哪, actions?: [{ label, act, input?: 输入框提示 }] }
// 来源有三种：
//   1. 内置的（home.js 现算）：等确认、在干活、刚做完、异常占用……
//   2. 运行时放进来的：set(id, item) / remove(id)
//   3. 小组件：<数据目录>/islands/*.js，每个文件导出一个对象（写法见 islands/weather.js）。
//      文件一保存就重新加载，不用重启。程序自带的示例会拷过去；用户没改过的示例随程序更新，改过的不动。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { lang, tr } from './i18n.js';

const sha = b => crypto.createHash('sha1').update(b).digest('hex');

export function createIsland({ dataDir, appDir, derive = () => [], onAct = async () => null, log = () => {} }) {
  const DIR = path.join(dataDir, 'islands');
  const BASE = path.join(DIR, '.base');
  const SRC = path.join(appDir, 'islands');
  const runtime = new Map();   // id → item
  const widgets = new Map();   // id → { mod, file, item, timer, err }
  let listeners = [];

  // 程序自带的小组件拷到数据目录（用户没改过的跟着更新）
  function seed() {
    fs.mkdirSync(BASE, { recursive: true });
    let files = [];
    try { files = fs.readdirSync(SRC).filter(f => f.endsWith('.js')); } catch { return; }
    for (const f of files) {
      const src = fs.readFileSync(path.join(SRC, f));
      const dst = path.join(DIR, f), base = path.join(BASE, f);
      const cur = fs.existsSync(dst) ? fs.readFileSync(dst) : null;
      const old = fs.existsSync(base) ? fs.readFileSync(base) : null;
      if (!cur || (old && sha(cur) === sha(old) && sha(cur) !== sha(src))) fs.writeFileSync(dst, src);
      fs.writeFileSync(base, src);
    }
  }

  function storeOf(id) {
    const f = path.join(DIR, `${id}.state.json`);
    return {
      get: () => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return {}; } },
      set: v => fs.writeFileSync(f, JSON.stringify(v, null, 2)),
    };
  }
  const fetchT = (url, opts = {}) => fetch(url, { ...opts, signal: AbortSignal.timeout(opts.timeout || 10000) });
  // lang：'zh' / 'en'；tr('中文', 'English') 按界面语言取文字（小组件文件在数据目录里，没法 import i18n.js，所以从这里给）
  const ctxOf = id => ({ store: storeOf(id), fetch: fetchT, log: m => log(`[${id}] ${m}`), lang: lang(), tr });

  async function runWidget(w) {
    try {
      const it = await w.mod.run(ctxOf(w.mod.id));
      w.item = it ? { priority: 10, ...it, id: w.mod.id, widget: true } : null;
      w.err = null;
    } catch (e) {
      w.err = e.message;
      log(`小组件 ${w.mod.id} 出错：${e.message}`);
      if (!w.item) w.item = null; // 出错时保留上一次的结果
    }
    changed();
  }

  async function loadAll() {
    for (const w of widgets.values()) clearInterval(w.timer);
    widgets.clear();
    let files = [];
    try { files = fs.readdirSync(DIR).filter(f => f.endsWith('.js') && !f.startsWith('_')); } catch { files = []; }
    for (const f of files) {
      const file = path.join(DIR, f);
      try {
        const url = pathToFileURL(file).href + `?v=${fs.statSync(file).mtimeMs}`;
        const mod = (await import(url)).default;
        if (!mod || typeof mod.run !== 'function') throw new Error('没有导出 { id, run }');
        mod.id = String(mod.id || f.replace(/\.js$/, ''));
        if (mod.enabled === false) continue;
        const w = { mod, file, item: null, timer: null };
        widgets.set(mod.id, w);
        runWidget(w);
        w.timer = setInterval(() => runWidget(w), Math.max(30, Number(mod.every) || 600) * 1000);
        w.timer.unref?.();
      } catch (e) {
        log(`小组件 ${f} 加载失败：${e.message}`);
      }
    }
    changed();
  }

  let reloadT = null;
  function watchDir() {
    try {
      fs.watch(DIR, (ev, f) => {
        if (!f || !f.endsWith('.js')) return;
        clearTimeout(reloadT);
        reloadT = setTimeout(() => loadAll().catch(() => {}), 400);
      });
    } catch { /* 不支持监听：改了要重启才生效 */ }
  }

  let curLang = lang();
  function list() {
    const now = Date.now();
    if (lang() !== curLang) { curLang = lang(); for (const w of widgets.values()) runWidget(w); } // 换了界面语言：小组件按新语言重算一遍
    for (const [id, it] of runtime) if (it.until && it.until < now) runtime.delete(id);
    let items = [];
    try { items = derive(); } catch (e) { log(`格子内置项出错：${e.message}`); }
    items = [...items, ...runtime.values(), ...[...widgets.values()].map(w => w.item).filter(Boolean)];
    return items.filter(it => !(it.until && it.until < now)).sort((a, b) => (b.priority || 0) - (a.priority || 0));
  }

  let last = '', pushT = null;
  function changed() {
    clearTimeout(pushT);
    pushT = setTimeout(() => {
      const items = list();
      const s = JSON.stringify(items);
      if (s === last) return;
      last = s;
      for (const f of listeners) f(items);
    }, 150);
  }
  setInterval(changed, 5000).unref?.(); // 到点消失的、内置状态的变化兜底

  async function act(id, a, value) {
    const w = widgets.get(id);
    if (w) {
      if (typeof w.mod.action !== 'function') return { ok: false, msg: tr('该小组件不支持操作', 'This widget has no actions') };
      try {
        const msg = await w.mod.action(a, value, ctxOf(id));
        await runWidget(w);
        return { ok: true, msg: msg || '' };
      } catch (e) {
        return { ok: false, msg: e.message };
      }
    }
    const r = await onAct(id, a, value);
    changed();
    return r || { ok: true };
  }

  async function start() {
    seed();
    await loadAll();
    watchDir();
  }

  return {
    start, list, act, changed,
    set(id, item) { runtime.set(id, { ...item, id }); changed(); },
    remove(id) { if (runtime.delete(id)) changed(); },
    onChange(f) { listeners.push(f); },
    widgets: () => [...widgets.values()].map(w => ({ id: w.mod.id, name: (Array.isArray(w.mod.name) ? tr(...w.mod.name) : w.mod.name) || w.mod.id, file: w.file, error: w.err || null })),
    dir: DIR,
  };
}
