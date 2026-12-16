// Key 加密存放：config.json 里的 API Key 不写明文，写成 enc:v1:…（AES-256-GCM）。
//
// 用来加密的主钥匙每台电脑随机生成一把，再交给系统保管：
//   Windows：用当前用户的系统加密（DPAPI）包起来，存在 <数据目录>/vault.json；换一台电脑、换一个系统用户都解不开
//   macOS：  存在「钥匙串」里，vault.json 只记它的编号
// 防的是：数据文件夹被拷走、同步到网盘、备份外泄。防不住已经在这台电脑上、以你的身份运行的恶意程序（它能做你能做的一切）。
// 系统那一步用不了（比如公司电脑禁了 PowerShell、Linux）：照旧存明文，不影响使用。
//
// 什么时候开始加密：新版稳定运行一分钟以后（arm）。万一新版起不来退回旧版，旧版看到的还是能用的明文。
// 回滚到不认识加密的旧版：先换回明文（disarm）。
// 解不开（比如数据文件夹搬到了新电脑）：当作没填 Key，请用户重新填；解不开的原文留着不丢。
// 确定是换了电脑（不是一时出错）：留着旧的 vault.json，另外生成一把新的主钥匙，重新填的 Key 照样加密。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

const PRE = 'enc:v1:', SERVICE = 'SacShark';
export const isSealed = s => typeof s === 'string' && s.startsWith(PRE);

// ---- 让系统保管主钥匙（同步调用：只在第一次用到时跑一次，之后在内存里）
const PS = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
function dpapi(verb, b64) {   // 内容从标准输入给，不进命令行
  const r = spawnSync(PS, ['-NoProfile', '-NonInteractive', '-Command',
    `Add-Type -AssemblyName System.Security;$b=[Convert]::FromBase64String([Console]::In.ReadLine());try{[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${verb}($b,[Text.Encoding]::UTF8.GetBytes('${SERVICE}'),'CurrentUser'))}catch{$h=$_.Exception.GetBaseException().HResult;if($h -eq 0x8009000B -or $h -eq 0x8007000D){exit 44};[Console]::Error.Write($_.Exception.GetBaseException().Message);exit 1}`],
  { input: b64 + '\n', encoding: 'utf8', windowsHide: true, timeout: 10000 });
  if (r.status === 44) throw Object.assign(new Error('不是这台电脑、这个用户加密的'), { gone: verb === 'Unprotect' });   // gone：确定解不开，重试也没用
  const out = String(r.stdout || '').trim();
  if (r.status !== 0 || !/^[A-Za-z0-9+/=]+$/.test(out)) throw new Error(String(r.error?.message || r.stderr || 'DPAPI').trim().slice(0, 200));
  return out;
}
function keychain(args, input) {
  const r = spawnSync('/usr/bin/security', args, { input, encoding: 'utf8', timeout: 10000 });
  if (r.status === 44) throw Object.assign(new Error('钥匙串里没有这一条'), { gone: true });   // 44 = errSecItemNotFound；钥匙串锁着是别的代码
  if (r.status !== 0) throw new Error(String(r.error?.message || r.stderr || 'Keychain').trim().slice(0, 200));
  return String(r.stdout || '').trim();
}
const SYSTEM = {
  win32: { wrap: k => ({ kind: 'dpapi', key: dpapi('Protect', k) }), unwrap: m => dpapi('Unprotect', m.key) },
  darwin: {
    wrap: k => { const id = crypto.randomUUID(); keychain(['-i'], `add-generic-password -a ${id} -s ${SERVICE} -w ${k}\n`); return { kind: 'keychain', id }; },
    unwrap: m => { if (!/^[0-9a-f-]{36}$/.test(m.id || '')) throw new Error('id'); return keychain(['find-generic-password', '-a', m.id, '-s', SERVICE, '-w']); },
  },
}[process.platform];

// 把 config.json 里的 Key 换回明文（退回旧版前用）；解不开的保持原样
export function unsealFile(dataDir, system) {
  const f = path.join(dataDir, 'config.json'), raw = JSON.parse(fs.readFileSync(f, 'utf8')), v = createVault({ dataDir, ...(system ? { system } : {}) });
  const next = JSON.stringify(v.unseal(raw), null, 2);
  if (next !== JSON.stringify(raw, null, 2)) { fs.writeFileSync(f + '.tmp', next, { mode: 0o600 }); fs.renameSync(f + '.tmp', f); }
}

