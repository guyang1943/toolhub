/* 教程正文的渲染（v3.28，v3.39 重写切分逻辑）。
   作者写正文时习惯用 Markdown 的围栏代码块——这是唯一需要结构的写法，
   其余都是纯文字。之前两个渲染器各做各的：静态页把正文原样拼进 HTML，
   SPA 侧走 esc()。于是同一段正文在两边长得不一样：
   静态页里 <title> 这类标签被浏览器当成真标签吃掉，SPA 里则显示成字面的三个反引号。

   这里只有一件事要做：先转义，再把围栏换成 <pre><code>。
   除围栏以外的任何标签都不放行——教程正文不需要富文本，
   而放行一次就得在这里维护一份白名单。

   v3.39 修了一个结构性错误：旧实现先按「两个以上换行」切块，再判断每块是不是围栏。
   围栏块内部一旦有空行（教程里很常见：两条不相关的命令分两组），就会被从空行处切开，
   两半都不匹配围栏，于是页面上直接出现三个反引号。切分顺序反了——
   应该先认出围栏块，剩下的文字再分段。 */

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
}

// ```lang\n...\n``` —— lang 只用来标记语言，这里不做高亮，直接忽略。
// 用全局正则逐个摘出代码块，块内允许有空行、任意缩进。
const FENCE = /```[^\n]*\n([\s\S]*?)\n```/g;

function paragraphs(text) {
  return text
    .split(/\n{2,}/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map(blockToHtml)
    .join('');
}

/**
 * v3.45：一个「块」可能是纯文字、纯列表，或「一句引导 + 列表」。
 * 之前的实现把整块当一个 <p>，于是教程里最常见的那种写法——
 *
 *   - Q8：几乎无损
 *   - Q4_K_M：平衡最好
 *
 * ——会被 HTML 折叠成一行，项目符号连成一串，读者得自己数到第几个才分得清。
 * 30 篇教程里大半有列表，这个缺陷一直在，只是没人盯着截图看。
 * 现在按行切：连续以「- 」开头的行合成一个 <ul>，其余照旧成段。
 */
function blockToHtml(block) {
  const lines = block.split('\n');
  const out = [];
  let buf = [];
  let list = [];
  const flushText = () => {
    const t = buf.join('\n').trim();
    if (t) out.push(`<p>${escapeHtml(t)}</p>`);
    buf = [];
  };
  const flushList = () => {
    if (!list.length) return;
    out.push('<ul>' + list.map((li) => `<li>${escapeHtml(li)}</li>`).join('') + '</ul>');
    list = [];
  };
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    const m = line.match(/^\s*[-*]\s+(.*)$/);
    if (m) {
      flushText();
      list.push(m[1]);
    } else {
      flushList();
      buf.push(line);
    }
  }
  flushList();
  flushText();
  return out.join('');
}

export function guideText(raw) {
  if (!raw) return '';
  const src = String(raw);
  const out = [];
  let last = 0;
  let m;
  FENCE.lastIndex = 0;
  while ((m = FENCE.exec(src)) !== null) {
    out.push(paragraphs(src.slice(last, m.index)));
    out.push(`<pre><code>${escapeHtml(m[1])}</code></pre>`);
    last = m.index + m[0].length;
  }
  out.push(paragraphs(src.slice(last)));
  return out.join('');
}
