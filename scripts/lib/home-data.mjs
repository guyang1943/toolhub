// 首页数据（v3.53）：首页每个模块的数字、日期、卡片都从既有数据文件推出来。
//
// 这个模块只做一件事——把「数据 → HOME 对象」的规则写一次：
//   · scripts/build-pages.mjs 构建期调 loadHomeData(root,{today}) → 写 assets/data/home.json
//     → 再用 assets/lib/home-view.js 的 homeSections(HOME) 注入 index.html；
//   · scripts/verify.mjs 拿同一份函数重算，与 home.json 和 index.html 里注入的 HTML 逐字比对。
// 改了数据不重建、或页面里手写了数字，重算就会对不上——这是那类「手写数迟早写错」的闸门。
//
// 不读 deals 以外的「大文件」：首页优惠只取构建期算好的已核实精选摘要，deals.json 不进首屏/启动数据。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveDeals, featuredDeals, isRisk, fmtDate, DEAL_CATEGORIES, DEAL_COSTS, DEAL_GAPS } from '../../assets/lib/deals.js';
import { GUIDE_CATEGORIES, guideAnchor } from '../../assets/lib/guide-meta.js';
// v3.56：首页更新流第一条「本周更新」的三项计数与日期，与 /now/ 页共用 now-core 的口径。
import { buildNowCore } from './now-core.mjs';

const RISK_ZH = { low: '低', mid: '中', high: '高' };
const RUNS_ZH = { docker: '一个容器', binary: '一个二进制', node: '一个 Node 服务', compose: '一份 compose 文件' };
const CAT_LABEL = Object.fromEntries(DEAL_CATEGORIES.map((c) => [c.id, c.label]));
const COST_LABEL = Object.fromEntries(DEAL_COSTS.map((c) => [c.id, c.label]));

/** 数据推不出来的「成本 / 期限」写法：期限四种组合都说清楚，不编截止日。 */
export function periodText(x) {
  const a = x && x.startAt ? fmtDate(x.startAt) : '';
  const b = x && x.endAt ? fmtDate(x.endAt) : '';
  if (a && b) return `${a} → ${b}`;
  if (a) return `${a} 起 · 截止未注明`;
  if (b) return `至 ${b}`;
  return '截止未注明';
}

/** 精选卡的「为什么推」只取这句的第一句，避免把整段 why 塞进卡片。 */
const firstSentence = (s) => {
  const m = String(s || '').trim().match(/^[^。！？]*[。！？]?/);
  return (m ? m[0] : String(s || '')).trim();
};

/**
 * 纯函数：数据进，HOME 出。测试 / verify 可直接传自己的输入重算。
 * @param {object} input
 * @param {object[]} input.tools 本地工具（tools/tools.json 的 tools）
 * @param {object[]} input.dirTools 目录工具（tools/directory.json 的 tools）
 * @param {object} input.registry tools/registry.json
 * @param {object[]} input.categories content/categories.json 的 categories（name/slug）
 * @param {object} input.resources resources.json
 * @param {object[]} input.guides content/guides.json 的 guides
 * @param {object} input.picks picks.json
 * @param {object} input.deals assets/data/deals.json
 * @param {object} input.matrix assets/data/ai-matrix.json
 * @param {string} input.today 构建日 YYYY-MM-DD（过期判定按当天中午 +08:00）
 * @param {number} [input.freshDays] 首页区块新鲜度窗口（天），默认 30，与 content/columns.json 同口径；
 *   超过窗口的更新条目 / 精选卡 / 教程路线直接撤下——首页只留有真实更新的区块（v3.57）。
 */
