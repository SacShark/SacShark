// 给更新信息签名（原理见 updatesig.js）。私钥只在作者电脑上，用密码加密；密码每次在弹出的小窗里输入，不落盘、不进日志、不经过助手。
//   node scripts/sign.mjs new      生成钥匙（只做一次）：设一个密码 → 存到 ~/.sacshark-sign/key.json，公钥写进 package.json 的 updateKey
//   node scripts/sign.mjs sign     发版最后一步：输密码，给 site/version.json 签名
//   node scripts/sign.mjs check    核对 site/version.json 的签名（不用密码）
// key.json 要离线备份一份（U 盘）：丢了或者忘了密码，已经装出去的软件就再也收不到自动更新。
// 换钥匙：先用旧钥匙签一个带新公钥的版本，等用户都更新过去，再用新钥匙。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { signFeed, verifyFeed, publicOf, okKey } from '../updatesig.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const FEED = process.env.SACSHARK_SIGN_FEED || path.join(ROOT, 'site', 'version.json'), PKG = process.env.SACSHARK_SIGN_PKG || path.join(ROOT, 'package.json');
const KEY = path.join(process.env.SACSHARK_SIGN_DIR || path.join(os.homedir(), '.sacshark-sign'), 'key.json');
const die = m => { console.error('✗ ' + m); process.exit(1); };
const read = f => JSON.parse(fs.readFileSync(f, 'utf8'));

// 弹窗输密码（Windows）：twice = 设新密码，要输两遍
function ask(title, note, twice) {
  if (process.env.SACSHARK_SIGN_TEST_PASS) return process.env.SACSHARK_SIGN_TEST_PASS;   // 只给自动测试用
  if (process.platform !== 'win32') die('目前只支持在 Windows 上签名');
  const ps = `
Add-Type -AssemblyName System.Windows.Forms,System.Drawing; [Windows.Forms.Application]::EnableVisualStyles()
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$two=$env:SS_TWICE -eq '1'
$f=New-Object Windows.Forms.Form -Property @{Text=$env:SS_TITLE;ClientSize='440,236';StartPosition='CenterScreen';FormBorderStyle='FixedDialog';MaximizeBox=$false;MinimizeBox=$false;TopMost=$true;Font=(New-Object Drawing.Font('Microsoft YaHei UI',10))}
$l=New-Object Windows.Forms.Label -Property @{Text=$env:SS_NOTE;Location='20,16';Size='400,64'}
$a=New-Object Windows.Forms.TextBox -Property @{Location='20,86';Width=400;UseSystemPasswordChar=$true}
$b=New-Object Windows.Forms.TextBox -Property @{Location='20,122';Width=400;UseSystemPasswordChar=$true;Visible=$two}
$e=New-Object Windows.Forms.Label -Property @{Location='20,156';Size='400,24';ForeColor='Firebrick'}
$c=New-Object Windows.Forms.CheckBox -Property @{Text='显示密码';Location='20,192';Size='140,26'}
$c.Add_CheckedChanged({$a.UseSystemPasswordChar=-not $c.Checked;$b.UseSystemPasswordChar=-not $c.Checked})
$ok=New-Object Windows.Forms.Button -Property @{Text='确定';Location='228,188';Size='92,32'}
$no=New-Object Windows.Forms.Button -Property @{Text='取消';Location='328,188';Size='92,32';DialogResult='Cancel'}
$ok.Add_Click({ if($two -and $a.Text.Length -lt 12){$e.Text='至少 12 个字符'}elseif($two -and $a.Text -cne $b.Text){$e.Text='两次输入的不一样'}elseif(!$a.Text){$e.Text='请输入密码'}else{$f.DialogResult='OK'} })
$f.AcceptButton=$ok;$f.CancelButton=$no;$f.Controls.AddRange(@($l,$a,$b,$e,$c,$ok,$no));$f.Add_Shown({$f.Activate();$a.Focus()})
if($f.ShowDialog() -eq 'OK'){[Console]::Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($a.Text)))}else{exit 3}`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')],
    { encoding: 'utf8', env: { ...process.env, SS_TITLE: title, SS_NOTE: note, SS_TWICE: twice ? '1' : '' }, timeout: 30 * 60e3 });
  if (r.status !== 0 || !r.stdout) die('已取消');
  return Buffer.from(r.stdout.trim(), 'base64').toString('utf8');
}
const derive = (pass, salt) => crypto.scryptSync(pass.normalize('NFKC'), salt, 32, { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 2 ** 20 });   // 故意慢：文件被拿走也很难猜密码
function lock(priv, pass) {
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', derive(pass, salt), iv);
  const data = Buffer.concat([c.update(priv.export({ format: 'der', type: 'pkcs8' })), c.final(), c.getAuthTag()]);
  return { v: 1, use: 'SacShark update signing key', pub: publicOf(priv), kdf: 'scrypt-17-8-1', salt: salt.toString('base64'), iv: iv.toString('base64'), data: data.toString('base64') };
}
function unlock(k, pass) {
  const b = Buffer.from(k.data, 'base64'), d = crypto.createDecipheriv('aes-256-gcm', derive(pass, Buffer.from(k.salt, 'base64')), Buffer.from(k.iv, 'base64'));
  d.setAuthTag(b.subarray(-16));
  try { return crypto.createPrivateKey({ key: Buffer.concat([d.update(b.subarray(0, -16)), d.final()]), format: 'der', type: 'pkcs8' }); } catch { return null; }
}

