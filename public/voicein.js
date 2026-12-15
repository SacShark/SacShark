// 小输入框的语音输入（设置、卡片、历史搜索、起名字、写反馈……各个页面共用）：
//   1. VoiceIn.attach(输入框)：右边放一个麦克风按钮。按住说话、松手填入；或者点一下开始、再点一下结束。
//   2. 电脑上按住说话键（默认 End）：光标在这种输入框里时，说的话填进这个框，不发给助手（见 home.js 的 /api/ptt/field）。
//   3. 主界面的「按住说话」大按钮：光标在这种输入框里时，同样填进这个框（见 home.html 的 start()）。
// 主输入框（#txt）有自己的一套录音代码，不走这里；密码、网址、模型名这类不适合说的框不接。
// 识别在本机完成：录音只发给电脑上的 SacShark 服务。
(function () {
  const EN = document.documentElement.dataset.lang === 'en', L = (zh, en) => EN ? en : zh;
  const MIC = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"/></svg>';
  const css = document.createElement('style');
  css.textContent = `.vi{position:relative;display:flex;min-width:0;box-sizing:border-box}
.vi>input,.vi>textarea{flex:1 1 auto!important;width:100%!important;min-width:0!important;margin:0!important;box-sizing:border-box;padding-right:38px!important}
.vi>button.vib{position:absolute;right:5px;bottom:50%;transform:translateY(50%);width:28px;height:28px;min-width:0;min-height:0;padding:0;margin:0;border:0;border-radius:50%;background:transparent;color:#8a8a96;display:grid;place-items:center;cursor:pointer;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none}
.vi.area>button.vib{bottom:6px;transform:none}
.vi>button.vib:hover{background:rgba(128,128,140,.2);color:inherit}
.vi>button.vib.prep{color:#4da3ff}
.vi>button.vib.rec{background:#f85149;color:#fff;animation:vip 1.2s ease-in-out infinite}
@keyframes vip{50%{box-shadow:0 0 0 5px rgba(248,81,73,.22)}}
@media (prefers-reduced-motion:reduce){.vi>button.vib.rec{animation:none}}
.vitip{position:fixed;z-index:2147483000;max-width:min(320px,calc(100vw - 16px));background:#1d1d24;color:#ececf1;border:1px solid #3a3a46;border-radius:10px;padding:7px 11px;font:13px/1.45 system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.4)}
.vitip button{margin-left:8px;padding:3px 10px;border-radius:8px;border:0;background:#4da3ff;color:#000;font:inherit;cursor:pointer}`;
  document.head.appendChild(css);

  const fields = new WeakSet();   // 接了语音输入的框
  const btnOf = new WeakMap();
  // 光标现在在哪个接了语音的框里（框收起来了不算）
  function field() { const e = document.activeElement; return e && fields.has(e) && !e.disabled && !e.readOnly && e.offsetParent !== null ? e : null; }

  let tipEl = null, tipT = 0;
  function tip(el, text, btn, ms = 3500) {
    clearTimeout(tipT); tipEl?.remove(); tipEl = null; if (!text) return;
    const t = tipEl = document.createElement('div'); t.className = 'vitip'; t.setAttribute('role', 'status'); t.textContent = text;
    if (btn) { const b = document.createElement('button'); b.type = 'button'; b.textContent = btn.label; b.onclick = () => { tip(); btn.run(); }; t.appendChild(b); ms = 10000; }
    (el.closest('dialog[open]') || document.body).appendChild(t);   // 弹窗在最上层，提示要放进弹窗里才看得见
    const r = el.getBoundingClientRect(), h = t.offsetHeight, w = t.offsetWidth;
    t.style.left = Math.max(8, Math.min(r.right - w, innerWidth - w - 8)) + 'px';
    t.style.top = (r.top - h - 6 > 8 ? r.top - h - 6 : Math.min(r.bottom + 6, innerHeight - h - 8)) + 'px';
    if (ms) tipT = setTimeout(() => { t.remove(); if (tipEl === t) tipEl = null; }, ms);
  }
  // 识别结果的提示：没下载识别模型时，直接给一个下载按钮
  function tipResult(el, j) {
    if (j.need === 'model') return tip(el, j.msg, { label: L('下载', 'Download'), run: () => { fetch('/api/voice/model', { method: 'POST' }).catch(() => {}); tip(el, L('开始下载，完成后即可语音输入', 'Downloading. Voice input will work when it finishes'), null, 5000); } });
    tip(el, j.msg || L('没听清，请再说一遍', "Didn't catch that. Say it again"));
  }

  // ---------- 把字填进框里：插在光标处（选中的文字会被替换）
  const CJK = /[\u3000-\u9fff\uff00-\uffef]/;
  const join = (a, b) => !a || !b || /\s$/.test(a) || /^\s/.test(b) || CJK.test(a.slice(-1)) || CJK.test(b[0]) ? a + b : a + ' ' + b;
  function spot(el) { let s = el.value.length, e = s; try { if (el.selectionStart != null) { s = el.selectionStart; e = el.selectionEnd; } } catch { /* 有的类型没有光标位置 */ } return { a: el.value.slice(0, s), b: el.value.slice(e), old: el.value }; }
  function put(el, at, text, done) {
    if (el.tagName === 'INPUT') text = text.replace(/[。.，,]+$/, '');   // 名字、搜索词这类单行的，去掉识别模型自动加的句号
    let head = join(at.a, text), all = join(head, at.b);
    if (el.maxLength > 0) all = all.slice(0, el.maxLength);
    el.value = all;
    const c = Math.min(head.length, all.length); try { el.setSelectionRange(c, c); } catch { /* 同上 */ }
    if (el.tagName === 'TEXTAREA') el.scrollTop = el.scrollHeight;
    if (done) { el.dispatchEvent(new Event('input', { bubbles: true })); if (document.hasFocus()) el.focus({ preventScroll: true }); }
  }

  // ---------- 录音（Web Audio 采样打包成 WAV；每次重新开麦克风，录完马上关）
  let cur = null;
  const timeout = (p, ms) => Promise.race([p, new Promise(r => setTimeout(r, ms))]);
  // paint(状态)：'prep' 准备中 / 'rec' 录音中 / 'busy' 识别中 / '' 结束
  async function begin(el, paint) {
    if (cur) return null;
    const c = cur = { el, paint, at: spot(el), bufs: [], t0: performance.now(), sid: Math.random().toString(36).slice(2, 10), seq: 0, pos: 0, busy: false, dead: false };
    paint('prep'); tip();
    dispatchEvent(new CustomEvent('voicein:start'));   // 主界面：说话时别再念
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      c.ctx = new Ctx(); if (c.ctx.state !== 'running') timeout(c.ctx.resume(), 800);
      if (!navigator.mediaDevices) throw new Error(L('手机需使用 https 地址', 'phones need the https address'));
      c.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (cur !== c) { close(c); return null; }
      c.src = c.ctx.createMediaStreamSource(c.stream); c.proc = c.ctx.createScriptProcessor(4096, 1, 1);
      c.proc.onaudioprocess = ev => c.bufs.push(new Float32Array(ev.inputBuffer.getChannelData(0)));
      c.src.connect(c.proc); c.proc.connect(c.ctx.destination); c.rate = c.ctx.sampleRate;
      c.live = setInterval(() => tick(c), 450); c.max = setTimeout(() => end(), 300e3);   // 最多录 5 分钟
      paint('rec');
      return c;
    } catch (e) {
      if (cur === c) cur = null;
      close(c); paint('');
      tip(el, L('无法使用麦克风：', "Can't use the microphone: ") + e.message);
      return null;
    }
  }
  function close(c) {
    clearInterval(c.live); clearTimeout(c.max); c.dead = true;
    try { c.proc?.disconnect(); c.src?.disconnect(); } catch { /* ignore */ }
    c.stream?.getTracks().forEach(t => t.stop());
    try { c.ctx?.close(); } catch { /* ignore */ }
  }
  // 边说边出字：把新录到的一段降到 16kHz 送去认，先填进框里看着，松手后换成整段识别的结果
  async function tick(c) {
    if (c.busy || c.dead || !c.bufs.length) return;
    const bl = c.bufs[0].length, n = c.bufs.length * bl, ratio = c.rate / 16000; if ((n - c.pos) / c.rate < 0.35) return;
    const out = []; let p = c.pos;
    while (p + ratio <= n) { const a = Math.floor(p), b = Math.max(a + 1, Math.floor(p + ratio)); let s = 0; for (let i = a; i < b; i++) s += c.bufs[(i / bl) | 0][i % bl]; out.push(s / (b - a)); p += ratio; }
    c.pos = p; c.busy = true;
    const pcm = new Int16Array(out.length); for (let k = 0; k < out.length; k++) { const x = Math.max(-1, Math.min(1, out[k])); pcm[k] = x < 0 ? x * 0x8000 : x * 0x7fff; }
    try {
      const j = await (await fetch(`/api/voice/partial?sid=${c.sid}&seq=${c.seq}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: pcm.buffer })).json();
      c.seq++; if (j.resync) c.dead = true; else if (j.text && !c.dead) put(c.el, c.at, j.text);
    } catch { c.dead = true; }
    c.busy = false;
  }
  function wav(bufs, n, rate) {
    const v = new DataView(new ArrayBuffer(44 + n * 2)), s = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
    s(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); s(8, 'WAVE'); s(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
    v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    s(36, 'data'); v.setUint32(40, n * 2, true);
    let o = 44; for (const b of bufs) for (let i = 0; i < b.length; i++, o += 2) { const x = Math.max(-1, Math.min(1, b[i])); v.setInt16(o, x < 0 ? x * 0x8000 : x * 0x7fff, true); }
    return new Blob([v], { type: 'audio/wav' });
  }
  async function end() {
    const c = cur; if (!c) return;
    if (!c.proc) { cur = null; c.paint(''); tip(c.el, L('松开过早，请等按钮变红后再说话', 'Released too early. Wait for the button to turn red')); return; }   // 麦克风还没准备好
    if (c.ending) return; c.ending = true;
    close(c); c.paint('busy');
    const n = c.bufs.reduce((a, b) => a + b.length, 0);
    const back = j => { c.el.value = c.at.old; tipResult(c.el, j); };
    if (n < c.rate * 0.3) back({ msg: n ? L('录音过短，请按住久一些', 'Too short. Hold a little longer') : L('未录到声音，请重试', 'No sound recorded. Try again') });
    else {
      const fd = new FormData(); fd.append('audio', wav(c.bufs, n, c.rate), 'a.wav');
      let j = null;
      for (let i = 0; i < 3 && !j; i++) {
        try { const r = await fetch('/api/voice?fill=1&field=1', { method: 'POST', body: fd, signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error(r.status); j = await r.json(); } catch { await new Promise(r => setTimeout(r, 1200)); }
      }
      if (j && j.text) put(c.el, c.at, j.text, true); else back(j || { msg: L('识别失败，请检查网络', "Couldn't recognize. Check the network") });
    }
    cur = null; c.paint('');
  }

  // ---------- 一个按钮的按法：按住说话、松手填入；点一下（不到 0.35 秒）= 一直录到再点一下
  function bind(btn, e, el, paint) {
    e.preventDefault(); e.stopPropagation();
    if (cur) { if (cur.latched) end(); return; }
    const t0 = performance.now(); try { btn.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    const c = { }; begin(el, paint); c.c = cur;
    const up = ev => {
      btn.removeEventListener('pointerup', up); btn.removeEventListener('pointercancel', up);
      if (cur !== c.c || !cur) return;
      if (ev.type === 'pointerup' && performance.now() - t0 < 350) { cur.latched = true; return; }
      end();
    };
    btn.addEventListener('pointerup', up); btn.addEventListener('pointercancel', up);
  }

  function attach(el) {
    if (!el || fields.has(el) || !el.parentNode) return;
    fields.add(el);
    const cs = getComputedStyle(el), w = document.createElement('span'), area = el.tagName === 'TEXTAREA';
    w.className = 'vi' + (area ? ' area' : '');
    w.style.flex = cs.flex; w.style.margin = cs.margin; w.style.minWidth = cs.minWidth; w.style.alignSelf = cs.alignSelf;
    if (!(parseFloat(cs.flexGrow) > 0)) w.style.width = '100%';
    const had = document.activeElement === el;
    el.before(w); w.appendChild(el);
    const b = document.createElement('button'); b.type = 'button'; b.className = 'vib'; b.innerHTML = MIC; b.tabIndex = -1;
    const idle = L('语音输入：按住说话，或点一下开始、再点一下结束', 'Voice input: hold to talk, or click to start and click again to stop');
    b.title = idle; b.setAttribute('aria-label', L('语音输入', 'Voice input'));
    const paint = s => { b.classList.toggle('rec', s === 'rec'); b.classList.toggle('prep', s === 'prep' || s === 'busy'); b.title = s === 'rec' ? L('正在录音，松开或再点一下结束', 'Recording. Release or click again to stop') : idle;
      if (s === 'rec') tip(el, L('正在录音…', 'Recording…'), null, 0); else if (s === 'busy') tip(el, L('识别中…', 'Recognizing…'), null, 0); else if (!s && tipEl && /…$/.test(tipEl.textContent)) tip(); };
    b.addEventListener('pointerdown', e => bind(b, e, el, paint));
    b.addEventListener('mousedown', e => e.preventDefault());   // 光标留在输入框里
    b.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); });   // 外面的卡片不要当成点了自己
    b.addEventListener('contextmenu', e => e.preventDefault());
    w.appendChild(b); btnOf.set(el, { b, paint });
    el.addEventListener('focus', listen); el.addEventListener('blur', unlisten);
    if (had) el.focus(); if (document.activeElement === el) listen();
  }

  // ---------- 电脑上的说话键：光标在框里时，告诉服务「这次说的填到这里」。窗口切到后台会失去焦点，自动恢复成跟助手说
  let es = null, rec = null;
  function listen() {
    if (es) return;
    const s = es = new EventSource('/api/ptt/field');
    s.onmessage = ev => {
      let j; try { j = JSON.parse(ev.data); } catch { return; }
      if (j.k === 'down') { const el = field(); if (!el) return; rec = { el, at: spot(el) }; btnOf.get(el)?.paint('rec'); dispatchEvent(new CustomEvent('voicein:start')); return; }
      if (!rec) return;
      const r = rec; if (j.k === 'up') { btnOf.get(r.el)?.paint('busy'); return; }
      rec = null; btnOf.get(r.el)?.paint('');
      if (j.text) put(r.el, r.at, j.text, true); else if (j.k !== 'cancel') tipResult(r.el, j);
      if (!field()) unlisten();
    };
    s.onerror = () => { if (s.readyState === EventSource.CLOSED && es === s) es = null; };   // 没开按键说话、或不是在电脑本机打开：服务回 204，不再重连
  }
  function unlisten() { if (rec) return; es?.close(); es = null; }   // 正在录的等结果回来再断

  window.VoiceIn = { attach, field, hold: bind, busy: () => !!cur };
})();
