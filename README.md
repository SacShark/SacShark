<p align="center"><img src="brand/icon-1024.png" width="128" alt="SacShark"></p>

<h1 align="center">SacShark</h1>

<p align="center">装在口袋里的 AI 助手：一秒左右先回你一句，再接管 Claude Code / Codex 去把事办完。<br>
<i>A shark in your pocket. Answers in a sec.</i></p>

---

## 它能做什么

- **说一句就办**：按住说话或者打字。前台用快模型先回一句，后台把任务交给 Claude Code 或 Codex 去做，做完告诉你。最多三件事同时做，做的过程中可以随时补充要求。
- **语音**：按住说话，说完自动转成文字放进输入框，可以改完再发。语音识别在本机完成，录音不会上传。也可以让它把回复念出来。
- **手机遥控**：扫码就能用手机打开同一个界面。任务做完、需要你确认时，推送到手机。电脑和手机之间可以互传文件，比如「把护照电子版发我」。
- **自动模式**：常规步骤自动执行。删除或移动文件、碰到密码和密钥之类的操作，仍然先问你。双击头像开关。
- **改坏了能撤回**：改文件前自动备份。Office 文档开着时，每次保存都会留一份副本。
- **菜单行**：头像下面一行可以放任何你想看的信息，比如天气、电脑温度、比分。直接跟助手说「在菜单里放 XX」。
- **角色**：默认助手叫 Iris。头像、名字、性格、声音都能换。

## 下载安装