const cmd = process.argv[2];
if (cmd === 'new') {
  if (fs.existsSync(KEY)) die(`已经有钥匙了：${KEY}。要换钥匙先看本文件开头的说明`);
  const pass = ask('SacShark 更新签名', '给更新签名的钥匙设一个密码，以后每次发新版要输入。\n至少 12 个字符，下面两格填同一个。请存进密码管理器：忘了密码，这把钥匙就作废了。', true);
  if (pass.length < 12) die('密码至少 12 个字符');
  const { privateKey } = crypto.generateKeyPairSync('ed25519'), k = lock(privateKey, pass);
  if (publicOf(unlock(k, pass)) !== k.pub) die('自检没通过，没有保存');
  fs.mkdirSync(path.dirname(KEY), { recursive: true, mode: 0o700 });
  fs.writeFileSync(KEY, JSON.stringify(k, null, 1), { mode: 0o600, flag: 'wx' });
  const s = fs.readFileSync(PKG, 'utf8'), n = s.replace(/("updateKey":\s*")[^"]*"/, (_, a) => `${a}${k.pub}"`);
  if (n === s) die('package.json 里没找到 updateKey，公钥是 ' + k.pub);
  fs.writeFileSync(PKG, n);
  console.log(`✓ 钥匙已生成：${KEY}\n  公钥已写进 package.json：${k.pub}\n  请把 key.json 复制一份到 U 盘离线保存`);
} else if (cmd === 'sign') {
  if (!fs.existsSync(KEY)) die(`没有钥匙：${KEY}`);
  const k = read(KEY), feed = read(FEED), want = read(PKG).updateKey;
  if (k.pub !== want) die('这把钥匙和 package.json 里的公钥对不上，签了用户也不认');
  for (const [p, a] of Object.entries(feed.app || {})) if (!/^[0-9a-f]{64}$/.test(a.manifestSha || '')) die(`${p} 没有文件清单的校验值，先跑 scripts/site-feed.mjs`);
  const priv = unlock(k, ask('SacShark 更新签名', `正在给 ${feed.version} 版签名。\n不是你要发新版的话，请点取消。`, false));
  if (!priv) die('密码不对');
  const out = signFeed(feed, priv);
  if (!verifyFeed(out, want)) die('签完核对没通过');
  fs.writeFileSync(FEED, JSON.stringify(out, null, 2) + '\n');
  console.log(`✓ ${feed.version} 已签名`);
} else if (cmd === 'check') {
  const key = read(PKG).updateKey, feed = read(FEED);
  if (!okKey(key)) die('package.json 里还没有公钥（updateKey）');
  if (!verifyFeed(feed, key)) die(`site/version.json（${feed.version}）${feed.sig ? '签名不对，改过内容要重新签' : '没有签名'}：node scripts/sign.mjs sign`);
  console.log(`✓ site/version.json（${feed.version}）签名正确`);
} else { console.error('用法：node scripts/sign.mjs new | sign | check'); process.exit(1); }
