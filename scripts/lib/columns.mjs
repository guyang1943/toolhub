// 栏目台账（v3.57）：把「哪些栏目还在更新」变成可从数据推导的事实，而不是印象。
//
// 规则只有三条：
//   1. 每个流栏目（kind=stream）的「最近更新」从它自己的数据字段推，不在 columns.json 里手写日期：
//      now → now-core 的 lastActivity、changelog → entries 里最大的 date、picks → updated、
//      ai → ai-matrix.updated、topics → updated、evaluations → updated、workflows → updated。
//   2. 最近更新距今 ≤ freshDays（30 天，与全站数据年龄口径一致）算「有更新」，进「更多」；
//      超过就是「停更」——撤出入口、页脚留档，数据日期一刷新自动回来。
//   3. kind=tool 是不按日期判的工具型页面（对比、工作流），不算内容栏目。
//
// 这里只做纯计算（输入数据 → 台账），不读文件、不写文件：
//   scripts/lib/columns-data.mjs 负责读盘（构建期落盘 assets/data/columns.json 与 verify 重算共用）。
import { liveDeals } from '../../assets/lib/deals.js';
import { buildNowCore, dayOf } from './now-core.mjs';

const DAY = 86400000;
const diffDays = (a, b) => Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / DAY);

/** 流栏目「最近更新」的数据源：返回 YYYY-MM-DD 或空串（没有日期字段就是没有，不猜）。 */
function latestOf(id, s) {
  switch (id) {
    case 'now':
      return dayOf(s.now.lastActivity);
    case 'changelog':
      return (s.changelog || []).map((e) => dayOf(e.date)).filter(Boolean).sort().pop() || '';
    case 'picks':
      return dayOf(s.picks.updated);
    case 'ai':
      return dayOf(s.matrix.updated);
    case 'topics':
      return dayOf(s.topics.updated);
    case 'evaluations':
      return dayOf(s.evaluations.updated);
    case 'workflows':
      return dayOf(s.workflows.updated);
    case 'compare':
      return '';
    default:
      return '';
  }
}

/** 每个栏目背后的存量（页面上的「10 个专题 / 8 篇 / 1 期 5 条」由数据算，不写死）。 */
function statOf(id, s) {
  switch (id) {
    case 'now': {
      const w = s.now.week || {};
      const done = [w.done && w.done.guides, w.done && w.done.deals, w.done && w.done.resources].filter(Boolean).length;
      return `本周三件事 ${done}/3`;
    }
    case 'changelog':
      return `${(s.changelog || []).length} 个版本`;
    case 'picks': {
      const issues = (s.picks.issues || []);
      const items = issues.reduce((n, it) => n + (it.items || []).length, 0);
      return `${issues.length} 期 · ${items} 条`;
    }
    case 'ai': {
      const entries = (s.matrix.entries || []);
      const attrs = entries[0] && entries[0].attrs ? Object.keys(entries[0].attrs).length : 0;
      return `${entries.length} 条 · ${entries.length * attrs} 格`;
    }
    case 'topics':
      return `${(s.topics.topics || []).length} 个专题`;
    case 'evaluations':
      return `${(s.evaluations.evaluations || []).length} 篇`;
    case 'workflows':
      return `${(s.workflows.flows || []).length} 条流程`;
    case 'compare':
      return '工具型 · 不按日期判';
    default:
      return '';
  }
}

/**
 * 纯函数：数据进，台账出。verify 直接用同一份输入重算比对。
 * @param {object} input
 * @param {object} input.def content/columns.json
 * @param {string} input.today YYYY-MM-DD
 * @param {object[]} input.guides content/guides.json 的 guides
 * @param {object} input.deals assets/data/deals.json
 * @param {object} input.resources resources.json
 * @param {object[]} input.changelog changelog.json 的 entries
 * @param {object} input.picks picks.json
 * @param {object} input.matrix assets/data/ai-matrix.json
 * @param {object} input.topics topics.json
 * @param {object} input.evaluations evaluations.json
 * @param {object} input.workflows workflows/workflows.json
 */
export function buildColumns({ def = {}, today, guides = [], deals = {}, resources = {}, changelog = [], picks = {}, matrix = {}, topics = {}, evaluations = {}, workflows = {} } = {}) {
  const freshDays = Number(def.freshDays) >= 1 ? Number(def.freshDays) : 30;
  const nowCore = buildNowCore({ guides, deals, resources, changelog: { entries: changelog }, today });
  const s = { now: nowCore, changelog, picks, matrix, topics, evaluations, workflows };
  const columns = (def.columns || []).map((c) => {
    // v3.68：archived 是正式决策（归档 / 并入），不像停更那样等数据日期刷新自动恢复——
    // 所以它必须显式写进台账，并且「更多」不列、页脚照旧留档。
    const kind = c.kind === 'tool' ? 'tool' : c.kind === 'archived' ? 'archived' : 'stream';
    const latest = kind === 'tool' && c.id === 'compare' ? '' : latestOf(c.id, s);
    const ageDays = latest ? diffDays(today, latest) : null;
    const status = kind === 'tool' ? 'tool' : kind === 'archived' ? 'archived' : !latest ? 'undated' : ageDays <= freshDays ? 'fresh' : 'stale';
    return {
      id: c.id,
      zh: c.zh || c.id,
      en: c.en || c.zh || c.id,
      href: c.href || '',
      kind,
      desc: c.desc || '',
      ...(c.archivedAt ? { archivedAt: c.archivedAt } : {}),
      ...(c.archivedNote ? { archivedNote: c.archivedNote } : {}),
      ...(c.mergedInto ? { mergedInto: c.mergedInto } : {}),
      latest,
      ageDays,
      stat: statOf(c.id, s),
      status,
    };
  });
  const ids = (st) => columns.filter((c) => c.status === st).map((c) => c.id);
  return {
    version: def.version || 1,
    today: dayOf(today) || today,
    freshDays,
    columns,
    lists: { fresh: ids('fresh'), stale: columns.filter((c) => c.status === 'stale' || c.status === 'undated').map((c) => c.id), tool: ids('tool'), archived: ids('archived') },
  };
}
