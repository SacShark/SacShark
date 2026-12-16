// 模型供应商（"后端"）：用户自己的 Claude Code 订阅、Anthropic API、DeepSeek、中转站。
// 每个供应商决定：要不要 Key、请求发到哪、启动 Claude Code 时给哪些环境变量、有哪些模型。
// 订阅登录的凭据只由官方 Claude Code 自己保管，这里从不读取、保存或转发。

import { execFile } from 'node:child_process';
import { probeCodex } from './engines/codex.js';
import { ownCodex } from './codexlogin.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { tr } from './i18n.js';

const IS_WIN = process.platform === 'win32';

// 「自动」：不指定模型，按任务难度在各免费平台里挑（switchboard.js 的 TIERS）。只有 pool 平台能选
export const AUTO = 'sacshark-auto';

export const PROVIDERS = {
  'claude-code': {
    usageLink: 'https://claude.ai/settings/usage',   // 「管理」按钮：用量 / 余额页
    engine: 'claude',
    subscription: true,
    // label / desc 用 getter：每次读都按当前界面语言
    get label() { return tr('本机 Claude Code', 'Claude Code on this computer'); },
    get desc() { return tr('用本机已登录的官方 Claude Code，用量计入你的订阅，无需 Key。需要 Claude Pro / Max 等订阅，免费账号不可用。', 'Uses the official Claude Code signed in on this computer; usage counts toward your subscription, no key needed. Requires Claude Pro / Max or similar; free accounts aren\'t supported.'); },
    needsKey: false,
    models: ['opus', 'sonnet', 'haiku', 'fable'],   // fable 是旗舰，只由用户来开，见 flagship.js
    defaultModel: 'opus',
    frontSec: '1',   // 前台用 Sonnet，同 Anthropic API
  },
  anthropic: {
    get keyHow() { return tr('获取 Key：\n① 点上面的「获取 Key」，打开 Anthropic 控制台并登录\n② 在「API Keys」页点「Create Key」，起个名字，复制 Key 粘贴到下面（Key 只显示这一次）\n③ 要先在「Billing」里充值，才能开始调用', 'Get a key:\n1. Click "Get a key" above to open the Anthropic Console and sign in\n2. On the "API Keys" page click "Create Key", name it, then copy and paste it below (it is only shown once)\n3. Add credit under "Billing" before you can make calls'); },
    usageLink: 'https://console.anthropic.com/usage',   // 「管理」按钮：用量 / 余额页
    engine: 'claude',
    label: 'Anthropic API',
    get desc() { return tr('Anthropic 官方 API，按用量计费。', 'The official Anthropic API, billed by usage.'); },
    needsKey: true,
    baseUrl: 'https://api.anthropic.com',
    authType: 'x-api-key',
    keyHint: 'sk-ant-...',
    keyLink: 'https://console.anthropic.com/settings/keys',
    models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'],
    defaultModel: 'claude-opus-5-5',
    smallModel: 'claude-haiku-5-5',
    frontModel: 'claude-sonnet-5-5',   // 前台快回复：sonnet 和 haiku 一样快、判断更稳（和订阅模式一致）
    frontSec: '0.6~1.2',
    listModels: true,
  },
  deepseek: {
    get keyHow() { return tr('获取 Key：\n① 点上面的「获取 Key」，打开 DeepSeek 开放平台，用手机号登录\n② 在「API keys」页点「创建 API key」，复制后粘贴到下面（Key 只显示这一次）\n③ 余额不足时在「充值」页充值', 'Get a key:\n1. Click "Get a key" above to open the DeepSeek platform and sign in\n2. On the "API keys" page click "Create API key", then copy and paste it below (it is only shown once)\n3. Top up under "Top up" when the balance runs low'); },
    usageLink: 'https://platform.deepseek.com/usage',   // 「管理」按钮：用量 / 余额页
    engine: 'claude',
    label: 'DeepSeek',
    get desc() { return tr('国内直连，按用量计费，价格低。复杂任务效果略逊于 Claude。', 'Billed by usage at a low price. Less capable than Claude on complex tasks.'); },
    get free() { return tr('官网未注明注册赠送额度，价格较低（2026-12 核实）', ''); },
    signup: 'https://platform.deepseek.com',
    needsKey: true,
    baseUrl: 'https://api.deepseek.com/anthropic',
    authType: 'bearer',
    keyHint: 'sk-...',
    keyLink: 'https://platform.deepseek.com/api_keys',
    // 2026-12-14 用 Key 查模型列表只有这两个；实测前台判断 flash 约 0.8 秒，pro 约 1.5 秒
    models: ['deepseek-flash[1m]', 'deepseek-v4-pro[1m]'],
    strictModels: true,
    effortLevels: ['low', 'high', 'max'], // 模型列表接口 effort.supported_levels
    defaultModel: 'deepseek-flash[1m]',
    smallModel: 'deepseek-flash',
    frontModel: 'deepseek-flash',
    get badge() { return tr('最快 · 价格低', 'Fastest · low cost'); },
    frontSec: '1',
    // DeepSeek 官方文档给 Claude Code 的设置：上下文 100 万，按 78 万压缩；它自己会自动缓存，不认 1 小时缓存设置
    env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '786432' },
    noCacheTtl: true,
    testModel: 'deepseek-flash',
    subagentSmall: true,
  },
  // 以下两家都是官方文档给 Claude Code 的接法（Anthropic 兼容接口），2026-12 核对过
  kimi: {
    cnOnly: ['China site', "Connects to Kimi's China site (platform.kimi.com). Accounts and keys from the international site (platform.kimi.ai) are separate and don't work here."],   // 只限中国大陆账号：英文界面排到最后、标明原因（2026-12-16 看过各家注册页和实名文档）
    noWebSearch: true,   // 2026-12 实测：接口会忽略网页搜索工具，模型凭记忆作答（DeepSeek 支持）
    get keyHow() { return tr('获取 Key：\n① 点上面的「获取 Key」，打开 Kimi 开放平台，用手机号登录\n② 在「API Key 管理」页点「新建」，复制后粘贴到下面\n③ 在「充值」页充值 1 元，可领 15 元代金券', 'Get a key:\n1. Click "Get a key" above to open the Kimi platform and sign in\n2. On the "API Keys" page click "Create", then copy and paste it below\n3. Top up under "Recharge" if needed'); },
    usageLink: 'https://platform.kimi.com/console/fee-detail',   // 「管理」按钮：用量 / 余额页
    engine: 'claude',
    get label() { return tr('Kimi（月之暗面）', 'Kimi (Moonshot)'); },
    get desc() { return tr('国内直连，按用量计费。', 'Billed by usage.'); },
    get free() { return tr('用中国大陆手机号注册，充值 1 元即送 15 元代金券（有效期 3 个月，2026-12）。没充值的新账号请求频率上限很低（实测每分钟三四次就会被限流），任务多时会变慢；充值后会提升档位（以官网为准）', ''); },
    needsKey: true,
    baseUrl: 'https://api.moonshot.cn/anthropic',
    authType: 'bearer',
    keyHint: 'sk-...',
    keyLink: 'https://platform.kimi.com/console/api-keys',
    signup: 'https://platform.kimi.com',
    // 2026-12-14 用 Key 查模型列表：kimi-k3、kimi-k3.1-pro（都强制思考，关不掉）。
    // 实测前台判断 k3 约 2.5 秒、k3.1-pro 约 4 秒，所以前台和零碎小步骤用 k3，后台主模型用更强的 k3.1-pro。
    models: ['kimi-k3.1-pro[1m]', 'kimi-k3[1m]'],
    strictModels: true,
    effortLevels: ['low', 'high', 'max'], // 模型列表接口 reasoning.effort.valid
    defaultModel: 'kimi-k3.1-pro[1m]',
    smallModel: 'kimi-k3',
    frontModel: 'kimi-k3',
    get badge() { return tr('充值 1 元得 15 元红包', ''); },
    frontSec: '1.5~2',
    env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '786432' },
    testModel: 'kimi-k3',
    subagentSmall: true,
  },
  bailian: {
    cnOnly: ['Chinese ID required', "Connects to Alibaba Cloud's China site, which verifies individuals with a Chinese ID card or a verified Alipay account. Keys from the international site (alibabacloud.com) don't work here."],
    // pool：参加免费额度接力（switchboard.js）；short：提示里的短名；joinOff：默认不参加，要用户确认开了「用完即停」
    // quota：每个模型赠送多少 token，switchboard.js 自己记账，快到了就换下一个，不等平台扣费
    pool: true, joinOff: true, quota: 1e6, get short() { return tr('百炼', 'Model Studio'); },
    noWebSearch: true,   // 2026-12 实测：接口会忽略网页搜索工具，模型凭记忆作答（DeepSeek 支持）
    usageLink: 'https://bailian.console.aliyun.com/cn-beijing/costing-balance/free-quota',   // 「管理」按钮：用量 / 余额页
    engine: 'claude',
    get label() { return tr('通义千问（阿里云百炼）', 'Qwen (Alibaba Cloud Model Studio)'); },
    get desc() { return tr('国内直连，有千问、GLM、DeepSeek、Kimi 等模型。每个模型赠送约 100 万 Token，90 天内有效。', 'Uses an Alibaba Cloud Model Studio pay-as-you-go API key.'); },
    get free() { return tr('部分模型不提供赠送额度（2026-12 官网）', ''); },
    get warn() { return tr('需先完成阿里云实名认证（账号中心按提示操作，几分钟），否则调用会失败，也领不到免费额度。', 'Complete Alibaba Cloud real-name verification first (a few minutes in the account center); unverified accounts can\'t call models and get no free quota.'); },
    get keyHow() { return tr('获取 Key：\n① 点上面的「获取 Key」，打开百炼控制台并登录（还没实名认证的，先按页面提示完成实名认证）\n② 在「API Key 管理」页点右上角的「创建API-KEY」，创建后立即复制（只显示这一次），粘贴到下面\n防止扣费：点这一项右上角的「管理」打开免费额度页，点「批量设置」，勾选「全选」，再点「批量开启」并确认。', 'Get a key:\n1. Click "Get a key" above to open the Model Studio console and sign in\n2. On the API Key page, click 创建API-KEY (create) at the top right, copy the key right away (it is shown only once) and paste it below\nTo avoid charges: click "Manage" on this option to open the free-quota page, then 批量设置 → 全选 → 批量开启 (batch settings → select all → turn on) and confirm.'); },
    needsKey: true,
    baseUrl: 'https://dashscope.aliyuncs.com/apps/anthropic',
    authType: 'bearer',
    keyHint: 'sk-...',
    keyLink: 'https://bailian.console.aliyun.com/cn-beijing/settings/api-key',   // 2026-12-16 实测能直达（以前的链接常进不去）
    signup: 'https://bailian.console.aliyun.com',
    // 只用有免费额度的模型（2026-12-14 用户百炼控制台「免费额度」列表，每个模型 100 万 token、90 天）。
    // 2026-12-14 走实际路径实测（工具瘦身后每次请求约 5.5~8.6K token）：
    //   后台小任务全部做对：deepseek-v4.1-flash 6 秒、glm-5.4/glm-5.3/qwen3.8-flash 9~10 秒、qwen4-max 10 秒、deepseek-v4-pro 14 秒、
    //   qwen3.8-2.4t 16 秒、qwen3.8-max 18 秒、MiniMax-M2.5 19 秒、kimi-k3.1-pro 28 秒；
    //   前台（low 档）qwen3.8-flash、qwen3.8-27b 4 题全对 1.1~2.1 秒；glm-5.4、deepseek-v4.1-flash、qwen3.5/4-35b 都把「查天气」判成闲聊。
    //   qwen3.7-plus 完全不走缓存（同样的开头每次都按原价算），不用。
    // 列表顺序 = 免费额度用完后自动换模型的顺序（见 switchboard.js）
    models: ['qwen4-max', 'glm-5.4', 'qwen3.8-max', 'deepseek-v4-pro-0813', 'glm-5.3', 'qwen3.8-2.4t-a95b', 'kimi-k3.1-pro', 'MiniMax-M2.5', 'deepseek-v4.1-flash', 'qwen3.8-flash'],
    frontModels: ['qwen3.8-flash', 'qwen3.8-27b', 'qwen4-max'],   // 前台额度用完时按这个顺序换
    strictModels: true,
    get freeOnly() { return tr('默认只用有免费额度的模型，一个用完自动换下一个。某个模型快用到 100 万 Token 时会提前更换（仅统计本软件的用量）。剩余额度见', 'By default only models with free quota are used, switching to the next when one runs out. A model is swapped out just before it reaches 1M tokens (only usage from this app is counted). Remaining quota: see the'); },
    effortLevels: ['low', 'high'], // 2026-12-15 实测接受 output_config.effort
    defaultModel: AUTO,
    smallModel: 'qwen3.8-flash',
    frontModel: 'qwen3.8-flash',
    testModel: 'qwen3.8-flash',
    get badge() { return tr('免费备选 · 注意扣费', 'Free quota'); },   // 用完不会自动停，要用户自己在控制台开
    frontSec: '1~2',
  },
  // 魔搭社区 API-Inference（阿里）：每天发 250 魔粒，按「次」扣（轻量 0.5 / 主流 1 / 旗舰 2），不按 token。
  // Anthropic 兼容接口，官方标注 beta（modelscope.cn/docs/model-service/API-Inference/intro，2026-12-15 核对）
  modelscope: {
    cnOnly: ['Chinese ID required', 'Free credits require linking an Alibaba Cloud account verified with a Chinese ID card or a verified Alipay account.'],
    pool: true, dailyCredit: true, get dailyHint() { return tr('当天登录过魔搭网页才会发', 'granted only after you sign in to its site that day'); }, oneAtATime: true, creditUrl: 'https://modelscope.cn/openapi/v1/magicubes/balance', get short() { return tr('魔搭', 'ModelScope'); },
    noWebSearch: true,
    usageLink: 'https://modelscope.cn/magicube/usage',   // 「管理」按钮：魔粒余额
    engine: 'claude',
    get label() { return tr('魔搭社区（ModelScope）', 'ModelScope'); },
    get desc() { return tr('国内直连。每天赠送 250 魔粒，按调用次数扣除，与字数无关，适合长期使用。整理一份表格约消耗 7～18 魔粒。', 'Open models paid for with free daily credits, charged per request.'); },
    get free() { return tr('每次调用扣 1～2 魔粒。官方说明：供个人体验，高峰期可能限流（2026-12 官网）', ''); },
    get warn() { return tr('每天登录一次魔搭网页后发放额度，当天有效。首次使用需绑定已实名的阿里云账号并验证邮箱。', 'Daily credits are granted only after you sign in to the ModelScope site that day, and expire the same day. First-time setup also requires a real-name-verified Alibaba Cloud account and a verified email.'); },
    get keyHow() { return tr('获取 Key：\n① 点上面的「获取 Key」，登录魔搭，新建并复制「访问令牌」（ms- 开头），粘贴到下面\n② 在「账号设置」里绑定已实名的阿里云账号，授权时全部勾选\n③ 在「账号设置」里填写并验证邮箱，否则不能使用魔粒', 'Get a key:\n1. Click "Get a key" above, sign in to ModelScope, create an access token (starts with ms-) and paste it below\n2. In account settings, link a real-name-verified Alibaba Cloud account\n3. Verify your email in account settings; credits can\'t be used without it'); },
    needsKey: true,
    baseUrl: 'https://api-inference.modelscope.cn',
    authType: 'bearer',
    keyHint: 'ms-...',
    keyLink: 'https://modelscope.cn/my/myaccesstoken',
    signup: 'https://modelscope.cn',
    // 2026-12-15 用真 Key 实测（整理两个月的乱表格，答案自动核对）：Qwen3.8-27B 23~32 秒、扣 7 魔粒；DeepSeek-V4-Pro-0813 26 秒、10；
    // Qwen4-35B 40 秒、12；Flash-Next 38 秒、18。每次扣：27B、35B 是 1，V4-Pro、Flash-Next 是 2。
    // 不放进来的：Hy4-FP8 / MiniMax-M3.1-Flash 会返回空白；Xing4.0、Intern-S2 做不完；DeepSeek-V4.1-Flash 各版常 429；
    // Kimi-K3.1-Pro、GLM-5.2/5.3、MiniMax-M3 等目录里有但报「has no provider supported」
    models: ['Qwen/Qwen3.8-27B', 'deepseek-ai/DeepSeek-V4-Pro-0813', 'Qwen/Qwen4-35B-A3B', 'Qwen/Qwen3.8-Flash-Next'],
    strictModels: true,
    effortLevels: ['low', 'high'],
    defaultModel: AUTO,
    smallModel: 'Qwen/Qwen4-35B-A3B',
    frontModel: 'Qwen/Qwen4-35B-A3B',
    testModel: 'Qwen/Qwen4-35B-A3B',
    frontSec: '1~2',
    get badge() { return tr('免费首选 · 每日赠送', 'Daily free credits'); },
  },
  // 腾讯云 TokenHub：每个语言模型送 100 万 token、领取起 1 年；没开后付费时用完就停（cloud.tencent.com/document/product/1823/130053，2026-12-07 版）
  tokenhub: {
    cnOnly: ['Chinese ID required', "Connects to Tencent Cloud's China site, which verifies mainland China ID cards and Hong Kong, Macau and Taiwan travel permits. Foreign passports aren't accepted."],
    pool: true, get short() { return tr('腾讯云', 'TokenHub'); },
    noWebSearch: true,
    usageLink: 'https://console.cloud.tencent.com/tokenhub/models',
    engine: 'claude',
    get label() { return tr('腾讯云 TokenHub', 'Tencent Cloud TokenHub'); },
    get desc() { return tr('国内直连，免费模型中效果最好。十余个模型各赠送 100 万 Token，约可完成数十项中等难度的任务，用完不再补充。', 'One key for DeepSeek, MiniMax, Kimi, GLM and more.'); },
    get free() { return tr('领取后 1 年有效，用完一个模型自动换下一个。领取活动到 2026 年 12 月 31 日，之后以官网为准', ''); },
    get warn() { return tr('需先完成腾讯云实名认证并开通 TokenHub。请勿开启「后付费」，这样额度用完后自动停止，不会扣费。', 'Complete Tencent Cloud real-name verification and activate TokenHub first. To stay on the free quota, don\'t turn on pay-as-you-go.'); },
    get keyHow() { return tr('获取 Key：\n① 点上面的「获取 Key」，登录腾讯云，按提示实名认证并开通 TokenHub\n② 新建一个 API Key，「可访问范围」选全部模型，复制后粘贴到下面\n③ 在「模型广场」右上角点「新用户福利免费体验」领取额度（未领取时，首次调用会自动领取）', 'Get a key:\n1. Click "Get a key" above, sign in to Tencent Cloud, verify your identity and activate TokenHub\n2. Create an API key with access to all models and paste it below\n3. Claim the free quota from the model marketplace (or it\'s claimed automatically on first use)'); },
    needsKey: true,
    baseUrl: 'https://tokenhub.tencentmaas.com',
    authType: 'bearer',
    keyHint: 'sk-...',
    keyLink: 'https://console.cloud.tencent.com/tokenhub/apikey',
    signup: 'https://console.cloud.tencent.com/tokenhub',
    // 每个模型各有 100 万 token、互不占用（控制台核对过），所以多放几个，用完按这个顺序自动换（switchboard.js）。缓存命中的也算额度。
    // 2026-12-15 用真 Key 实测同一道题的用时：1214 版 17~27 秒、step-5 20~27、minimax-m4 30~39、m3.1-flash 44、v4-pro 59~71、
    // mimo-pro 68、kimi 77、mimo-flash 87、glm-5.3 102，全部做对。step-5 留给前台用（判断 6/6 对、约 1.4 秒；1017 版 5/6），额度分开，所以排最后。
    // 不放进来的：hy4 没回应；glm-5.4 一个小任务 25 步、30 万 token；glm-5.3-flash 反复检查收不了尾
    models: ['deepseek-v4.1-flash-1214', 'minimax-m4', 'deepseek-v4-pro-0813', 'kimi-k3.1-pro', 'minimax-m3.1-flash', 'mimo-v2.6-pro', 'mimo-v2.6-flash', 'glm-5.3', 'deepseek-v4.1-flash-1017', 'hy4-flash', 'step-5'],
    frontModels: ['step-5', 'deepseek-v4.1-flash-1017', 'hy4-flash'],   // 前台额度用完时按这个顺序换
    strictModels: true,
    effortLevels: ['low', 'high'],
    defaultModel: AUTO,
    smallModel: 'step-5',
    frontModel: 'step-5',
    testModel: 'step-5',
    frontSec: '1~2',
    get badge() { return tr('免费首选 · 效果最好', 'Free quota'); },
  },
  // 智谱官方给 Claude Code 的接法（Anthropic 兼容接口，docs.bigmodel.cn，2026-12 核对）。
  // 2026-12-15 用新注册（没充值）的 Key 实测：glm-4-flash 免费可用，前台判断 1.4~3.7 秒、全对；
  // glm-4.7-flash 也免费，但一直报 529「访问量过大」；glm-5.x / 4.7 等没充值报 1113「余额不足」，且 5.x 思考关不掉。
  // 两个 flash 都不在模型列表接口里，但能直接调用。
  zhipu: {
    cnOnly: ['China site', "Connects to Zhipu's China site (bigmodel.cn). Accounts and keys from the international site (z.ai) are separate and don't work here."],
    get keyHow() { return tr('获取 Key：\n① 点上面的「获取 Key」，打开智谱开放平台并登录\n② 在「API Keys」页点「添加新的 API Key」，复制后粘贴到下面\n③ 免费模型不用充值；要用 GLM-5 系列再到右上角「费用中心」充值', 'Get a key:\n1. Click "Get a key" above to open the Zhipu platform and sign in\n2. On the "API Keys" page click "Add API Key", then copy and paste it below\n3. The free models need no top-up; add credit under "Billing" to use GLM-5'); },
    usageLink: 'https://bigmodel.cn/finance/overview',   // 「管理」按钮：用量 / 余额页
    engine: 'claude',
    get label() { return tr('智谱 GLM（智谱开放平台）', 'Zhipu GLM (BigModel)'); },
    get desc() { return tr('国内直连，按用量计费。', 'Billed by usage.'); },
    get free() { return tr('GLM-4-Flash 免费调用（实测可用）；GLM-4.7-Flash 也免费，但高峰期经常繁忙。后台主模型 GLM-5.4 需要充值（2026-12 实测）', ''); },
    needsKey: true,
    baseUrl: 'https://open.bigmodel.cn/api/anthropic',
    authType: 'bearer',
    get keyHint() { return tr('形如 abc123….XyZ（不是 sk- 开头）', 'Looks like abc123….XyZ (does not start with sk-)'); },
    keyLink: 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys',
    signup: 'https://bigmodel.cn',
    models: ['glm-5.4', 'glm-5.1', 'glm-4-flash', 'glm-4.7-flash'],
    strictModels: true,
    effortLevels: ['low', 'high', 'max'], // glm-5.x 报错原文「请使用 low、high 或 max」；glm-4-flash 不思考，忽略这个参数
    defaultModel: 'glm-5.4',
    smallModel: 'glm-4-flash',
    frontModel: 'glm-4-flash',
    testModel: 'glm-4-flash',
    // 2026-12-15 实测：glm-4-flash 不会调用工具，后台干不了活（让它建文件，它只回一句话）；glm-4.7-flash 能干活但常报 529，一次小任务 149 秒
    get badge() { return tr('免费模型仅支持聊天，执行任务需充值', 'Free models can only chat; tasks need credit'); },
    frontSec: '2~4',
    subagentSmall: true,
  },
  relay: {
    get keyHow() { return tr('Key 和地址在哪：在你购买中转站服务的网站后台，Key 一般在「令牌」或「API Key」页面创建；地址看那家的使用说明（通常形如 https://xxx.com）。', 'Where to find them: in the dashboard of the relay service you signed up for. The key is usually created under "Tokens" or "API Keys"; the URL is in its usage guide (usually like https://xxx.com).'); },
    engine: 'claude',
    get label() { return tr('中转站', 'API relay'); },
    get desc() { return tr('任何兼容 Anthropic 接口的中转站都可以，填地址和 Key。', 'Any Anthropic-compatible relay: enter its URL and key.'); },
    needsKey: true,
    needsBaseUrl: true,
    keyHint: 'sk-...',
    models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-opus-5'],
    defaultModel: 'claude-opus-5-5',
    listModels: true,
    detectAuth: true, // 中转站认证方式不统一，两种都试
  },
  codex: {
    usageLink: 'https://chatgpt.com/codex/settings/usage',   // 「管理」按钮：用量 / 余额页
    engine: 'codex',
    subscription: true,
    get label() { return tr('本机 Codex', 'Codex on this computer'); },
    get badge() { return tr('', 'Best free option'); },   // 英文界面：装好 Codex、用免费 ChatGPT 账号登录就能用
    get desc() { return tr('使用你的 ChatGPT 账号（支持免费账号，额度有限），由 OpenAI 官方程序 Codex 执行任务。本机已登录 Codex 的可直接使用，无需 Key。', "Uses your ChatGPT account (free accounts are supported, with limited usage) through Codex, OpenAI's official program. If Codex is already signed in on this computer, it's used as is. No key needed."); },
    needsKey: false,
    models: [],
    defaultModel: '',
  },
};

