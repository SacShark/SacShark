// 旗舰模型（Claude Fable）：比平时的主模型贵得多（API 单价是 Opus 的 2 倍，2026-12-15 查官网；订阅里另有每周额度），
// 所以只由用户来开：主界面说「用 Fable 做…」只管那一件，做完换回；会话里在模型菜单选了才一直用。助手自己不会用，也拦下它派用 Fable 的子任务。
import { tr } from './i18n.js';

export const isFlagship = m => /fable/i.test(String(m || ''));
export const flagshipOf = s => (s?.models || []).find(isFlagship) || '';   // 当前服务商的旗舰模型名，没有就是空

// 这句话是不是在要求「用 Fable 来做这件事」。问价格、问能不能用、说别用，都不算
const NAME = '(?:claude\\s*)?fable(?:\\s*5(?:\\.\\d)?)?';
const WANT = new RegExp(`(?:用|让|叫|请|派|找|换成?|切到|改成)\\s*(?:一下)?\\s*${NAME}|\\b(?:use|using|with|ask|let|have|try|switch to|via)\\s+${NAME}\\b`, 'i');
const DONT = new RegExp(`(?:(?<![能可要])不|别|不要|不用|不想|不必|无需|没必要|禁止)\\s*(?:再|要|想|能|可以)?\\s*(?:用|让|叫|请|派|找|换成?|切到|改成)\\s*${NAME}|(?:不用|别用|不要)\\s*${NAME}|\\b(?:don'?t|do not|without|stop|not|never)\\s+(?:\\w+\\s+)?${NAME}\\b`, 'i');
const ABOUT = new RegExp(`${NAME}\\s*(?:模型)?\\s*(?:要|得|会|能|可以)?\\s*(?:多少钱|贵|收费|扣|是什么|怎么样|的?额度|还剩|吗|么|行不行|了吗)|(?:能|可以|能不能|可不可以|能否)\\s*用\\s*${NAME}\\s*(?:模型)?\\s*[了吗么?？。.!！]*$|(?:how much|what is|what's|is there|can i|do you)\\b.*${NAME}\\s*\\??$|${NAME}\\s+(?:cost|price|limit|quota|usage)`, 'i');
export function wantsFlagship(text) {
  const t = String(text || '');
  return WANT.test(t) && !DONT.test(t) && !ABOUT.test(t);
}

// 去掉「用 Fable」这几个字，只留要做的事。去掉后没剩什么（"换成 Fable"）就原样返回
export function dropFlagship(text) {
  const t = String(text || ''), s = t.replace(new RegExp(`(?:${WANT.source})(?:\\s+to\\b)?`, 'i'), ' ').replace(/^[\s,，、:：]+(?:to\s+)?/i, '').replace(/ {2,}/g, ' ').trim();
  return s.length >= 3 ? s : t;
}

// 订阅里 Fable 单独的每周额度（Claude Code 的 /usage 用的同一份数据）。接口标着实验性，拿不到就当没有
let use = null;   // { pct, resetsAt, at }
export const flagshipUse = () => use;
export async function refreshFlagshipUse(q) {
  const f = q?.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
  if (!f) return null;
  try {
    const u = await Promise.race([f.call(q), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 8000))]);
    const rl = u?.rate_limits;
    const row = (rl?.model_scoped || []).find(x => isFlagship(x.display_name));
    const alt = (rl?.limits || []).find(x => isFlagship(x?.scope?.model?.display_name));
    const pct = row?.utilization ?? alt?.percent;
    if (pct == null) return null;
    use = { pct: Math.round(pct), resetsAt: row?.resets_at || alt?.resets_at || null, at: Date.now() };
    return use;
  } catch { return null; }
}
export function flagshipUseText(u = use) {
  if (!u) return '';
  const d = u.resetsAt ? new Date(u.resetsAt) : null;
  const day = d && !isNaN(d) ? d : null;
  return tr(`Fable 本周额度已用 ${u.pct}%${day ? `，${day.getMonth() + 1} 月 ${day.getDate()} 日重置` : ''}。`, `Fable weekly limit: ${u.pct}% used${day ? `, resets ${day.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}` : ''}.`);
}
