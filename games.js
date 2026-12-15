// 单机游戏调简单（给助手用）：先判断这个游戏能不能动，动之前把存档 / 配置备份好，随时能换回去。
// 判断：游戏文件夹里有反作弊 → 不碰；Steam 商店写着有对战 / 大型多人 / VAC → 不碰；只有合作联机 → 可以，但只改自己的单人存档。
// 要联网验证的（厂商账号、Denuvo 之类）→ 也不碰。查不到的 → unknown，助手去查，查不清就不改。这里只看文件名，不打开、不运行游戏里的任何东西。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { tr } from './i18n.js';

const ANTICHEAT = [[/easyanticheat|^eac_|start_protected_game/i, 'Easy Anti-Cheat'], [/battleye|^beservice|^beclient/i, 'BattlEye'], [/eaanticheat/i, 'EA AntiCheat'], [/^vgk\.|^vgc\.|riot vanguard/i, 'Vanguard'],
  [/gameguard|npggnt|nprotect/i, 'nProtect GameGuard'], [/xigncode|^x3\.xem/i, 'XIGNCODE3'], [/anticheatexpert|^ace-(base|guard|setup)|^sguard/i, 'Anti-Cheat Expert'], [/mhyprot|hoyokprotect/i, 'HoYo'],
  [/^pbsvc|punkbuster|^pbcl\./i, 'PunkBuster'], [/neacsafe|neteaseanticheat|^nep2?\./i, 'NetEase'], [/denuvo.?anti.?cheat/i, 'Denuvo Anti-Cheat'], [/^equ8/i, 'EQU8'], [/faceitclient|^zakynthos/i, 'Zakynthos']];
// Steam 商店的分类编号：2 单人；1 多人 / 49 玩家对战 / 36 在线对战 / 37 同屏对战 / 20 大型多人 / 8 VAC；9 合作 / 38 在线合作 / 39 同屏合作 / 48 局域网合作
const CAT = { single: [2], pvp: [36, 47, 20, 8], multi: [1, 49], coop: [9, 38, 48] };
const CAP = 3 * 2 ** 30;

// 文件夹里有没有反作弊（往下最多 5 层、看最多 2 万个文件名）
export function findAnticheat(dir) {
  const q = [[dir, 0]]; let n = 0;
  while (q.length) {
    const [p, depth] = q.shift();
    let es; try { es = fs.readdirSync(p, { withFileTypes: true }); } catch { continue; }
    for (const e of es) {
      if (++n > 20000) return { hit: '', cut: true };
      const h = ANTICHEAT.find(([rx]) => rx.test(e.name)); if (h) return { hit: h[1], file: path.join(p, e.name) };
      if (e.isDirectory() && depth < 5) q.push([path.join(p, e.name), depth + 1]);
    }
  }
  return { hit: '', cut: false };
}
// …\steamapps\common\<文件夹> → { appid, name }
export function steamApp(dir) {
  const m = /^(.*[\\/]steamapps)[\\/]common[\\/]([^\\/]+)/i.exec(dir); if (!m) return null;
  let fsList = []; try { fsList = fs.readdirSync(m[1]).filter(f => /^appmanifest_\d+\.acf$/.test(f)); } catch { return null; }
  for (const f of fsList) {
    let s; try { s = fs.readFileSync(path.join(m[1], f), 'utf8'); } catch { continue; }
    const g = k => (new RegExp(`"${k}"\\s+"([^"]*)"`, 'i').exec(s) || [])[1];
    if ((g('installdir') || '').toLowerCase() === m[2].toLowerCase()) return { appid: g('appid'), name: g('name') };
  }
  return null;
}
export function judge({ anticheat, cats, cut, online = '' }) {
  const has = k => CAT[k].some(x => cats?.includes(x));
  if (anticheat) return { verdict: 'no', why: tr(`带反作弊（${anticheat}）`, `has anti-cheat (${anticheat})`) };
  if (!cats) return { verdict: 'unknown', why: tr('没找到反作弊，但查不到它有没有联机模式', "no anti-cheat found, but couldn't tell whether it has online modes") };
  if (has('pvp') || (has('multi') && !has('coop'))) return { verdict: 'no', why: tr('有在线对战或多人模式', 'has online competitive or multiplayer modes') };
  if (online) return { verdict: 'no', why: tr(`要联网验证（${online}）`, `needs online verification (${online})`) };
  if (!has('single')) return { verdict: 'no', why: tr('不是单机游戏', 'is not a single-player game') };
  if (has('coop')) return { verdict: 'solo', why: tr('单机为主，也能和朋友合作：只改自己的单人存档，别带进联机', 'mostly single-player with co-op: change only your own solo save and keep it out of co-op games') };
  return cut ? { verdict: 'unknown', why: tr('游戏文件太多没看完', 'too many files to check them all') } : { verdict: 'yes', why: tr('纯单机', 'single-player only') };
}

