/**
 * 首页模块渲染（v3.53）
 *
 * 首页要不要两套模板？不要。这个模块只有一份输出：
 *   · 构建期 scripts/build-pages.mjs 调 homeSections(HOME) 把 HTML 写进 index.html（无 JS 可读、爬虫可见）
 *   · 浏览器端从别的页面 SPA 回首页时，app.js 取 /assets/data/home.json 再调同一个函数
 * 两份 HTML 逐字相同，是因为它们本来就是同一次函数调用——不是「照着抄一遍」。
 *
 * 规矩：
 *   1. 所有计数、日期都来自传入的数据（构建期从 tools.json / resources.json / guides.json / picks.json /
 *      deals.json / ai-matrix.json 推导），这里不许写死数字或日期。
 *   2. 双语：静态文案一律 data-zh / data-en 双写（切语言时 applyBilingual() 批量替换），且 data-zh 只挂在叶子元素上。
 *   3. 没有数据的项就省略（空数组 → 不输出该行/该卡），不编占位、不写「本周」。
 *   4. 模块顺序由 HOME_ORDER 定，构建期注入与 SPA 渲染都按它来；verify 会核对首页里这个顺序。
 */

export const HOME_ORDER = [
  'home-hero-stats',
  'home-updates',
  'home-picks',
  'home-ai',
  'home-routes',
  'home-deals',
  'home-res',
  'home-toolbox',
];

/** 首页模块对应的数据键（SPA 回首页时按这个顺序渲染） */
export const HOME_SECTION_LABELS = {
  'home-hero-stats': '首屏数字行',
  'home-updates': '最近更新',
  'home-picks': '本期精选',
  'home-ai': 'AI 决策区',
  'home-routes': '教程路线',
  'home-deals': '优惠雷达',
  'home-res': '资源清单',
  'home-toolbox': '工具箱',
};

