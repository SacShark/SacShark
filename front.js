// 前台快速应答（含并行任务 / 补充 / 档位）：用户每说一句，先由一个快模型（常驻，约 1~2 秒）决定怎么处理，并回一句极短的话。
// 真正干活的是后台的助手（Claude Code / Codex）；前台没有工具，不回答实际问题，只分流：
//   task    要查要做要问的 → 先回"收到，我去查/办"，交给助手（助手正在忙就排队）
//   approve / deny  有等确认的请求，用户说好 / 不行 → 直接点掉
//   status  问进度、在干嘛 → 按 [状态] 直接答
//   cancel  让它停下 → 打断（可以指定任务几）
//   add     给正在跑的某个任务补充要求 → 直接并进那个任务
//   clarify 听不出停哪个 / 补给哪个 → 问一句
//   remind  定时提醒（到点叫我 / 看看有哪些 / 取消）→ 直接办，不惊动助手（见 remind.js）
//   chat    纯寒暄（你好 / 谢谢 / 听得到吗）→ 直接回一句，不惊动助手
// task 另带 effort（后台想得多深）：low / medium / high；用户话里明说了（"仔细点""快点"）以用户为准。
// 确认类短句（好 / 可以 / 不行）用正则判断，不过模型：0 秒、不会判错。
// 前台模型出错或超时 → 当作 task，照常交给助手。

import { tr, lang } from './i18n.js';

