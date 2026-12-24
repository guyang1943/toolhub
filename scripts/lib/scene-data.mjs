// 场景 Hub 数据（v3.55）：content/scenes.json 只写「谁属于这个场景」，这里把 id 解析成展示数据。
// 构建期与 verify 共用这一份：verify 用同一函数重算，和 assets/data/scenes.json 逐字比对。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sceneValidate, SCENE_SLUGS } from '../../assets/lib/scenes.js';
import { liveDeals, DEAL_CATEGORIES, fmtDate } from '../../assets/lib/deals.js';

const DEAL_CAT_LABEL = Object.fromEntries(DEAL_CATEGORIES.map((c) => [c.id, c.label]));

export function loadScenes(root, { today, strict = true } = {}) {
  const src = JSON.parse(readFileSync(join(root, 'content', 'scenes.json'), 'utf8'));
  const toolsJson = JSON.parse(readFileSync(join(root, 'tools', 'tools.json'), 'utf8'));
  const dirJson = JSON.parse(readFileSync(join(root, 'tools', 'directory.json'), 'utf8'));
  const resources = JSON.parse(readFileSync(join(root, 'resources.json'), 'utf8'));
  const guidesJson = JSON.parse(readFileSync(join(root, 'content', 'guides.json'), 'utf8'));
  const dealsJson = JSON.parse(readFileSync(join(root, 'assets', 'data', 'deals.json'), 'utf8'));

  const guides = Array.isArray(guidesJson) ? guidesJson : guidesJson.guides || [];
  const now = Date.parse(today + 'T12:00:00+08:00');
  const live = liveDeals(dealsJson, now);
  const liveIds = new Set(live.map((d) => Number(d.id)));

  const toolMap = new Map();
  for (const t of toolsJson.tools || []) toolMap.set(t.id, { ...t, local: true });
  for (const t of dirJson.tools || dirJson.entries || []) toolMap.set(t.id, { ...t, local: false });
  const resMap = new Map(resources.collections.map((c) => [c.slug, c]));
  const guideMap = new Map(guides.map((g) => [g.slug, g]));
  const dealMap = new Map(live.map((d) => [Number(d.id), d]));

  const errs = [];
  const slugs = (src.scenes || []).map((s) => s.slug);
  if (slugs.join(',') !== SCENE_SLUGS.join(',')) {
    errs.push(`场景顺序/名单是「${slugs.join(',')}」，应为「${SCENE_SLUGS.join(',')}」`);
  }
  for (const s of src.scenes || []) {
    errs.push(
      ...sceneValidate(s, {
        toolIds: new Set(toolMap.keys()),
        resourceSlugs: new Set(resMap.keys()),
        guideSlugs: new Set(guideMap.keys()),
        dealIds: liveIds,
      })
    );
  }

  const scenes = (src.scenes || []).map((s) => ({
    slug: s.slug,
    zh: s.zh,
    en: s.en || s.zh,
    lead: s.lead,
    ...(s.subpages && s.subpages.length ? { subpages: s.subpages } : {}),
    tools: (s.tools || []).map((id) => {
      const t = toolMap.get(id) || {};
      return { id, name: t.name || id, desc: t.desc || '', local: !!t.local };
    }),
    resources: (s.resources || []).map((slug) => {
      const c = resMap.get(slug) || {};
      return { slug, title: c.title || slug, count: (c.items || []).length };
    }),
    guides: (s.guides || []).map((slug) => {
      const g = guideMap.get(slug) || {};
      return { slug, title: g.title || slug, category: g.category || '', tested: !!g.testedBy };
    }),
    deals: (s.deals || []).map((id) => {
      const d = dealMap.get(Number(id)) || {};
      return {
        id: Number(id),
        title: d.title || '',
        valueText: d.valueText || '',
        category: d.category || '',
        categoryLabel: DEAL_CAT_LABEL[d.category] || d.category || '',
        verified: d.verification === 'verified',
        // v3.59：页面只展示日期（YYYY-MM-DD），不把原始 ISO 时间戳露给读者；+08 口径与优惠库一致。
        verifiedAt: fmtDate(d.lastVerifiedAt) || '',
        endAt: d.endAt ? fmtDate(d.endAt) || String(d.endAt) : '',
      };
    }),
  }));

  if (errs.length && strict) throw new Error(`场景 Hub 数据不合规（${errs.length} 处）：\n  - ${errs.join('\n  - ')}`);
  return { version: 1, updated: today, scenes, errors: errs };
}
