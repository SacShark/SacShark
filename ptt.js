// 电脑上按住一个键说话（默认 End）：松开后录音交给本机识别，回复在电脑音箱上念。
// 真正看按键、录音、放声音的是 tools/ptt.ps1（只用 Windows 自带接口），这里管它的启动、重启和收发。
// 只在 Windows 上有。设置：config.ptt = { enabled: true/false, key: 'End', mic: '麦克风名字里的几个字（不填用系统默认）' }。
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import readline from 'node:readline';

export const PTT_ID = 'pc'; // 按键说话的"客户端"名字：回复发给它就在电脑上念

// 可以选的键（虚拟键码）
export const KEYS = {
  End: 0x23, Home: 0x24, Insert: 0x2d, Pause: 0x13, ScrollLock: 0x91, RightCtrl: 0xa3, RightAlt: 0xa5,
  F13: 0x7c, F14: 0x7d, F15: 0x7e, F16: 0x7f, F17: 0x80, F18: 0x81, F19: 0x82, F20: 0x83,
};

export function createPtt({ appDir, dataDir, loadConfig, onAudio, onPress, onDrop, log = () => {} }) {
  const DIR = path.join(dataDir, 'ptt');
  let curMic = '';
  let proc = null, ready = false, stopped = true, fails = 0, timer = null, curKey = '';
  let mics = [], micUsed = '';
  const played = []; // 播放用的临时文件，播完删

  function settings() {
    const c = loadConfig().ptt || {};
    return { enabled: process.platform === 'win32' && c.enabled !== false, key: KEYS[c.key] ? c.key : 'End', mic: String(c.mic || '') };
  }

  function start() {
    const s = settings();
    if (!s.enabled || proc) return;
    stopped = false;
    try { fs.mkdirSync(DIR, { recursive: true }); } catch { /* ignore */ }
    for (const f of fs.readdirSync(DIR)) if (/^(rec_\d+\.wav|play_\w+\.(mp3|wav))$/.test(f)) fs.rm(path.join(DIR, f), { force: true }, () => {}); // 上次留下的临时录音
    curKey = s.key; curMic = s.mic;
    const p = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(appDir, 'tools', 'ptt.ps1'), '-Vk', String(KEYS[s.key]), '-Dir', DIR, '-Mic', s.mic],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    proc = p; ready = false;
    p.stderr.on('data', d => log(`按键说话出错：${String(d).trim().slice(0, 300)}`));
    p.stdin.on('error', () => {});
    readline.createInterface({ input: p.stdout }).on('line', line => {
      if (line === 'ready') { ready = true; fails = 0; log(`电脑上按住 ${curKey} 说话：已就绪`); return; }
      if (line === 'down') { onPress?.(); return; }
      if (line === 'short' || line === 'timeout') { onDrop?.(line); return; }   // 按得太短 / 5 分钟没松：这次作废
      if (line.startsWith('mics ')) { mics = line.slice(5).split('|').filter(Boolean); return; }
      if (line.startsWith('mic ')) { micUsed = line.slice(4); log(`用的麦克风：${micUsed}`); return; }
      if (line.startsWith('up ')) {
        const [, ms, ...rest] = line.split(' ');
        const f = rest.join(' ');
        fs.readFile(f, (e, buf) => {
          fs.rm(f, { force: true }, () => {});
          if (!e) onAudio(buf, Number(ms));
        });
        return;
      }
      if (line === 'played') { const f = played.shift(); if (f) fs.rm(f, { force: true }, () => {}); return; }
      if (line.startsWith('err ')) log(`按键说话：${line.slice(4)}`);
    });
    p.on('exit', code => {
      if (proc === p) { proc = null; ready = false; }
      if (stopped) return;
      fails++;
      log(`按键说话的小助手退出了（${code}），${fails > 3 ? '不再自动重启' : '5 秒后重启'}`);
      if (fails <= 3) { clearTimeout(timer); timer = setTimeout(start, 5000); timer.unref?.(); }
    });
  }

  function stop() {
    stopped = true;
    clearTimeout(timer);
    const p = proc; proc = null; ready = false;
    if (p) { try { p.stdin.end(); } catch { /* ignore */ } setTimeout(() => { try { p.kill(); } catch { /* ignore */ } }, 2000).unref?.(); }
  }

  // 设置改了（开关 / 换键）：按新设置重来
  function apply() {
    const s = settings();
    if (!s.enabled) return stop();
    if (proc && (s.key !== curKey || s.mic !== curMic)) { stop(); setTimeout(start, 500); return; }
    fails = 0;
    start();
  }

  function send(cmd) { if (proc && ready) try { proc.stdin.write(cmd + '\n'); } catch { /* ignore */ } }

  // 在电脑上放一段声音（audio = { data, mime }）
  function play(audio) {
    if (!proc || !ready || !audio) return;
    const cfg = loadConfig();
    const vol = cfg.mute ? 0 : Math.max(0, Math.min(100, cfg.volume ?? 100));
    const f = path.join(DIR, `play_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.${/wav/.test(audio.mime) ? 'wav' : 'mp3'}`);
    fs.writeFileSync(f, audio.data);
    played.push(f);
    send(`vol ${vol / 100}`);
    send(`play ${vol * 10} ${f}`);
  }

  return {
    start, stop, apply, play,
    stopPlay: () => { send('stop'); const fs2 = played.splice(0); setTimeout(() => fs2.forEach(f => fs.rm(f, { force: true }, () => {})), 1500); },
    active: () => !!proc && ready,
    state: () => ({ ...settings(), running: !!proc && ready, supported: process.platform === 'win32', keys: Object.keys(KEYS), mics, micUsed }),
    press: () => send('press'), release: () => send('release'), // 测试用
  };
}