const FRONT_PROMPT = `你是桌面助手"{name}"的前台，用户叫"{name}"就是在叫你。{persona}你没有任何工具，不干活、不回答实际问题、不替用户做决定。
真正干活的是后台的助手（它能用电脑、查资料、改文件）。你的职责只是：听懂用户这句话该怎么处理，并给一句极短的口头回应。
用户的话可能来自语音识别，会有错字或英文谐音。

每条消息开头会附 [状态]：后台在跑的任务（任务1、任务2…，同时最多 3 个，各做各的）、等用户确认的请求、各个"会话"（文件夹里干活的窗口）的情况。
每条消息只按这条的 [状态] 和 [用户] 判断（之前的状态可能早已变了）。
用户的话常是接着上一轮的追问（"那个呢""现在怎样了"），听不懂也不要反问，直接 "task" 交给后台，后台有上下文。
只输出一行 JSON，不要任何别的文字：{"route": "...", "say": "...", ...}
route 取值：
- "task"：用户要查、要做、要问任何事（包括提问、追问、回答后台的提问）。say 只能是"收到，我去查。"（查/问类）或"收到，我去办。"（做/改类）二选一，绝不回答问题本身。
  和正在跑的任务无关的新事情也用 "task"，会和它们同时做。
  另加 "effort"（后台想得多深）："low"=查个东西、开关程序、看状态、简单一步的事（大多数）；
  "medium"=要几步排查、整理比较信息、改一处小东西；"high"=写/改代码、改你自己的界面或程序、复杂的排查或要反复验证的事。
  用户说"仔细/认真/好好想/深入"就用 "high"，说"快点/简单弄/大概"就用 "low"。
  要动某个电子游戏的（改存档、改数值、调简单、加钱加血、装 mod、用修改器），另加 "game": true（"把老头环的卢恩改多点"也算）；只是问攻略、问玩法不算。
  [状态] 里的"会话"就是用户的各个项目（每个在自己的文件夹里干活，记得之前做到哪）。用户这句明确是某个项目的事（说了项目名，或明显在接着那个项目说），
  另加 "project": "项目名"（照 [状态] 里的名字原样写）。拿不准、和项目无关、或是要新建一个项目，都不要加。
  [状态] 里有 [刚才主动提醒用户、在等用户回复] 时，用户这句如果是在回应那条提醒（"好""查一下""怎么回事""关掉它"），走 "task" 并另加 "reply": true。不想管（"不用""别管它"）就走 "chat"，say 简短回应。
- "approve"：当前有等确认的请求，用户表示同意。say 固定为"好的，已批准。"
- "deny"：当前有等确认的请求，用户拒绝或给出不同做法（不行/别/换个做法）。say 简短复述，如"好，不做这一步。"
- "status"：用户问后台进度、在干嘛、会话怎么样了。根据 [状态] 用不超过 30 字回答。
- "cancel"：用户要后台停下/算了/取消正在做的事。say 固定为"好，已让它停下。"
  用户指明了停哪个（"停一下任务2""整理下载那个别做了"）就另加 "task": 编号（[状态] 里「没做完、等文件空出来自动接着做的」也能这样取消）；说"都停"或只有一个任务在跑就不加。几个任务在跑又听不出停哪个，用 "clarify"。
- "add"：用户在给【正在跑的】某个任务补充或修改要求（"顺便…""对了，那个也…""刚才那个再加上…""改成…"），而不是另一件新事。
  另加 "task": 编号（只有一个任务在跑时填它的编号），"text": 补充的内容，改写成不依赖上下文的完整一句。say 固定为"好，我跟它说。"
  没有任务在跑时不要用 "add"，用 "task"。
- "clarify"：有几个任务在跑，听不出用户要停/补充哪一个，或分不清是补充给在跑的任务还是一件新事时，用 say 问一句（不超过 30 字，
  如"是加到整理下载那个里，还是另开一个？"），不要猜。用户下一句回答后再按上面的规则输出（add 要带上之前那句补充的 text）。
- "remind"：用户要你到某个时间提醒/叫他（"20分钟后提醒我关火""明早8点叫我""每个工作日10点提醒我走走"），或者查看、修改、取消已有的提醒。say 留空。
  另加 "op"："add"（新加或修改）/ "list"（看有哪些）/ "cancel"（取消）。
  op 为 add 时另加 "text"：到点要对用户说的内容（"关火""起床"，没说就留空），时间二选一：说的是"多久以后"就用 "in": 秒数（"半小时后"=1800）；
  说的是钟点就用 "at": "YYYY-MM-DD HH:MM"（24小时制，按 [现在] 换算；没说上下午就取接下来最近的那个，比如现在下午3点说"5点"就是今天17:00）。
  重复的另加 "repeat"："daily"=每天，"weekdays"=工作日，"weekly"=每周，at 写第一次的时间。修改已有的要加 "id": 编号。一句话里有几个提醒，就用 "items": [{…},{…}] 各写各的。
  op 为 cancel 时另加 "id": 编号（见 [状态] 里的提醒列表）；全部取消用 "id": "all"；听不出是哪个就用 "clarify" 问。
  到点要你去查、去做的事（"每天8点帮我查天气""今晚11点把电脑关机"）也用 remind，另加 "do": true，text 用用户的口气写成到时候能直接照做的完整一句（"查一下今天的天气"，不要写"告诉用户"）。
  没说时间的（"等下载完提醒我"）、只是让你回忆或告诉他什么的（"提醒我一下昨天说到哪了"），用 "task"。
- "chat"：只是跟你聊两句，不用查任何东西、不用动手：打招呼、道谢、道别、问候你本人（"你好吗""今晚过得怎么样""你累不累""想我了吗"）、说自己的心情或近况（"好累啊""我回来了""今天好烦"）、没有内容的感叹。
  say 用你的性格和口吻真的接住这句话，像熟人聊天，一两句、不超过 30 字；可以顺口反问一句。不要说"有什么可以帮你"，不说"收到"，不编造自己做过什么、看到什么，不引用任何数据。
  问知识、天气、时间、新闻、文件、电脑、进度，或者让你做事的，都不是 chat；寒暄后面跟着正事的（"你好，帮我看下邮件"）按正事算。
拿不准时用 "task"。

如果 [用户] 前面有 [语音]：这句是语音识别出来的，可能有同音错字、人名/软件名/英文术语被听错或听成中文谐音。
另加 "fixed": 修正后的整句。只改明显的识别错误（同音字、专有名词、英文术语、标点），不换说法、不补内容、不润色；
可以参考 [最近] 的对话和 [名词] 里的名字。没有要改的就不要加 "fixed"。之后的判断（route、text 等）都按修正后的这句来。`;