// 显示顺序：本机订阅的两个在前，然后按量付费的
export const PROVIDER_IDS = ['claude-code', 'codex', 'kimi', 'bailian', 'modelscope', 'tokenhub', 'deepseek', 'zhipu', 'anthropic', 'relay'].filter(id => PROVIDERS[id]);

// ---------------------------------------------------------------- 检测本机 Claude Code

function runJson(cmd, args, env, ms = 20000) {
  return new Promise(resolve => {
    execFile(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: ms, env }, (err, stdout) => {
      if (err && !stdout) return resolve(null);
      try { resolve(JSON.parse(String(stdout).trim())); } catch { resolve(null); }
    });
  });
}

function which(name) {
  return new Promise(resolve => {
    execFile(IS_WIN ? 'where.exe' : 'which', [name], { encoding: 'utf8', windowsHide: true, timeout: 8000 }, (err, stdout) => {
      if (err) return resolve(null);
      const first = String(stdout).split(/\r?\n/).map(s => s.trim()).find(Boolean);
      resolve(first || null);
    });
  });
}

// 不让本程序自己的 Claude 相关环境变量影响检测结果
export function cleanEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith('ANTHROPIC_') || k.startsWith('CLAUDE_CODE_') || k === 'CLAUDECODE' || k === 'CLAUDE_CONFIG_DIR') continue;
    env[k] = v;
  }
  return env;
}