export function createVault({ dataDir, log = () => {}, system = SYSTEM }) {
  const FILE = path.join(dataDir, 'vault.json');
  let master = null, failedAt = 0, fails = 0, gone = false, armed = false;
  const opened = new Map();   // 密文 → 明文：配置经常读，不用每次都解

  function unlock(create) {
    if (master) return master;
    if (!system || process.env.AGENT_DESK_NO_VAULT === '1' || (Date.now() - failedAt < Math.min(60e3 * 2 ** (fails - 1), 600e3) && !(create && gone))) return null;
    try {
      let meta = null; try { meta = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      if (meta && create && gone) { fs.renameSync(FILE, path.join(dataDir, `vault.old-${Date.now()}.json`)); meta = null; log('原来的主钥匙在这台电脑上解不开，换一把新的'); }
      if (!meta) {
        if (!create) return null;
        const k = crypto.randomBytes(32).toString('base64');
        meta = { v: 1, ...system.wrap(k) };
        if (system.unwrap(meta) !== k) throw new Error('存进去和取出来的不一样');
        fs.writeFileSync(FILE + '.tmp', JSON.stringify(meta, null, 1), { mode: 0o600 }); fs.renameSync(FILE + '.tmp', FILE);
      }
      const k = Buffer.from(system.unwrap(meta), 'base64'); if (k.length !== 32) throw new Error('主钥匙长度不对');
      fails = 0; gone = false;
      return (master = k);
    } catch (e) {
      const was = gone; failedAt = Date.now(); fails++; gone = !!e.gone; log(`系统加密用不了：${e.message}`);
      return create && gone && !was ? unlock(true) : null;
    }
  }
  function seal(s) {
    if (typeof s !== 'string' || !s || isSealed(s)) return s;
    for (const [c, p] of opened) if (p === s) return c;   // 没变的沿用原来的密文，配置文件不会每次保存都变
    const k = unlock(true); if (!k) return s;
    const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', k, iv);
    const out = PRE + Buffer.concat([iv, c.update(s, 'utf8'), c.final(), c.getAuthTag()]).toString('base64');
    opened.set(out, s);
    return out;
  }
  function open(s) {   // 不是密文原样返回；解不开返回 null
    if (!isSealed(s)) return s;
    if (opened.has(s)) return opened.get(s);
    const k = unlock(false); if (!k) return null;
    try {
      const b = Buffer.from(s.slice(PRE.length), 'base64'), d = crypto.createDecipheriv('aes-256-gcm', k, b.subarray(0, 12));
      d.setAuthTag(b.subarray(-16));
      const out = Buffer.concat([d.update(b.subarray(12, -16)), d.final()]).toString('utf8');
      opened.set(s, out); return out;
    } catch { return null; }
  }

  // ---- config.json 里哪些是 Key。fn(值, 同一处原来的值) → 新值
  function mapKeys(cfg, fn, old = null) {
    const out = { ...cfg };
    const one = (o, k, prev) => { const v = fn(o[k], prev?.[k]); if (v !== o[k]) o[k] = v; };
    if (cfg.providers && typeof cfg.providers === 'object') {
      out.providers = { ...cfg.providers };
      for (const [id, p] of Object.entries(cfg.providers)) if (p && typeof p === 'object') { const c = out.providers[id] = { ...p }; one(c, 'apiKey', old?.providers?.[id]); }
    }
    for (const [sec, k] of [['webSearch', 'exaKey'], ['bark', 'key']]) if (cfg[sec] && typeof cfg[sec] === 'object') { out[sec] = { ...cfg[sec] }; one(out[sec], k, old?.[sec]); }
    return out;
  }
  // 读进来：密文换成明文；解不开的当作没填
  const openConfig = raw => { let any = false; const c = mapKeys(raw, v => { if (!isSealed(v)) return v; any = true; return open(v) ?? ''; }); if (any) armed = true; return c; };
  // 写出去：已经开始加密的才加密。空字符串 = 读的时候没解开，保留原来的密文（真要清掉 Key 的地方写 undefined 或整项删掉）
  const sealConfig = (cfg, rawOld) => mapKeys(cfg, (v, was) => (v === '' && isSealed(was) ? was : armed ? seal(v) : v), rawOld);

  // 升级前的自动备份里也有一份配置：一样加密（只动 Key 这几个字段）
  function sealBackups() {
    const root = path.join(dataDir, 'upgrade-backups'); let n = 0, dirs = [];
    try { dirs = fs.readdirSync(root); } catch { return 0; }
    for (const d of dirs) {
      const f = path.join(root, d, 'config.json');
      try {
        const raw = JSON.parse(fs.readFileSync(f, 'utf8')), next = JSON.stringify(mapKeys(raw, seal), null, 2);
        if (next === JSON.stringify(raw, null, 2)) continue;
        fs.writeFileSync(f + '.tmp', next, { mode: 0o600 }); fs.renameSync(f + '.tmp', f); n++;
      } catch { /* 这份没有配置，或者读不了 */ }
    }
    return n;
  }
  return { seal, open, unseal: raw => mapKeys(raw, v => open(v) ?? v), openConfig, sealConfig, sealBackups, armed: () => armed,
    arm() { armed = !!unlock(true); return armed; }, disarm() { armed = false; } };
}
