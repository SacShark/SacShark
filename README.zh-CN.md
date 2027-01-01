<p align="center"><img src="brand/logo-1024.png" width="140" alt="SacShark"></p>

<h1 align="center">SacShark</h1>

<p align="center"><b>有角色、记得你习惯的桌面 AI 助手</b><br>
一两秒内回应，由 Claude Code 或 Codex 在后台完成任务。记忆与记录都保存在你自己的电脑上。</p>

<p align="center"><a href="README.md">English</a> · 简体中文</p>

<p align="center">
  <a href="https://sacshark.com"><b>下载</b></a> ·
  <a href="https://sacshark.com">官网</a> ·
  <a href="https://github.com/SacShark/SacShark/issues">反馈</a>
</p>

---

## 功能概览

- **即时响应，后台执行**：支持语音和文字输入。前台由快速模型在一两秒内回应，具体任务交由 Claude Code 或 Codex 在后台执行，完成后主动通知。
- **三项任务并行，互不干扰**：任务之间会自动登记正在修改的文件，避免同时改动同一处。执行过程中可随时补充要求，撤销只影响对应的步骤。
- **自己的助手**：默认助手为 Iris，名称、头像、性格与声音均可更换。她会记住你的习惯与偏好，这些记忆可随时查看、修改或删除。
- **提醒与定时任务**：直接说「20 分钟后提醒我关火」「每天早上 8 点查天气」，到点后弹出通知、朗读，并推送到手机。
- **陪伴提醒**：降雨前、久坐、过晚未休息或程序异常退出时提醒，每天最多几次。涉及使用时间的提醒默认关闭，由你决定是否开启。
- **单机游戏助手**：可协助降低单机游戏难度，修改前自动备份存档，随时恢复。带有反作弊、在线对战或联网验证的游戏一律不修改。
- **本地语音识别**：按住说话，识别结果进入输入框，可编辑后再发送。识别由 [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) 在本机完成，录音不会上传。支持朗读回复。
- **手机远程控制**：扫码即可在手机上使用同一界面。任务完成或需要确认时推送到手机；支持电脑与手机之间互传文件。
- **自动模式**：常规操作自动执行；删除或移动文件、涉及密码与密钥等敏感操作仍需你确认。双击头像即可开关。
- **可撤销的修改**：修改文件前自动备份；Office 文档打开期间，每次保存都会另存历史版本。
- **可定制的信息栏**：头像下方的信息栏可显示任意内容，例如天气、硬件状态、比赛比分，直接告诉助手即可添加。
- **可自行修改软件**：想要别的功能，直接让助手修改软件本身。改动单独保存，改完自动重启，出错自动恢复，软件更新后继续保留。
- **深色与浅色界面**：默认深色，可切换为浅色或跟随系统。

## 下载与安装

