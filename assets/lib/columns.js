/**
 * /more/ 更多栏目（v3.57）
 *
 * 四根柱子（工具 / 资源 / 教程 / 优惠）之外的栏目都收在这一页：
 *   · 最近 freshDays 天内有更新的 → 留在「更多」；
 *   · 超过 freshDays 天没更新（或没有日期记录）→ 停更留档，撤出入口，页面仍然可查；
 *   · kind=tool 的工具型页面不按日期判，单列一段。
 * 数字与日期全部来自 scripts/lib/columns.mjs 落盘的 assets/data/columns.json，
 * 静态页与 SPA 共用 columnsBody() 这一份渲染。
 */
const esc = (v) =>
  String(v == null ? '' : v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const at = (v) => esc(v).replace(/'/g, '&#39;');
const ageText = (c) => (c.ageDays == null ? '无日期记录' : c.ageDays <= 0 ? '今天更新' : `${c.ageDays} 天前更新`);

function freshCards(cols) {
  return (
    `<div class="cl-grid">` +
    cols
      .map(
        (c) =>
          `<a class="cl-card" href="${at(c.href)}" data-spa data-column="${at(c.id)}" data-status="fresh" data-latest="${at(c.latest)}" data-days="${c.ageDays == null ? '' : c.ageDays}">` +
          `<span class="cl-top"><span class="cl-name">${esc(c.zh)}</span><span class="cl-badge">有更新</span></span>` +
          `<span class="cl-meta"><span class="cl-date">${esc(c.latest)}</span><span class="cl-age">${esc(ageText(c))}</span></span>` +
          `<span class="cl-desc">${esc(c.desc)}</span>` +
          `<span class="cl-stat">${esc(c.stat)}</span>` +
          `<em class="cl-go">打开 →</em>` +
          `</a>`
      )
      .join('') +
    `</div>`
  );
}

function staleRows(cols, freshDays) {
  if (!cols.length) return `<p class="cl-empty">目前没有停更的栏目。</p>`;
  const rows = cols
    .map(
      (c) =>
        `<tr class="cl-row" data-column="${at(c.id)}" data-status="${at(c.status)}" data-latest="${at(c.latest)}" data-days="${c.ageDays == null ? '' : c.ageDays}">` +
        `<td><b>${esc(c.zh)}</b><span class="cl-why">${esc(c.desc)}</span></td>` +
        `<td>${esc(c.latest || '无日期')}</td>` +
        `<td>${c.ageDays == null ? '—' : `${c.ageDays} 天`}</td>` +
        `<td>${esc(c.stat)}</td>` +
        `<td><a href="${at(c.href)}" data-spa>留档页 →</a></td>` +
        `</tr>`
    )
    .join('');
  return (
    `<table class="cl-table"><thead><tr><th>栏目</th><th>最近更新</th><th>距今</th><th>存量</th><th>留档</th></tr></thead>` +
    `<tbody>${rows}</tbody></table>` +
    `<p class="cl-note">停更 = 最近一条内容超过 ${freshDays} 天，或数据里没有日期记录。入口撤下，页脚仍有链接；补上更新（刷新数据里的日期字段）就会自动回到上面。</p>`
  );
}

/** 已归档栏目（v3.68）：与停更不同——这是「正式决策」，数据日期刷新不会自动恢复。
 *  行结构与停更表同一套 class（cl-table / cl-row），只是 data-status=archived、
 *  多一列归档说明，页脚照旧有链接。 */
function archivedRows(cols, freshDays) {
  const rows = cols
    .map(
      (c) =>
        `<tr class="cl-row" data-column="${at(c.id)}" data-status="archived" data-latest="${at(c.latest)}">` +
        `<td><b>${esc(c.zh)}</b><span class="cl-why">${esc(c.archivedNote || c.desc)}</span></td>` +
        `<td>${esc(c.latest || '无日期')}</td>` +
        `<td>${esc(c.stat)}</td>` +
        `<td>归档于 ${esc(c.archivedAt || '')}</td>` +
        `<td><a href="${at(c.href)}" data-spa>留档页 →</a></td>` +
        `</tr>`
    )
    .join('');
  return (
    `<table class="cl-table"><thead><tr><th>栏目</th><th>最后更新</th><th>存量</th><th>归档</th><th>留档</th></tr></thead>` +
    `<tbody>${rows}</tbody></table>` +
    `<p class="cl-note">已归档与「停更」不同：停更是超过 ${freshDays} 天没更新、数据日期一刷新自动回来；已归档是正式决策（栏目并入别处或永久停止更新），不会自动恢复。页面与页脚入口保留。</p>`
  );
}

function toolList(cols) {
  if (!cols.length) return '';
  const items = cols
    .map((c) => {
      const links = c.mergedInto
        ? `<a href="${at(c.mergedInto)}" data-spa>已并入工具目录 →</a><a href="${at(c.href)}" data-spa>留档页</a>`
        : `<a href="${at(c.href)}" data-spa>打开 →</a>`;
      return (
        `<li class="cl-tool" data-column="${at(c.id)}" data-status="tool">` +
        `<span class="cl-tool-b"><b>${esc(c.zh)}</b><span>${esc(c.desc)}</span></span>` +
        `<span class="cl-tool-l">${links}</span>` +
        `</li>`
      );
    })
    .join('');
  return `<ul class="cl-tools">${items}</ul>`;
}

/** /more/ 正文：静态页与 SPA 共用 */
export function columnsBody(d) {
  if (!d || !d.columns || !d.columns.length) {
    return '<p>栏目数据这次没取到。刷新一次试试；断网时请从离线包打开本页。</p>';
  }
  const freshDays = d.freshDays || 30;
  const fresh = d.columns.filter((c) => c.status === 'fresh');
  const stale = d.columns.filter((c) => c.status === 'stale' || c.status === 'undated');
  const tools = d.columns.filter((c) => c.status === 'tool');
  const archived = d.columns.filter((c) => c.status === 'archived');
  return (
    `<p class="cl-lead">四根柱子（工具 / 资源 / 教程 / 优惠）之外，站里还有这几栏。「更多」只列最近 <b>${freshDays} 天</b>内有更新的栏目——日期全部从各自数据的日期字段推出来，不手写。超过 ${freshDays} 天没更新的写进「停更留档」，撤出入口，页面仍然可查；数据日期一刷新，它自己会回到上面。站内访问统计关着（analytics.json 里 provider=none），所以这里只按数据日期判，不猜访问量。</p>` +
    `<h2>还在更新的栏目</h2>` +
    (fresh.length ? freshCards(fresh) : `<p class="cl-empty">最近 ${freshDays} 天没有栏目更新。</p>`) +
    `<h2>停更留档</h2>` +
    staleRows(stale, freshDays) +
    (archived.length ? `<h2>已归档（正式决策）</h2>` + archivedRows(archived, freshDays) : '') +
    (tools.length ? `<h2>工具型入口</h2><p class="cl-note">不是内容栏目，不按更新日期判：用的时候才来。</p>` + toolList(tools) : '') +
    `<h2>栏目准入标准</h2>` +
    `<ol class="cl-rule">` +
    `<li><b>先有稳定内容来源。</b>有数据文件，能从里面推出「最近更新日期」，并有明确的更新机制（进 content:debt 的每周节奏或定期核查）。没有来源的不算栏目，只做功能页。</li>` +
    `<li><b>再给首页入口。</b>最近 ${freshDays} 天内有更新的栏目才进「更多」；超过 ${freshDays} 天自动撤出入口、页面留档，数据日期刷新后自动回来。</li>` +
    `<li><b>首页位只给四支柱与有真实更新的区块。</b>每个内容区块都要带得出最近 ${freshDays} 天内的日期；没有日期来源的不占首页位。</li>` +
    `</ol>` +
    `<p class="cl-foot">订阅：<a href="/feed.xml">RSS</a> · 全部历史：<a href="/changelog/">更新日志</a> · 数据口径日期 ${esc(d.today || '')}（构建期生成；日期与数字都来自数据，不手写）。</p>`
  );
}

/** SPA 打开 /more/：按需取 assets/data/columns.json（不进启动数据、进离线包） */
export async function morePage() {
  let data = null;
  try {
    const r = await fetch('/assets/data/columns.json');
    if (r.ok) data = await r.json();
  } catch {
    data = null;
  }
  return `<div class="page cl"><h1>更多栏目</h1>${data ? columnsBody(data) : '<p>栏目数据这次没取到。刷新一次试试；断网时请从离线包打开本页。</p>'}</div>`;
}