async function findClaudeExecutable() {
  const home = os.homedir();
  const candidates = IS_WIN
    ? [path.join(home, '.local', 'bin', 'claude.exe')]
    : [path.join(home, '.local', 'bin', 'claude'), '/usr/local/bin/claude', '/opt/homebrew/bin/claude'];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  const w = await which('claude');
  if (!w) return null;
  // npm 装的在 Windows 上是 claude.cmd，Agent SDK 不能直接用，交给它自带的
  if (IS_WIN && /\.(cmd|bat|ps1)$/i.test(w)) return null;
  return w;
}

// Claude Code 设置文件里有没有把请求指到别的地址（中转站常这么配）。只看这一项，不读里面的 Key。
function claudeSettingsBaseUrl() {
  const dir = path.join(os.homedir(), '.claude');   // 检测时不带 CLAUDE_CONFIG_DIR（见 cleanEnv），所以看默认目录
  for (const f of ['settings.json', 'settings.local.json']) {
    try { const u = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))?.env?.ANTHROPIC_BASE_URL; if (u) return String(u); } catch { /* 没有或读不了 */ }
  }
  return '';
}

let ccCache = { at: 0, value: null };
// 结果：{ installed, path, loggedIn, authMethod, plan, subscription }。只取这几项，不读邮箱等个人信息。
// subscription：确实是用 Claude 订阅登录的官方 Claude Code（不是 API Key、不是中转站、不是 Bedrock/Vertex）。
export async function detectClaudeCode({ fresh = false } = {}) {
  if (!fresh && ccCache.value && Date.now() - ccCache.at < 30000) return ccCache.value;
  const exe = await findClaudeExecutable();
  let value = { installed: false, path: null, loggedIn: false, authMethod: null, plan: null };
  if (exe) {
    const s = await runJson(exe, ['auth', 'status'], cleanEnv());
    value = {
      installed: true, path: exe,
      loggedIn: !!s?.loggedIn,
      authMethod: s?.authMethod || null,
      plan: s?.subscriptionType || null,
    };
    value.subscription = value.loggedIn && value.authMethod === 'claude.ai' && !!value.plan
      && (s?.apiProvider || 'firstParty') === 'firstParty' && !claudeSettingsBaseUrl();
  }
  ccCache = { at: Date.now(), value };
  return value;
}