const esc = (v) =>
  String(v == null ? '' : v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const at = (v) => esc(v).replace(/'/g, '&#39;');
/** 双语叶子元素 */
const bi = (tag, zh, en, cls = '') =>
  `<${tag}${cls ? ` class="${cls}"` : ''} data-zh="${at(zh)}" data-en="${at(en)}">${esc(zh)}</${tag}>`;
/** 站内链接：支持 SPA 的加 data-spa（#gcat- 锚点链接不能走 SPA，见 spa） */
const link = (href, attrs, inner) => `<a href="${at(href)}"${attrs || ''}>${inner}</a>`;

function heroStats(d) {
  const c = d.counts || {};
  if (!c.tools) return '';
  const zh = `${c.local} 个在本机跑 · ${c.tools} 个已收录 · ${c.resources} 条资源 · ${c.guides} 篇教程`;
  const en = `${c.local} run in your browser · ${c.tools} listed · ${c.resources} resources · ${c.guides} guides`;
  return bi('span', zh, en);
}

function updates(d) {
  const list = (d.updates || []).filter((x) => x && x.zh && x.date && x.href);
  if (!list.length) return '';
  const rows = list
    .map(
      (x) =>
        `<li>${link(x.href, x.spa ? ' data-spa' : '', bi('span', x.zh, x.en))}</li>`
    )
    .join('');
  return `<div class="hu" data-updated="${at(d.updated || '')}">` +
    `<span class="hu-lbl" data-zh="最近更新" data-en="Latest">最近更新</span>` +
    `<ul class="hu-list">${rows}</ul>` +
    `</div>`;
}

function picks(d) {
  const list = (d.picks || []).filter((x) => x && x.title && x.why && x.href);
  if (!list.length) return '';
  const cards = list
    .map((p) => {
      const ev = bi('span', p.evZh, p.evEn, 'hp-ev');
      return (
        `<a class="hp-card" href="${at(p.href)}"${p.spa ? ' data-spa' : ''} data-kind="${at(p.kind)}" data-ev="${at(p.ev)}" data-date="${at(p.date)}">` +
        `<span class="hp-top">${bi('span', p.tagZh, p.tagEn, 'hp-k')}${ev}</span>` +
        `<span class="hp-t">${esc(p.title)}</span>` +
        (p.sub ? `<span class="hp-sub">${esc(p.sub)}</span>` : '') +
        `<span class="hp-why">${esc(p.why)}</span>` +
        `<span class="hp-dl">` +
        `<span class="hp-row"><span class="hp-dt" data-zh="适合谁" data-en="Best for">适合谁</span><span class="hp-dd">${esc(p.who)}</span></span>` +
        `<span class="hp-row"><span class="hp-dt" data-zh="条件 / 成本" data-en="Terms / cost">条件 / 成本</span><span class="hp-dd">${esc(p.cost)}</span></span>` +
        `</span>` +
        `</a>`
      );
    })
    .join('');
  return (
    `<div class="m-shead"><h2 class="m-h">${bi('span', '本期精选', "Editor's picks")}</h2>` +
    `<em data-zh="跨方向挑几条，每条写清为什么推、适合谁、代价与证据" data-en="A few picks across directions — why, who it is for, cost and evidence">跨方向挑几条，每条写清为什么推、适合谁、代价与证据</em>` +
    `<a class="m-more" href="/picks/" data-spa data-zh="每周精选全览 →" data-en="All weekly picks →">每周精选全览 →</a></div>` +
    `<div class="hp-grid" data-count="${list.length}">${cards}</div>`
  );
}

function ai(d) {
  const a = d.ai || {};
  const cards = [
    {
      k: 'where',
      q: ['问 01', 'Q1'],
      title: ['这件事该在哪跑？', 'Where should this run?'],
      body: [
        '按任务 × 数据敏感度查：合同走本机、周报随便；四条路的代价摆在一起。',
        'Look it up by task and data sensitivity: contracts stay local, weekly reports do not care. All four routes and their costs side by side.',
      ],
      href: '/ai/where/',
      go: ['查决策表 →', 'Open the decision table →'],
    },
    {
      k: 'cost',
      q: ['问 02', 'Q2'],
      title: ['这要花多少钱？', 'What does it cost?'],
      body: [
        '一个公式、三个反直觉的点、一个换算器；不给会过期的价格表。',
        'One formula, three counter-intuitive points and a converter — no price list that rots.',
      ],
      href: '/ai/cost/',
      go: ['算一下 →', 'Do the math →'],
    },
    {
      k: 'matrix',
      q: ['问 03', 'Q3'],
      title: ['这些说法凭什么？', 'What backs these claims?'],
      body: [
        '七项能力逐条查官方文档；文档没说的留问号，不替厂商下结论。',
        'Seven capabilities checked against official docs one by one; a question mark where docs are silent.',
      ],
      href: '/ai/matrix/',
      go: ['打开能力矩阵 →', 'Open the capability matrix →'],
    },
  ];
  const localTools = (a.local || []).filter((t) => t && t.id);
  const localCard =
    `<div class="ha-card" data-ha="local">` +
    `<span class="ha-q" data-zh="问 04" data-en="Q4">问 04</span>` +
    `<b class="ha-t"><a href="/ai/" data-spa data-zh="本机现在能跑什么？" data-en="What can run on this machine?">本机现在能跑什么？</a></b>` +
    `<span class="ha-a" data-zh="去背景、人脸打码、硬件检测——站内 ${localTools.length} 个本地 AI 工具，图片不出浏览器。" data-en="Background removal, face blurring and a hardware check — ${localTools.length} on-device AI tools on this site; images never leave your browser.">去背景、人脸打码、硬件检测——站内 ${localTools.length} 个本地 AI 工具，图片不出浏览器。</span>` +
    (localTools.length
      ? `<span class="ha-tools">${localTools
          .map((t) => `<a href="/tools/${at(t.id)}/" data-spa>${esc(t.name)}</a>`)
          .join('')}</span>`
      : '') +
    `<em class="ha-go"><a href="/ai/" data-spa data-zh="去 AI 中心 →" data-en="Open the AI centre →">去 AI 中心 →</a></em>` +
    `</div>`;

  const body = cards
    .map(
      (c) =>
        `<div class="ha-card" data-ha="${c.k}">` +
        bi('span', c.q[0], c.q[1], 'ha-q') +
        `<b class="ha-t"><a href="${c.href}" data-spa data-zh="${at(c.title[0])}" data-en="${at(c.title[1])}">${esc(c.title[0])}</a></b>` +
        bi('span', c.body[0], c.body[1], 'ha-a') +
        bi('em', c.go[0], c.go[1], 'ha-go') +
        `</div>`
    )
    .join('') + localCard;

  return (
    `<div class="m-shead"><h2 class="m-h">${bi('span', 'AI 的事，先问清楚再动手', 'AI: ask first, then act')}</h2>` +
    `<em data-zh="四个问题各有一页，不列热门榜" data-en="Four questions, one page each — no trending shelf">四个问题各有一页，不列热门榜</em>` +
    `<a class="m-more" href="/ai/" data-spa data-zh="AI 中心 →" data-en="AI centre →">AI 中心 →</a></div>` +
    `<div class="ha-grid">${body}</div>`
  );
}

function routes(d) {
  const list = (d.routes || []).filter((r) => r && r.title && r.count > 0);
  if (!list.length) return '';
  const cards = list
    .map(
      (r) =>
        `<a class="hr-card" href="${at(r.href)}"${r.spa ? ' data-spa' : ''} data-route="${at(r.key)}" data-count="${r.count}" data-tested="${r.tested}">` +
        `<span class="hr-t" data-zh="${at(r.title)}" data-en="${at(r.titleEn)}">${esc(r.title)}</span>` +
        `<span class="hr-desc" data-zh="${at(r.desc)}" data-en="${at(r.descEn)}">${esc(r.desc)}</span>` +
        `<span class="hr-meta">${bi('span', `${r.count} 篇`, `${r.count} guides`, 'hr-n')}${bi('span', `实测 ${r.tested}/${r.count}`, `tested ${r.tested}/${r.count}`, 'hr-tst')}</span>` +
        `<em class="hr-go" data-zh="${at(r.goZh)}" data-en="${at(r.goEn)}">${esc(r.goZh)}</em>` +
        `</a>`
    )
    .join('');
  const c = d.counts || {};
  return (
    `<div class="m-shead"><h2 class="m-h">${bi('span', '照着做，能成', 'Guides that get you there')}</h2>` +
    `<em data-zh="4 条路线，按任务排；每条标篇数与实测进度" data-en="Four task-based routes, with guide counts and lab-test progress">4 条路线，按任务排；每条标篇数与实测进度</em>` +
    `<a class="m-more" href="/guides/" data-spa data-zh="全部 ${c.guides} 篇教程 →" data-en="All ${c.guides} guides →">全部 ${c.guides} 篇教程 →</a></div>` +
    `<div class="hr-grid">${cards}</div>`
  );
}

function deals(d) {
  const c = d.counts || {};
  const upd = d.dealsUpdated || '';
  const rows = (d.deals || []).filter((x) => x && x.id && x.title).slice(0, 5);
  const list = rows
    .map(
      (x) =>
        `<a class="hd-row" href="/deals/?view=featured" data-spa data-deal="${at(x.id)}" data-verified-at="${at(x.verifiedAt)}">` +
        `<span class="hd-main"><b>${esc(x.title)}</b>` +
        `<span class="hd-cond"><span class="hd-lb" data-zh="条件" data-en="Terms">条件</span>：${esc(x.conditions)} · <span class="hd-lb" data-zh="期限" data-en="Ends">期限</span>：${esc(x.period)}</span></span>` +
        `<span class="hd-side"><span class="hd-val">${esc(x.value)}</span>` +
        `<span class="hd-ev">${bi('i', '已核实', 'Verified')} · ${esc(x.verifiedAt)}</span></span>` +
        `</a>`
    )
    .join('');
  return (
    `<div class="hd" data-verified="${c.dealsVerified || 0}" data-live="${c.dealsLive || 0}" data-pending="${c.dealsPending || 0}" data-risk="${c.dealsRisk || 0}" data-updated="${at(upd)}">` +
    `<div class="m-shead"><h2 class="m-h">${bi('span', '省钱之前，先核实', 'Verify before you save')}</h2>` +
    `<em data-zh="只放已核实精选；每条写清条件、期限与核实日期" data-en="Only verified picks — terms, deadline and verification date on each">只放已核实精选；每条写清条件、期限与核实日期</em>` +
    `<a class="m-more" href="/deals/?view=featured" data-spa data-zh="全部 ${c.dealsVerified} 条已核实 →" data-en="All ${c.dealsVerified} verified →">全部 ${c.dealsVerified} 条已核实 →</a></div>` +
    (list ? `<div class="hd-list">${list}</div>` : `<p class="hd-none" data-zh="这一批没有符合条件的已核实精选，去优惠库看全部。" data-en="No verified picks right now — see the full deal library.">这一批没有符合条件的已核实精选，去优惠库看全部。</p>`) +
    `<div class="hd-links">` +
    `<a href="/deals/?view=featured" data-spa data-zh="已核实精选 ${c.dealsVerified} 条" data-en="Verified picks (${c.dealsVerified})">已核实精选 ${c.dealsVerified} 条</a>` +
    `<a href="/deals/?view=all" data-spa data-zh="全部在库 ${c.dealsLive} 条" data-en="All live (${c.dealsLive})">全部在库 ${c.dealsLive} 条</a>` +
    `<a href="/deals/?view=risk" data-spa data-zh="高风险 ${c.dealsRisk} 条" data-en="High risk (${c.dealsRisk})">高风险 ${c.dealsRisk} 条</a>` +
    `<a href="/feed.xml" data-zh="RSS 订阅 →" data-en="RSS feed →">RSS 订阅 →</a>` +
    `</div>` +
    `<p class="hd-note" data-zh="只展示人工核过来源与条件的条目；待核实 ${c.dealsPending} 条不进首页。核实超过 30 天会标「可能已变」，过期自动撤下；数据更新于 ${upd}。" data-en="Only manually checked entries appear here; ${c.dealsPending} unverified entries stay off the home page. Older than 30 days is marked as possibly changed; expired entries are dropped. Data updated ${upd}.">只展示人工核过来源与条件的条目；待核实 ${c.dealsPending} 条不进首页。核实超过 30 天会标「可能已变」，过期自动撤下；数据更新于 ${upd}。</p>` +
    `</div>`
  );
}

function res(d) {
  const list = d.resources || [];
  if (!list.length) return '';
  const rows = list
    .map(
      (c) =>
        `<a class="hrr-row" href="/resources/${at(c.slug)}/" data-spa data-count="${c.count}">` +
        `<span class="hrr-name">${esc(c.title)}</span>` +
        bi('span', `${c.count} 条`, `${c.count} links`, 'hrr-n') +
        `<span class="hrr-ex">${esc(c.examples.join('、'))}</span>` +
        bi('span', `授权：${c.license}`, `License: ${c.license}`, 'hrr-lic') +
        `</a>`
    )
    .join('');
  const n = d.counts ? d.counts.collections : list.length;
  return (
    `<div class="hrr" data-updated="${at(d.resourcesUpdated || '')}" data-count="${list.length}">` +
    `<div class="m-shead"><h2 class="m-h">${bi('span', '资源清单', 'Resource list')}</h2>` +
    `<em data-zh="${n} 个合集：免费可用、授权写清，先收着迟早用得上" data-en="${n} collections: free to use, licences spelled out">${n} 个合集：免费可用、授权写清，先收着迟早用得上</em>` +
    `<a class="m-more" href="/resources/" data-spa data-zh="全部 ${n} 个合集 →" data-en="All ${n} collections →">全部 ${n} 个合集 →</a></div>` +
    `<div class="hrr-list">${rows}</div>` +
    `<p class="hrr-note" data-zh="合集数据更新于 ${d.resourcesUpdated}（数据文件日期）；每个来源的授权以来源页为准。" data-en="Collection data updated ${d.resourcesUpdated} (file date); each source's licence is authoritative on its own page.">合集数据更新于 ${d.resourcesUpdated}（数据文件日期）；每个来源的授权以来源页为准。</p>` +
    `</div>`
  );
}

function toolbox(d) {
  const c = d.counts || {};
  const t = d.toolbox || {};
  const list = (t.tools || []).filter((x) => x && x.id);
  if (!list.length) return '';
  const rows = list
    .map(
      (x, i) =>
        `<a class="ht-tool" href="/tools/${at(x.id)}/" data-spa data-local="${x.local ? '1' : '0'}">` +
        `<span class="ht-ix">${String(i + 1).padStart(2, '0')}</span>` +
        `<span class="ht-bd"><span class="ht-name">${esc(x.name)}${x.local ? '<i data-zh="本机" data-en="local">本机</i>' : ''}</span>` +
        `<span class="ht-desc">${esc(x.desc)}</span></span>` +
        bi('span', '打开 →', 'Open →', 'ht-go') +
        `</a>`
    )
    .join('');
  const cats = (t.cats || [])
    .map((x) => `<a href="${at(x.href)}" data-spa>${esc(x.name)}</a>`)
    .join('');
  return (
    `<div class="ht" data-total="${c.tools || 0}" data-local="${c.local || 0}">` +
    `<div class="m-shead"><h2 class="m-h">${bi('span', '打开就能用', 'Open and use')}</h2>` +
    `<em data-zh="${c.local} 个纯本机运行 · ${(t.cats || []).length} 个分类 · 共 ${c.tools} 个工具" data-en="${c.local} run fully in your browser · ${(t.cats || []).length} categories · ${c.tools} tools">${c.local} 个纯本机运行 · ${(t.cats || []).length} 个分类 · 共 ${c.tools} 个工具</em>` +
    `<a class="m-more" href="/tools/" data-spa data-zh="全部 ${c.tools} 个工具 →" data-en="All ${c.tools} tools →">全部 ${c.tools} 个工具 →</a></div>` +
    `<div class="ht-tools">${rows}</div>` +
    `<div class="ht-cats">${bi('span', '按分类找', 'By category', 'ht-cats-l')}${cats}<a href="/categories/" data-spa data-zh="分类总览 →" data-en="All categories →">分类总览 →</a></div>` +
    `</div>`
  );
}

/** 首页热搜词（v3.54）：人工清单由 content/search-hot.json 维护，点击后由 global-search 接管为统一搜索。
    无 JS 时退化为 /tools/?q= 的工具筛选链接，不是死链。 */
export function heroHot(d) {
  const terms = (d && d.hot) || [];
  if (!terms.length) return '';
  return (
    bi('span', '热搜', 'Trending', 'hh-lbl') +
    terms
      .map((term) => `<a class="hot-term" href="/tools/?q=${encodeURIComponent(term)}" data-hot="${at(term)}">${esc(term)}</a>`)
      .join('')
  );
}

/** 首页 8 个模块的 HTML。每个键对应 index.html 里一个空容器；数据缺项时返回空串。 */
export function homeSections(d) {
  const data = d || {};
  return {
    'home-hero-stats': heroStats(data),
    'home-updates': updates(data),
    'home-picks': picks(data),
    'home-ai': ai(data),
    'home-routes': routes(data),
    'home-deals': deals(data),
    'home-res': res(data),
    'home-toolbox': toolbox(data),
  };
}