// 用户这句话是不是想改游戏（调简单、改存档、装修改类 mod……）。宁可多认：认错了只是多附几行规矩
const EDIT_RE = /存档|修改器|卡关|打不过|作弊|金手指|(?:调|改|弄)(?:得)?(?:简单|容易)|(?:太|好|有点)难|无限(?:钱|血|金|子弹)|(?:改|加|刷|多给?).{0,12}(?:钱|金币|金钱|血量|生命|等级|经验|技能点|属性|装备|卢恩|魂|材料|资源|弹药)|\b(?:save ?(?:file|game|edit)|trainer|cheats?|too hard|stuck (?:on|in|at)|make .{0,30}easier|god ?mode|(?:infinite|unlimited|more|max) (?:money|gold|health|ammo|runes|souls|xp|levels?|stamina))\b/i;
const GAME_RE = /游戏|存档|玩|关卡|boss|steam|epic|修改器|金手指|卡关|\b(?:game|save ?(?:file|game|edit)|trainer|playing|level|steam)\b/i;
export function wantsGameEdit(text, playing) { return EDIT_RE.test(text) && (playing || GAME_RE.test(text)); }
// 附在任务前面的硬规矩。不能只写在说明文件里：实测助手会不读说明就直接动手
export function gameRules(guide, port) {
  return tr(`[系统规矩：这件事可能要改游戏文件，动任何文件之前必须照做]
1. 先查这个游戏能不能动：curl -G "http://127.0.0.1:${port}/api/game" --data-urlencode "dir=游戏安装文件夹"（不知道文件夹就先找到；不带 dir 是正在玩的那个）。
   verdict 是 no：绝对不改、不装、不下载任何东西，用户坚持也不行，告诉他原因（会封号），改成给打法建议。unknown：上网查清楚有没有对战、反作弊、联网验证，有或者查不清都不改。
2. 改之前用 http://127.0.0.1:${port}/api/game/backup 备份（不要自己随手复制一份），失败就停下。
3. 具体步骤先读 ${guide} 里「单机游戏调简单」一节。跟改游戏无关就忽略这一段。

`, `[System rules: this may involve changing game files. Follow them before touching any file]
1. Check whether this game may be changed: curl -G "http://127.0.0.1:${port}/api/game" --data-urlencode "dir=game install folder" (find the folder first if unknown; without dir it's the game being played).
   If verdict is no: change, install and download nothing, even if the user insists. Explain why (risk of a ban) and offer strategy tips. If unknown: look up whether it has PvP, anti-cheat or online verification; if it does or it stays unclear, don't change it.
2. Before changing anything, back up through http://127.0.0.1:${port}/api/game/backup (don't just make your own copy) and stop if that fails.
3. Read "Making a single-player game easier" in ${guide} first for the steps. Ignore this if it isn't about changing a game.

`);
}