// ---------------------------------------------------------------- 配置里的供应商信息

// cfg.provider = 当前用的供应商；cfg.providers[id] = { apiKey, baseUrl, authType, model }
export function providerState(cfg, id = cfg.provider) {
  const p = PROVIDERS[id];
  if (!p) return null;
  const saved = cfg.providers?.[id] || {};
  return {
    id, ...p,
    apiKey: saved.apiKey || '',
    baseUrl: saved.baseUrl || p.baseUrl || '',
    authType: saved.authType || p.authType || 'bearer',
    // strictModels：存着的模型已不在列表里（比如换成了有免费额度的模型），就用默认的，免得继续调用会扣费的旧模型
    model: (saved.model && !(p.strictModels && saved.model !== AUTO && !p.models.includes(saved.model))) ? saved.model : p.defaultModel,
    smallModel: saved.smallModel || p.smallModel || '',
    frontModel: saved.frontModel || p.frontModel || '',
    // 中转站：默认不设思考档位；用户让助手打开、测通后才存（/api/provider/tune）
    effortLevels: saved.effortLevels || p.effortLevels,
  };
}

export function isReady(cfg) {
  const s = providerState(cfg);
  if (!s || s.comingSoon) return false;
  if (s.needsKey && !s.apiKey) return false;
  if (s.needsBaseUrl && !s.baseUrl) return false;
  return true;
}