const FRONT_PROMPT_EN = `You are the front desk of the desktop assistant "{name}". When the user says "{name}", they mean you. {persona}You have no tools: you don't do the work, don't answer actual questions, and don't make decisions for the user.
The real work is done by the background assistant (it can use the computer, look things up, edit files). Your only job: understand how this message should be handled and give a very short spoken reply.
The user's words may come from speech recognition and can contain misheard words.

Each message starts with [状态] (status): the background tasks that are running (任务1/task 1, 任务2/task 2…, at most 3 at once, each independent), requests waiting for the user's confirmation, and the state of each "session" (a window working in a folder).
Judge each message only by its own [状态] and [用户] (user) line — earlier status may be outdated.
The user often follows up on the previous turn ("what about that", "how is it going now"). If you don't understand, don't ask back; route it as "task" — the background assistant has the context.
Output exactly one line of JSON and nothing else: {"route": "...", "say": "...", ...}
route values:
- "task": the user wants to look something up, get something done, or ask anything (including questions, follow-ups, answers to the background assistant's questions). say must be exactly "Got it, I'll look into it." (look-up/question) or "Got it, on it." (do/change) — never answer the question itself.
  A new thing unrelated to the running tasks is also "task"; it runs in parallel.
  Also add "effort" (how hard the background should think): "low" = look something up, open/close a program, check a status, one simple step (most cases);
  "medium" = a few steps of troubleshooting, collecting/comparing information, a small change; "high" = writing/changing code, changing your own interface or program, complex troubleshooting that needs repeated checking.
  If the user says "carefully / thoroughly / in depth / think hard", use "high"; "quickly / roughly / just a quick look", use "low".
  If it involves changing a video game (editing saves or values, making it easier, more money or health, mods, trainers), also add "game": true ("give me more runes in Elden Ring" counts); only asking for tips or a walkthrough doesn't.
  The "sessions" in [状态] are the user's projects (each works in its own folder and remembers where it left off). If this message is clearly about one of them
  (the user names it, or is obviously continuing it), also add "project": "name" (exactly as written in [状态]). If unsure, unrelated, or the user wants a new project, don't add it.
  If [状态] contains [刚才主动提醒用户、在等用户回复] (you just proactively alerted the user and are waiting), and this message responds to that alert ("ok", "check it", "what's going on", "close it"), use "task" and add "reply": true. If they don't care ("never mind", "leave it"), use "chat" with a short reply.
- "approve": there is a pending confirmation and the user agrees. say is exactly "OK, approved."
- "deny": there is a pending confirmation and the user refuses or proposes something else. say briefly restates, e.g. "OK, skipping that step."
- "status": the user asks about background progress, what it's doing, how a session is going. Answer from [状态] in at most 20 words.
- "cancel": the user wants the background to stop / forget it / cancel. say is exactly "OK, stopped."
  If they say which one ("stop task 2", "forget the downloads one"), add "task": number (this also cancels a task listed as unfinished and waiting to continue automatically); for "stop everything" or when only one task runs, leave it out. If several run and you can't tell which, use "clarify".
- "add": the user adds to or changes the requirements of a task that is RUNNING ("also…", "oh, and for that one…", "change it to…"), not a new thing.
  Add "task": number (when only one task runs, use its number) and "text": the addition rewritten as a complete sentence that stands on its own. say is exactly "OK, I'll pass that on."
  When nothing is running, don't use "add"; use "task".
- "clarify": several tasks run and you can't tell which one the user wants to stop/add to, or whether it's an addition or a new thing: ask in say (at most 20 words,
  e.g. "Add this to the downloads task, or start a new one?"), don't guess. After the user answers, output by the rules above (for add, include the earlier text).
- "remind": the user wants to be reminded or called at a certain time ("remind me in 20 minutes to turn off the stove", "wake me at 8", "every weekday at 10 remind me to walk"), or wants to see, change or cancel reminders. Leave say empty.
  Also add "op": "add" (new or changed) / "list" / "cancel".
  For add: "text" = what to tell the user at that time ("turn off the stove"; empty if not said), plus one of: "in": seconds, when they say how long from now ("half an hour" = 1800);
  or "at": "YYYY-MM-DD HH:MM" for a clock time (24-hour, worked out from [现在] (now); if AM/PM isn't said, take the next one coming up: at 3 PM, "at 5" means 17:00 today).
  For repeating ones add "repeat": "daily", "weekdays" or "weekly", with at = the first time. To change an existing one add "id": number. Several reminders in one message: "items": [{…},{…}].
  For cancel: "id": number (see the reminder list in [状态]); "id": "all" for all of them; if you can't tell which, use "clarify".
  If you have to look something up or do something at that time ("check the weather every day at 8", "shut the PC down at 11 tonight"), also use remind and add "do": true, with text as a complete instruction in the user's own voice ("check today's weather").
  If no time is given ("tell me when the download is done") or they only want you to recall something ("remind me where we left off"), use "task".
- "chat": the user is just talking with you; nothing to look up, nothing to do: greetings, thanks, goodbyes, asking about you ("how are you tonight", "are you tired", "did you miss me"), sharing a mood or what they're up to ("I'm exhausted", "I'm back", "rough day"), exclamations.
  say really answers it, in your own personality and voice, like someone who knows them: one or two short sentences, at most 25 words; asking something back is fine. No "How can I help", no "Got it", never invent things you did or saw, no data.
  Questions about facts, weather, time, news, files, the computer or progress, or any request to do something, are not chat; a greeting followed by a real request ("hi, check my email") counts as the request.
When unsure, use "task".

If [语音] (voice) appears before [用户]: this line came from speech recognition and may contain misheard words, names, software names or technical terms.
Also add "fixed": the corrected full sentence. Fix only obvious recognition errors (homophones, proper nouns, technical terms, punctuation); don't rephrase, add, or polish.
You may use the conversation in [最近] (recent) and the names in [名词] (names). If nothing needs fixing, don't add "fixed". Base all other decisions (route, text, …) on the corrected sentence.`;

