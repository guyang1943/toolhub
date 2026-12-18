// 内容节奏（v3.56）：把「更新」变成固定节奏，而不是等灵感。
//
// 每周三件事（口径只此一份）：
//   · 1 篇教程实测   → guides[].testedBy.at
//   · 1 次优惠核实巡检 → verified 条目里 lastVerifiedAt 落在该周的日期数（同一批核完算一次）
//   · 1 个资源合集复核 → resources.collections[].items[].checkedAt 落在该周的合集数
//
// 这里只做纯计算（输入数据 → 周表 / 更新流），不读文件、不写文件：
//   scripts/lib/now-data.mjs（/now/ 页与 assets/data/now.json）、scripts/lib/home-data.mjs
//   （首页更新流）、scripts/content-debt.mjs（债务清单）、scripts/verify.mjs（重算对账）
//   调的都是同一个 buildNowCore()。口径分叉会让「首页说这周做了三件、/now/ 说只做了两件」。
import { liveDeals, isRisk, DEAL_CATEGORIES } from '../../assets/lib/deals.js';

/** 每周配额：三个 1，缺一就不算「这一周三件事齐了」。 */
export const NOW_QUOTA = { guides: 1, deals: 1, resources: 1 };
/** 周表展示最近 4 周（本周 + 前 3 周）。 */
export const NOW_WEEKS = 4;

const DAY = 86400000;
const DEAL_CAT = Object.fromEntries(DEAL_CATEGORIES.map((c) => [c.id, c.label]));

/** 把日期或 ISO 时间统一成 +08:00 的日历日（YYYY-MM-DD）。解析不出返回空串，不猜。 */
export function dayOf(v) {
  if (!v) return '';
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return '';
  return new Date(t + 8 * 3600e3).toISOString().slice(0, 10);
}

const shiftDay = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);

/** 最近第 offset 周（offset=0 是本周：今天往前 6 天到今天的 7 天窗口）。 */
export function weekWindow(today, offset = 0) {
  const end = shiftDay(today, -7 * offset);
  const start = shiftDay(end, -6);
  return { start, end, label: `${start} ~ ${end}` };
}

const inWeek = (d, w) => !!d && d >= w.start && d <= w.end;

/**
 * 纯函数：数据进，节奏出。
 * @param {object} input
 * @param {object[]} input.guides content/guides.json 的 guides
 * @param {object} input.deals assets/data/deals.json
 * @param {object} input.resources resources.json
 * @param {object|object[]} input.changelog changelog.json（{entries}）或 entries 数组
 * @param {string} input.today YYYY-MM-DD
 */
export function buildNowCore({ guides = [], deals = {}, resources = {}, changelog = [], today } = {}) {
  const entries = Array.isArray(changelog) ? changelog : changelog.entries || [];
  const cols = resources.collections || [];
  const dealList = deals.deals || [];

  /* 教程实测：只认 testedBy.at（合法的 YYYY-MM-DD） */
  const tested = guides
    .filter((g) => g.testedBy && /^\d{4}-\d{2}-\d{2}$/.test(g.testedBy.at || ''))
    .map((g) => ({
      slug: g.slug,
      title: g.title,
      category: g.category || '',
      date: g.testedBy.at,
      claim: g.testedBy.claim || '',
      href: `/guides/${g.slug}/`,
    }))
    .sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug));

  /* 优惠核实巡检：verification === 'verified' 的条目，按 lastVerifiedAt 的 +08 日历日归档 */
  const verified = dealList
    .filter((x) => x.verification === 'verified')
    .map((x) => ({
      id: String(x.id),
      title: x.title,
      date: dayOf(x.lastVerifiedAt),
      risk: isRisk(x),
      category: DEAL_CAT[x.category] || x.category || '',
      endAt: x.endAt || '',
      href: '/deals/?view=featured',
    }))
    .filter((x) => !!x.date)
    .sort((a, b) => b.date.localeCompare(a.date) || Number(a.id) - Number(b.id));

  /* 资源合集链接复核：条目上 checkedAt（或兼容字段 lastChecked） */
  const resChecks = cols
    .map((c) => {
      const items = c.items || [];
      const dated = items.map((it) => dayOf(it.checkedAt || it.lastChecked)).filter(Boolean).sort();
      return {
        slug: c.slug,
        title: c.title,
        total: items.length,
        checked: dated.length,
        date: dated[dated.length - 1] || '',
        href: `/resources/${c.slug}/`,
      };
    })
    .filter((c) => c.checked > 0)
    .sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug));

  /* 周表：本周在前，往前推 NOW_WEEKS-1 周 */
  const weeks = [];
  for (let k = 0; k < NOW_WEEKS; k++) {
    const w = weekWindow(today, k);
    const gs = tested.filter((x) => inWeek(x.date, w));
    const ds = verified.filter((x) => inWeek(x.date, w));
    const dealSessions = new Set(ds.map((x) => x.date)).size;
    const rs = resChecks.filter((x) => inWeek(x.date, w));
    const logs = entries.filter((e) => inWeek(dayOf(e.date), w));
    const done = {
      guides: gs.length >= NOW_QUOTA.guides,
      deals: dealSessions >= NOW_QUOTA.deals,
      resources: rs.length >= NOW_QUOTA.resources,
    };
    weeks.push({
      index: k,
      start: w.start,
      end: w.end,
      label: w.label,
      guides: gs.length,
      deals: ds.length,
      dealSessions,
      resources: rs.length,
      resourceItems: rs.reduce((n, x) => n + x.checked, 0),
      changelog: logs.length,
      done,
      complete: done.guides && done.deals && done.resources,
    });
  }

  const dates = [
    ...tested.map((x) => x.date),
    ...verified.map((x) => x.date),
    ...resChecks.map((x) => x.date),
    ...entries.map((e) => dayOf(e.date)),
  ].filter(Boolean);
  const lastActivity = dates.sort().pop() || '';

  const streams = {
    guides: tested.slice(0, 8),
    deals: verified.slice(0, 8),
    resources: resChecks.slice(0, NOW_WEEKS),
    changelog: entries.slice(0, 3).map((e) => ({ version: e.version, date: e.date, items: e.items || [] })),
  };

  return {
    today,
    quota: NOW_QUOTA,
    week: weeks[0],
    weeks,
    lastActivity,
    liveDeals: liveDeals(deals, Date.parse(today + 'T12:00:00+08:00')).length,
    verified: verified.length,
    streams,
  };
}