export function maskKey(k) { return k ? `${k.slice(0, 5)}…${k.slice(-4)}` : ''; }

// 用户可能填 https://xx.com、https://xx.com/、https://xx.com/v1，统一成根地址
export function apiRoot(url) {
  return String(url || '').trim().replace(/\/+$/, '').replace(/\/v1$/, '');
}

export function authHeaders(s, both = false) {
  const h = { 'anthropic-version': '2023-06-01' };
  if (both || s.authType !== 'x-api-key') h.Authorization = `Bearer ${s.apiKey}`;
  if (both || s.authType === 'x-api-key') h['x-api-key'] = s.apiKey;
  return h;
}

// 启动 Claude Code 时的环境变量。订阅登录模式下不设任何 ANTHROPIC_* 变量，让官方 Claude Code 用它自己的登录。
export function providerEnv(s, model, { isolatedHome, cacheTtl, compactWindow }) {
  const env = {};
  if (s.subscription) return env; // 本机已登录的 Claude Code / Codex：用用户自己的配置目录（登录、会话都在那里，方便在终端里接管）
  env.ANTHROPIC_BASE_URL = apiRoot(s.baseUrl);
  if (s.authType === 'x-api-key') env.ANTHROPIC_API_KEY = s.apiKey;
  else env.ANTHROPIC_AUTH_TOKEN = s.apiKey;
  const small = s.smallModel || model;
  env.ANTHROPIC_MODEL = model;
  env.ANTHROPIC_DEFAULT_OPUS_MODEL = model;
  env.ANTHROPIC_DEFAULT_SONNET_MODEL = model;
  env.ANTHROPIC_DEFAULT_HAIKU_MODEL = small;
  env.ANTHROPIC_SMALL_FAST_MODEL = small;
  env.CLAUDE_CODE_SUBAGENT_MODEL = s.subagentSmall ? small : '';
  if (!env.CLAUDE_CODE_SUBAGENT_MODEL) delete env.CLAUDE_CODE_SUBAGENT_MODEL;
  env.CLAUDE_CONFIG_DIR = isolatedHome; // API 模式和电脑上其它 Claude Code 的设置隔离
  // 提高缓存命中：Claude Code 每个新会话发一个新的 metadata.user_id，DeepSeek 按它隔离缓存（2026-12 实测：同一份请求换 user_id 就完全不命中），
  // 每开一个会话都要把 1.4 万 token 的开头按原价重算。这里给每台电脑固定一个（由本机数据目录算出的哈希，不含个人信息）。
  // Kimi、百炼实测不受 user_id 影响；Anthropic 官方 API 不动
  if (s.id !== 'anthropic') env.CLAUDE_CODE_EXTRA_BODY = JSON.stringify({ metadata: { user_id: 'sacshark-' + crypto.createHash('sha256').update(String(isolatedHome)).digest('hex').slice(0, 24) } });
  env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = compactWindow;
  if (!s.noCacheTtl) env.CLAUDE_CODE_PROMPT_CACHE_TTL = cacheTtl;
  Object.assign(env, s.env || {});
  // 按量计费的：最多攒到 12.8 万 token 就压缩。DeepSeek、Kimi 官方建议 78 万，但对话越长每次请求越贵（缓存也按量算），对助手的活来说 12.8 万足够
  env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = String(Math.min(Number(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW) || 200000, 128000));
  return env;
}