前往官网 [sacshark.com](https://sacshark.com) 下载最新安装包。新版本会先在官网发布，本仓库的代码和 Releases 可能较旧。

| 平台 | 文件 | 说明 |
|---|---|---|
| Windows 10 / 11 | `SacShark-Setup-x.y.z.exe` | 安装包已进行代码签名。 |
| macOS（Apple 芯片） | `SacShark-x.y.z-arm64.dmg` | 安装包已签名并通过 Apple 公证。暂不支持 Intel 芯片的 Mac。 |

新版本会自动更新：平时只在后台下载变化的文件，空闲时换上；程序框架有变化时会先询问，再自动安装并重启。也可以手动下载新安装包直接覆盖安装。设置、角色与聊天记录均会保留，升级前自动备份。

## AI 服务

SacShark 不内置 AI 服务，使用的是你自己的账号，用量与费用均计入你的账号。首次使用有三种方式：

- **本机已登录 Claude Code 或 Codex**：自动选用，无需设置。
- **使用 ChatGPT 账号登录**：在 OpenAI 支持的地区，点「用 ChatGPT 登录」即可，免费账号同样适用。本机没有 Codex 时，会从 OpenAI 官方 GitHub 下载并核对签名。
- **中国大陆用户**：点「按引导免费开通」，按步骤在腾讯云或魔搭获取免费额度，复制 Key 后自动填入并验证。

支持的服务：

| 服务 | 所需条件 | 说明 |
|---|---|---|
| Claude Code（本机） | Claude Pro / Max 等订阅 | 调用你自行安装并登录的官方 Claude Code。SacShark 不读取、不保存任何登录凭据。 |
| Codex（本机） | ChatGPT 账号 | 调用官方 Codex，可使用已安装的版本，也可由 SacShark 从 OpenAI 下载。免费账号可用，额度有限。 |
| Anthropic API | API Key | 按用量计费。 |
| DeepSeek / Kimi / 通义千问 / 智谱 / 魔搭 / 腾讯云 TokenHub | API Key | 中国大陆可直接访问，新用户通常有赠送额度（以各家官网为准）。设置页提供注册和获取 Key 的指引。 |
| 兼容 Anthropic 接口的服务 | 地址与 Key | 支持任意兼容 Anthropic API 的服务。 |

使用 API Key 时，无需另外安装任何软件，安装包已内置所需的 Claude Code 运行组件。

**免费额度接力**：可同时保存百炼、魔搭与腾讯云的 Key。一个平台的额度用完后自动切换到下一个，进行中的任务不中断（对话内容会发送至接续的平台）；全部用完后，会先征求你的同意再使用付费平台。

## 合规说明

SacShark 是运行在本机的客户端，本身不提供、不转售任何 AI 服务。你使用的是自己的账号，须遵守相应服务商的条款。

**使用 Claude 订阅（本机 Claude Code）**

- SacShark 仅在你的电脑上启动你自行安装、自行登录的官方 Claude Code，相当于代你在终端中操作。它不读取、不保存、不转发登录凭据，也不经过任何第三方服务器。
- 用量计入你的订阅额度，适用 Anthropic 的[消费者条款](https://www.anthropic.com/legal/consumer-terms)与[使用政策](https://www.anthropic.com/legal/aup)。具体是否允许此类使用、额度如何计算，以 Anthropic 条款为准，请自行确认。Anthropic 有权限制或暂停违反条款的账号。
- 订阅仅限本人使用。请勿通过 SacShark（包括手机访问功能）将订阅提供给他人；如需多人或在产品中使用，请改用按量计费的 [Anthropic API](https://console.anthropic.com)。
- Claude 仅在 [Anthropic 支持的国家和地区](https://www.anthropic.com/supported-countries)提供服务。Claude Code 由运行 SacShark 的电脑直接访问 Anthropic，该电脑须位于支持的地区并处于稳定的网络环境（IPv4 与 IPv6 均适用）。手机远程访问不受手机所在网络影响。
- 系统语言为中文，或检测到 IPv4 / IPv6 位于中国时，SacShark 不会自动选用 Claude Code；手动选择时会先提示风险，并在 5 秒倒计时后才可确认。

**使用 Codex（本机）**：同样仅启动由你本人登录的官方 Codex。登录在 OpenAI 官方网页完成，登录信息由 Codex 自行保存，SacShark 不读取。适用 OpenAI 的[使用条款](https://openai.com/policies/terms-of-use)。

**使用 API Key**：Key 仅保存在你的电脑上，并通过系统加密存放（Windows 数据保护或 macOS 钥匙串），请求直接发送至你选择的服务商，适用其条款与计费规则。

SacShark 为独立项目，与 Anthropic、OpenAI 及其他服务商无任何关联，亦未获得其认可或背书。

## 手机访问

在右上角「任务」菜单中打开「📱 手机访问」，用手机扫描二维码即可连接。

- **默认方式**：通过 Cloudflare 免费临时通道。电脑或 SacShark 每次重启后二维码会变化，需重新扫描。数据经 Cloudflare 转发，传输文件时额外进行端到端加密。中国大陆网络下可能无法连接或不稳定。
- **推荐方式**：手机和电脑均安装 [Tailscale](https://tailscale.com) 并登录同一账号。全程加密、地址固定，无需重复扫码。

## 数据与隐私

- 所有数据都保存在你的电脑上：设置、Key、聊天记录、记忆与角色均位于 `用户目录/.agent-desk/`。SacShark 没有账号或同步服务器，**不收集任何使用数据**。
- 陪伴提醒只读取前台程序的名称与使用时长，不读取窗口标题，不截屏；记录仅保存在本机，可随时查看和清空。
- 获取 Key 的引导打开期间，桌面版会识别剪贴板中符合该平台格式的 Key，其他内容不保存；关闭引导后立即停止。
- 只有以下情况会产生网络请求：
  - **AI 对话**：发送至你选择的 AI 服务商（Anthropic、OpenAI、DeepSeek 等）。
  - **联网搜索**（默认开启；仅在使用 Kimi、百炼、魔搭、腾讯云这几家自己不能搜索的服务时）：搜索词和要读的网址从你的电脑直接发送至 Exa（不可用时改用 Parallel），这两家美国公司可能用来改进产品和训练模型。可在设置中关闭。
  - **朗读回复**（开启时）：待朗读的文字发送至微软在线语音服务；无法连接时改用系统自带语音，在本机完成。
  - **天气与云图**：向 Open-Meteo、RainViewer、NASA GIBS、Windy 请求天气数据，仅包含城市或大致位置。
  - **手机访问**：使用 Cloudflare 通道时经由 Cloudflare，使用 Tailscale 时经由 Tailscale。
  - **地区检测**：首次启动及打开「AI 服务提供商」设置时（6 小时内至多一次），分别查询 IPv4 与 IPv6 地址所在国家（Cloudflare，不可用时使用 myip.ipip.net；如设置了系统代理则经由代理）。结果仅用于判断是否提示 Claude Code 的地区限制，不上传、不另行保存。此外，启动后会不经代理查询一次 IPv4 地址所在国家（6 小时内至多一次），仅用于判断是否提示「国内网络连接较慢，请多等一会儿」。
  - **ChatGPT 登录**：首次设置时访问 OpenAI 登录服务器，判断所在地区能否使用；需要下载 Codex 时访问 OpenAI 的官方 GitHub。
  - **单机游戏助手**（仅在你要求调整难度时）：向 Steam 商店查询该游戏是否支持在线对战。
  - **检查更新**：访问 sacshark.com 与 dl.sacshark.com，不可用时改用 GitHub。请求不含任何个人信息。
  - **问题和建议**：仅在你点击「发送」时，把你写的内容、自愿留下的联系方式，以及窗口中列出的版本信息（可不附）经 sacshark.com 以邮件形式发给开发者。
  - **首次使用语音**：从 HuggingFace（或国内镜像）下载语音识别模型。
- 语音识别在本机完成，录音不会上传。

## 致谢

- [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)：为 Windows、macOS 和 Linux 版提供本机语音识别。
- [SenseVoiceSmall](https://huggingface.co/FunAudioLLM/SenseVoiceSmall)：在本机运行的语音识别模型，作者为阿里巴巴集团 FunAudioLLM / FunASR 团队（[模型许可](https://github.com/QwenAudio/SenseVoice/blob/main/MODEL_LICENSE.md)）。

## 支持与反馈

- 问题与建议：在软件的「设置 → 问题和建议」中直接发送，或发邮件至 feedback@sacshark.com，或在 GitHub [提交 Issue](https://github.com/SacShark/SacShark/issues)
- 其他事宜：hi@sacshark.com
- 官网：https://sacshark.com

本项目目前不接受代码合并请求（Pull Request），欢迎通过 Issue 提交问题和功能建议。

## 许可

源代码公开，采用 [PolyForm Perimeter 1.0.0](LICENSE) 许可：

- 个人与企业均可免费使用（包括在工作中使用），也可以自行修改。
- **不得使用本代码向他人提供与 SacShark 构成竞争的产品**，免费提供亦不允许，例如更名后重新发布。

本许可不属于 OSI 定义的开源许可证，而是源代码公开（source-available）许可。

许可证只涉及代码，不包括 SacShark 的名称、图标、吉祥物与 Iris 角色形象，详见[名称与品牌](TRADEMARKS.md)。

安装包中的第三方组件分别适用各自的许可，其中 Claude Code 归 Anthropic 所有，按 Anthropic 条款使用。

---

## 开发

```bash
npm install
npm start          # 浏览器版：http://127.0.0.1:3725
npm run app        # 桌面窗口版
npm run dist:win   # 构建 Windows 安装包
npm run dist:mac   # 构建 macOS dmg（需在 Mac 上运行）
```

- 默认数据目录为 `用户目录/.agent-desk/`，可通过环境变量 `AGENT_DESK_DATA_DIR` 指定其他位置。
- 打包前会自动运行 `scripts/check-public.mjs` 与 `scripts/check-deps.mjs`，检查程序文件中是否含有个人信息，以及所需组件是否齐全。
- 产品名、版本号与检查更新所用的仓库均在 `package.json` 中配置（`productName`、`version`、`updateRepo`）。请勿修改 `build.appId`，否则新版本将无法覆盖安装旧版本。

| 文件 | 作用 |
|---|---|
| `service.js` | 本地服务（仅监听 127.0.0.1）：驱动 Claude Code / Codex、权限控制、备份与撤销 |
| `claims.js` | 多任务并行：登记谁在改哪个文件、排队等待、分清改动归属（撤销用） |
| `home.js` / `front.js` / `assistant.js` | 主界面助手：前台快速回应、后台任务分派、提示词 |
| `providers.js` / `switchboard.js` | AI 服务接入：登录检测、Key 配置、启动参数；免费额度接力与自动选模型 |
| `codexlogin.js` / `keyguide.js` | 首次设置：ChatGPT 登录、免费 Key 开通引导 |
| `remind.js` / `care.js` / `games.js` | 提醒与定时任务、陪伴提醒、单机游戏助手 |
| `websearch.js` | 为不支持联网的服务提供搜索与网页读取 |
| `voice.js` / `voice_asr_worker.js` | 语音识别（sherpa-onnx）与语音合成 |
| `tunnel.js` / `files.js` / `webpush.js` | 手机访问、文件传输、推送通知 |
| `officekeep.js` | Office 自动存档 |
| `migrate.js` | 升级时的数据备份与格式迁移 |
| `update.js` / `updatesig.js` | 自动更新与签名核对 |
| `vault.js` | 加密保存的 Key |
| `main.cjs` | Electron 桌面外壳 |
| `public/` | 前端页面 |