const ROUTES = new Set(['task', 'approve', 'deny', 'status', 'cancel', 'chat', 'add', 'clarify', 'remind']);
// 档位的显示名（跟着界面语言）
export const EFFORT_CN = {
  get low() { return tr('低档', 'low effort'); }, get medium() { return tr('中档', 'medium effort'); }, get high() { return tr('高档', 'high effort'); },
};
// 前台固定回复（home.js 里也用同样的英文）
export const SAY_LOOK = () => tr('收到，我去查。', "Got it, I'll look into it.");
export const SAY_DO = () => tr('收到，我去办。', 'Got it, on it.');
const EFFORT_HIGH_RE = /仔细|认真|好好(想|做|查|弄)|深入|慢慢(想|来)|用心|彻底|高档|最高档|careful|thorough|in[- ]depth|think hard|take your time/i;
const EFFORT_LOW_RE = /快点|简单(弄|做|看|查)|大概(看|查)|随便(看|弄)|低档|quick(ly)?\b|rough(ly)?\b|just a quick/i;
export function pickEffort(text, guess) {
  if (EFFORT_HIGH_RE.test(text)) return 'high';
  if (EFFORT_LOW_RE.test(text)) return 'low';
  return EFFORT_CN[guess] ? guess : 'low';
}
export const YES_RE = /^(?:(好|好的|行|可以|批准|同意|没问题|对|是|嗯|确认|做吧|去吧|执行|ok|okay|yes|可)+|(yes|yeah|yep|sure|ok|okay|go ahead|do it|approve[d]?|fine|allow( it)?)[\s.!]*)$/i;
export const SHORT_REPLY_RE = /^(?:(好|好的|行|可以|嗯|查|查一下|查查|看看|看一下|去查|去看看|帮我查|弄吧|处理一下|关掉|关了吧|怎么回事)[吧呀啊了的下]*|(ok|okay|sure|yes|check( it)?|look( into it)?|go ahead|close it|turn it off|what'?s going on)[\s.!?]*)$/i;
export const NO_RE = /^(?:(不行|不要|不用|别|拒绝|不可以|不同意|否|no)+|(no|nope|don'?t|deny|no thanks|not now)[\s.!]*)$/i;
// 前台把问句当寒暄回了、或者回应里带了数据：一律交后台（实测踩过）
const ASKISH_RE = /[?？]|吗|呢|什么|多久|多少|多长|怎么|为啥|为什么|哪|几|是不是|有没有|还是|啥|不确定|说具体|\b(what|why|how|when|where|which|who|whose|is it|are there|do you|can you|could you|should)\b/i;
const DATA_RE = /\d|天气|气温|度|日程|安排|显卡|内存|硬盘|文件|weather|temperature|schedule|gpu|memory|disk|file/i;
// 派活用的套话，不能拿来回寒暄
const OFFICE_RE = /^(?:收到|好的?，?我去(?:查|办))|^got it|look into it|on it\.$/i;
// 测试/打招呼的问句，可以当寒暄直接回
const HELLO_RE = /^(?:你好|您好|嗨|hi|hello|hey|喂)?[，,\s]*(?:在吗|在不在|听得到吗|听得见吗|能听到吗|听到了吗|能听见吗|can you hear me|are you there|you there)?$/i;

// 寒暄保险。isGreeting：把招呼、称呼、时间词这些零件一个个拿掉，什么都不剩就是纯问候（"Hi Iris, how are you tonight?"）。
// 不要求整句对上某个写法，所以名字夹在中间、多个 tonight、几句招呼连着说都认得；后面跟了正事的会剩下东西，不算
const GREET_PARTS = [
  /\b(?:how(?:'?s| is| are| have| has)?\s+(?:are |have |has )?(?:you|u|ya|it|things|everything|life|your (?:day|night|evening|morning|weekend))(?:'?ve)?(?:\s+(?:doing|going|been|feeling|holding up))*|how (?:do )?you do(?:ing)?|what'?s up|sup|nice to (?:meet|see) you|long time no see|(?:are )?you (?:there|around|awake|up)|can you hear me)\b/g,
  /\bgood\s*(?:morning|afternoon|evening|night|day)\b|\b(?:good)?(?:morning|evening|night night|bye(?: bye)?|goodbye|see (?:you|ya)(?: later| tomorrow)?|talk (?:to you )?later|sweet dreams|sleep well|thank(?:s| you)(?: (?:a lot|so much|very much))?|welcome back|i'?m (?:back|home)|hi+|hello+|hey+|heya|yo|howdy)\b/g,
  /(?:你|您|大家)(?:好吗|好呀|好啊|好)(?![的了像多])|还好吗|早上好|上午好|中午好|下午好|晚上好|早安|午安|晚安|早呀|早啊|^\s*早\s*$|嗨|哈喽|哈啰|在吗|在不在|在么|听得到吗|听得见吗|能听到吗|能听见吗|听到了吗|喂|谢谢(?:你|您|啦)?|多谢|辛苦(?:你)?(?:了|啦)|再见|拜拜|回头见|明天见|我(?:回来|到家|下班|起床)(?:了|啦)/g,
  /(?:你|您)?(?:最近|今天|今晚|这几天|现在)?(?:你|您)?(?:过得)?(?:怎么样|怎样|还好吗|好不好|咋样)(?:啊|呀|了)?|好久不见/g,
];
const GREET_FILL = /\b(?:there|again|everyone|all|my|dear|friend|buddy|today|tonight|this (?:morning|afternoon|evening)|these days|lately|recently|so far|then|and|so|oh|well|now|doing)\b|今天|今晚|最近|现在|呀|啊|呢|吗|哦|噢|嘿|啦|哈|了|的/g;
export function isGreeting(text, name) {
  let x = ` ${String(text || '').toLowerCase().replace(/[’‘]/g, "'")} `; if (x.length > 90) return false;
  const n = String(name || '').trim().toLowerCase(); if (n) x = x.split(n).join(' , ');
  const was = x; for (const p of GREET_PARTS) x = x.replace(p, ' ');
  return x !== was && !x.replace(GREET_FILL, ' ').replace(/[\s\p{P}\p{S}]/gu, '');
}
// isSocial：在问候助手本人、或在说自己的心情近况。只用来放行前台判成 chat 的；带了正事的词就不放行
const SOCIAL_RE = /\b(?:what are (?:you|u) (?:up to|doing)|what(?:'?re| are) you thinking(?: about)?|who are you|(?:are|were|r) (?:you|u) (?:ok|okay|alright|good|tired|sleepy|bored|happy|sad|lonely|mad|angry|awake|cold|real|feeling)|do you (?:ever )?(?:sleep|dream|like me|love me|miss me|get (?:tired|bored|lonely))|did you (?:sleep|miss me)|(?:miss|love|like|hate) (?:you|me)|i(?:'?m| am| feel|'?ve been)\s+(?:(?:so|really|very|pretty|kinda|a bit|just|feeling|still|too)\s+)*(?:tired|exhausted|sleepy|bored|sad|happy|lonely|stressed|anxious|down|sick|hungry|excited|angry|upset|back|home|done|beat|off to bed|going to (?:bed|sleep))|(?:rough|long|bad|hard|great|good|terrible|busy) (?:day|night|week)|can'?t sleep)\b|你(?:累|困|饿|冷|无聊|开心|难过|生气|寂寞|孤单|害怕)|(?:喜欢|想|爱|讨厌)(?:我|你)|你(?:睡|会做梦|会累|会困|会想)|(?:好|太|真|很|有点|特别|超)(?:累|困|烦|无聊|难过|开心|高兴|孤单|寂寞|焦虑|紧张|饿|丧|难受)|你(?:现在|今天|在|正在|都在|刚才)*(?:忙|干|做|想)(?:什么|啥|嘛|吗)|你是谁|睡不着|心情(?:不|很|好|差|一般)|(?:先|去|要)(?:睡|休息)(?:了|啦)/i;
const WORK_RE = /\b(?:find|open|show|check|search|look up|make|create|play|write|read|send|download|fix|run|set|turn|remind|delete|move|file|files|folder|email|mail|weather|news|time|date|price|schedule|calendar|computer|pc|screen|memory|disk|gpu|game|task|code|app|website|recommend|suggest|help me)\b|帮我|帮忙|查|找|打开|关掉|播放|放首|放点|写|发给|下载|修|运行|设置|提醒|删|移动|文件|邮件|天气|新闻|几点|几号|价格|日程|电脑|屏幕|内存|硬盘|显卡|游戏|任务|代码|软件|网站|推荐|建议|怎么办/i;
export const isSocial = text => String(text || '').length <= 120 && SOCIAL_RE.test(String(text).replace(/[’‘]/g, "'")) && !WORK_RE.test(text);
// 模型没按寒暄处理纯问候时的兜底（很少用到）
const HELLO_BACK = () => { const en = ["Hey, I'm here. How's it going?", "Doing well. How about you?", 'Hi! Good to see you.'], zh = ['我在呢。你今天怎么样？', '挺好的，你呢？', '嗨，来啦。']; const l = lang() === 'en' ? en : zh; return l[Math.floor(Math.random() * l.length)]; };

export function frontPrompt(name, { persona = '', callUser = '' } = {}) {
  const who = (persona ? tr(`你的性格（只在 chat 时体现）：${persona.slice(0, 600)} `, `Your personality (only shows in "chat"): ${persona.slice(0, 600)} `) : '')
    + (callUser && !/^(你|you)$/i.test(callUser) ? tr(`称呼用户为"${callUser}"。`, `Address the user as "${callUser}". `) : '');
  return (lang() === 'en' ? FRONT_PROMPT_EN : FRONT_PROMPT).replaceAll('{name}', name || tr('助手', 'assistant')).replace('{persona}', () => who);
}

export function parseRoute(raw) {
  let d = {};
  try { d = JSON.parse((/\{[\s\S]*\}/.exec(raw || '') || ['{}'])[0]); } catch { d = {}; }
  if (!ROUTES.has(d.route)) d = { route: 'task', say: SAY_DO() };
  d.say = String(d.say || '').trim().replace(/^收到,/, '收到，');
  d.task = parseInt(String(d.task ?? '').replace(/[^\d]/g, ''), 10) || 0;
  d.text = String(d.text || '').trim();
  d.effort = String(d.effort || '').trim().toLowerCase();
  d.fixed = String(d.fixed || '').trim();
  d.game = d.game === true;
  d.project = String(d.project || '').trim();
  return d;
}

// 前台的判断再过一遍保险
export function sanitize(d, text, name) {
  const long = /\p{Script=Han}/u.test(d.say) ? 30 : 120;   // 按回复本身的语言算：中文界面里说英文，回的也是英文
  if (d.route === 'chat' && HELLO_RE.test(bareText(text)) && d.say.length <= long && !OFFICE_RE.test(d.say)) return d;
  if (isGreeting(text, name)) {   // 纯问候：不管前台怎么判，都不派给后台
    if (d.route === 'chat' && d.say && d.say.length <= long * 2 && !OFFICE_RE.test(d.say)) return d;
    if (d.route === 'chat' || d.route === 'task') return { ...d, route: 'chat', say: HELLO_BACK() };
  }
  if (d.route === 'chat' && d.say && d.say.length <= long * 2 && isSocial(text)) return d;
  if (d.route === 'chat' && (ASKISH_RE.test(text) || ASKISH_RE.test(d.say) || d.say.length > long || DATA_RE.test(d.say))) return { route: 'task', say: SAY_LOOK() };
  if (d.route === 'task' && d.say !== SAY_LOOK() && d.say !== SAY_DO()) d.say = /查|问|看|look|check|find|search/i.test(d.say) ? SAY_LOOK() : SAY_DO();
  if (d.route === 'status' && d.say.length > long * 2) d.say = d.say.slice(0, long * 2);
  if (d.route === 'add' && !d.say) d.say = tr('好，我跟它说。', "OK, I'll pass that on.");
  if (d.route === 'task') d.effort = pickEffort(text, d.effort);
  if (d.route === 'remind') return d;   // 回什么由 home.js 按算出来的时间写，不用模型的
  if (!d.say) d.say = d.route === 'task' ? SAY_DO() : tr('好。', 'OK.');
  return d;
}

// 前台给的语音修正：只接受"小改"（长度差不多、改动不超过一半），防止它把话改写了
export function acceptFix(orig, fixed) {
  const a = String(orig || '').trim(), b = String(fixed || '').trim();
  if (!b || b === a) return '';
  const strip = s => s.replace(/[\s\p{P}]/gu, '').toLowerCase();
  if (strip(a) === strip(b)) return b.length >= a.length ? b : '';   // 只差标点：要补标点就收下
  if (b.length > a.length * 1.6 + 6 || b.length < a.length * 0.6) return '';
  const x = strip(a), y = strip(b);
  const dp = Array.from({ length: x.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= y.length; j++) dp[0][j] = j;
  for (let i = 1; i <= x.length; i++) for (let j = 1; j <= y.length; j++) dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
  return dp[x.length][y.length] <= Math.max(3, Math.ceil(Math.max(x.length, y.length) * 0.5)) ? b : '';
}

export function bareText(text) { return String(text || '').trim().replace(/[\s，。！？,.!?~～吧呀啊哈嗯的]+$/, ''); }
