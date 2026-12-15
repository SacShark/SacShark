// 语音：听（语音识别）+ 说（语音合成）。
//
// 听：SenseVoice（sherpa-onnx，本机离线识别，中英日韩粤）。模型约 240MB，第一次用时下载到 <数据目录>/models/sense-voice/。
//     识别在单独的线程里跑；15 分钟没用就卸掉，省内存。
// 说：看当前角色包 character.json 的 "voice"：
//     { "engine": "edge", "name": "zh-CN-XiaoyiNeural", "rate": "+15%" }                 —— 微软在线语音（默认）
//     { "engine": "gpt-sovits", "url": "http://127.0.0.1:9880", "ref_audio": "voice/ref.wav",
//       "prompt_text": "参考音频说的话", "prompt_lang": "zh", "aux": ["voice/a.ogg"], "speed": 1.2 }  —— 本机 GPT-SoVITS
//     GPT-SoVITS 连不上 / 出错时退回 edge。服务要不要由本程序拉起，写在用户自己的 config.json 的 voiceServers 里
//     （不放在角色包里：角色包可能是别人分享的，不能让它带一条命令进来就在你电脑上跑）。
// 合成好的音频放内存里（GET /audio/<id>），短句存盘缓存，下次秒出。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { spawn, execFile } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { systemAsrLang, lang, tr } from './i18n.js';

const APP = path.dirname(fileURLToPath(import.meta.url));
const MODEL_FILES = { 'model.int8.onnx': 239233841, 'tokens.txt': 0 };
const MODEL_REPO = 'csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17';
const MIRRORS = ['https://huggingface.co', 'https://hf-mirror.com'];
const ZH_VOICE = { engine: 'edge', name: 'zh-CN-XiaoyiNeural', rate: '+10%' };
// 英文界面的默认声音：用多语种版，用户说中文、回复是中文时它也念得出来
const EN_VOICE = { engine: 'edge', name: 'en-US-AvaMultilingualNeural', rate: '+0%' };
const defaultVoice = () => (lang() === 'en' ? EN_VOICE : ZH_VOICE);