export function createGames({ dataDir, log = () => {} }) {
  const ROOT = path.join(dataDir, 'gamesaves'), CACHE = path.join(dataDir, 'games.json');
  let cache = {}; try { cache = JSON.parse(fs.readFileSync(CACHE, 'utf8')); } catch { /* 第一次 */ }
  // 不是 Steam 装的（Epic、GOG……）：拿文件夹名去 Steam 商店找同名的，名字完全对上才算
  async function byName(n) {
    const norm = x => String(x).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    try {
      const r = await (await fetch(`https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(n)}&l=english&cc=US`, { signal: AbortSignal.timeout(10000) })).json();
      const x = (r.items || []).find(i => i.type === 'app' && norm(i.name) === norm(n)); return x ? { appid: String(x.id), name: x.name } : null;
    } catch (e) { log(`按名字查 Steam 出错：${e.message}`); return null; }
  }
  async function check(dir) {
    dir = path.resolve(String(dir || ''));
    if (!fs.existsSync(dir)) return { ok: false, error: tr('没有这个文件夹', 'No such folder') };
    const key = dir.toLowerCase(), c = cache[key];
    if (c && Date.now() - c.at < 7 * 86400e3) return c.r;
    const ac = findAnticheat(dir), app = steamApp(dir) || (ac.hit ? null : await byName(path.basename(dir)));
    let cats = null, online = '', name = app?.name || path.basename(dir);
    if (app?.appid) try {
      const r = await (await fetch(`https://store.steampowered.com/api/appdetails?appids=${app.appid}&filters=categories,basic&l=english`, { signal: AbortSignal.timeout(12000) })).json();
      const x = r?.[app.appid]; if (x?.success && x.data?.categories) { cats = x.data.categories.map(y => Number(y.id)); online = String(x.data.drm_notice || x.data.ext_user_account_notice || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80); }
    } catch (e) { log(`查 Steam 分类出错：${e.message}`); }
    const r = { ok: true, name, dir, appid: app?.appid || null, steamUrl: app ? `https://store.steampowered.com/app/${app.appid}` : null, ...judge({ anticheat: ac.hit, cats, cut: ac.cut, online }) };
    if (cats || ac.hit) { cache[key] = { at: Date.now(), r }; try { fs.writeFileSync(CACHE, JSON.stringify(cache)); } catch { /* ignore */ } }
    return r;
  }
  function sizeOf(p) { const st = fs.lstatSync(p); if (st.isSymbolicLink()) return 0; if (!st.isDirectory()) return st.size; let n = 0; for (const f of fs.readdirSync(p)) { n += sizeOf(path.join(p, f)); if (n > CAP) break; } return n; }
  const slug = s => String(s || 'game').replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 60) || 'game';
  // 备份：把这些文件 / 文件夹原样拷一份，记下各自原来在哪
  function backup({ name, paths, note = '' }) {
    const list = [...new Set((Array.isArray(paths) ? paths : [paths]).filter(Boolean).map(p => path.resolve(String(p))))];
    if (!list.length) return { ok: false, error: tr('没说要备份哪些文件', 'No files given') };
    const gone = list.filter(p => !fs.existsSync(p)); if (gone.length) return { ok: false, error: tr(`找不到：${gone.join('、')}`, `Not found: ${gone.join(', ')}`) };
    const size = list.reduce((n, p) => n + sizeOf(p), 0); if (size > CAP) return { ok: false, error: tr('超过 3 GB，只选存档和配置文件就好，不用整个游戏', 'Over 3 GB. Pick only the save and config files, not the whole game') };
    const id = `${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}-${crypto.randomBytes(2).toString('hex')}`, dir = path.join(ROOT, slug(name), id);
    fs.mkdirSync(dir, { recursive: true });
    const items = list.map((p, i) => { const f = `${i}_${path.basename(p) || 'root'}`; fs.cpSync(p, path.join(dir, f), { recursive: true, preserveTimestamps: true }); return { from: p, f }; });
    const meta = { id, name: slug(name), at: Date.now(), note: String(note).slice(0, 200), size, items };
    fs.writeFileSync(path.join(dir, 'backup.json'), JSON.stringify(meta, null, 1));
    log(`备份 ${meta.name} ${items.length} 项 ${Math.round(size / 1024)}K`);
    return { ok: true, ...meta, dir };
  }
  function list() {
    const out = [];
    let names = []; try { names = fs.readdirSync(ROOT); } catch { return out; }
    for (const n of names) for (const id of (() => { try { return fs.readdirSync(path.join(ROOT, n)); } catch { return []; } })()) try { out.push({ ...JSON.parse(fs.readFileSync(path.join(ROOT, n, id, 'backup.json'), 'utf8')), dir: path.join(ROOT, n, id) }); } catch { /* 不完整的跳过 */ }
    return out.sort((a, b) => b.at - a.at);
  }
  // 换回去：先把现在的样子也备份一份（后悔了还能再换回来），再把备份拷回原处。后来新多出来的文件不删
  function restore(id) {
    const b = list().find(x => x.id === id); if (!b) return { ok: false, error: tr('没有这份备份', 'No such backup') };
    const now = b.items.map(x => x.from).filter(p => fs.existsSync(p));
    const safety = now.length ? backup({ name: b.name, paths: now, note: tr('换回之前自动备份的', 'Automatic backup before restoring') }) : null;
    if (safety && !safety.ok) return safety;
    for (const x of b.items) fs.cpSync(path.join(b.dir, x.f), x.from, { recursive: true, force: true, preserveTimestamps: true });
    log(`换回 ${b.name} ${b.id}`);
    return { ok: true, restored: b.items.map(x => x.from), safety: safety?.id || null };
  }
  return { check, backup, restore, list, dir: ROOT };
}
