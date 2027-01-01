<p align="center"><img src="brand/logo-1024.png" width="140" alt="SacShark"></p>

<h1 align="center">SacShark</h1>

<p align="center"><b>A desktop AI assistant with character, who remembers how you like things.</b><br>
She answers in a second or two and gets the work done through Claude Code or Codex in the background. Her memory and your records stay on your own computer.</p>

<p align="center">English · <a href="README.zh-CN.md">简体中文</a></p>

<p align="center">
  <a href="https://sacshark.com"><b>Download</b></a> ·
  <a href="https://sacshark.com">Website</a> ·
  <a href="https://github.com/SacShark/SacShark/issues">Feedback</a>
</p>

---

## Features

- **Instant reply, background execution.** Speak or type. A fast model acknowledges you in a second or two, while Claude Code or Codex carries out the task in the background and reports back when it's done.
- **Three tasks at once, without collisions.** Tasks keep track of which files each one is editing, so two never change the same file at the same time. Add instructions while they run, and undo only the step you want.
- **An assistant of your own.** The default is Iris; her name, avatar, personality and voice are all customizable. She remembers your habits and preferences, and you can view, edit or delete what she remembers at any time.
- **Reminders and scheduled tasks.** Say "remind me to turn off the stove in 20 minutes" or "check the weather every morning at 8." You get a notification, a spoken reminder and a push to your phone.
- **Looks out for you.** A heads-up before it rains, when you've been sitting too long, when it's later than you usually stay up, or when an app crashes; a few times a day at most. Anything based on your computer use is off until you turn it on.
- **Help with single-player games.** Ask her to make a single-player game easier. Saves are backed up first and can be restored at any time. Games with anti-cheat, online PvP or online verification are never modified.
- **On-device speech recognition.** Hold to talk; the transcript lands in the input box so you can edit before sending. Recognition runs locally with [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx), and audio never leaves your computer. Replies can be read aloud.
- **Remote control from your phone.** Scan a QR code to use the same interface on your phone. Get push notifications when a task finishes or needs your approval, and send files between your phone and computer.
- **Auto mode.** Routine steps run automatically. Deleting or moving files and anything involving passwords or keys still asks you first. Double-click the avatar to toggle.
- **Undoable changes.** Files are backed up before they're modified. While an Office document is open, every save also keeps a version history.
- **An app you can change.** Want it to work differently? Ask the assistant to change the app itself. Your changes are stored separately, the app restarts on its own, recovers if something breaks, and keeps them through updates.
- **Customizable status bar.** Show anything under the avatar — weather, hardware stats, live scores. Just ask the assistant to add it.
- **Dark and light.** Dark by default, with a light look or your system setting as options.

## Download