export function createVoice({ dataDir, loadConfig, getCharacter, log = console.log }) {
  const modelDir = () => loadConfig().voiceModelDir || path.join(dataDir, 'models', 'sense-voice');
  const cacheDir = path.join(dataDir, 'voice_cache');

  // ---------------------------------------------------------------- 听
  function modelReady() {
    const d = modelDir();
    return Object.keys(MODEL_FILES).every(f => { try { return fs.statSync(path.join(d, f)).size > 0; } catch { return false; } });
  }
  let worker = null, workerReady = null, idleT = null, seq = 0;
  const waits = new Map();
  function getWorker() {
    clearTimeout(idleT);
    idleT = setTimeout(() => { worker?.terminate(); worker = null; workerReady = null; }, 15 * 60e3); // 15 分钟没用就卸掉
    idleT.unref?.();
    if (workerReady) return workerReady;
    const w = worker = new Worker(path.join(APP, 'voice_asr_worker.js'), { workerData: { dir: modelDir(), lang: loadConfig().asrLang || systemAsrLang() } });
    const ready = workerReady = new Promise((resolve, reject) => {
      w.once('message', m => (m.ready ? resolve(w) : reject(new Error(m.error))));
      w.once('error', reject);
    });
    // 换语言时旧线程被关掉：它的退出不能把新开的线程也清掉
    const drop = () => { if (worker === w) { worker = null; workerReady = null; } };
    w.on('message', m => { if (m.id != null) { const x = waits.get(m.id); waits.delete(m.id); m.error ? x?.reject(new Error(m.error)) : x?.resolve(m.text); } });
    w.on('exit', () => { for (const x of waits.values()) x.reject(new Error(tr('识别线程退出了', 'the speech recognizer stopped'))); waits.clear(); drop(); });
    ready.catch(() => { w.terminate(); drop(); });
    return workerReady;
  }
  function preload() { if (modelReady()) getWorker().catch(() => {}); }
  async function transcribe(wav) {
    const { samples, rate } = parseWav(wav);
    return transcribeSamples(samples, rate);
  }
  // 直接给采样（Float32，-1~1）：边说边出字时用
  async function transcribeSamples(samples, rate) {
    if (samples.length < rate * 0.3) return '';
    const w = await getWorker();
    const id = ++seq;
    const p = new Promise((resolve, reject) => waits.set(id, { resolve, reject }));
    w.postMessage({ id, samples, rate }, [samples.buffer]);
    return p;
  }

  // 模型下载：逐个文件下到 .part，完整了再改名；先试 huggingface，不行再试国内镜像
  let downloading = null;
  function downloadModel(onProgress = () => {}) {
    if (downloading) return downloading;
    downloading = (async () => {
      const d = modelDir();
      fs.mkdirSync(d, { recursive: true });
      for (const f of Object.keys(MODEL_FILES)) {
        const dst = path.join(d, f);
        if (fs.existsSync(dst) && fs.statSync(dst).size > 0) continue;
        let lastErr;
        for (const base of MIRRORS) {
          try { await fetchTo(`${base}/${MODEL_REPO}/resolve/main/${f}`, dst, (got, total) => onProgress(f, got, total)); lastErr = null; break; }
          catch (e) { lastErr = e; log(`下载 ${f} 失败（${base}）：${e.message}`); }
        }
        if (lastErr) throw lastErr;
      }
      return true;
    })().finally(() => { downloading = null; });
    return downloading;
  }
  async function fetchTo(url, dst, onProgress) {
    const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(30 * 60e3) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const total = Number(r.headers.get('content-length')) || 0;
    const part = dst + '.part';
    const out = fs.createWriteStream(part);
    let got = 0, lastTick = 0;
    for await (const chunk of r.body) {
      got += chunk.length;
      if (!out.write(chunk)) await new Promise(res => out.once('drain', res));
      if (Date.now() - lastTick > 1000) { lastTick = Date.now(); onProgress(got, total); }
    }
    await new Promise((res, rej) => out.end(err => (err ? rej(err) : res())));
    if (total && got !== total) throw new Error(tr(`没下完整（${got}/${total}）`, `download incomplete (${got}/${total})`));
    fs.renameSync(part, dst);
  }

  // ---------------------------------------------------------------- 说
  const audios = new Map(); // id -> { data, mime }
  function store(data, mime) {
    const id = crypto.randomBytes(6).toString('hex');
    audios.set(id, { data, mime });
    if (audios.size > 300) for (const k of [...audios.keys()].slice(0, 80)) audios.delete(k);
    return id;
  }
  function audio(id) { return audios.get(id) || null; }

  function voiceOf() {
    const c = getCharacter();
    const v = c.voice && typeof c.voice === 'object' ? c.voice : {};
    if (v.engine === 'gpt-sovits' && c.dir && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(String(v.url || ''))) {
      const inPack = p => {
        const f = path.resolve(c.dir, String(p || ''));
        return f.startsWith(path.resolve(c.dir) + path.sep) && fs.existsSync(f) ? f : null;
      };
      const ref = inPack(v.ref_audio);
      if (ref) return {
        engine: 'gpt-sovits', url: String(v.url).replace(/\/$/, ''), ref, prompt_text: String(v.prompt_text || ''), prompt_lang: String(v.prompt_lang || 'zh'),
        aux: (Array.isArray(v.aux) ? v.aux : []).map(inPack).filter(Boolean), speed: Number(v.speed) || 1,
        fallback: { ...defaultVoice(), ...(v.fallback || {}), engine: 'edge' }, tag: `${c.id}-sovits-${v.cache_tag || ''}`,
      };
    }
    // 英文界面：角色给的 edge 声音不是英文/多语种的（比如只写了中文声音），又没在 en 块里专门给声音，就换成英文默认声音
    const okForLang = lang() !== 'en' || c.voiceForEn || /^en-|Multilingual/.test(String(v.name || ''));
    if (v.engine === 'edge' && okForLang && /^[a-z]{2}-[A-Z]{2}-\w+Neural$/.test(String(v.name || ''))) return { engine: 'edge', name: v.name, rate: v.rate || '+0%', tag: `edge-${v.name}-${v.rate || ''}` };
    const d = defaultVoice();
    return { ...d, tag: `edge-${d.name}-${d.rate}` };
  }

  let edgeMod = null;
  async function edge(text, v) {
    edgeMod ||= await import('msedge-tts');
    const tts = new edgeMod.MsEdgeTTS();
    await tts.setMetadata(v.name, edgeMod.OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    const { audioStream } = tts.toStream(text, { rate: v.rate || '+0%' });
    const bufs = [];
    await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('edge 合成超时')), 8000);
      audioStream.on('data', d => bufs.push(d));
      audioStream.on('close', () => { clearTimeout(t); res(); });
      audioStream.on('error', e => { clearTimeout(t); rej(e); });
    });
    try { tts.close(); } catch { /* ignore */ }
    const b = Buffer.concat(bufs);
    if (!b.length) throw new Error('edge 没返回声音');
    return { data: b, mime: 'audio/mpeg', ext: 'mp3' };
  }

  // GPT-SoVITS：config.json 的 voiceServers[url] = { cmd: [...], cwd } 时，用到才拉起，15 分钟没用就关掉（它常驻占显存）
  let sovitsProc = null, sovitsIdle = null, sovitsStarting = null;
  async function up(url) {
    try { await fetch(url + '/', { signal: AbortSignal.timeout(800) }); return true; } catch { return false; }
  }
  async function ensureSovits(url) {
    if (await up(url)) return true;
    const srv = (loadConfig().voiceServers || {})[url];
    if (!srv?.cmd?.length) return false;
    sovitsStarting ||= (async () => {
      if (!sovitsProc || sovitsProc.exitCode != null) {
        log('启动角色语音服务（GPT-SoVITS）');
        const logf = fs.openSync(path.join(dataDir, 'voice_server.log'), 'a');
        sovitsProc = spawn(srv.cmd[0], srv.cmd.slice(1), { cwd: srv.cwd || undefined, stdio: ['ignore', logf, logf], windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
        sovitsProc.on('exit', () => { sovitsProc = null; });
      }
      const until = Date.now() + 120e3;
      while (Date.now() < until) {
        if (await up(url)) return true;
        if (!sovitsProc) return false;
        await new Promise(r => setTimeout(r, 1000));
      }
      return false;
    })().finally(() => { sovitsStarting = null; });
    return sovitsStarting;
  }
  function touchSovits() {
    clearTimeout(sovitsIdle);
    sovitsIdle = setTimeout(stopSovits, 15 * 60e3);
    sovitsIdle.unref?.();
  }
  function stopSovits(why = '15 分钟没用') {
    if (!sovitsProc) return;
    const pid = sovitsProc.pid;
    if (process.platform === 'win32') spawn('taskkill', ['/T', '/F', '/PID', String(pid)], { windowsHide: true });
    else sovitsProc.kill();
    sovitsProc = null;
    log(`角色语音服务已关掉（${why}，让出显存）`);
  }
  let sovitsLock = Promise.resolve();
  async function sovits(text, v) {
    if (!(await ensureSovits(v.url))) throw new Error('角色语音服务没起来');
    touchSovits();
    const run = sovitsLock.then(async () => {
      const r = await fetch(v.url + '/tts', {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(60000),
        body: JSON.stringify({
          text, text_lang: /^[぀-ヿ\s、。！？]+$/.test(text) ? 'ja' : 'zh', ref_audio_path: v.ref, prompt_text: v.prompt_text, prompt_lang: v.prompt_lang,
          aux_ref_audio_paths: v.aux, text_split_method: 'cut0', media_type: 'wav', speed_factor: v.speed, parallel_infer: false,
        }),
      });
      if (!r.ok) throw new Error(`GPT-SoVITS HTTP ${r.status}`);
      return { data: Buffer.from(await r.arrayBuffer()), mime: 'audio/wav', ext: 'wav' };
    });
    sovitsLock = run.catch(() => {});
    return run;
  }

  // 在线语音不可用（断网、连不上微软、接口变了）时，用系统自带的语音兜底：音质一般，但总能念出来。
  // Windows：系统语音（System.Speech，中文用慧慧、英文用 Zira 之类装了的）；Mac：say（中文用婷婷，没有就用默认声音）。
  // 要念的字经环境变量 / 文件传进去，不拼进命令行。
  function systemTts(text) {
    const id = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    const out = path.join(os.tmpdir(), `pk-tts-${id}.wav`), txt = path.join(os.tmpdir(), `pk-tts-${id}.txt`);
    const zh = /\p{Script=Han}/u.test(text);
    const run = (cmd, args, env) => new Promise((res, rej) => execFile(cmd, args, { timeout: 20000, windowsHide: true, env: { ...process.env, ...env } }, e => e ? rej(e) : res()));
    return (async () => {
      try {
        if (process.platform === 'win32') {
          const ps = `Add-Type -AssemblyName System.Speech; $s=New-Object System.Speech.Synthesis.SpeechSynthesizer; `
            + `$v=$s.GetInstalledVoices()|Where-Object{$_.Enabled -and $_.VoiceInfo.Culture.Name -like '${zh ? 'zh-*' : 'en-*'}'}|Select-Object -First 1; `
            + `if($v){$s.SelectVoice($v.VoiceInfo.Name)}; $s.Rate=1; $s.SetOutputToWaveFile($env:PK_OUT); $s.Speak($env:PK_TEXT); $s.Dispose()`;
          await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { PK_OUT: out, PK_TEXT: text });
        } else if (process.platform === 'darwin') {
          fs.writeFileSync(txt, text);
          const args = ['-f', txt, '-o', out, '--file-format=WAVE', '--data-format=LEI16@22050'];
          try { await run('say', zh ? ['-v', 'Tingting', ...args] : args); } catch { await run('say', args); }
        } else return null;
        const data = fs.readFileSync(out);
        return data.length > 1000 ? { data, mime: 'audio/wav', ext: 'wav', system: true } : null;
      } catch (e) { log(`系统语音也失败了：${e.message}`); return null; }
      finally { for (const f of [out, txt]) try { fs.unlinkSync(f); } catch { /* ignore */ } }
    })();
  }

  // 合成一句，返回 /audio/<id>；失败返回 null（只显示文字）
  async function synth(text) {
    text = String(text || '').trim();
    if (!text) return null;
    const v = voiceOf();
    const key = path.join(cacheDir, v.tag.replace(/[^\w.-]+/g, '_'), crypto.createHash('sha1').update(text).digest('hex').slice(0, 16));
    for (const ext of ['wav', 'mp3']) {
      try { const b = fs.readFileSync(`${key}.${ext}`); return '/audio/' + store(b, ext === 'wav' ? 'audio/wav' : 'audio/mpeg'); } catch { /* 没缓存 */ }
    }
    let out = null;
    if (v.engine === 'gpt-sovits') {
      try { out = await sovits(text, v); } catch (e) { log(`角色语音失败，改用 edge：${e.message}`); }
    }
    if (!out) {
      const ev = v.engine === 'edge' ? v : v.fallback;
      try { out = await edge(text, ev); } catch (e1) { // 偶尔会卡住：再试一次
        try { out = await edge(text, ev); } catch (e) {
          log(`在线语音失败，改用系统语音：${e.message}`);
          out = await systemTts(text);
          if (!out) return null;
        }
      }
    }
    if (text.length <= 20 && !out.system) {   // 系统语音是临时兜底，不存，下次还先试在线的 // 短句（应答类）存盘，下次秒出
      try { fs.mkdirSync(path.dirname(key), { recursive: true }); fs.writeFileSync(`${key}.${out.ext}`, out.data); } catch { /* 存不了就算了 */ }
    }
    return '/audio/' + store(out.data, out.mime);
  }

  // 按下说话时就开始准备：识别模型 + 角色语音服务（冷启动要几十秒，等说完再起就太慢了）
  function warm() {
    preload();
    const v = voiceOf();
    if (v.engine === 'gpt-sovits' && loadConfig().voiceOn === true && !loadConfig().mute) ensureSovits(v.url).then(ok => ok && touchSovits()).catch(() => {});
  }

  // 改了识别语言：关掉识别线程，下次用时按新语言重开
  function resetAsr() { const w = worker; worker = null; workerReady = null; try { w?.terminate(); } catch { /* ignore */ } }
  return { systemTts, modelReady, preload, warm, transcribe, transcribeSamples, resetAsr, downloadModel, isDownloading: () => !!downloading, synth, audio, voiceOf, stopSovits };
}

