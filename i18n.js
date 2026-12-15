// 界面语言：zh / en。服务端各处用 tr('中文', 'English') 取当前语言的文字（没给英文就用中文）。
// 语言存在 config.json 的 lang 里；没选过就跟系统语言（中文系统 → zh，其它 → en）。loadConfig() 每次读到都会 setLang。
// 页面：送出去时把 {{APP}} 换成产品名；把 <html lang="zh"> 换成 <html lang="en" data-lang="en">，页面脚本据此用 L('中文','English') 和 data-en 属性。
// 语音识别语言另存在 asrLang（auto / zh / en / ja / ko / yue），默认也跟系统。
import fs from 'node:fs';
import { APP_NAME } from './brand.js';

let cur = 'zh';
export function setLang(l) { cur = l === 'en' ? 'en' : 'zh'; }
export function lang() { return cur; }
export const tr = (zh, en) => (cur === 'en' && en != null ? en : zh);

function sysLocale() {
  const env = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || '';
  let l = '';
  try { l = Intl.DateTimeFormat().resolvedOptions().locale || ''; } catch { /* ignore */ }
  return String(env && !/^(C|POSIX)(\.|$)/.test(env) ? env : l).toLowerCase().replace('_', '-');
}
// 系统是中文（简繁都算）→ zh，其它一律 en
export function systemLang() { return sysLocale().startsWith('zh') ? 'zh' : 'en'; }
// 语音识别默认语言：跟系统；粤语地区给 yue，日韩给 ja/ko，其它中文 zh，剩下 en
export function systemAsrLang() {
  const l = sysLocale();
  if (/^zh-(hk|mo)|^yue/.test(l)) return 'yue';
  if (l.startsWith('zh')) return 'zh';
  if (l.startsWith('ja')) return 'ja';
  if (l.startsWith('ko')) return 'ko';
  return 'en';
}
export const ASR_LANGS = ['auto', 'zh', 'en', 'ja', 'ko', 'yue'];

// 送页面：英文时把 <html lang="zh…"> 换掉，页面脚本就知道用英文
export function sendPage(res, file) {
  let s = fs.readFileSync(file, 'utf8').replaceAll('{{APP}}', APP_NAME);
  if (cur === 'en') s = s.replace(/<html lang="zh(-CN)?">/, '<html lang="en" data-lang="en">');
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(s);
}
