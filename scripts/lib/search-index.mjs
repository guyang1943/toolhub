// 站内搜索索引（v3.54）：五类结果的统一数据源。
//
// 数据只在构建期生成一次，落盘 /assets/data/search-index.json：
//   · 浏览器首次使用搜索时才取（不进首屏启动数据、不进 bootData 预算）；
//   · verify.mjs 用同一个 buildSearchIndex 重算并与磁盘逐字比对——改数据不重建会红。
//
// 为什么单独做索引而不是浏览器临时拼五份数据：
//   五份原始 JSON 加起来约 330 KB（单 deals.json 就 258 KB），而搜索只需要标题、摘要、
//   标签、别名与徽标位；索引把它们裁成 ~500 条轻量记录，既能整取一次，也能被纯函数测试。
//   优惠的链接直接带筛选参数（?view=all&ver=verified&q=标题），点结果落到筛选态而不是列表顶。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveDeals, isRisk, fmtDate, DEAL_CATEGORIES, DEAL_COSTS } from '../../assets/lib/deals.js';
import { loadResources } from './resources-data.mjs';

/**
 * 纯函数：数据进，索引对象出。
 * @param {object} input
 * @param {object[]} input.tools tools/tools.json 的 tools（本地工具）
 * @param {object[]} input.dirTools tools/directory.json 的 tools（目录工具）
 * @param {object} input.aliases tools/aliases.json（本地工具的拼音 / 口语别名）
 * @param {object} input.resources loadResources() 的合并结果
 * @param {object[]} input.guides content/guides.json 的 guides
 * @param {object} input.deals assets/data/deals.json
 * @param {object[]} input.topics topics.json 的 topics
 * @param {string[]} input.hot 人工维护的热搜词
 * @param {string} input.today 构建日 YYYY-MM-DD（优惠过期判定按当天中午 +08:00）
 */
export function buildSearchIndex(input) {
  const { tools = [], dirTools = [], aliases = {}, resources = {}, guides = [], deals = {}, topics = [], hot = [], today } = input;
  const now = Date.parse(today + 'T12:00:00+08:00');

  const toolList = [
    ...tools.map((t) => ({ ...t, local: true, aliases: t.aliases || aliases[t.id] || [] })),
    ...dirTools.map((t) => ({ ...t, local: false, aliases: t.aliases || aliases[t.id] || [] })),
  ].map((t) => ({
    id: t.id,
    name: t.name,
    desc: t.desc || t.blurb || '',
    tags: t.tags || [],
    aliases: t.aliases || [],
    category: t.category || '',
    local: !!t.local,
    href: `/tools/${t.id}/`,
  }));

  const groupLabel = new Map((resources.groups || []).map((g) => [g.key, g.label]));
  const resList = [];
  for (const c of resources.collections || []) {
    resList.push({
      kind: 'col',
      id: `col:${c.slug}`,
      slug: c.slug,
      name: c.title,
      sub: groupLabel.get(c.group) || '',
      desc: c.desc || '',
      tags: [groupLabel.get(c.group) || '', c.title].filter(Boolean),
      href: `/resources/${c.slug}/`,
    });
    for (const it of c.items || []) {
      resList.push({
        kind: 'item',
        id: `item:${c.slug}:${it.name}`,
        slug: c.slug,
        name: it.name,
        sub: c.title,
        desc: it.note || '',
        tags: [...(it.tags || []), it.license || ''].filter(Boolean),
        href: `/resources/${c.slug}/`,
      });
    }
  }

  const guideList = guides.map((g) => ({
    slug: g.slug,
    title: g.title,
    tagline: g.tagline || '',
    category: g.category || '',
    difficulty: g.difficulty || '',
    minutes: g.minutes || 0,
    tested: !!(g.testedBy && g.testedBy.at),
    testedAt: (g.testedBy && g.testedBy.at) || '',
    href: `/guides/${g.slug}/`,
  }));

  const catLabel = new Map(DEAL_CATEGORIES.map((c) => [c.id, c.label]));
  const costLabel = new Map(DEAL_COSTS.map((c) => [c.id, c.label]));
  const dealList = liveDeals(deals, now).map((x) => {
    const verified = x.verification === 'verified';
    return {
      id: x.id,
      title: x.title,
      value: x.valueText || '',
      conditions: x.conditions || '',
      catLabel: catLabel.get(x.category) || x.category || '',
      costLabel: costLabel.get(x.costType) || x.costType || '',
      verified,
      verifiedAt: fmtDate(x.lastVerifiedAt) || '',
      risk: isRisk(x),
      valueScore: x.valueScore || 0,
    };
  });

  const topicList = (topics || []).map((t) => ({
    slug: t.slug,
    title: t.title,
    desc: t.desc || '',
    tools: (t.tools || []).length,
    href: `/topics/${t.slug}/`,
  }));

  return {
    version: 1,
    hot: (hot || []).map((s) => String(s || '').trim()).filter(Boolean),
    tools: toolList,
    resources: resList,
    guides: guideList,
    deals: dealList,
    topics: topicList,
  };
}

/** 从磁盘读全部数据源并生成索引（构建与 verify 共用）。 */
export function loadSearchIndex(root, { today } = {}) {
  if (!today) throw new Error('loadSearchIndex 需要 today（YYYY-MM-DD）');
  const read = (p) => JSON.parse(readFileSync(join(root, p), 'utf8'));
  const tools = read('tools/tools.json').tools || [];
  const dirTools = read('tools/directory.json').tools || [];
  const aliases = read('tools/aliases.json');
  const resources = loadResources(root, { strict: true });
  const guides = read('content/guides.json').guides || [];
  const deals = read('assets/data/deals.json');
  const topics = read('topics.json').topics || [];
  const hot = read('content/search-hot.json').terms || [];
  return buildSearchIndex({ tools, dirTools, aliases, resources, guides, deals, topics, hot, today });
}