// ---------------------------------------------------------------- 工具
// 网页上传的是 16 位单声道 PCM 的 WAV（页面自己用 Web Audio 录、自己打包）
export function parseWav(buf) {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error(tr('不是 WAV', 'not a WAV file'));
  let off = 12, rate = 16000, ch = 1, bits = 16, data = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4), size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') { ch = buf.readUInt16LE(off + 10); rate = buf.readUInt32LE(off + 12); bits = buf.readUInt16LE(off + 22); }
    else if (id === 'data') { data = buf.subarray(off + 8, Math.min(buf.length, off + 8 + size)); break; }
    off += 8 + size + (size & 1);
  }
  if (!data || bits !== 16) throw new Error(tr('只支持 16 位 PCM', 'only 16-bit PCM is supported'));
  const n = Math.floor(data.length / 2 / ch);
  const samples = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let c = 0; c < ch; c++) s += data.readInt16LE((i * ch + c) * 2);
    samples[i] = s / ch / 32768;
  }
  return { samples, rate };
}

// 最简单的 multipart/form-data 解析（只认我们自己页面发的：audio 文件 + client 字段）
export async function readMultipart(req, limit = 64 * 1024 * 1024) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(req.headers['content-type'] || '');
  if (!m) throw new Error(tr('不是 multipart', 'not multipart'));
  const boundary = Buffer.from('--' + (m[1] || m[2]));
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > limit) throw new Error(tr('录音太大', 'recording too large')); chunks.push(c); }
  const body = Buffer.concat(chunks);
  const out = {};
  let pos = body.indexOf(boundary);
  while (pos >= 0) {
    const start = pos + boundary.length + 2; // 跳过 \r\n
    const next = body.indexOf(boundary, start);
    if (next < 0) break;
    const part = body.subarray(start, next - 2);
    const he = part.indexOf('\r\n\r\n');
    if (he > 0) {
      const head = part.toString('utf8', 0, he), content = part.subarray(he + 4);
      const name = /name="([^"]*)"/i.exec(head)?.[1];
      if (name) out[name] = /filename=/i.test(head) ? content : content.toString('utf8');
    }
    pos = next;
  }
  return out;
}

