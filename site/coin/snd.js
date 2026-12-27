// 软件里的金币窗口和官网 /coin 共用（官网那份 site/coin/snd.js 由 scripts/site-coin.mjs 复制过去，别直接改）。
// 金币的声音：跨年金币是八音盒《友谊地久天长》（公有领域旋律），自己合成的；首批鲨鱼是钢琴版萨蒂《裸体歌舞一号》（1888，公有领域），用爱荷华大学公开的施坦威单音拼的（可用于任何项目，无限制）；循环放，加上烟花、翻面的音效（现场合成）。
// 第一次点或拖金币才响；左上角的按钮能关，关了会记住。切到别的页面就停。音乐每拍 0.5 秒（首批鲨鱼 0.9 秒），一圈多长按文件算，beat() 告诉金币下一拍在多久以后。
// 软件里另给：src 音乐地址；ac 点开窗口那一下建好的 AudioContext；level() 现在该多大声，0=不出声（静音、助手在说话、在录音），每 0.2 秒看一次；关窗口时调 stop()
window.CoinSound = (btn, gem, o = {}) => {
  const AC = window.AudioContext || window.webkitAudioContext, BEAT = gem ? .9 : .5, PRE = .25, LOUD = .4, MUSIC = gem ? .647 : .427; let ac = null, main = null, tune = null, room = null, nz = null, buf = null, t0 = 0, k = -1, live = false, off = false, lv = o.level ? o.level() : 1, gone = false;
  try { off = localStorage.getItem('coinMute') === '1'; } catch { /* 存不了就只管这次 */ }
  const on = () => !off && lv > 0 && !!ac && ac.state === 'running';   // 真的在响才显示「开着」
  const paint = () => { btn.setAttribute('aria-pressed', String(on())); btn.classList.toggle('off', !on()); out.onstate?.(on(), off); };
  let file = null; const load = () => file || (file = fetch(o.src || (gem ? '/coin/music-gem.m4a' : '/coin/music.m4a')).then(r => { if (!r.ok) throw 0; return r.arrayBuffer(); }).catch(() => { file = null; return null; }));
  const G = (v, to) => { const g = ac.createGain(); g.gain.value = v; g.connect(to); return g; };
  const env = (g, t, a, v, d) => { g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(v, t + a); g.gain.exponentialRampToValueAtTime(.0001, t + a + d); };
  const pan = (x, wet) => { const p = ac.createStereoPanner ? ac.createStereoPanner() : ac.createGain(); if (p.pan) p.pan.value = Math.max(-.6, Math.min(.6, x)); p.connect(main); p.connect(G(wet, room)); return p; };
  const hiss = (to, t, dur, type, f0, f1, Q, a, v) => { const s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain(); s.buffer = nz; f.type = type; f.Q.value = Q; f.frequency.setValueAtTime(f0, t); f.frequency.exponentialRampToValueAtTime(f1, t + dur); env(g, t, a, v, dur - a); s.connect(f); f.connect(g); g.connect(to); s.start(t, Math.random()); s.stop(t + dur + .05); };
  const tone = (to, t, f0, f1, ft, a, v, d) => { const o = ac.createOscillator(), g = ac.createGain(); o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + ft); env(g, t, a, v, d); o.connect(g); g.connect(to); o.start(t); o.stop(t + a + d + .05); };
  const make = () => { ac = o.ac || new AC(); const lim = ac.createDynamicsCompressor(); lim.threshold.value = -12; lim.ratio.value = 8; lim.connect(ac.destination); main = G(0, lim); tune = G(0, ac.destination); ac.onstatechange = paint;   // 音乐直接出去，不过限幅器，免得被压闷；音效才过
    const sr = ac.sampleRate; nz = ac.createBuffer(1, sr * 2, sr); const d = nz.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const ir = ac.createBuffer(2, Math.round(sr * 1.8), sr); for (let c = 0; c < 2; c++) { const x = ir.getChannelData(c); let l = 0; for (let i = 0; i < x.length; i++) { l += (Math.random() * 2 - 1 - l) * .3; x[i] = l * Math.exp(-i / sr * 3.2); } } room = ac.createConvolver(); room.buffer = ir; room.connect(G(.35, main)); };
  const vol = v => { main.gain.setTargetAtTime(v * lv, ac.currentTime, .12); tune.gain.setTargetAtTime(v && MUSIC * lv, ac.currentTime, .12); };
  // 点之前就把音乐下载、解码、排好，声音设备先停着：点一下只是放行，第一个音马上就响。浏览器允许自动播放时，不点也会响
  let busy = null; const prime = () => busy || (busy = (async () => {
    if (!AC || off || gone || !lv) return false; if (!ac) try { make(); } catch { return false; }
    if (document.hidden) ac.suspend().catch(() => {});
    const b = await load(); if (!b || gone) return false;
    try { buf || (buf = await new Promise((ok, no) => { const p = ac.decodeAudioData(b.slice(0), ok, no); p?.then?.(ok, no); })); } catch { return false; } if (gone) return false;
    // 文件头尾各多录了一段循环内容，编码器在开头垫的那点空白不影响接缝
    if (!live) { live = true; const s = ac.createBufferSource(), m = G(0, tune); s.buffer = buf; s.loop = true; s.loopStart = PRE; s.loopEnd = PRE + Math.round(buf.duration - .75); s.connect(m); t0 = ac.currentTime + .01; s.start(t0, PRE); m.gain.setValueAtTime(0, t0); m.gain.linearRampToValueAtTime(1, t0 + .015); k = -1; beat.on = !off; if (!off) { main.gain.value = LOUD * lv; tune.gain.value = MUSIC * lv; } }
    return true; })().then(ok => { if (!ok) busy = null; else if (!gone) paint(); return ok; }));
  // 在点按里调用：苹果要求放行必须在手指动作里，而且只认点一下，甩、拖都不算
  const go = () => {
    if (!AC || off || gone || !lv || document.hidden) return; if (!ac) try { make(); } catch { return; }
    if (ac.state !== 'running') { ac.resume().catch(() => {}); try { const s = ac.createBufferSource(); s.buffer = ac.createBuffer(1, 1, ac.sampleRate); s.connect(ac.destination); s.start(); } catch { /* 有的苹果系统要真放一下才放行 */ } } if (live) vol(LOUD); prime(); };
  // 金币要放下一朵烟花：给出它该在多少秒后炸开。声音从喇叭出来还有一点延迟，一起算上
  const lag = () => Math.min(.25, ac.outputLatency || ac.baseLatency || 0), ok = () => beat.on && lv > 0 && ac.state === 'running' && !off;
  const beat = () => { if (!ok()) { beat.on = beat.on && !off; return undefined; } const now = ac.currentTime - lag() - t0; k = Math.max(k + 1, Math.ceil((now + .4) / BEAT)); return k * BEAT - now; };
  beat.on = false;
  btn.onclick = () => { if (!off && !on()) return go();   // 还没响过：点按钮是打开，不是关掉
    off = !off; try { localStorage.setItem('coinMute', off ? '1' : '0'); } catch { /* 同上 */ } paint(); if (off) { if (ac) { vol(0); setTimeout(() => { if (off) ac.suspend().catch(() => {}); }, 500); } beat.on = false; } else { if (live && buf) { beat.on = true; k = -1; } go(); } };
  const seen = () => { if (!ac || off || gone) return; document.hidden ? ac.suspend().catch(() => {}) : ac.resume().catch(() => {}); }; document.addEventListener('visibilitychange', seen);
  const tick = o.level ? setInterval(() => { const n = o.level(); if (n === lv) return; lv = n; if (live && !off) { vol(LOUD); if (lv) { beat.on = true; k = -1; } } if (lv) prime(); paint(); }, 200) : 0;
  const out = { onstate: null, stop() { if (gone) return; gone = true; clearInterval(tick); document.removeEventListener('visibilitychange', seen); if (!ac) return void o.ac?.close().catch(() => {}); beat.on = false; vol(0); setTimeout(() => ac.close().catch(() => {}), 450); }, go, load, beat, get want() { return !!AC && !off && !on(); }, get state() { return { ctx: ac && ac.state, live, off, beat: beat.on, lv, t: ac && ac.currentTime - t0 }; },
    fire(w, big, x) { if (!ac || ac.state !== 'running' || off || !lv) return; const t = Math.max(ac.currentTime + .005, ac.currentTime + w - lag()), p = pan(x, .9), v = big ? 1 : .45; tone(p, t, 120, 42, .3, .008, .34 * v, .5); hiss(p, t, big ? .9 : .5, 'lowpass', big ? 1500 : 2400, 160, .4, .008, .5 * v); if (big) hiss(p, t + .12, .9, 'highpass', 5200, 3800, .3, .12, .035); },
    // 甩着转：出手一阵风声，每过半圈叮一下（越快越密越亮），停稳了再响收尾的两三个音
    spin(v) { if (!ac || ac.state !== 'running' || off || !lv) return; hiss(pan(0, .6), ac.currentTime + .005, .35 + Math.min(.5, v / 50), 'bandpass', 700 + v * 40, 1800 + v * 60, 1.2, .06, .12 + Math.min(.2, v / 120)); },
    turn(v) { if (!ac || ac.state !== 'running' || off || !lv) return; const t = ac.currentTime + .003, p = pan(Math.random() * .5 - .25, .7), a = Math.min(.1, .025 + v * .004), f = (gem ? 2349.3 : 2093) * (1 + Math.min(.35, v * .012)); tone(p, t, f, f, .05, .002, a, .22); tone(p, t, f * 2.76, f * 2.76, .05, .001, a * .35, .1); },
    land(side) { if (!ac || ac.state !== 'running' || off || !lv) return; const t = ac.currentTime + .005, p = pan(0, .8); (gem ? side % 2 ? [880, 1174.66, 1760] : [1760, 1174.66] : side % 2 ? [698.46, 1046.5, 1396.9] : [1396.9, 1046.5]).forEach((f, i) => { const q = t + i * .09; tone(p, q, f, f, .1, .004, .13, 1.1); tone(p, q, f * 2.76, f * 2.76, .1, .002, .025, .3); }); },
    flip(side) { if (!ac || ac.state !== 'running' || off || !lv) return; const t = ac.currentTime + .005, p = pan(0, .8); hiss(p, t, .5, 'bandpass', 500, 2600, 1.1, .2, .22); (gem ? side % 2 ? [880, 1174.66, 1760] : [1760, 1174.66] : side % 2 ? [698.46, 1046.5, 1396.9] : [1396.9, 1046.5]).forEach((f, i) => { const q = t + .34 + i * .09; tone(p, q, f, f, .1, .004, .13, 1.1); tone(p, q, f * 2.76, f * 2.76, .1, .002, .025, .3); }); } };
  paint(); if (!off) prime();
  return out;
};
