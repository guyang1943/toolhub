/**
 * 站内搜索的纯检索核心（v3.54）
 *
 * 五类结果：工具 / 资源 / 教程 / 优惠 / 专题。
 * 数据来自构建期生成的 /assets/data/search-index.json（scripts/lib/search-index.mjs），
 * 这里只做「查询 → 分组结果」的纯函数计算：不碰 DOM、不发请求，
 * 浏览器与 verify.mjs 共用同一份实现，避免页面搜索与校验各写一套。
 *
 * 工具评分沿用工具箱页（tools-page.js）的权重：
 *   名称（前缀 100 / 包含 60）> 标签 40 > 别名（拼音 / 口语词）30 > 描述 10；多词 AND。
 * 其余四类按「标题 > 标签 / 分类 > 摘要」打分；优惠同分时已核实在前。
 */

export const SEARCH_GROUPS = ['tools', 'resources', 'guides', 'deals', 'topics'];

export const SEARCH_LIMITS = { tools: 4, resources: 4, guides: 3, deals: 4, topics: 3 };

const lower = (v) => String(v == null ? '' : v).toLowerCase();

function tokenize(query) {
  return lower(query).trim().split(/\s+/).filter(Boolean);
}

/** 多个词都必须在同一条目里命中（AND）；返回各词最高字段分之和。 */
function scoreFields(fields, toks) {
  let sum = 0;
  for (const tk of toks) {
    let best = 0;
    for (const f of fields) {
      if (!f || !f.text) continue;
      const at = f.text.indexOf(tk);
      if (at < 0) continue;
      const v = f.weight + (at === 0 && f.start ? f.start : 0);
      if (v > best) best = v;
    }
    if (!best) return 0;
    sum += best;
  }
  return sum;
}

function scoreTool(t, toks) {
  let sum = 0;
  for (const tk of toks) {
    let s = 0;
    if (t.__name.includes(tk)) s += t.__name.startsWith(tk) ? 100 : 60;
    if (t.__tags.includes(tk)) s += 40;
    if (t.__alias.includes(tk)) s += 30;
    if (t.__desc.includes(tk)) s += 10;
    if (!s) return 0;
    sum += s;
  }
  return sum;
}

/** 预先把每条记录的小写检索字段拼好（同一份 index 对象只做一次）。 */
const PREPARED = new WeakMap();
function prepare(index) {
  const cached = PREPARED.get(index);
  if (cached) return cached;
  const tools = (index.tools || []).map((t) => ({
    ...t,
    __name: lower(t.name),
    __tags: lower((t.tags || []).join(' ') + ' ' + (t.category || '')),
    __alias: lower((t.aliases || []).join(' ')),
    __desc: lower(t.desc),
  }));
  const resources = (index.resources || []).map((r) => ({
    ...r,
    __fields: [
      { text: lower(r.name), weight: 100, start: 40 },
      { text: lower((r.tags || []).join(' ')), weight: 40 },
      { text: lower(r.sub), weight: 20 },
      { text: lower(r.desc), weight: 10 },
    ],
  }));
  const guides = (index.guides || []).map((g) => ({
    ...g,
    __fields: [
      { text: lower(g.title), weight: 100, start: 40 },
      { text: lower(g.category), weight: 40 },
      { text: lower(g.tagline), weight: 30 },
      { text: lower(g.difficulty), weight: 10 },
    ],
  }));
  const deals = (index.deals || []).map((d) => ({
    ...d,
    __fields: [
      { text: lower(d.title), weight: 100, start: 40 },
      { text: lower(d.value), weight: 30 },
      { text: lower(d.conditions), weight: 20 },
      { text: lower(d.catLabel), weight: 20 },
      { text: lower(d.costLabel), weight: 10 },
    ],
  }));
  const topics = (index.topics || []).map((t) => ({
    ...t,
    __fields: [
      { text: lower(t.title), weight: 100, start: 40 },
      { text: lower(t.desc), weight: 30 },
    ],
  }));
  const prepared = { tools, resources, guides, deals, topics };
  PREPARED.set(index, prepared);
  return prepared;
}

