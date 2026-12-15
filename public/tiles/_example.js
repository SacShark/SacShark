// 顶部菜单自定义格子的模板（12-11）。复制成 ui/tiles/<名字>.js，apps.json 里那一项写 "tile": "<名字>"。
// 文件一保存，服务就把新版本推给所有打开的网页，不用刷新。
//
// render(card, value, item)
//   card  这一格的 <a> 元素：里面有 .ic（图标）、.nm（名字）、.st（小字）
//   value 这一项 src 最近一次取到的值（字符串 / 数字 / 对象）；取失败时是 {err: "原因"}；还没取到时是 undefined
//   item  apps.json 里这一项本身
// 每次值变了都会再调一次 render，只改需要改的地方，别整个重建，免得闪。
//
// css（可选）：这一格专用的样式，选择器请以 #apps a[data-key="这一项的key"] 开头，免得影响别的格子。

export const css = `
#apps a[data-key="示例"] .st b{color:var(--okt);font-weight:600}
`;

export function render(card, value, item) {
  const st = card.querySelector(".st");
  if (value && value.err) { st.textContent = document.documentElement.dataset.lang === "en" ? "No data" : "暂无数据"; st.className = "st busy"; st.title = value.err; return }
  st.className = "st"; st.title = "";
  st.innerHTML = value == null ? "…" : `<b>${String(value).replace(/[<&]/g, c => c === "<" ? "&lt;" : "&amp;")}</b>`;
}