export function buildHomeData(input) {
  const { tools = [], dirTools = [], registry = {}, categories = [], resources = {}, guides = [], picks = {}, deals = {}, matrix = {}, hot = [], changelog = [], today } = input;
  const now = Date.parse(today + 'T12:00:00+08:00');
  const freshDays = Number(input.freshDays) >= 1 ? Number(input.freshDays) : 30;
  const DAY = 86400000;
  const ageOf = (date) => (date ? Math.round((Date.parse(today + 'T00:00:00Z') - Date.parse(date + 'T00:00:00Z')) / DAY) : null);
  const isFresh = (date) => {
    const a = ageOf(date);
    return a != null && Number.isFinite(a) && a <= freshDays;
  };
  const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '');

  const localIds = new Set(tools.map((t) => t.id));
  const allTools = [...tools, ...dirTools];
  const live = liveDeals(deals, now);
  const featured = featuredDeals(deals, now);
  const dealsUpdated = fmtDate(deals.updated_at);
  const matrixUpdated = fmtDate(matrix.updated);
  // v3.57：资源清单的日期取「条目最近一次链接复核」（items[].checkedAt 的最大值），不是 resources.json
  // 的 updated 字段——那个字段只在合集结构变动时改，复习链接时不会动（2026-11-06 挂了 45 天）。
  // 与 now-core 的 resChecks 口径相同：复核只认条目上的 checkedAt。
  const resourcesChecked =
    (resources.collections || [])
      .flatMap((c) => (c.items || []).map((i) => i.checkedAt || i.lastChecked))
      .filter(isDate)
      .sort()
      .pop() ||
    resources.updated ||
    '';
  const catLabel = new Map(categories.map((c) => [c.name, c.slug]));
  const catHref = (name) => `/categories/${catLabel.get(name) || ''}/`;

  const counts = {
    tools: allTools.length,
    local: tools.length,
    resources: (resources.collections || []).reduce((n, c) => n + (c.items || []).length, 0),
    collections: (resources.collections || []).length,
    guides: guides.length,
    // v3.59：两个数拆开——dealsVerified 是在库已核实总数，dealsFeatured 是其中进首屏「已核实精选」的条数。
    // 旧版把 dealsVerified 填成 featured.length，首页据此写出「全部 14 条已核实」，14 其实是精选数。
    dealsVerified: live.filter((x) => x.verification === 'verified').length,
    dealsFeatured: featured.length,
    dealsLive: live.length,
    dealsPending: live.filter((x) => x.verification === 'pending').length,
    dealsRisk: live.filter((x) => isRisk(x)).length,
  };

  /* ---- 最近更新：四项，各带数据日期；缺日期的项省略，不写「本周」 ---- */
  const tested = guides.filter((g) => g.testedBy && /^\d{4}-\d{2}-\d{2}$/.test(g.testedBy.at));
  const latestTested = tested.map((g) => g.testedBy.at).sort().pop() || '';
  const latestIssue = (picks.issues || []).slice().sort((a, b) => b.no - a.no)[0];
  const updates = [];
  if (dealsUpdated) {
    updates.push({
      zh: `优惠库更新 ${dealsUpdated} · 在库 ${counts.dealsLive} 条（已核实 ${counts.dealsVerified}）`,
      en: `Deals updated ${dealsUpdated} · ${counts.dealsLive} live (${counts.dealsVerified} verified)`,
      date: dealsUpdated,
      href: '/deals/',
      spa: true,
    });
  }
  if (latestIssue && latestIssue.date) {
    updates.push({
      zh: `每周精选第 ${latestIssue.no} 期 · ${latestIssue.date}`,
      en: `Weekly picks #${latestIssue.no} · ${latestIssue.date}`,
      date: latestIssue.date,
      href: '/picks/',
      spa: true,
    });
  }
  if (latestTested) {
    updates.push({
      zh: `教程实测 ${tested.length}/${guides.length} 篇 · 最近 ${latestTested}`,
      en: `Guides lab-tested ${tested.length}/${guides.length} · latest ${latestTested}`,
      date: latestTested,
      href: '/guides/',
      spa: true,
    });
  }
  if (matrixUpdated) {
    updates.push({
      zh: `AI 能力矩阵核查 ${matrixUpdated}`,
      en: `AI capability matrix checked ${matrixUpdated}`,
      date: matrixUpdated,
      href: '/ai/matrix/',
      spa: true,
    });
  }
  // v3.56：更新流的第一条固定是「本周更新」入口（/now/）。三项计数与日期都由 now-core 从数据推；
  // 只有确实有带日期的动作时才出现——没做就是没做，不写「暂无」占位。
  const nowCore = buildNowCore({ guides, deals, resources, changelog, today });
  const wk = nowCore.week;
  if (nowCore.lastActivity) {
    updates.unshift({
      zh: `本周更新 · 教程实测 ${wk.guides} 篇 · 优惠巡检 ${wk.deals} 条 · 资源复核 ${wk.resources} 项`,
      en: `This week · ${wk.guides} guide lab tests · ${wk.deals} deals re-verified · ${wk.resources} resource collections checked`,
      date: nowCore.lastActivity,
      href: '/now/',
      spa: true,
    });
  }
  // v3.57：最近更新只留 freshDays 天内的条目——日期超窗的自动从首页撤下，不靠人记得删。
  const freshUpdates = updates.filter((u) => isFresh(u.date));
  const updated = freshUpdates.map((u) => u.date).sort().pop() || '';

  /* ---- 本期精选（3–5 张，跨方向混排）：只从已核实精选 / 实测教程 / 每周精选里取 ---- */
  const dealCard = (x) => {
    if (!x) return null;
    const at = fmtDate(x.lastVerifiedAt);
    return {
      title: x.title,
      sub: `${CAT_LABEL[x.category] || x.category} · ${COST_LABEL[x.costType] || x.costType}`,
      why: x.offerContent || x.valueText,
      who: `只限：${x.conditions}`,
      cost: `${x.valueText} · 期限：${periodText(x)}`,
      ev: 'verified',
      evZh: `已核实 ${at}`,
      evEn: `Verified ${at}`,
      date: at,
      href: '/deals/?view=featured',
      spa: true,
      tagZh: '已核实优惠',
      tagEn: 'Verified deal',
      kind: 'deal',
    };
  };
  const guideCard = (g) => {
    if (!g || !g.testedBy) return null;
    const at = g.testedBy.at;
    return {
      title: g.title,
      sub: g.tagline,
      why: (g.why && g.why[0]) || g.tagline,
      who: `${g.category} · ${g.difficulty} · 约 ${g.minutes} 分钟`,
      cost: `免费 · 前置 ${(g.prereqs || []).length} 项 · 风险${RISK_ZH[g.risk] || g.risk}`,
      ev: 'tested',
      evZh: `实测 ${at}`,
      evEn: `Tested ${at}`,
      date: at,
      href: `/guides/${g.slug}/`,
      spa: true,
      tagZh: '实测教程',
      tagEn: 'Tested guide',
      kind: 'guide',
    };
  };
  // 实测教程按日期倒序、每个分类先取一篇，再取前两篇：混排的前提是不让两张卡落在同一个方向。
  const testedSorted = guides
    .map((g, i) => ({ g, i }))
    .filter((x) => x.g.testedBy && /^\d{4}-\d{2}-\d{2}$/.test(x.g.testedBy.at))
    .sort((a, b) => (a.g.testedBy.at < b.g.testedBy.at ? 1 : a.g.testedBy.at > b.g.testedBy.at ? -1 : a.i - b.i))
    .map((x) => x.g);
  const seenCat = new Set();
  const guidePicks = [];
  for (const g of testedSorted) {
    if (seenCat.has(g.category)) continue;
    seenCat.add(g.category);
    guidePicks.push(guideCard(g));
    if (guidePicks.length === 2) break;
  }
  // 每周精选：取最新一期里第一条带相关教程的条目（没有就第一条）。
  let pickCard = null;
  if (latestIssue && (latestIssue.items || []).length) {
    const it = latestIssue.items.find((x) => x.guide) || latestIssue.items[0];
    pickCard = {
      title: it.name,
      sub: `替掉 ${it.replaces}`,
      why: firstSentence(it.why),
      who: it.for,
      cost: `${it.license} 授权 · ${RUNS_ZH[it.runs] || it.runs}`,
      ev: 'picks',
      evZh: `编辑精选 ${latestIssue.date}`,
      evEn: `Editor's pick ${latestIssue.date}`,
      date: latestIssue.date,
      href: `/picks/#n${latestIssue.no}`,
      spa: false,
      tagZh: '每周精选',
      tagEn: 'Weekly pick',
      kind: 'pick',
    };
  }
  // 优惠雷达固定展示前 5 条已核实精选；精选卡里的两张优惠不与之重复（避开前 5 条），
  // 条件字段是「官方未明确说明」这类空话的也不拿来当编辑推荐。
  const radar = featured.slice(0, 5);
  const radarIds = new Set(radar.map((x) => x.id));
  const pickDeals = featured.filter((x) => !radarIds.has(x.id) && !DEAL_GAPS.includes(String(x.conditions || '').trim()));
  // v3.57：精选卡先按 freshDays 过滤（日期超窗的不上首页），再交替混排——
  // 过滤可能拿掉中间那张（如每周精选），直接切片会出现两张同方向相邻。
  const interleave = (cards) => {
    const out = [];
    const pool = cards.slice();
    while (pool.length) {
      const last = out.length ? out[out.length - 1].kind : '';
      let i = pool.findIndex((c) => c.kind !== last);
      if (i < 0) i = 0;
      out.push(pool.splice(i, 1)[0]);
    }
    return out;
  };
  const pickCandidates = [dealCard(pickDeals[0]), guidePicks[0], pickCard, guidePicks[1], dealCard(pickDeals[1])].filter(Boolean);
  const homePicks = interleave(pickCandidates.filter((c) => isFresh(c.date))).slice(0, 5);

  /* ---- 教程路线：4 条任务路线，篇数与实测进度都由 slugs / 分类现算 ---- */
  const guideBySlug = new Map(guides.map((g) => [g.slug, g]));
  const gcat = (name) => GUIDE_CATEGORIES.find((c) => c.name === name) || { name, desc: '' };
  const routeFromSlugs = (key, title, titleEn, desc, descEn, slugs, rep) =>
    makeRoute(key, title, titleEn, desc, descEn, slugs.map((s) => guideBySlug.get(s)).filter(Boolean), `/guides/${rep}/`, true);
  const routeFromCat = (key, title, titleEn, catName, descEn, goZh, goEn) => {
    const c = gcat(catName);
    return makeRoute(key, title, titleEn, c.desc, descEn, guides.filter((g) => g.category === catName), `/guides/#${guideAnchor(catName)}`, false, goZh, goEn);
  };
  function makeRoute(key, title, titleEn, desc, descEn, items, href, spa, goZh, goEn) {
    if (!items.length) return null;
    const testedDates = items.map((g) => (g.testedBy && isDate(g.testedBy.at) ? g.testedBy.at : '')).filter(Boolean).sort();
    return {
      key,
      title,
      titleEn,
      desc,
      descEn: descEn || desc, // 分类描述只有中文时英文沿用（数据没翻，不编）
      count: items.length,
      tested: items.filter((g) => g.testedBy).length,
      testedAt: testedDates[testedDates.length - 1] || '',
      href,
      spa,
      goZh: goZh || '打开代表教程 →',
      goEn: goEn || 'Open the starting guide →',
    };
  }
  const routes = [
    routeFromSlugs(
      'ai-zero',
      '0 成本跑 AI',
      'Run AI at zero cost',
      '本机模型、免费额度、账单减半——不先买会员',
      'Local models, free tiers and halved bills — before buying a subscription',
      ['ollama-local-ai', 'ai-local-rag', 'ai-model-pick', 'ai-cost-control', 'local-ai-coding'],
      'ollama-local-ai'
    ),
    routeFromCat('site-zero', '零基础做网站', 'Build a site from zero', '建站与上线', 'From a GitHub account to a live site: Pages, domain, HTTPS, Cloudflare, PWA and auto-deploy', '看建站教程分类 →', 'Open the site-building category →'),
    routeFromSlugs(
      'ai-office',
      '用 AI 提效办公',
      'AI for everyday work',
      '写简历周报、起草改稿、搭工作台、接一个 MCP',
      'Résumés and weekly reports, drafting, a back-office workbench and a first MCP',
      ['ai-prompts-resume', 'ai-write-draft', 'workbuddy-workbench', 'ai-mcp-first'],
      'ai-prompts-resume'
    ),
    routeFromCat('media-pipe', '图片与 PDF 流水线', 'Image & PDF pipeline', '图片与文档', 'Shrink to 200 KB, convert formats, make scans searchable and clean CSV', '看图片与文档分类 →', 'Open the images & docs category →'),
  ].filter(Boolean);
  // v3.57：教程路线整块按「最近一次实测日期」判新；超窗就整块撤下（routes=[]，首页不渲染该容器内容）。
  const routeDates = routes.map((r) => r.testedAt).filter(Boolean).sort();
  const routesUpdated = routeDates[routeDates.length - 1] || '';
  const freshRoutes = routesUpdated && isFresh(routesUpdated) ? routes : [];

  /* ---- 优惠雷达：已核实精选最多 5 条（标题 / 条件 / 期限 / 价值 / 核实日期） ---- */
  const homeDeals = radar.map((x) => ({
    id: String(x.id),
    title: x.title,
    conditions: x.conditions,
    period: periodText(x),
    value: x.valueText,
    verifiedAt: fmtDate(x.lastVerifiedAt),
  }));

  /* ---- 资源清单：8 个合集，条数 / 代表条目 / 授权口径都从合集条目推 ---- */
  const homeResources = (resources.collections || []).map((c) => {
    const items = c.items || [];
    const uniq = [...new Set(items.map((i) => i.license).filter(Boolean))];
    return {
      slug: c.slug,
      title: c.title,
      count: items.length,
      examples: items.slice(0, 2).map((i) => i.name),
      license: uniq.length === 1 ? uniq[0] : `逐条标注（${uniq.length} 种授权）`,
    };
  });

  /* ---- 工具箱（压缩）：高频 8 工具 + 分类入口，完整网格在 /tools/ ---- */
  const allById = new Map(allTools.map((t) => [t.id, t]));
  const featuredTools = (registry.featured || [])
    .map((id) => allById.get(id))
    .filter(Boolean)
    .slice(0, 8)
    .map((t) => ({
      id: t.id,
      name: t.name,
      desc: localIds.has(t.id) ? t.desc || '' : t.blurb || t.desc || '',
      local: localIds.has(t.id),
    }));
  const toolboxCats = (registry.categories || []).map((name) => ({ name, href: catHref(name) }));
  const toolbox = { tools: featuredTools, cats: toolboxCats };

  return {
    freshDays,
    today,
    updated,
    hot,
    counts,
    updates: freshUpdates,
    picks: homePicks,
    routes: freshRoutes,
    routesUpdated,
    deals: homeDeals,
    resources: homeResources,
    resourcesChecked,
    toolbox,
    dealsUpdated,
  };
}

/** 读数：只读文件、不跑校验（校验在 build-pages 里已有自己的一套闸门）。 */
export function loadHomeData(root, { today } = {}) {
  const read = (p) => JSON.parse(readFileSync(join(root, p), 'utf8'));
  const tools = read('tools/tools.json').tools || [];
  const dirTools = read('tools/directory.json').tools || [];
  const registry = read('tools/registry.json');
  const categories = read('content/categories.json').categories || [];
  const resources = read('resources.json');
  const guides = read('content/guides.json').guides || [];
  const picks = read('picks.json');
  const deals = read('assets/data/deals.json');
  const matrix = read('assets/data/ai-matrix.json');
  const hot = read('content/search-hot.json').terms || [];
  const changelog = read('changelog.json');
  // freshDays 与栏目台账同一份口径（content/columns.json），不在两处各写一个 30。
  const cols = read('content/columns.json');
  const freshDays = Number(cols.freshDays) >= 1 ? Number(cols.freshDays) : 30;
  return buildHomeData({ tools, dirTools, registry, categories, resources, guides, picks, deals, matrix, hot, changelog, today, freshDays });
}