Get the latest installer from [sacshark.com](https://sacshark.com). New versions appear there first; the code and releases in this repository can be older.

| Platform | File | Notes |
|---|---|---|
| Windows 10 / 11 | `SacShark-Setup-x.y.z.exe` | The installer is code-signed. |
| macOS (Apple silicon) | `SacShark-x.y.z-arm64.dmg` | The installer is signed and notarized by Apple. Intel Macs are not supported yet. |

SacShark updates itself: it normally downloads only the changed files in the background and switches over when idle; when the app framework changes, it asks first, then installs and restarts by itself. You can also install a new version over the old one. Settings, characters and chat history are kept, and a backup is made automatically before each upgrade.

## AI providers

SacShark doesn't bundle an AI service. It uses your own accounts, and all usage is billed to them. There are three ways to get started:

- **Already signed in to Claude Code or Codex on this computer:** it's selected automatically, with nothing to set up.
- **Sign in with ChatGPT:** one click where OpenAI is available, and free accounts work too. If Codex isn't installed, SacShark downloads it from OpenAI's official GitHub and verifies the signature.
- **Use an API key:** paste a key from any provider below. In the Chinese interface, a step-by-step guide helps users in mainland China get a free one.

Supported providers:

| Provider | Requires | Notes |
|---|---|---|
| Claude Code (local) | A Claude Pro / Max subscription | Runs the official Claude Code you installed and signed in to. SacShark never reads or stores your credentials. |
| Codex (local) | A ChatGPT account | Runs the official Codex, either the one you installed or one SacShark downloads from OpenAI. Free accounts work, with limited usage. |
| Anthropic API | API key | Pay as you go. |
| DeepSeek | API key | Pay as you go. Sign up with an email address. |
| Kimi / Qwen / Zhipu GLM / ModelScope / Tencent Cloud TokenHub | API key | **For users in China.** These connect to each provider's China site, and some require a Chinese ID. Keys from their international sites don't work here. |
| Any Anthropic-compatible API | Base URL and key | Works with any service that implements the Anthropic API. |

With an API key there's nothing else to install — the Claude Code runtime ships with the app.

**Free-quota relay:** save keys for Model Studio, ModelScope and TokenHub, and when one runs out the next takes over without interrupting the task (your conversation is sent to the provider that continues it). When all of them run out, you're asked before a paid provider is used.

## Compliance

SacShark is a local client. It does not provide or resell any AI service. You use your own accounts and are bound by your provider's terms.

**Using a Claude subscription (local Claude Code)**

- SacShark simply launches the official Claude Code that you installed and signed in to, on your own computer — as if you were operating it in a terminal. It never reads, stores or forwards your credentials, and no third-party server is involved.
- Usage counts against your subscription and is governed by Anthropic's [Consumer Terms](https://www.anthropic.com/legal/consumer-terms) and [Usage Policy](https://www.anthropic.com/legal/aup). Whether this kind of use is permitted, and how usage is counted, is determined by Anthropic's terms — please review them yourself. Anthropic may limit or suspend accounts that violate its terms.
- Subscriptions are for personal use. Don't use SacShark (including Phone access) to share your subscription with others; for multi-user or product use, switch to the pay-as-you-go [Anthropic API](https://console.anthropic.com).
- Claude is only available in [supported countries and regions](https://www.anthropic.com/supported-countries). Claude Code connects to Anthropic from the computer running SacShark, so that computer must be in a supported region on a stable network (this applies to both IPv4 and IPv6). Where your phone is doesn't matter.
- If the system language is Chinese, or your IPv4 / IPv6 address is detected in China, SacShark won't select Claude Code automatically. Choosing it manually shows a risk notice that can only be confirmed after a 5-second countdown.

**Using Codex (local):** SacShark likewise only launches the official Codex, signed in by you. Sign-in happens on OpenAI's own website, and Codex keeps the credentials itself; SacShark doesn't read them. OpenAI's [Terms of Use](https://openai.com/policies/terms-of-use) apply.

**Using an API key:** Keys are stored only on your computer, encrypted through the system (Windows data protection or the macOS Keychain), and requests go directly to the provider you choose, under that provider's terms and pricing.

SacShark is an independent project. It is not affiliated with, endorsed by, or sponsored by Anthropic, OpenAI or any other provider.

## Phone access

Open **📱 Phone access** from the **Tasks** menu in the top-right corner and scan the QR code with your phone.

- **Default:** a free temporary Cloudflare tunnel. The QR code changes whenever your computer or SacShark restarts, so you'll need to scan again. Traffic is relayed through Cloudflare; file transfers are additionally end-to-end encrypted. May be unavailable or unstable from mainland China.
- **Recommended:** install [Tailscale](https://tailscale.com) on both your phone and computer and sign in to the same account. Fully encrypted, with a fixed address — no rescanning.

## Data & privacy

- Everything stays on your computer. Settings, keys, chat history, memory and characters live in `~/.agent-desk/`. SacShark runs no account or sync servers and **collects no usage data**.
- Companion reminders only look at the name of the app in front and how long it's used. They never read window titles or take screenshots. The record stays on your computer, where you can view or clear it at any time.
- While the key guide is open, the desktop app recognizes a copied key that matches that provider's format. Nothing else on the clipboard is kept, and it stops as soon as the guide closes.
- Network requests are made only for:
  - **AI conversations** — sent to the provider you choose (Anthropic, OpenAI, DeepSeek, etc.).
  - **Web search** (on by default; only with providers that can't search on their own: Kimi, Alibaba Cloud Model Studio, ModelScope and Tencent Cloud TokenHub) — search terms and the addresses of pages to read go straight from your computer to Exa (falling back to Parallel), two US companies that may use them to improve their products and train models. Turn it off in Settings.
  - **Read-aloud** (when enabled) — the text is sent to Microsoft's online speech service, falling back to your system's built-in voice offline.
  - **Weather and radar** — requested from Open-Meteo, RainViewer, NASA GIBS and Windy, using only a city or approximate location.
  - **Phone access** — through Cloudflare or Tailscale, depending on which you use.
  - **Region check** — on first launch and when you open AI provider settings (at most once every 6 hours), SacShark looks up the country of your IPv4 and IPv6 addresses (via Cloudflare, falling back to myip.ipip.net; through your system proxy if one is set). It is used only to decide whether to show the Claude Code region notice, and is never uploaded or stored elsewhere. After startup, SacShark also looks up the country of your direct (non-proxy) IPv4 address, at most once every 6 hours, only to decide whether to show the "slow connection from mainland China, please wait" hint.
  - **ChatGPT sign-in** — during first setup, OpenAI's sign-in server is contacted to see whether it's available in your region; if Codex needs to be downloaded, it comes from OpenAI's official GitHub.
  - **Single-player game help** (only when you ask to change difficulty) — the Steam store is checked to see whether the game has online PvP.
  - **Update checks** — sacshark.com and dl.sacshark.com, falling back to GitHub. No personal information is included.
  - **Feedback** — sent only when you press Send in the Feedback window: what you wrote, the contact info you chose to leave, and the version info shown in that window (optional). It is emailed to the developer through sacshark.com.
  - **First use of voice input** — the speech recognition model is downloaded from HuggingFace (or a mirror in China).
- Speech recognition runs on-device; audio is never uploaded.

## Acknowledgements

- [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) powers on-device speech recognition on Windows, macOS and Linux.
- [SenseVoiceSmall](https://huggingface.co/FunAudioLLM/SenseVoiceSmall) by FunAudioLLM / FunASR, Alibaba Group, is the speech recognition model SacShark runs on your device ([model license](https://github.com/QwenAudio/SenseVoice/blob/main/MODEL_LICENSE.md)).

## Support

- Bugs and feature requests: Settings → Feedback in the app, feedback@sacshark.com, or [open an issue](https://github.com/SacShark/SacShark/issues)
- Everything else: hi@sacshark.com
- Website: https://sacshark.com

We're not accepting pull requests at this time, but issues and suggestions are very welcome.

## License

Source-available under the [PolyForm Perimeter License 1.0.0](LICENSE):

- Free to use for individuals and companies alike, including at work, and free to modify.
- **You may not use this code to provide others with a product that competes with SacShark** — even for free, for example by rebranding and redistributing it.

This is a source-available license, not an OSI-approved open-source license.

The license covers the code, not the SacShark name, icon, mascot or the Iris character. See [Name and brand](TRADEMARKS.md).

Third-party components included in the installer are subject to their own licenses. Claude Code is owned by Anthropic and used under Anthropic's terms.

---

## Development

```bash
npm install
npm start          # browser version: http://127.0.0.1:3725
npm run app        # desktop window
npm run dist:win   # build the Windows installer
npm run dist:mac   # build the macOS dmg (run on a Mac)
```

- The data directory defaults to `~/.agent-desk/`; override it with the `AGENT_DESK_DATA_DIR` environment variable.
- `scripts/check-public.mjs` and `scripts/check-deps.mjs` run automatically before packaging, to make sure no personal information ends up in the build and no required package is missing.
- Product name, version and the update repository are set in `package.json` (`productName`, `version`, `updateRepo`). Don't change `build.appId`, or new versions won't install over old ones.

| File | Purpose |
|---|---|
| `service.js` | Local server (127.0.0.1 only): drives Claude Code / Codex, permissions, backup and undo |
| `claims.js` | Parallel tasks: which task is editing which file, waiting, and telling their changes apart for undo |
| `home.js` / `front.js` / `assistant.js` | Main assistant: fast front-line replies, background task dispatch, prompts |
| `providers.js` / `switchboard.js` | AI provider integrations: sign-in detection, keys, launch options; free-quota relay and automatic model choice |
| `codexlogin.js` / `keyguide.js` | First-time setup: ChatGPT sign-in, free key guide |
| `remind.js` / `care.js` / `games.js` | Reminders and scheduled tasks, companion reminders, single-player game help |
| `websearch.js` | Search and page reading for providers without web access |
| `voice.js` / `voice_asr_worker.js` | Speech recognition (sherpa-onnx) and text-to-speech |
| `tunnel.js` / `files.js` / `webpush.js` | Phone access, file transfer, push notifications |
| `officekeep.js` | Office auto-archive |
| `migrate.js` | Data backup and migration on upgrade |
| `update.js` / `updatesig.js` | Automatic updates and the signature check |
| `vault.js` | Encrypts saved keys |
| `main.cjs` | Electron desktop shell |
| `public/` | Front-end pages |