到 [Releases](https://github.com/SacShark/SacShark/releases) 下载对应系统的安装包。

- **Windows**：`SacShark-Setup-x.y.z.exe`。安装包没有代码签名，系统会提示「Windows 已保护你的电脑」，点「更多信息」→「仍要运行」。
- **Mac**：`SacShark-x.y.z-arm64.dmg`，适用于 M 系列芯片（Intel 芯片的 Mac 暂不支持）。第一次打开如果提示无法验证开发者：在「访达」里右键点程序 →「打开」；还是不行的话，到「系统设置 → 隐私与安全性」点「仍要打开」。

新版本直接覆盖安装。设置、角色、聊天记录都保留，升级前会自动备份一份。

## 需要什么 AI 账号

SacShark 本身不提供 AI，用的是你自己的账号，额度和费用都算在你的账号上。第一次打开时会按下面的顺序自动选用电脑上已经登录好的：

| 选项 | 需要 | 说明 |
|---|---|---|
| 本机 Claude Code | Claude Pro / Max 等订阅 | 用你自己装好、自己登录的官方 Claude Code。SacShark 不读取、不保存任何登录信息 |
| 本机 Codex | ChatGPT 账号 | 用你自己装好、自己登录的官方 Codex。免费账号也能用，但额度少 |
| Anthropic API | API Key | 按用量付费 |
| DeepSeek / Kimi / 通义千问 | API Key | 国内可直接使用，新用户一般有赠送额度（以各家官网为准）。「选择 AI 服务提供商」页里有注册链接 |
| 中转站 | 地址和 Key | 任何兼容 Anthropic 接口的服务 |

用 API Key 时，安装包里自带 Claude Code 的运行程序，电脑上不用另外安装任何东西。

## 合规说明

SacShark 是一个本地界面，本身不提供、不转售任何 AI 服务。你用的是自己的账号，要遵守的是你所用服务商的条款。

**用本机 Claude Code（Claude 订阅）时**

- SacShark 只是在你自己的电脑上启动你自己安装、自己登录的官方 Claude Code，相当于替你在终端里操作它。它不读取、不保存、不转发你的登录凭据，也不经过任何第三方服务器。
- 用量计入你的订阅额度，适用 Anthropic 的[消费者条款](https://www.anthropic.com/legal/consumer-terms)和[使用政策](https://www.anthropic.com/legal/aup)。是否允许这样使用、额度怎么算，以 Anthropic 的条款为准，请自行确认。Anthropic 有权限制或暂停违反条款的账号。
- 订阅只给你本人用。不要通过 SacShark（包括「手机访问」）把你的订阅给别人用；需要给多人或产品使用，请改用 [Anthropic API](https://console.anthropic.com) 按量付费。
- Claude 只在 [Anthropic 支持的国家和地区](https://www.anthropic.com/supported-countries)提供服务。Claude Code 是从运行 SacShark 的这台电脑访问 Anthropic 的，这台电脑要处在支持的地区和稳定的网络里，IPv4 和 IPv6 都算。用手机远程访问时，手机在哪、用什么网络都不影响。
- 系统语言是中文、或者检测到 IPv4 / IPv6 在中国时，SacShark 不会自动选用 Claude Code。手动选择时会先提示风险，倒数 5 秒后才能确认。

**用本机 Codex 时**：同样只是启动你自己登录的官方 Codex，适用 OpenAI 的[使用条款](https://openai.com/policies/terms-of-use)。

**用 API Key 时**：Key 只存在你自己的电脑上，请求直接发给你选的服务商，适用各家自己的条款和计费规则。

SacShark 是独立项目，与 Anthropic、OpenAI 及其他服务商没有关联，也没有得到它们的认可或背书。

## 手机访问

在右上角「任务」菜单里打开「📱 手机访问」，用手机扫二维码就能连上。

- **默认方式**：走 Cloudflare 的免费临时通道。每次电脑或 SacShark 重启，二维码都会变，要重新扫。数据经过 Cloudflare 转发，传文件时会在手机端额外加密。在中国大陆的网络下可能连不上或者不稳定。
- **推荐方式**：手机和电脑都装 [Tailscale](https://tailscale.com)，登录同一个账号。全程加密，地址固定，不用每次重扫。

## 数据与隐私

- 所有数据都存在你自己的电脑上：设置、Key、聊天记录、记忆、角色都在 `用户目录/.agent-desk/` 里。SacShark 没有服务器，**不收集任何使用数据**。
- 会离开你电脑的只有这些：
  - 你和 AI 的对话：发给你选的 AI 服务商（Anthropic、OpenAI、DeepSeek 等）。
  - 打开「念出回复」时：要念的文字发给微软的在线语音服务。连不上时改用系统自带的语音，在本机完成。
  - 天气和云图：向 Open-Meteo、RainViewer、NASA GIBS、Windy 请求天气数据，只带城市或大致位置。
  - 手机访问：用 Cloudflare 通道时经过 Cloudflare；用 Tailscale 时走 Tailscale。
  - 地区判断：第一次打开、以及打开「AI 服务提供商」设置时（6 小时内最多查一次），分别查一次 IPv4 和 IPv6 地址所在的国家（Cloudflare，连不上时用 myip.ipip.net；电脑设了系统代理就走代理），只用来判断要不要提醒 Claude Code 的地区限制，结果不上传、不保存到别处。
  - 检查新版本：访问 GitHub 的公开接口。
  - 第一次使用语音时：从 HuggingFace（或国内镜像）下载语音识别模型。
- 语音识别在本机完成，录音不会上传。

## 反馈与联系

- 问题和建议：feedback@sacshark.com，或在 GitHub 上[开 Issue](https://github.com/SacShark/SacShark/issues)
- 其他事情：hi@sacshark.com
- 主页：https://sacshark.com

本项目由一个人维护，不接受代码合并请求（Pull Request），欢迎提 Issue 和建议。

## 许可

源码公开，按 [PolyForm Perimeter 1.0.0](LICENSE) 许可：

- 个人和公司都可以免费使用，包括在工作中使用；也可以自己修改。
- **不允许用这份代码向别人提供与 SacShark 竞争的产品**，免费提供也不行，比如改个名字重新发布。

这不是 OSI 定义的「开源许可证」，而是源码公开（source-available）。

安装包里的第三方组件各自遵守自己的许可，其中 Claude Code 属于 Anthropic，按 Anthropic 的条款使用。SacShark 是独立项目，与 Anthropic、OpenAI 等公司没有关联。

---

## 开发

```bash
npm install
npm start          # 浏览器版：http://127.0.0.1:3725
npm run app        # 桌面窗口版
npm run dist:win   # 在 Windows 上打安装包
npm run dist:mac   # 在 Mac 上打 dmg
```

- 数据目录默认是 `用户目录/.agent-desk/`，可以用环境变量 `AGENT_DESK_DATA_DIR` 换位置。
- 打包前会自动运行 `scripts/check-public.mjs`，检查程序文件里有没有个人信息。
- 产品名、版本号、检查更新用的仓库都写在 `package.json` 里（`productName`、`version`、`updateRepo`）。`build.appId` 不要改，否则新版本没法覆盖安装旧版本。

| 文件 | 作用 |
|---|---|
| `server.js` | 本地服务（只监听 127.0.0.1）：驱动 Claude Code / Codex、权限、备份撤销 |
| `home.js` / `front.js` / `assistant.js` | 主界面的助手：前台快回复、后台派活、提示词 |
| `providers.js` | 各个 AI 后端：检测登录、需要的 Key、启动参数 |
| `voice.js` | 语音识别和语音合成 |
| `tunnel.js` / `files.js` / `webpush.js` | 手机访问、传文件、推送 |
| `officekeep.js` | Office 自动存档 |
| `migrate.js` | 升级时备份数据、迁移数据格式 |
| `main.cjs` | Electron 桌面外壳 |
| `public/` | 页面 |
