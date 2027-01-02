/**
 * 优惠库（v3.48）
 *
 * 这一页是外部聚合库（GLOBAL DEAL HUNTER）的公开静态快照。与 /picks/、/ai/ 的分工：
 * 那边回答「用什么替掉付费服务」，这一页只回答「眼下有哪些优惠、代价是什么、核过没有」。
 *
 * 三条不能退让的规矩：
 *   1. 核实状态原样展示。verified=已核实、pending=待核实，两者计数分开、逐条标注，
 *      永远不许把 pending 画成已核实——这条库的价值全在「哪条真的核过」。
 *   2. 条件与风险先于标题出现（加密 / 银行 / 需入金 / 需交易）。这四类的真实成本
 *      是「要先打钱 / 要先交易 / 影响信用记录」，只给标题的列表等于在替它们打广告。
 *   3. 过期自动下架。endAt 到了就不展示（数据留档不删），所以页面条数一律由数据推导，
 *      不许手写。纯日期（YYYY-MM-DD）按当天 23:59:59（+08:00）到期，不按零点。
 *
 * 正文只有这一份：build-pages 生成静态页时调 dealsBody()，SPA 与筛选器调同一个。
 */

export const DEALS_DATA_PATH = '/assets/data/deals.json';

export const DEALS_LEAD =
  '这条库来自一个外部聚合源，这里是它的公开静态快照：免费额度、试用、开户奖励、空投与入金任务。' +
  '每条照原样标出核实状态、条件、风险与来源；标「待核实」的只代表聚合源这么写，还没有逐条打开官方页面核过。';

/** 类别。只做展示名，顺序即筛选器顺序；数据里出现未知类别会在构建期报错。 */
export const DEAL_CATEGORIES = [
  { id: 'crypto', label: '加密 / 空投', risk: '加密资产：可能涉及代币、空投或交易，价格与可领取性都不保证' },
  { id: 'bank', label: '银行开户', risk: '银行账户：涉及开户资质与信用记录，条款以银行文件为准' },
  { id: 'ai', label: 'AI / 模型额度' },
  { id: 'software', label: '软件订阅' },
  { id: 'ucard', label: '虚拟卡 / 支付' },
  { id: 'vps', label: '云主机 / VPS' },
  { id: 'other', label: '其他' },
];

/** 成本类型。deposit / trading 是「先出钱」的两类，必须与类别一样提到前面。 */
export const DEAL_COSTS = [
  { id: 'free', label: '免费', risk: '' },
  { id: 'trial', label: '试用', risk: '' },
  { id: 'invite', label: '邀请 / 互助', risk: '要拉人或被拉：多半需要对方也注册，且有名额与地区限制' },
  { id: 'paid_discount', label: '付费折扣', risk: '要花钱：折扣不是免费，先算清楚本来会不会买' },
  { id: 'deposit', label: '需入金', risk: '需入金：这笔「优惠」要求你先打钱进去，本金风险自负' },
  { id: 'trading', label: '需交易', risk: '需交易：要真实下单或成交才能拿到，交易本身有亏损风险' },
  { id: 'unknown', label: '成本未注明', risk: '代价未注明：源数据没写清楚要付出什么，用之前先问清楚' },
];

export const DEAL_VERIFY = { verified: '已核实', pending: '待核实' };

/** 源数据里表示「这一项没查到」的原话。照原样显示，只是换成弱化样式，绝不替它补内容。 */
export const DEAL_GAPS = ['官方未明确说明', '暂无特别提示', '全球/未注明', '未注明'];

/**
 * 数据年龄分两档（v3.49 改的）。
 *
 * 旧做法只有一个 30 天硬闸：到期后构建红，可线上页面还停在上一批数据上冒充新鲜——
 * 拦住的是维护者，没拦住那条错误信息。优惠的腐坏速度比教程快，读者需要知道的是
 * 「这份榜单有多旧」，而不是等谁来修构建。
 *
 *   超过 WARN 天 → 页面顶部自己说出来「已经 N 天没同步」，构建照常通过；
 *   超过 FAIL 天 → 构建失败（到这时才真该拦住，不让它继续挂出去）。
 *
 * 年龄一律按「打开页面的那一刻」算，不按构建日：一条过了三个月的数据，
 * 不能因为「构建那天还新」就继续装作新鲜。
 */
export const DEALS_WARN_DAYS = 30;
export const DEALS_FAIL_DAYS = 60;

/** 数据年龄（整天）。解析不出 updated_at 时返回 null——那是闸门的事，这里不兜底。 */
export function dealAgeDays(data, now = Date.now()) {
  const t = Date.parse((data && data.updated_at) || '');
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.round((now - t) / 86400000));
}

const CAT = Object.fromEntries(DEAL_CATEGORIES.map((c) => [c.id, c]));
const COST = Object.fromEntries(DEAL_COSTS.map((c) => [c.id, c]));
const RISK_CAT = new Set(DEAL_CATEGORIES.filter((c) => c.risk && (c.id === 'crypto' || c.id === 'bank')).map((c) => c.id));

const esc = (s) =>
  String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** 一律按 +08:00 展示：数据源的日期就是按这个时区写的，换成浏览器本地时区会让「还剩几天」错一天。 */
const SHIFT = 8 * 3600e3;
const dayNum = (ms) => Math.floor((ms + SHIFT) / 86400000);
export const fmtDate = (iso) => {
  const t = Date.parse(iso || '');
  return Number.isFinite(t) ? new Date(t + SHIFT).toISOString().slice(0, 10) : '';
};
export const fmtStamp = (iso) => {
  const t = Date.parse(iso || '');
  return Number.isFinite(t) ? new Date(t + SHIFT).toISOString().slice(0, 16).replace('T', ' ') : '';
};

