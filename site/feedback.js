// 官网的「问题和建议」窗口（首页和更新记录页共用）。点任何带 data-feedback 的链接就打开；脚本没加载时，这些链接仍然是邮箱地址。
// 内容发到 /api/feedback（worker.js），转成邮件给开发者。和软件里的窗口同一个样子。
(function () {
  var zh = document.documentElement.classList.contains('zh'), T = window.SITE_T || {}, L = function (z, e) { return zh ? z : T[e] || e; }, dlg = null, told = {};
  // 只数「打开过窗口」「开始写了」各有多少人，好知道是不是有人想说却没发出来。信号是空的：不带写的内容、联系方式，也不用 cookie
  function count(k) { if (told[k]) return; told[k] = 1; try { fetch('/api/fb/' + k, { method: 'POST', keepalive: true }).catch(function () {}); } catch (e) { /* 数不到就算了 */ } }
  function info() {
    var u = navigator.userAgent, sys = /Windows/.test(u) ? 'Windows' : /iPhone|iPad/.test(u) ? 'iOS' : /Android/.test(u) ? 'Android' : /Mac OS X/.test(u) ? 'macOS' : /Linux/.test(u) ? 'Linux' : '';
    var br = /MicroMessenger/.test(u) ? L('微信', 'WeChat') : /Edg/.test(u) ? 'Edge' : /Firefox|FxiOS/.test(u) ? 'Firefox' : /Chrome|CriOS/.test(u) ? 'Chrome' : /Safari/.test(u) ? 'Safari' : '';
    return [sys, br, L('中文', 'English')].filter(Boolean);
  }
  function build() {
    var css = document.createElement('style');
    css.textContent = '.fb{width:min(480px,calc(100vw - 32px));max-height:calc(100dvh - 32px);box-sizing:border-box;padding:24px;border:1px solid var(--line);border-radius:18px;background:var(--card);color:var(--fg);font:inherit;text-align:left}'
      + '.fb::backdrop{background:rgba(0,0,0,.6)}.fb h2{margin:0 0 4px;font-size:20px;text-align:left}.fb p{margin:0 0 16px;color:var(--dim);font-size:14.5px}'
      + '.fb textarea,.fb input[type=text]{display:block;width:100%;box-sizing:border-box;background:var(--bg);color:var(--fg);border:1px solid var(--pill);border-radius:10px;padding:10px 12px;font:inherit;font-size:16px}'
      + '.fb textarea{min-height:140px;resize:vertical;margin-bottom:10px}.fb textarea:focus,.fb input[type=text]:focus{outline:2px solid var(--acc);outline-offset:0;border-color:transparent}.fb ::placeholder{color:var(--dim);opacity:1}'
      + '.fb label{display:flex;gap:8px;align-items:flex-start;margin-top:12px;color:var(--dim);font-size:13px;cursor:pointer}.fb label input{margin:4px 0 0;accent-color:var(--acc)}'
      + '.fb .row{display:flex;align-items:center;gap:12px;margin-top:18px}.fb .row span{flex:1;font-size:14px}.fb .row .bad{color:var(--eye)}'
      + '.fb .go{background:var(--acc);color:var(--acc-fg);border:0;border-radius:10px;padding:10px 26px;font:inherit;font-weight:600;cursor:pointer;flex:none}.fb .go:disabled{opacity:.5;cursor:default}'
      + '.fb .x{position:absolute;top:12px;right:12px;width:36px;height:36px;border:0;border-radius:50%;background:transparent;color:var(--dim);font-size:22px;line-height:1;cursor:pointer}.fb .x:hover{color:var(--fg)}'
      + '.fb button:focus-visible{outline:2px solid var(--acc);outline-offset:2px}';
    document.head.appendChild(css);
    dlg = document.createElement('dialog'); dlg.className = 'fb'; dlg.setAttribute('aria-labelledby', 'fbT');
    dlg.innerHTML = '<button type="button" class="x" aria-label="' + L('关闭', 'Close') + '">×</button><h2 id="fbT">' + L('问题和建议', 'Feedback') + '</h2>'
      + '<p>' + L('安装遇到问题、哪里不好用、想要什么功能，都可以直接说。', 'Trouble installing, something broken, or a feature you want? Just say it.') + '</p>'
      + '<textarea maxlength="5000" aria-label="' + L('反馈内容', 'Your feedback') + '" placeholder="' + L('写在这里。如果有报错，请把提示的文字一起写上', 'Write here. If you saw an error, please include what it said') + '"></textarea>'
      + '<input type="text" maxlength="200" autocomplete="email" aria-label="' + L('联系方式', 'Contact') + '" placeholder="' + L('邮箱或其他联系方式（选填）', 'Email or other contact (optional)') + '">'
      + '<label><input type="checkbox" checked><span></span></label>'
      + '<div class="row"><span role="status"></span><button type="button" class="go">' + L('发送', 'Send') + '</button></div>';
    document.body.appendChild(dlg);
    var ta = dlg.querySelector('textarea'), ct = dlg.querySelector('input[type=text]'), ck = dlg.querySelector('label input'), st = dlg.querySelector('.row span'), go = dlg.querySelector('.go'), sent = false, down = null;
    dlg.querySelector('label span').textContent = L('附上系统和浏览器，方便排查：', 'Include your system and browser to help track down problems: ') + info().join(L('，', ', '));
    dlg.querySelector('.x').onclick = function () { dlg.close(); };
    dlg.onmousedown = function (e) { down = e.target; };   // 点窗口外面关闭；在输入框里拖选文字拖到外面不算
    dlg.onclick = function (e) { if (e.target === dlg && down === dlg) { var r = dlg.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dlg.close(); } };
    dlg.onclose = function () { if (!sent) return; sent = false; ta.disabled = ct.disabled = ck.disabled = false; st.textContent = ''; go.textContent = L('发送', 'Send'); };   // 没发的草稿留着
    ta.addEventListener('input', function () { if (ta.value.trim()) count('type'); });
    go.onclick = function () {
      if (sent) return dlg.close();
      var text = ta.value.trim(); st.className = '';
      if (!text) { st.textContent = L('请先写点内容', 'Please write something first'); ta.focus(); return; }
      go.disabled = true; st.textContent = L('正在发送…', 'Sending…');
      fetch('/api/feedback', { method: 'POST', headers: { 'content-type': 'application/json', 'x-sacshark': '1' }, body: JSON.stringify({ text: text, contact: ct.value.trim(), from: 'site', info: ck.checked ? info() : [] }) })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (r.ok && j.ok) return; throw r.status === 429 ? 'rate' : 'send'; }); })
        .then(function () { sent = true; ta.value = ''; ta.disabled = ct.disabled = ck.disabled = true; st.textContent = L('✓ 已发送，谢谢！', '✓ Sent. Thank you!'); go.textContent = L('关闭', 'Close'); },
          function (why) {
            st.className = 'bad';
            if (why === 'rate') { st.textContent = L('发送太频繁，请一分钟后再试', 'Too many messages. Try again in a minute'); return; }
            st.textContent = L('暂时无法发送。', "Couldn't send. "); var a = document.createElement('a');
            a.href = 'mailto:feedback@sacshark.com?subject=' + encodeURIComponent(L('SacShark 反馈', 'SacShark feedback')) + '&body=' + encodeURIComponent(text.slice(0, 1500)); a.textContent = L('改用邮件发送', 'Email it instead'); st.appendChild(a);
          }).then(function () { go.disabled = false; });
    };
  }
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('[data-feedback]'); if (!a || !window.HTMLDialogElement) return;
    e.preventDefault(); if (!dlg) build(); dlg.showModal(); dlg.querySelector('textarea').focus(); count('open');
  });
})();