/**
 * 查询入口。
 * @param {object} index 构建期产出的 search-index.json
 * @param {string} query 原始输入
 * @param {{limits?: object}} [opts]
 * @returns {{query:string, total:number, groups:{key:string,total:number,items:object[]}[]}}
 */
export function searchIndex(index, query, opts = {}) {
  const q = String(query == null ? '' : query).trim();
  const toks = tokenize(q);
  if (!toks.length || !index) return { query: q, total: 0, groups: [] };
  const p = prepare(index);
  const limits = { ...SEARCH_LIMITS, ...(opts.limits || {}) };
  const byScore = (a, b) => b.score - a.score || a.i - b.i;

  const toolHits = p.tools
    .map((t, i) => ({ t, i, score: scoreTool(t, toks) }))
    .filter((x) => x.score > 0)
    .sort(byScore)
    .map(({ t, score }) => ({
      group: 'tools',
      id: t.id,
      title: t.name,
      sub: t.category || '',
      desc: t.desc || '',
      href: t.href,
      local: !!t.local,
      online: !t.local,
      score,
    }));

  const generic = (list, key, mapFn, sortFn) =>
    list
      .map((x, i) => ({ x, i, score: scoreFields(x.__fields, toks) }))
      .filter((v) => v.score > 0)
      .sort(sortFn ? (a, b) => b.score - a.score || sortFn(a.x, b.x) || a.i - b.i : byScore)
      .map(({ x, score }) => mapFn(x, score));

  const resourceHits = generic(p.resources, 'resources', (r, score) => ({
    group: 'resources',
    id: r.id || r.slug,
    title: r.name,
    sub: r.sub || '',
    desc: r.desc || '',
    href: r.href,
    kind: r.kind || 'col',
    score,
  }));

  const guideHits = generic(
    p.guides,
    'guides',
    (g, score) => ({
      group: 'guides',
      id: g.slug,
      title: g.title,
      sub: [g.category, g.difficulty, g.minutes ? `约 ${g.minutes} 分钟` : ''].filter(Boolean).join(' · '),
      desc: g.tagline || '',
      href: g.href,
      tested: !!g.tested,
      testedAt: g.testedAt || '',
      score,
    }),
    (a, b) => (Number(!!b.tested) - Number(!!a.tested))
  );

  const dealHits = generic(
    p.deals,
    'deals',
    (d, score) => ({
      group: 'deals',
      id: d.id,
      title: d.title,
      sub: [d.catLabel, d.costLabel, d.value].filter(Boolean).join(' · '),
      desc: d.conditions || '',
      href: '/deals/?view=all' + (d.verified ? '&ver=verified' : '') + '&q=' + encodeURIComponent(d.title),
      verified: !!d.verified,
      pending: !d.verified,
      risk: !!d.risk,
      verifiedAt: d.verifiedAt || '',
      score,
    }),
    (a, b) => {
      if (!!b.verified !== !!a.verified) return Number(!!b.verified) - Number(!!a.verified);
      if (b.verified && a.verifiedAt !== b.verifiedAt) return a.verifiedAt < b.verifiedAt ? 1 : -1;
      return (b.valueScore || 0) - (a.valueScore || 0);
    }
  );

  const topicHits = generic(p.topics, 'topics', (t, score) => ({
    group: 'topics',
    id: t.slug,
    title: t.title,
    sub: t.tools ? `${t.tools} 个工具` : '',
    desc: t.desc || '',
    href: t.href,
    score,
  }));

  const all = { tools: toolHits, resources: resourceHits, guides: guideHits, deals: dealHits, topics: topicHits };
  const groups = SEARCH_GROUPS.map((key) => ({
    key,
    total: all[key].length,
    items: all[key].slice(0, limits[key] ?? 4),
  })).filter((g) => g.items.length);
  const total = groups.reduce((n, g) => n + g.total, 0);
  return { query: q, total, groups };
}