/** 到期时刻。纯日期按当天 23:59:59.999（+08:00）算——按零点算会把「今天最后一天」误杀。 */
export function endTs(x) {
  const e = x && x.endAt;
  if (!e) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(e)) return Date.parse(e + 'T23:59:59.999+08:00');
  const t = Date.parse(e);
  return Number.isFinite(t) ? t : null;
}

/** 开始时刻（v3.50）。纯日期按当天 00:00:00（+08:00）——「12-20 起」是从那天零点起算。 */
export function startTs(x) {
  const s = x && x.startAt;
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return Date.parse(s + 'T00:00:00+08:00');
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

/** 还没开始。不能只靠「有 startAt」判断——过去的开始日期是正常在库条目。 */
export function notStarted(x, now = Date.now()) {
  const s = startTs(x);
  return s !== null && s > now;
}

export const isLive = (x, now = Date.now()) => {
  const t = endTs(x);
  return t === null || t >= now;
};

/** 在库条目（未过期）。now 由调用方给：构建期给当天，浏览器给当下。 */
export function liveDeals(data, now = Date.now()) {
  return ((data && data.deals) || []).filter((x) => isLive(x, now));
}

/** 默认排序：价值分降序；同分时已核实在前，再按最近记录时间。 */
export function sortDeals(items) {
  return [...items].sort((a, b) => {
    if (b.valueScore !== a.valueScore) return b.valueScore - a.valueScore;
    const av = a.verification === 'verified' ? 1 : 0;
    const bv = b.verification === 'verified' ? 1 : 0;
    if (bv !== av) return bv - av;
    return Date.parse(b.lastVerifiedAt || 0) - Date.parse(a.lastVerifiedAt || 0);
  });
}

/** 这条为什么必须把条件和风险提到前面。命中越多越靠前。 */
export function riskTags(x) {
  const out = [];
  if (RISK_CAT.has(x.category)) out.push(CAT[x.category].label.replace(/ \/.*/, '') + '类');
  const c = COST[x.costType];
  if (c && c.id === 'deposit') out.push('需入金');
  if (c && c.id === 'trading') out.push('需交易');
  return out;
}
/** 同类风险的完整说法：标签只说「是哪一类」，这一句说「为什么要当心」。 */
export function riskReasons(x) {
  const out = [];
  if (RISK_CAT.has(x.category)) out.push(CAT[x.category].risk);
  const c = COST[x.costType];
  if (c && c.risk && (c.id === 'deposit' || c.id === 'trading')) out.push(c.risk);
  return out.filter(Boolean);
}
export const isRisk = (x) => riskTags(x).length > 0;

/**
 * 已核实精选（v3.50）。默认视图不给「价值分最高的那条」，而给「愿意担保的那条」——
 * 这一页最贵的东西是可信度，不是条数。规则只有五条，全部可判、全部可测：
 *
 *   1. 未过期（截止时间没到）；
 *   2. verification === 'verified'——待核实的一律不进，哪怕它看起来最好；
 *   3. 类别属 ai / software / vps / other：先出钱或有金融风险的那几类不进；
 *   4. 成本类型不是 deposit / trading：再补一道，类别写 other 但要求入金的也挡掉；
 *   5. startAt 为空或不晚于当下——还没开始的活动不能出现在「现在能领」的位置。
 *
 * 条数一律由数据算，不写死：这一版是 8 条，下一份数据可能 5 条、可能 0 条。
 *
 * v3.59：同一个来源页被聚合源录了两遍时，重复条目在数据里标 `dupOf`（指向保留的那条 id），
 * 不进精选、不重复计数——区分靠「来源页」而不是标题，因为中英文标题可能完全不同。
 */
export const FEATURED_CATS = ['ai', 'software', 'vps', 'other'];
export const FEATURED_COST_BLOCK = ['deposit', 'trading'];
export const FEATURED_RULE =
  '已核实 + 已经开始 + 类别属 AI／软件／云主机／其他 + 不含需入金或需交易';

/** 来源页归一：同主机（去掉 www.）+ 同路径即视为同一来源页，查询串（追踪参数）不算区别。 */
export function dealSourceKey(url) {
  try {
    const u = new URL(url);
    return (u.hostname.replace(/^www\./i, '') + u.pathname.replace(/\/+$/, '')).toLowerCase();
  } catch {
    return '';
  }
}

export function featuredDeals(data, now = Date.now()) {
  const cats = new Set(FEATURED_CATS);
  const blocked = new Set(FEATURED_COST_BLOCK);
  return sortDeals(
    liveDeals(data, now).filter(
      (x) => x.verification === 'verified' && !x.dupOf && cats.has(x.category) && !blocked.has(x.costType) && !notStarted(x, now)
    )
  );
}

/**
 * 已核实视图（v3.66）。精选是「愿意推荐」的子集——非加密银行、非入金交易、已经开始；
 * 这一视图是「愿意担保核过」的完整货架：全部人工核过、未过期。合并条目也照常列出
 * （带「合并」说明行）——条数必须与页头「已核实」计数一致，否则页头说 17、货架只有 15，
 * 读者又要自己猜差在哪。加密 / 银行 / 需入金里也有核过条件的条目，它们进精选不合适，
 * 但「核过」这个事实值得有独立入口——带着各自的风险框看，而不是混在一百多条待核实里，
 * 让「已核实」这个唯一的信任层被稀释。
 */
export function verifiedDeals(data, now = Date.now()) {
  return sortDeals(liveDeals(data, now).filter((x) => x.verification === 'verified'));
}

/** 四个视图。顺序即页面上按钮的顺序，文案只此一份（静态页与 SPA 共用）。 */
export const DEAL_VIEWS = [
  { id: 'featured', label: '已核实精选', url: '/deals/', hint: FEATURED_RULE },
  { id: 'verified', label: '已核实', url: '/deals/?view=verified', hint: '全部人工核过的在库条目（含标「合并」的重复来源条目）' },
  { id: 'all', label: '全部在库', url: '/deals/?view=all', hint: '未过期的全部条目，含待核实；要先看条件的排在后面' },
  { id: 'risk', label: '高风险', url: '/deals/?view=risk', hint: '加密 / 银行 / 需入金 / 需交易' },
];

export const DEAL_VIEW_IDS = DEAL_VIEWS.map((v) => v.id);

/**
 * 一屏画多少条（v3.51）。
 *
 * 量过：把 202 条一次性塞进 innerHTML，切视图要 268 ms、DOM 涨到 1.3 万个节点，
 * 手机上下滑都在掉帧。这不是「数据大」的问题，是「一次全画」的问题——读者一屏只看得到十行。
 * 40 是折中：首屏够长（滚动一次就过完），重建仍在 10 ms 量级，继续往下靠「显示更多」。
 */
export const DEALS_PAGE_SIZE = 40;

/** 某个视图的条目（已排序）。纯函数：页面、筛选器、测试三处共用同一套规则。 */
export function viewDeals(data, view, now = Date.now()) {
  if (view === 'verified') return verifiedDeals(data, now);
  if (view === 'all') {
    // v3.66：全部在库里把「要先看条件的」排到后面——顺序降权，不是隐藏。
    // 一条高风险条目都不删，「全部在库」的条数也一条不少，只是不让它们占默认排序的前排；
    // 要专看它们的，右边第四个标签就是「高风险」。
    const sorted = sortDeals(liveDeals(data, now));
    return [...sorted.filter((x) => !isRisk(x)), ...sorted.filter(isRisk)];
  }
  if (view === 'risk') return sortDeals(liveDeals(data, now).filter(isRisk));
  return featuredDeals(data, now);
}

const gap = (s) =>
  DEAL_GAPS.includes(String(s).trim()) ? `<span class="dl-gap">${esc(s)}</span>` : esc(s);

/** 期限一行：四种组合都要说清楚（v3.50）。
 *  旧版只认 endAt，有 startAt 没 endAt 的条目直接掉进「未注截止」——id=204 的 startAt 在未来，
 *  页面上看不出它还没开始，读起来像一条现在就能领的优惠。 */
function periodLine(x, now) {
  const start = x.startAt ? fmtDate(x.startAt) : '';
  const soon = notStarted(x, now) ? ' <span class="dl-soon">尚未开始</span>' : '';
  const end = endTs(x);
  if (!end) return `${start ? `${start} 起 · ` : ''}未注截止（长期或未公布）${soon}`;
  const d = fmtDate(x.endAt);
  const left = dayNum(end) - dayNum(now);
  const tail = left <= 0 ? '今天到期' : `还剩 ${left} 天`;
  const due = left <= 7 ? ' dl-due' : '';
  return `${start ? `${start} 起 · ` : ''}<span class="dl-end${due}">${d} 截止</span>（${tail}）${soon}`;
}

/** 一条。高风险类把条件与风险放进 .dl-alert，位置在正文之前。 */
function rowHTML(x, i, now) {
  const risky = isRisk(x);
  const tags = riskTags(x);
  const cond = `<p class="dl-kv"><b>条件</b>${gap(x.conditions)}</p>`;
  const risk = `<p class="dl-kv"><b>风险</b>${gap(x.riskNote)}</p>`;
  const steps = String(x.steps || '')
    .split('\n')
    .filter(Boolean)
    .map((s) => esc(s))
    .join('<br>');
  const dupNote =
    x.dupOf != null
      ? `<p class="dl-kv dl-dup"><b>合并</b>与 #${esc(x.dupOf)} 为同一条优惠的同一来源页，已合并，不重复计入已核实精选</p>`
      : '';
  const badge =
    x.verification === 'verified'
      ? '<span class="dl-badge dl-badge-v">已核实</span>'
      : '<span class="dl-badge dl-badge-p">待核实</span>';
  const stamp =
    x.verification === 'verified'
      ? `<b>核实</b>${esc(fmtDate(x.lastVerifiedAt))}`
      : `<b>记录</b>${esc(fmtDate(x.lastVerifiedAt))}<span class="dl-unv">（这条未经人工核对）</span>`;

  return (
    `<article class="dl-row${risky ? ' dl-row-risk' : ''}" data-id="${esc(x.id)}">` +
    `<div class="dl-top"><span class="rank">${String(i + 1).padStart(2, '0')}</span>` +
    badge +
    `<span class="dl-tag">${esc(CAT[x.category] ? CAT[x.category].label : x.category)}</span>` +
    `<span class="dl-tag">${esc(COST[x.costType] ? COST[x.costType].label : x.costType)}</span>` +
    `<span class="dl-score"><b>${Number(x.valueScore)}</b> 价值分</span></div>` +
    `<h3 class="dl-title"><a href="${esc(x.source_url)}" target="_blank" rel="nofollow noopener">${esc(x.title)}</a></h3>` +
    `<p class="dl-value">${esc(x.valueText)}</p>` +
    (risky
      ? `<div class="dl-alert"><p class="dl-alert-h">先看条件与风险${tags.length ? `（${esc(tags.join(' · '))}）` : ''}</p>` +
        `<p class="dl-alert-why">${esc(riskReasons(x).join(' '))}</p>${cond}${risk}</div>`
      : '') +
    `<p class="dl-offer">${esc(x.offerContent)}</p>` +
    (risky ? '' : cond + risk) +
    dupNote +
    (steps ? `<p class="dl-kv"><b>步骤</b>${steps}</p>` : '') +
    `<p class="dl-kv"><b>地区</b>${gap(x.regions)}</p>` +
    `<p class="dl-kv"><b>期限</b>${periodLine(x, now)}</p>` +
    `<p class="dl-src">${stamp}<span class="dl-src-link">来源 <a href="${esc(x.source_url)}" target="_blank" rel="nofollow noopener">${esc(x.sourceName)}</a></span></p>` +
    `</article>`
  );
}

/** 一段列表的 HTML。start 是这几行在完整结果里的起点——分页追加时序号要接着往下数，
 *  不能每页都从 01 重来（读者会以为「显示更多」把列表重画了一遍）。 */
export function rowsHTML(items, now = Date.now(), start = 0) {
  return items.map((x, i) => rowHTML(x, i + start, now)).join('\n');
}

/** 计数一律从数据推导：改一条、过期一条，这里跟着变，不需要人记住改文案。 */
export function summaryHTML(data, now = Date.now()) {
  const live = liveDeals(data, now);
  const v = live.filter((x) => x.verification === 'verified').length;
  const p = live.filter((x) => x.verification === 'pending').length;
  const risky = live.filter(isRisk).length;
  const feat = featuredDeals(data, now).length;
  const age = dealAgeDays(data, now);
  return (
    `<div class="dl-summary">` +
    `<span><b>${live.length}</b> 条在库</span>` +
    `<span><b>${v}</b> 条已核实</span>` +
    `<span><b>${feat}</b> 条已核实精选</span>` +
    `<span><b>${p}</b> 条待核实</span>` +
    `<span><b>${risky}</b> 条要先看条件</span>` +
    `<span class="dl-summary-t">数据更新 ${esc(fmtStamp(data && data.updated_at))}${age === null ? '' : `（${age} 天前）`}</span>` +
    `</div>` +
    (age !== null && age > DEALS_WARN_DAYS
      ? `<p class="dl-stale"><b>这份数据已经 ${age} 天没同步</b>　下面的名额、条款、到账规则都可能已经变了。` +
        `每条都请先打开来源页确认一遍，以商家页面为准。</p>`
      : '') +
    `<p class="dl-notice"><b>先读这条</b>　来源链接是聚合源记录的页面，<b>不一定是商家官方页</b>；名额、到账规则以商家条款为准。` +
    `标「待核实」的条目没有逐条打开官方页面核对过，它只代表「聚合源这么写」。` +
    `「官方未明确说明」「暂无特别提示」是源数据原话，表示这一项没查到，不代表没有代价。</p>`
  );
}

/** 精选说明行。v3.59 起把「重复来源合并」也写出来——已核实里重复来源条数单独说明，不进精选计数。 */
export function featNoteHTML(data, now = Date.now()) {
  const live = liveDeals(data, now);
  const feat = featuredDeals(data, now);
  const dup = live.filter((x) => x.verification === 'verified' && x.dupOf != null).length;
  return (
    `<p class="dl-feat-note"><b>已核实精选 ${feat.length} 条</b>　${esc(FEATURED_RULE)}。` +
    (dup ? `同一来源页的重复条目 ${dup} 条已合并（不重复计入精选）；` : '') +
    `默认先看这几条；全部 ${live.length} 条在页面下方「全部在库」里，一条都没少。</p>`
  );
}

/** 视图切换条。静态页里是 hidden 的：没有脚本时它按不动，画出来等于骗人。 */
export function viewTabs(data, now) {
  const counts = {
    featured: featuredDeals(data, now).length,
    verified: verifiedDeals(data, now).length,
    all: liveDeals(data, now).length,
    risk: liveDeals(data, now).filter(isRisk).length,
  };
  return DEAL_VIEWS.map(
    (v) => `<a href="${v.url}" data-view="${v.id}" title="${esc(v.hint)}">${v.label}<b>${counts[v.id]}</b></a>`
  ).join('');
}

/** 正文。静态页与 SPA 共用；h1 与 lead 由外层给。 */
export function dealsBody(data, now = Date.now()) {
  const live = sortDeals(liveDeals(data, now));
  const feat = featuredDeals(data, now);
  if (!live.length) return summaryHTML(data, now) + '<p>眼下没有在有效期内的条目。</p>';
  return (
    `<div id="dl-live-top">${summaryHTML(data, now)}${featNoteHTML(data, now)}</div>` +
    `<div id="deals-app" class="dl-app">` +
    `<nav class="dl-views" id="dl-views" aria-label="优惠视图" hidden>${viewTabs(data, now)}</nav>` +
    `<div class="dl-controls" id="dl-controls" hidden></div>` +
    `<p class="dl-countline" id="dl-countline" hidden></p>` +
    `<div class="dl-results" id="dl-results">${rowsHTML(feat, now)}</div>` +
    `</div>` +
    // 完整列表包在 <noscript> 里（v3.51）。这不是省事，是省解析：脚本可用时，
    // noscript 的内容按**纯文本**处理，浏览器不为这 202 条建元素、不套样式、不排版——
    // 量过：DOM 从 6,953 个节点降到 1,900，DOMReady 从约 1.0 s 降到约 0.5 s。
    // 关掉脚本时它照常是一段真 HTML（details 也能展开），一个字都没少。
    `<noscript id="dl-static"><details class="dl-static" open><summary>全部在库 ${live.length} 条（这是没启用脚本时的完整列表，有脚本时用上面的视图与筛选）</summary>` +
    `<div class="dl-results">${rowsHTML(live, now)}</div></details></noscript>` +
    `<h2>这一页怎么来的</h2>` +
    `<p>整条库由一个外部聚合源（GLOBAL DEAL HUNTER）导出。标「待核实」的条目保持聚合源原样：` +
    `标题、价值分、条件、风险提示、来源与时间戳都是原样搬过来的；标「已核实」的条目由本站打开官方页核对过，` +
    `条件、步骤与来源按官方页补全，并记下核实日期。已过期的条目在导出时就被排除，` +
    `这里再按截止时间过滤一次——所以页面条数会随着时间自己变少，不需要谁手动删。</p>` +
    `<p>页头那一行是<b>这份数据有多旧</b>：超过 30 天会在这里明说「已经 N 天没同步」，` +
    `超过 60 天直接构建失败。宁可让维护者看见红灯，也不让一份悄悄变旧的榜单装作新鲜。</p>` +
    `<h2>「已核实」和「待核实」差在哪</h2>` +
    `<p>「已核实」是聚合源对这条做过核对；「待核实」只表示它进了库、还没核。词是原样保留的，没有合并，也没有四舍五入。` +
    `「已核实精选」在这之上又多三道筛子：类别不能是先出钱或有金融风险的那几类、不能要求入金或交易、不能还没开始——` +
    `同一来源页被录了两遍的条目只保留一条（其余标「合并」并指回保留的 id），不重复计入精选。` +
    `所以精选是 ${feat.length} 条，已核实是 ${live.filter((x) => x.verification === 'verified').length} 条，两者不是一回事。` +
    `核过但没进精选的（比如核过条件的银行开户奖励）在<a href="/deals/?view=verified">「已核实」视图</a>里，带着各自的风险框看；` +
    `只收已核实条目的 RSS 单独一份：<a href="/deals.xml">/deals.xml</a>，新核过一条它就多一条。</p>` +
    `<h2>过期与天数按哪一天算</h2>` +
    `<p>页面上的「还剩几天」「数据更新几天前」和过期下架都按你打开页面时的当前日期算（+08:00）：` +
    `静态 HTML 里的是构建当天的快照，启用脚本后会按当下重算，跨过零点后页面里的过期条目会自动撤下。</p>` +
    `<h2>为什么加密、银行、入金、交易类把条件放最上面</h2>` +
    `<p>这四类的真实成本不在标题里：要开户、要打钱、要真实成交，或者奖励本身就是代币（价格与可领取性都不保证）。` +
    `只给一个标题的优惠列表，等于替它们省掉了这一句。</p>` +
    `<h2>这一页不做什么</h2>` +
    `<p>不放邀请码、不做返利跳转、不收推广费，也不替商家担保。链接一律 nofollow 直出，你可以自己核一遍再决定用不用。` +
    `发现哪条已经变了或已经结束？走<a href="/submit/">投稿</a>告诉我们，附上官方页面。</p>`
  );
}

/**
 * 构建期闸门。返回错误数组（空数组=通过）。
 *
 * 挡在这里的理由：这一页的两种腐坏都长得像正常内容——把 pending 画成已核实、把一条
 * 已结束的活动留在库里。页面照常渲染，只有逐条读才发现。所以宁可构建失败。
 */
export function dealsValidate(data, { now = Date.now() } = {}) {
  const errs = [];
  if (!data || typeof data !== 'object') return ['deals.json 不是一个对象'];
  const items = Array.isArray(data.deals) ? data.deals : [];
  if (!items.length) errs.push('deals 为空：这一页没有内容可展示');

  const up = Date.parse((data && data.updated_at) || '');
  if (!Number.isFinite(up)) errs.push(`updated_at 不是可解析时间（${data && data.updated_at}）`);
  else {
    if (up > now + 86400000) errs.push('updated_at 在未来（超过一天按错误处理）');
    const days = Math.round((now - up) / 86400000);
    // 30–60 天只在页面上自曝年龄，不拦构建；超过 60 天才失败。
    if (days > DEALS_FAIL_DAYS) errs.push(`updated_at 距今 ${days} 天，超过 ${DEALS_FAIL_DAYS} 天没同步——去导一份新的`);
  }

  // 计数自洽：文件自称 203/29/174，就必须真的是 203/29/174。
  // 这条防的是「导出了一半就提交」——那种文件仍然是合法 JSON，页面也照常渲染。
  const c = data.counts || {};
  const nv = items.filter((x) => x.verification === 'verified').length;
  const np = items.filter((x) => x.verification === 'pending').length;
  if (c.live !== items.length) errs.push(`counts.live=${c.live}，但文件里实际 ${items.length} 条`);
  if (c.verified !== nv) errs.push(`counts.verified=${c.verified}，但实际 ${nv} 条`);
  if (c.pending !== np) errs.push(`counts.pending=${c.pending}，但实际 ${np} 条`);

  const seen = new Set();
  let latestVerified = NaN;
  items.forEach((x, i) => {
    const at = `第 ${i + 1} 条（${x.title || x.id || '无标题'}）`;
    if (x.id == null || x.id === '') errs.push(`${at}：缺 id`);
    else if (seen.has(String(x.id))) errs.push(`${at}：id 重复（${x.id}）`);
    seen.add(String(x.id));

    if (!x.title || String(x.title).length < 6) errs.push(`${at}：title 太短，至少 6 字`);
    if (!x.valueText) errs.push(`${at}：缺 valueText（给什么）`);
    if (!x.offerContent) errs.push(`${at}：缺 offerContent（说清这条优惠是什么）`);
    if (!x.conditions) errs.push(`${at}：缺 conditions——没有「要满足什么」的优惠只是一句口号`);
    if (!x.riskNote) errs.push(`${at}：缺 riskNote——写「暂无」也算写了，空着不算`);
    if (!x.sourceName) errs.push(`${at}：缺 sourceName`);
    if (!Number.isInteger(x.valueScore) || x.valueScore < 0 || x.valueScore > 100) {
      errs.push(`${at}：valueScore 必须是 0–100 的整数（当前 ${x.valueScore}）`);
    }
    if (!CAT[x.category]) errs.push(`${at}：未知类别 ${x.category}`);
    if (!COST[x.costType]) errs.push(`${at}：未知成本类型 ${x.costType}`);
    if (!DEAL_VERIFY[x.verification]) errs.push(`${at}：verification 只能是 verified / pending（当前 ${x.verification}）`);
    if (x.status !== 'active' && x.status !== 'ending_soon') errs.push(`${at}：status 只能是 active / ending_soon（当前 ${x.status}）`);

    let host = '';
    try {
      const u = new URL(x.source_url);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') errs.push(`${at}：source_url 不是 http(s) 链接`);
      host = u.hostname;
    } catch {
      errs.push(`${at}：source_url 不是合法链接（${x.source_url}）`);
    }
    if (!host) errs.push(`${at}：source_url 解析不出主机名`);

    const lv = Date.parse(x.lastVerifiedAt || '');
    if (!Number.isFinite(lv)) errs.push(`${at}：lastVerifiedAt 不是可解析时间（${x.lastVerifiedAt}）`);
    else {
      if (lv > now + 86400000) errs.push(`${at}：lastVerifiedAt 在未来（${fmtDate(x.lastVerifiedAt)}）`);
      if (!(lv <= latestVerified)) latestVerified = lv;
    }

    if (x.startAt != null && !Number.isFinite(Date.parse(x.startAt))) errs.push(`${at}：startAt 不是可解析日期（${x.startAt}）`);
    if (x.endAt != null) {
      const et = endTs(x);
      if (et === null) errs.push(`${at}：endAt 不是可解析日期（${x.endAt}）`);
      else if (x.startAt && et < Date.parse(x.startAt)) errs.push(`${at}：endAt 早于 startAt，数据自相矛盾`);
    }
  });

  // v3.59：数据日期必须跟上内容核实。12-23 核实了新条目、updated_at 还停在 12-19，页头就在说假话。
  if (Number.isFinite(up) && Number.isFinite(latestVerified) && up < latestVerified) {
    errs.push(
      `updated_at（${fmtStamp(data.updated_at)}）早于最新核实时间（${fmtStamp(new Date(latestVerified).toISOString())}）——核实内容后要把数据日期一起更新`
    );
  }

  // v3.59：重复来源合并。dupOf 必须指向存在且没被合并的条目；同一来源页的已核实条目只留一条。
  const idMap = new Map(items.map((x) => [String(x.id), x]));
  items.forEach((x, i) => {
    if (x.dupOf == null) return;
    const at = `第 ${i + 1} 条（${x.title || x.id || '无标题'}）`;
    if (String(x.dupOf) === String(x.id)) errs.push(`${at}：dupOf 指向自己`);
    else {
      const t = idMap.get(String(x.dupOf));
      if (!t) errs.push(`${at}：dupOf=${x.dupOf} 指向不存在的条目`);
      else if (t.dupOf != null) errs.push(`${at}：dupOf=${x.dupOf} 本身也是被合并的重复条目，应指向保留的那条`);
    }
  });
  const liveGroups = new Map();
  for (const x of items) {
    if (x.verification !== 'verified' || !isLive(x, now)) continue;
    const k = dealSourceKey(x.source_url);
    if (!k) continue;
    if (!liveGroups.has(k)) liveGroups.set(k, []);
    liveGroups.get(k).push(x);
  }
  for (const [k, group] of liveGroups) {
    if (group.length < 2) continue;
    const canon = group.filter((x) => x.dupOf == null);
    if (canon.length !== 1) {
      errs.push(`同一来源页 ${k} 有 ${group.length} 条已核实条目（id ${group.map((x) => x.id).join('/')}），必须用 dupOf 合并到只剩一条`);
    } else {
      for (const x of group) {
        if (x.dupOf != null && String(x.dupOf) !== String(canon[0].id)) {
          errs.push(`同一来源页 ${k} 的 id=${x.id}：dupOf 应指向保留的 id=${canon[0].id}（当前 ${x.dupOf}）`);
        }
      }
    }
  }

  return errs;
}

/* ---------- 浏览器侧：取数与筛选 ---------- */

let pendingFetch = null;
/** 取一次、页面函数与筛选器共用同一个 Promise——两边各 fetch 一次是白费一次 194 KB。 */
export function loadDeals() {
  if (!pendingFetch) {
    pendingFetch = fetch(DEALS_DATA_PATH).then((r) => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
    pendingFetch.catch(() => {
      pendingFetch = null; // 失败不缓存：重试一次是合理的
    });
  }
  return pendingFetch;
}

/** 筛选与排序拆成纯函数：DOM 那层只负责把值传进来。这样筛选规则可以在 verify 里直接测，
 *  不用为了「验证下拉框有用」去搭一个浏览器。 */
export function filterDeals(items, state = {}, now = Date.now()) {
  const q = String(state.q || '').trim().toLowerCase();
  return items.filter((x) => {
    if (state.cat && x.category !== state.cat) return false;
    if (state.cost && x.costType !== state.cost) return false;
    if (state.ver && x.verification !== state.ver) return false;
    if (state.due) {
      const t = endTs(x);
      if (state.due === 'long') return t === null;
      if (t === null) return false;
      if (t - now > Number(state.due) * 86400000) return false;
    }
    return (
      !q || `${x.title} ${x.valueText} ${x.offerContent} ${x.conditions} ${x.riskNote} ${x.sourceName}`.toLowerCase().includes(q)
    );
  });
}

export function sortFor(items, mode) {
  if (mode === 'due') return [...items].sort((a, b) => (endTs(a) ?? Infinity) - (endTs(b) ?? Infinity));
  if (mode === 'ver') {
    return [...items].sort((a, b) => {
      const d = (b.verification === 'verified' ? 1 : 0) - (a.verification === 'verified' ? 1 : 0);
      return d || b.valueScore - a.valueScore;
    });
  }
  return sortDeals(items);
}

/** 下拉框的选项：只列数据里真的有的类别，并带上条数。抽成纯函数是为了能在 verify 里测
 *  「选项是不是一对一对的」——这里踩过一次：把一个字符串当成 [value, label] 传进去，
 *  字符串被逐字解构，页面上出现「<option value="全">部</option>」，下拉框看着是空的。 */
export function filterOptions(items) {
  const catCount = {};
  const costCount = {};
  for (const x of items) {
    catCount[x.category] = (catCount[x.category] || 0) + 1;
    costCount[x.costType] = (costCount[x.costType] || 0) + 1;
  }
  return {
    cats: [['', `全部类别（${items.length}）`]].concat(
      DEAL_CATEGORIES.filter((c) => catCount[c.id]).map((c) => [c.id, `${c.label}（${catCount[c.id]}）`])
    ),
    costs: [['', '全部成本']].concat(
      DEAL_COSTS.filter((c) => costCount[c.id]).map((c) => [c.id, `${c.label}（${costCount[c.id]}）`])
    ),
  };
}

/** 筛选器。静态页里这一段是 hidden 的占位：没 JS 时列表照常可读，有 JS 才多这一层。 */
export async function mountDeals(box) {
  const bar = box.querySelector('#dl-controls');
  const out = box.querySelector('#dl-results');
  const line = box.querySelector('#dl-countline');
  const tabs = box.querySelector('#dl-views');
  const top = document.getElementById('dl-live-top');
  if (!bar || !out) return;

  let data;
  try {
    data = await loadDeals();
  } catch (e) {
    out.innerHTML = `<p class="dl-empty">优惠数据没取到（${esc(e.message)}）。刷新一次通常就好；装了离线包的话断网也能看。</p>`;
    return;
  }

  // v3.59：剩余天数、数据年龄与过期下架都按「此刻」重算，不沿用构建那天的静态数字。
  let now = Date.now();
  const all = sortDeals(liveDeals(data, now));
  const qs = new URLSearchParams(location.search);
  // 视图来自 URL（?view=featured|verified|all|risk），非法值回退精选：
  // 地址栏能被手改，页面不能因此白屏，也不能把「全部」当成默认。
  const want = qs.get('view');
  // v3.54：站内搜索点进来时带 ?q=&ver=，初始就落在筛选态（而不是词丢了只显示全量列表）。
  const q0 = (qs.get('q') || '').trim();
  const ver0 = qs.get('ver') === 'verified' || qs.get('ver') === 'pending' ? qs.get('ver') : '';
  // 选项按「数据里实际有的」生成，并带上条数：新增一个类别不需要改这里，也不会有空筛选项。
  const opts = (pairs) => pairs.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join('');
  const { cats, costs } = filterOptions(all);
  const catOpts = opts(cats);
  const costOpts = opts(costs);

  bar.innerHTML =
    `<label class="dl-field dl-field-q"><span>搜索</span>` +
    `<input id="dl-q" type="search" placeholder="标题、内容、来源" autocomplete="off"></label>` +
    `<label class="dl-field"><span>类别</span><select id="dl-cat">${catOpts}</select></label>` +
    `<label class="dl-field"><span>成本类型</span><select id="dl-cost">${costOpts}</select></label>` +
    `<label class="dl-field"><span>核实状态</span><select id="dl-ver">` +
    `<option value="">全部（已核实 ${all.filter((x) => x.verification === 'verified').length} / 待核实 ${all.filter((x) => x.verification === 'pending').length}）</option>` +
    `<option value="verified">只看已核实</option><option value="pending">只看待核实</option></select></label>` +
    `<label class="dl-field"><span>截止时间</span><select id="dl-due">` +
    `<option value="">全部</option><option value="long">未注截止 / 长期</option>` +
    `<option value="30">30 天内到期</option><option value="7">7 天内到期</option></select></label>` +
    `<label class="dl-field"><span>排序</span><select id="dl-sort">` +
    `<option value="score">价值分（默认）</option><option value="due">截止最近</option>` +
    `<option value="ver">已核实在前</option></select></label>` +
    `<button type="button" class="dl-reset" id="dl-reset">重置</button>`;
  bar.hidden = false;
  if (line) line.hidden = false;
  if (q0) bar.querySelector('#dl-q').value = q0;
  if (ver0) bar.querySelector('#dl-ver').value = ver0;

  // 状态里带视图；筛选只在当前视图内生效，重置只清筛选、不换视图。
  const state = { view: DEAL_VIEW_IDS.includes(want) ? want : 'featured', q: q0, cat: '', cost: '', ver: ver0, due: '', sort: 'score' };

  const markTabs = () => {
    if (!tabs) return;
    tabs.querySelectorAll('a[data-view]').forEach((a) => {
      const on = a.dataset.view === state.view;
      a.classList.toggle('active', on);
      if (on) a.setAttribute('aria-current', 'true');
      else a.removeAttribute('aria-current');
    });
  };

  // 页头计数、数据年龄、精选说明与视图条数同样按此刻重算：静态 HTML 里的是构建日快照。
  const renderTop = () => {
    if (top) top.innerHTML = summaryHTML(data, now) + featNoteHTML(data, now);
    if (tabs) {
      tabs.innerHTML = viewTabs(data, now);
      markTabs();
    }
  };

  // 每个视图的底表只算一次：切视图、打字都不该把 202 条重新排序一遍。
  const baseCache = new Map();
  const baseOf = (v) => {
    if (!baseCache.has(v)) baseCache.set(v, viewDeals(data, v, now));
    return baseCache.get(v);
  };

  // 结果区只画一页（v3.51）：算完整结果是便宜的，贵的是把它变成 innerHTML。
  let list = [];
  let shown = DEALS_PAGE_SIZE;

  const compute = () => {
    list = sortFor(filterDeals(baseOf(state.view), state, now), state.sort);
  };

  const moreBtn = (left) => `<button type="button" class="dl-more" data-more>显示更多（还有 ${left} 条）</button>`;

  const renderList = () => {
    if (!list.length) {
      out.innerHTML = '<p class="dl-empty">这个视图里没有符合条件的条目。换个关键词，或者点「重置」。</p>';
      return;
    }
    out.innerHTML = rowsHTML(list.slice(0, shown), now);
    if (list.length > shown) out.insertAdjacentHTML('beforeend', moreBtn(list.length - shown));
  };

  const renderLine = () => {
    if (!line) return;
    const v = list.filter((x) => x.verification === 'verified').length;
    const view = DEAL_VIEWS.find((x) => x.id === state.view) || DEAL_VIEWS[0];
    const shownN = Math.min(shown, list.length);
    line.innerHTML =
      `视图：<b>${esc(view.label)}</b> · 筛出 <b>${list.length}</b> 条` +
      (shownN < list.length ? `（已显示 ${shownN}）` : '') +
      ` · 已核实 <b>${v}</b> 条 · 待核实 <b>${list.length - v}</b> 条`;
  };

  const refresh = (resetPage) => {
    if (resetPage) shown = DEALS_PAGE_SIZE;
    compute();
    renderList();
    renderLine();
  };

  // 打字不逐键重建：这是这一页原来最明显的一处卡顿（量过 71 ms/键）。
  // 120 ms 内合并；计数行仍然立刻更新——读者要的是「筛出几条」，不是列表每一帧都跟上。
  let timer = 0;
  const laterRefresh = () => {
    clearTimeout(timer);
    timer = setTimeout(() => refresh(true), 120);
  };

  // 「显示更多」：只往后面接一页，不重画前面的（重画会让滚动位置跳）。
  out.addEventListener('click', (e) => {
    if (!e.target.closest('[data-more]')) return;
    const from = shown;
    shown = Math.min(shown + DEALS_PAGE_SIZE, list.length);
    const btn = out.querySelector('[data-more]');
    if (btn) btn.remove();
    out.insertAdjacentHTML('beforeend', rowsHTML(list.slice(from, shown), now, from));
    if (list.length > shown) out.insertAdjacentHTML('beforeend', moreBtn(list.length - shown));
    renderLine();
  });

  if (tabs) {
    tabs.hidden = false;
    markTabs();
    // 切视图只改地址栏与列表，不整页重载：这里用 replaceState（不是 pushState），
    // 免得「点了三次视图」在后退键里留下三条记录，却回不到上一页。
    tabs.addEventListener('click', (e) => {
      const a = e.target.closest('a[data-view]');
      if (!a) return;
      e.preventDefault();
      state.view = a.dataset.view;
      const view = DEAL_VIEWS.find((x) => x.id === state.view) || DEAL_VIEWS[0];
      history.replaceState(history.state, '', view.url);
      markTabs();
      refresh(true);
    });
  }

  // 这里没有「把静态全量收起来」那一步（v3.51）：它现在待在 <noscript> 里，有脚本时
  // 浏览器根本不解析，DOM 里查不到。别在运行时再去找那个 id 并把它藏起来——
  // 一旦去找，它就会重新进 DOM，而「它到底还在不在 noscript 里」也就再也测不出来了。

  bar.addEventListener('input', (e) => {
    const t = e.target;
    if (t.id === 'dl-q') {
      state.q = t.value;
      compute();
      renderLine();
      laterRefresh();
      return;
    }
    if (t.id === 'dl-cat') state.cat = t.value;
    else if (t.id === 'dl-cost') state.cost = t.value;
    else if (t.id === 'dl-ver') state.ver = t.value;
    else if (t.id === 'dl-due') state.due = t.value;
    else if (t.id === 'dl-sort') state.sort = t.value;
    else return;
    refresh(true);
  });
  bar.addEventListener('submit', (e) => e.preventDefault());
  const reset = bar.querySelector('#dl-reset');
  if (reset) {
    reset.addEventListener('click', () => {
      state.q = '';
      state.cat = state.cost = state.ver = state.due = '';
      state.sort = 'score';
      bar.querySelector('#dl-q').value = '';
      for (const id of ['#dl-cat', '#dl-cost', '#dl-ver', '#dl-due', '#dl-sort']) bar.querySelector(id).value = id === '#dl-sort' ? 'score' : '';
      refresh(true);
    });
  }
  renderTop();
  refresh(true);

  // v3.59：页面开着跨过零点或条目到期时，剩余天数、数据年龄与过期下架都要跟着变。
  // 每分钟看一次，只有日期 / 数据年龄 / 在库条数真的变了才重画（没变不动 DOM）。
  if (document.body && typeof document.body.contains === 'function') {
    const sig = () => {
      const t = Date.now();
      return `${dayNum(t)}|${dealAgeDays(data, t)}|${liveDeals(data, t).length}`;
    };
    let lastSig = sig();
    const clock = setInterval(() => {
      if (!document.body.contains(box)) {
        clearInterval(clock);
        return;
      }
      const s = sig();
      if (s === lastSig) return;
      lastSig = s;
      now = Date.now();
      baseCache.clear();
      renderTop();
      refresh(true);
    }, 60000);
  }
}