// 念出来的版本：去掉代码、链接、markdown 符号；太长只念开头
export function speakable(md, max = 220) {
  let s = String(md || '')
    .replace(/```[\s\S]*?```/g, tr('（代码见屏幕）', ' (code on screen) '))
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, tr('链接', 'a link'))
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/[*_~|#]+/g, '')
    .replace(/[A-Za-z]:\\[^\s，。、]+/g, tr('这个路径', 'this path'))
    .replace(/\s*\n+\s*/g, tr('。', '. ')).replace(/。{2,}/g, '。').replace(/([，。！？；：])。/g, '$1').replace(/([.!?;:…])\s*\.\s/g, '$1 ')
    .replace(/\s+/g, ' ').trim();
  if (s.length > max) {
    const cut = s.slice(0, max);
    const end = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('！'), cut.lastIndexOf('？'), cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
    s = (end > 40 ? cut.slice(0, end + 1) : cut + '…') + tr('详细的在屏幕上。', ' The details are on screen.');
  }
  return s;
}

// 按句切开，太短的并到前一句；第一句太长就在逗号处先切一刀（越短越早出声）
export function splitSentences(text) {
  const parts = String(text).split(/(?<=[。！？!?；;…])|(?<=[a-z\d)"'][.])\s+(?=[A-Z"'])/).map(x => x.trim()).filter(Boolean);
  const out = [];
  for (const p of parts) { if (out.length && out[out.length - 1].length < 8) out[out.length - 1] += (/[.!?;]$/.test(out[out.length - 1]) ? ' ' : '') + p; else out.push(p); }
  if (!out.length) return text ? [text] : [];
  const m = /[，,、]/.exec(out[0].slice(6));
  if (out[0].length > 14 && m) { const cut = 6 + m.index + 1; out.splice(0, 1, out[0].slice(0, cut), out[0].slice(cut)); }
  return out.filter(Boolean);
}
