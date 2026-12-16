// 三方合并（按行）：base = 当初拷来的原版，mine = 用户改过的，next = 新的原版。
// 两边改的地方不挨着就都留下；改到同一处（包括紧挨着的行）算冲突，由调用的人决定怎么办，这里不猜。
// 换行符（\r\n / \n）不算改动，结果用新版的换行符。
import vm from 'node:vm';

const MAX_D = 3000;   // 差异太大（几千行都不一样）就不合了，当作冲突

// 两份文字的最长公共部分：返回 m，m[i] = a 的第 i 行对应 b 的第几行，没有就是 -1。差异太大返回 null（Myers 算法）
export function matchLines(a, b) {
  const m = new Int32Array(a.length).fill(-1);
  let s = 0, ea = a.length, eb = b.length;
  while (s < ea && s < eb && a[s] === b[s]) { m[s] = s; s++; }
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; m[ea] = eb; }
  const N = ea - s, M = eb - s;
  if (!N || !M) return m;
  const max = Math.min(N + M, MAX_D), trace = [];
  let v = new Int32Array(2 * max + 3), found = -1; const off = max + 1;
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice(off - d - 1, off + d + 2));   // 只留用得到的一段，省内存
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1, y = x - k;
      while (x < N && y < M && a[s + x] === b[s + y]) { x++; y++; }
      v[off + k] = x;
      if (x >= N && y >= M) { found = d; break; }
    }
  }
  if (found < 0) return null;
  let x = N, y = M;
  for (let d = found; d > 0; d--) {
    const t = trace[d], at = k => t[k + d + 1], k = x - y;
    const pk = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1, px = at(pk), py = px - pk;
    while (x > px && y > py) { x--; y--; m[s + x] = s + y; }
    x = px; y = py;
  }
  while (x > 0 && y > 0) { x--; y--; m[s + x] = s + y; }
  return m;
}

const split = t => String(t).split(/\r?\n/);
const eolOf = t => { const s = String(t), crlf = (s.match(/\r\n/g) || []).length; return crlf * 2 > (s.match(/\n/g) || []).length ? '\r\n' : '\n'; };
const eq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// 返回 { ok, text, conflicts: [{ line, base, mine, next }] }；line = 在新版里大概第几行
export function merge3(base, mine, next) {
  const O = split(base), A = split(mine), B = split(next), ma = matchLines(O, A), mb = matchLines(O, B), conflicts = [];
  if (!ma || !mb) return { ok: false, text: '', conflicts: [{ line: 1, base: [], mine: [], next: [] }] };
  const out = []; let o = 0, a = 0, b = 0;
  while (o < O.length || a < A.length || b < B.length) {
    if (o < O.length && ma[o] === a && mb[o] === b) { out.push(B[b]); o++; a++; b++; continue; }   // 三份都一样
    let n = o; while (n < O.length && (ma[n] < 0 || mb[n] < 0)) n++;   // 下一处三份都对得上的行
    const na = n < O.length ? ma[n] : A.length, nb = n < O.length ? mb[n] : B.length;
    const co = O.slice(o, n), ca = A.slice(a, na), cb = B.slice(b, nb);
    if (eq(ca, co)) out.push(...cb);
    else if (eq(cb, co) || eq(ca, cb)) out.push(...ca);
    else conflicts.push({ line: b + 1, base: co, mine: ca, next: cb });
    o = n; a = na; b = nb;
  }
  return { ok: !conflicts.length, text: conflicts.length ? '' : out.join(eolOf(next)), conflicts };
}

// 给人（和助手）看的改动清单，标准的 unified diff
export function unified(a, b, name, ctx = 3) {
  const A = split(a), B = split(b);
  if (A.at(-1) === '' && B.at(-1) === '') { A.pop(); B.pop(); }   // 末尾的换行不算一行
  const m = matchLines(A, B);
  if (!m) return `--- a/${name}\n+++ b/${name}\n（改动太多，见完整文件）\n`;
  const ops = []; let i = 0, j = 0;
  while (i < A.length || j < B.length) {
    if (i < A.length && m[i] === j) { ops.push([' ', A[i], i++, j++]); continue; }
    if (i < A.length && m[i] < 0) { ops.push(['-', A[i], i++, j]); continue; }
    ops.push(['+', B[j], i, j++]);
  }
  const hit = ops.map((x, n) => (x[0] === ' ' ? -1 : n)).filter(n => n >= 0);
  if (!hit.length) return '';
  let out = `--- a/${name}\n+++ b/${name}\n`;
  for (let h = 0; h < hit.length;) {
    let e = h; while (e + 1 < hit.length && hit[e + 1] - hit[e] <= ctx * 2) e++;
    const part = ops.slice(Math.max(0, hit[h] - ctx), hit[e] + ctx + 1), na = part.filter(x => x[0] !== '+').length, nb = part.filter(x => x[0] !== '-').length;
    out += `@@ -${part[0][2] + (na ? 1 : 0)},${na} +${part[0][3] + (nb ? 1 : 0)},${nb} @@\n` + part.map(x => x[0] + x[1]).join('\n') + '\n';
    h = e + 1;
  }
  return out;
}

// 合并出来的 json / 网页有没有明显的错：json 要能解析，网页里的脚本要能编译。没错返回 ''
export function insane(name, text) {
  if (/\.json$/i.test(name)) { try { JSON.parse(text); } catch (e) { return e.message; } }
  if (/\.html$/i.test(name)) {
    for (const m of text.matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/gi)) {
      if (/\bsrc\s*=|type\s*=\s*["']?(module|application|text\/(?!javascript))/i.test(m[1] || '')) continue;
      try { new vm.Script(m[2]); } catch (e) { return e.message; }
    }
  }
  return '';
}
