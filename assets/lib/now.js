/**
 * /now/ 本周更新（v3.56）
 *
 * 这一页不新造内容，只把既有数据上的日期摊开：本周三件事做了没有、最近四周的节奏、
 * 最近 7 天的实测教程 / 优惠核实巡检 / 资源合集链接复核。数字全部来自
 * scripts/lib/now-core.mjs，静态页与 SPA 共用 nowBody() 这一份渲染，数据按需取
 * assets/data/now.json（不进启动数据、不进首屏 CORE，进完整离线包）。
 */
const esc = (v) =>
  String(v == null ? '' : v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const at = (v) => esc(v).replace(/'/g, '&#39;');

function quotaCards(d) {
  const w = d.week || {};
  const q = d.quota || {};
  const cards = [
    {
      key: 'guides',
      zh: '教程实测',
      num: w.guides || 0,
      need: q.guides || 1,
      done: !!(w.done && w.done.guides),
      unit: '篇',
      note: '把一篇教程按步骤真跑一遍，结论写进 testedBy',
      href: '/guides/',
      more: '教程总览 →',
    },
    {
      key: 'deals',
      zh: '优惠核实巡检',
      num: w.deals || 0,
      need: q.deals || 1,
      done: !!(w.done && w.done.deals),
      unit: '条',
      note: '打开来源页复核条件与期限，更新 lastVerifiedAt，过期就下架',
      href: '/deals/?view=featured',
      more: '已核实精选 →',
    },
    {
      key: 'resources',
      zh: '资源合集链接复核',
      num: w.resources || 0,
      need: q.resources || 1,
      done: !!(w.done && w.done.resources),
      unit: '项',
      note: '挑一个合集，把条目链接逐条探活，记下 checkedAt',
      href: '/resources/',
      more: '资源库 →',
    },
  ];
  return (
    `<div class="nw-grid">` +
    cards
      .map(
        (c) =>
          `<div class="nw-card" data-metric="${c.key}" data-done="${c.done ? 1 : 0}">` +
          `<span class="nw-k">${esc(c.zh)}</span>` +
          `<span class="nw-num">${c.num} <i>/ ${c.need} ${esc(c.unit)}</i></span>` +
          `<span class="nw-state">${c.done ? '本周已完成' : '本周还缺'}</span>` +
          `<span class="nw-note">${esc(c.note)}</span>` +
          `<a class="nw-more" href="${at(c.href)}">${esc(c.more)}</a>` +
          `</div>`
      )
      .join('') +
    `</div>`
  );
}

function weekTable(d) {
  const rows = (d.weeks || [])
    .map(
      (w) =>
        `<tr class="nw-week" data-week="${at(w.label)}" data-complete="${w.complete ? 1 : 0}">` +
        `<td>${w.index === 0 ? '<b>本周</b> ' : ''}${esc(w.label)}</td>` +
        `<td>${w.guides} 篇</td>` +
        `<td>${w.deals} 条（${w.dealSessions} 次）</td>` +
        `<td>${w.resources} 个${w.resourceItems ? `（${w.resourceItems} 条链接）` : ''}</td>` +
        `<td>${w.changelog} 条</td>` +
        `<td>${w.complete ? '齐' : '缺'}</td>` +
        `</tr>`
    )
    .join('');
  return (
    `<table class="nw-weeks">` +
    `<thead><tr><th>周</th><th>教程实测</th><th>优惠核实巡检</th><th>资源链接复核</th><th>更新记录</th><th>三件事</th></tr></thead>` +
    `<tbody>${rows}</tbody></table>`
  );
}

function streamList(rows, render) {
  if (!rows || !rows.length) return '<p class="nw-empty">这一项还没有带日期的记录——缺就写缺，不补占位。</p>';
  return `<ul class="nw-list">${rows.map(render).join('')}</ul>`;
}

/** /now/ 正文：静态页与 SPA 共用 */
export function nowBody(d) {
  if (!d || !d.week) {
    return '<p>周更数据这次没取到。刷新一次试试；断网时请从离线包打开本页。</p>';
  }
  const logs = (d.streams && d.streams.changelog) || [];
  return (
    `<p class="nw-lead">这个站按固定节奏更新：每周 <b>1 篇教程实测</b>、<b>1 次优惠核实巡检</b>、<b>1 个资源合集链接复核</b>。这一页把本周做了什么、还差什么摊开——数字全部来自数据里的日期字段，不手写，也不补「待更新」占位。</p>` +
    `<h2>本周三件事</h2>` +
    quotaCards(d) +
    `<h2>最近 ${(d.weeks || []).length} 周节奏</h2>` +
    weekTable(d) +
    `<p class="nw-note">口径：教程实测看 <code>testedBy.at</code>；优惠巡检看已核实条目的 <code>lastVerifiedAt</code>（同一天核完一批算 1 次）；资源复核看合集条目的 <code>checkedAt</code>；更新记录看 <code>changelog.json</code> 的日期。三件事任意一项当周为 0 就在「三件事」列写「缺」。</p>` +
    `<h2>最近动作</h2>` +
    `<h3>教程实测</h3>` +
    streamList(d.streams && d.streams.guides, (x) =>
      `<li class="nw-row"><a href="${at(x.href)}">${esc(x.title)}</a><span class="nw-date">${esc(x.date)}</span>${x.claim ? `<span class="nw-desc">${esc(x.claim)}</span>` : ''}</li>`
    ) +
    `<h3>优惠核实巡检</h3>` +
    streamList(d.streams && d.streams.deals, (x) =>
      `<li class="nw-row"><a href="${at(x.href)}">${esc(x.title)}</a><span class="nw-date">${esc(x.date)}</span><span class="nw-desc">${esc(x.category)}${x.risk ? ' · 高风险类' : ''}${x.endAt ? ` · 截止 ${esc(x.endAt)}` : ''}</span></li>`
    ) +
    `<h3>资源合集链接复核</h3>` +
    streamList(d.streams && d.streams.resources, (x) =>
      `<li class="nw-row"><a href="${at(x.href)}">${esc(x.title)}</a><span class="nw-date">${esc(x.date)}</span><span class="nw-desc">已复核 ${x.checked} / ${x.total} 条链接</span></li>`
    ) +
    `<h2>更新记录</h2>` +
    (logs.length
      ? logs
          .map(
            (e) =>
              `<div class="nw-log"><div class="nw-log-head"><a href="/changelog/#${at(e.version)}"><b>${esc(e.version)}</b></a><span>${esc(e.date)}</span></div>` +
              `<ul>${(e.items || []).map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>`
          )
          .join('')
      : '<p class="nw-empty">还没有更新记录。</p>') +
    `<p class="nw-foot">订阅：<a href="/feed.xml">RSS</a> · 全部历史：<a href="/changelog/">更新日志</a> · 数据口径日期 ${esc(d.today || '')}（构建期生成；数字变了会随重建一起更新）。</p>`
  );
}

/** SPA 打开 /now/：按需取 assets/data/now.json（不进启动数据、进离线包） */
export async function nowPage() {
  let data = null;
  try {
    const r = await fetch('/assets/data/now.json');
    if (r.ok) data = await r.json();
  } catch {
    data = null;
  }
  return `<div class="page nw"><h1>本周更新</h1>${data ? nowBody(data) : '<p>周更数据这次没取到。刷新一次试试；断网时请从离线包打开本页。</p>'}</div>`;
}