// 按用量计费的供应商才需要"省钱压缩"、显示花费
export function paysPerToken(s) { return !s?.subscription; }

// ---------------------------------------------------------------- 检测本机 Codex

async function findCodexExecutable() {
  if (process.env.AGENT_DESK_CODEX_OWN_ONLY) return ownCodex(process.env.AGENT_DESK_DATA_DIR);   // 测试用：当作电脑上没装过
  const w = await which('codex');
  if (w && !(IS_WIN && /\.(cmd|bat|ps1)$/i.test(w))) return w;
  const cands = [];
  if (IS_WIN) {
    // Codex 桌面版自带的 codex.exe：%LOCALAPPDATA%\OpenAI\Codex\bin\<版本>\codex.exe
    const bin = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'OpenAI', 'Codex', 'bin');
    try {
      for (const d of fs.readdirSync(bin)) {
        const f = path.join(bin, d, 'codex.exe');
        if (fs.existsSync(f)) cands.push([fs.statSync(f).mtimeMs, f]);
      }
    } catch { /* 没装桌面版 */ }
  } else {
    for (const f of ['/Applications/Codex.app/Contents/Resources/codex', path.join(os.homedir(), '.local', 'bin', 'codex'), '/opt/homebrew/bin/codex', '/usr/local/bin/codex']) {
      if (fs.existsSync(f)) cands.push([fs.statSync(f).mtimeMs, f]);
    }
  }
  cands.sort((a, b) => b[0] - a[0]); // 新版本优先
  return cands[0]?.[1] || ownCodex(process.env.AGENT_DESK_DATA_DIR || path.join(os.homedir(), '.agent-desk'));   // 最后才用本程序下载的那份
}

let cxCache = { at: 0, value: null };
// 结果：{ installed, path, loggedIn, authMethod, plan, models }
export async function detectCodex({ fresh = false } = {}) {
  if (!fresh && cxCache.value && Date.now() - cxCache.at < 5 * 60000) return cxCache.value;
  const exe = await findCodexExecutable();
  let value = { installed: false, path: null, loggedIn: false, authMethod: null, plan: null, models: [] };
  if (exe) {
    const r = await probeCodex(exe, cleanEnv());
    value = { installed: true, path: exe, loggedIn: !!r?.loggedIn, authMethod: r?.authMethod || null, plan: r?.plan || null, models: r?.models || [] };
    value.subscription = value.loggedIn && value.authMethod === 'chatgpt';   // 用 ChatGPT 账号登录（不是 API Key）
  }
  cxCache = { at: Date.now(), value };
  return value;
}
