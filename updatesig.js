// 更新信息的数字签名（Ed25519）：更新信息（官网的 version.json）和程序文件放在同一处，只核对校验值防不住"整套一起被换掉"。
// 所以发版时用一把只在作者手里的私钥给更新信息签名，软件里只放公钥（package.json 的 updateKey），签名不对就不更新。
//   更新信息（签名）→ 里面写着文件清单和安装包的 sha256 → 清单里写着每个程序文件的 sha256，一环扣一环。
// 签名和核对都用这一份代码；生成钥匙、签名见 scripts/sign.mjs。
import crypto from 'node:crypto';

const TAG = 'sacshark-update-v1\n';   // 说明这个签名是干什么用的：别处签的东西拿来冒充不了
// 排好序再转成文字：空格、换行、字段顺序不影响签名
const canon = v => (Array.isArray(v) ? `[${v.map(canon).join(',')}]`
  : v && typeof v === 'object' ? `{${Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}` : JSON.stringify(v ?? null));
const bytes = feed => { const { sig, ...rest } = feed; return Buffer.from(TAG + canon(rest)); };

export const okKey = k => typeof k === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(k);
const pub = k => crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(k, 'base64')]), format: 'der', type: 'spki' });
export const publicOf = priv => crypto.createPublicKey(priv).export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');

export function verifyFeed(feed, key) {
  try { return !!feed && typeof feed === 'object' && okKey(key) && typeof feed.sig === 'string' && crypto.verify(null, bytes(feed), pub(key), Buffer.from(feed.sig, 'base64')); }
  catch { return false; }
}
export const signFeed = (feed, priv) => ({ ...feed, sig: crypto.sign(null, bytes(feed), priv).toString('base64') });
