#!/usr/bin/env node
// 内容债务清单（v3.50）。
//
// 为什么要有这份东西：站里的「欠账」一直散在 changelog、日报和某几个人的脑子里——
// 「教程 4 篇实测过」「资源没写核查时间」「矩阵还有 80 个问号」「优惠只有 29 条核过」。
// 这些数字每次都要人肉数一遍，数完还没人记。把它们变成一条命令：
//
//   node scripts/content-debt.mjs            # 打到屏幕
//   node scripts/content-debt.mjs --write    # 写 docs/CONTENT-DEBT.md
//   node scripts/content-debt.mjs --today=2026-12-13   # 固定「今天」，便于复现与测试
//
// 三条纪律：
//   1. 只读本地数据、不联网、不改任何内容数据——它出的是清单，不是结论；
//   2. 同一输入必出同一输出（排序全部确定），否则没人敢把它放进 review；
//   3. 缺什么就写「缺」，不替数据补一句话。资源的 checkedAt 全缺，那就写 64 条全缺。
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { isMainModule } from './lib/is-main.mjs';
import { dealsValidate, dealAgeDays, featuredDeals, liveDeals, sortDeals, isRisk } from '../assets/lib/deals.js';
// v3.56：每周节奏与 /now/ 页共用 now-core 的口径（每周 1 篇教程实测 / 1 次优惠巡检 / 1 个资源复核）。
import { buildNowCore, NOW_QUOTA, dayOf } from './lib/now-core.mjs';
// v3.57：栏目台账与 /more/ 页、首页新鲜度门控共用 columns 的口径（有更新 / 停更留档 / 工具型）。
import { loadColumns } from './lib/columns-data.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (p) => JSON.parse(readFileSync(join(root, p), 'utf8'));

/** 「今天」按 +08:00 的日历日算，与站里其他日期口径一致。 */
function todayISO() {
  return new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
}
const DAY = 86400000;
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

/* ---------- 数据 ---------- */
const GUIDE_FILE = read('content/guides.json');
const GUIDES = GUIDE_FILE.guides || [];
const RES = read('resources.json');
const MATRIX = read('assets/data/ai-matrix.json');
const DEALS = read('assets/data/deals.json');
const PICKS = read('picks.json');

const RISK_W = { high: 3, mid: 2, low: 1 };

/**
 * 报告主体。today 由调用方给（--today 或当天），所有「多少天没核」都相对它算。
 * 返回 Markdown 字符串；不写文件（写不写由 main 决定）。
 */
export function buildReport({ today = todayISO() } = {}) {
  const out = [];
  const L = (s = '') => out.push(s);
  const nowTs = Date.parse(today + 'T12:00:00+08:00');

  /* --- 总览 --- */
  const tested = GUIDES.filter((g) => g.testedBy);
  const untested = GUIDES.filter((g) => !g.testedBy);
  const live = liveDeals(DEALS, nowTs);
  const feat = featuredDeals(DEALS, nowTs);
  const vLive = live.filter((x) => x.verification === 'verified').length;
  const pLive = live.length - vLive;
  const resItems = RES.collections.reduce((n, c) => n + (c.items || []).length, 0);
  const attrs = Object.keys(MATRIX.entries[0]?.attrs || {});
  const cells = MATRIX.entries.length * attrs.length;
  const unknown = MATRIX.entries.reduce(
    (n, e) => n + attrs.filter((a) => e.attrs[a] === '?').length,
    0
  );
  const issues = (PICKS.issues || []).slice().sort((a, b) => b.no - a.no);
  const dealsAge = dealAgeDays(DEALS, nowTs);

  L('# 内容债务清单');
  L();
  L(`> 由 \`npm run content:debt\` 生成，数据口径日期 **${today}**。数字全部由脚本从本地数据算，不手写；`);
  L('> 这份清单只回答「还欠什么」，不替数据补结论——缺的项就写「缺」。');
  L();
  L('## 总览');
  L();
  L('| 板块 | 规模 | 已核实 / 已完成 | 缺口 |');
  L('| --- | --- | --- | --- |');
  L(
    `| 教程 | ${GUIDES.length} 篇 | 已实测 ${tested.length} 篇 | 未实测 ${untested.length} 篇（high ${untested.filter((g) => g.risk === 'high').length} · mid ${untested.filter((g) => g.risk === 'mid').length}） |`
  );
  L(`| 资源 | ${RES.collections.length} 个合集 / ${resItems} 条 | — | 缺核查时间 ${resItems - resItemsWithStamp(RES)} 条 |`);
  L(`| AI 能力矩阵 | ${MATRIX.entries.length} 条 / ${cells} 格 | 已知 ${cells - unknown} 格 | 未知 ${unknown} 格 |`);
  L(`| 优惠库 | 在库 ${live.length} 条 | 已核实 ${vLive} 条（精选 ${feat.length} 条） | 待核实 ${pLive} 条 · 数据 ${dealsAge === null ? '年龄未知' : dealsAge + ' 天前'} |`);
  L(`| 每周精选 | ${issues.length} 期 | 最近一期 ${issues[0] ? issues[0].date + '（第 ' + issues[0].no + ' 期）' : '无'} | — |`);
  L();

  /* --- 教程 --- */
  const staleGuides = GUIDES.filter((g) => daysBetween(g.lastChecked, today) > 30).sort((a, b) =>
    a.lastChecked === b.lastChecked ? a.slug.localeCompare(b.slug) : a.lastChecked.localeCompare(b.lastChecked)
  );
  const guideQueue = untested
    .slice()
    .sort(
      (a, b) =>
        (RISK_W[b.risk] || 0) - (RISK_W[a.risk] || 0) ||
        a.lastChecked.localeCompare(b.lastChecked) ||
        a.slug.localeCompare(b.slug)
    );
  L('## 1. 教程：先补实测，再补过期核对');
  L();
  L(`- 已实测 **${tested.length} / ${GUIDES.length}**：${tested.map((g) => '`' + g.slug + '`').join('、') || '无'}`);
  L(`- 未实测且标了 ` + '`risk: high`' + `：**${untested.filter((g) => g.risk === 'high').length}** 篇；\`mid\` **${untested.filter((g) => g.risk === 'mid').length}** 篇——风险标得越高，越该有人真跑一遍。`);
  L(`- \`lastChecked\` 超过 30 天：**${staleGuides.length}** 篇（最旧 ${staleGuides[0] ? staleGuides[0].lastChecked : '无'}）。`);
  L();
  L('队列（未实测，按风险从高到低、再按最后核对日期从旧到新，最多 12 条）：');
  L();
  L('| # | 教程 | 分类 | 风险 | 最后核对 | 距今天数 |');
  L('| --- | --- | --- | --- | --- | --- |');
  guideQueue.slice(0, 12).forEach((g, i) => {
    L(`| ${i + 1} | ${g.title}（\`${g.slug}\`） | ${g.category} | ${g.risk} | ${g.lastChecked} | ${daysBetween(g.lastChecked, today)} |`);
  });
  if (guideQueue.length > 12) L(`| … | 另有 ${guideQueue.length - 12} 篇未列出 | | | | |`);
  L();
  L('> **下一步动作**：从 high 的两篇开始——' +
    (guideQueue.filter((g) => g.risk === 'high').slice(0, 2).map((g) => '`' + g.slug + '`').join('、') || '（当前没有 high 未实测）') +
    '。它们都能用 `node` 脚本验（查端口、查连通性），跑完把结论写进 `testedBy`，别只改一个日期。');
  L();

  /* --- 资源 --- */
  const noStamp = [];
  const noLicense = [];
  const noBoundary = [];
  for (const c of RES.collections) {
    for (const it of c.items || []) {
      if (!it.checkedAt && !it.lastChecked) noStamp.push(`${c.title}／${it.name}`);
      if (!it.license) noLicense.push(`${c.title}／${it.name}`);
      // 数据边界：来源仓库 + 授权 + 链接，三项缺一就是这个条目的边界说不清
      if (!it.source || !it.url || !it.license) noBoundary.push(`${c.title}／${it.name}`);
    }
  }
  L(`## 2. 资源：${resItems} 条里，${noStamp.length} 条没有「哪天核的」`);
  L();
  L('| 字段 | 缺失条数 | 说明 |');
  L('| --- | --- | --- |');
  L(`| \`checkedAt\` / \`lastChecked\` | ${noStamp.length} / ${resItems} | ${
    noStamp.length === resItems
      ? '全缺——所以没有任何一条资源的授权与可用性有核对日期'
      : `已标 ${resItems - noStamp.length} 条；还有 ${noStamp.length} 条缺核查日期`
  } |`);
  L(`| \`license\` | ${noLicense.length} / ${resItems} | 授权字段 |`);
  L(`| \`source\` + \`url\` + \`license\` 三项齐全 | ${resItems - noBoundary.length} / ${resItems} | 边界三件套 |`);
  L();
  L('按合集看：');
  L();
  L('| 合集 | 条目 | 缺核查时间 | 缺授权 |');
  L('| --- | --- | --- | --- |');
  for (const c of RES.collections) {
    const items = c.items || [];
    L(
      `| ${c.title}（\`${c.slug}\`） | ${items.length} | ${items.filter((i) => !i.checkedAt && !i.lastChecked).length} | ${items.filter((i) => !i.license).length} |`
    );
  }
  L();
  L(`> **下一步动作**：给 \`resources.json\` 的条目补 \`checkedAt\`（一条一个日期即可，不必逐条重写正文）。没有日期的授权声明，过半年就没人知道还算不算数；补日期之前，导读里不要写「已核实」。`);
  L();

  /* --- AI 矩阵 --- */
  const byAttr = attrs
    .map((a) => ({ a, n: MATRIX.entries.filter((e) => e.attrs[a] === '?').length }))
    .sort((x, y) => y.n - x.n || x.a.localeCompare(y.a));
  const byEntry = MATRIX.entries
    .map((e) => ({ e, n: attrs.filter((a) => e.attrs[a] === '?').length }))
    .filter((x) => x.n > 0)
    .sort((x, y) => y.n - x.n || x.e.id.localeCompare(y.e.id));
  const staleCells = MATRIX.entries.filter(
    (e) => e.checkedAt && daysBetween(e.checkedAt, today) > (e.staleAfterDays || 180)
  );
  L('## 3. AI 能力矩阵：问号最多的那一列，就是最该去查的事');
  L();
  L(`- ${MATRIX.entries.length} 条 × ${attrs.length} 项属性 = ${cells} 格，其中 **${unknown}** 格是「?」（文档没说，不等于不支持）。`);
  L(`- 按属性：${byAttr.map((x) => `\`${x.a}\` ${x.n}`).join(' · ')}`);
  L(`- 按条目：${byEntry.slice(0, 5).map((x) => `${x.e.name} ${x.n}`).join(' · ')}`);
  L(`- 超过 \`staleAfterDays\` 未复核：**${staleCells.length}** 条${staleCells.length ? '（' + staleCells.map((e) => e.name).join('、') + '）' : ''}。`);
  L();
  L('| 属性 | 未知格数 | 占该列 |');
  L('| --- | --- | --- |');
  for (const x of byAttr) L(`| \`${x.a}\` | ${x.n} | ${Math.round((x.n / MATRIX.entries.length) * 100)}% |`);
  L();
  L(`> **下一步动作**：先填 \`${byAttr[0].a}\` 这一列——它一家占 ${byAttr[0].n} 格，且多数官方文档里有原文可引；填一格要同时写 \`source\` 与 \`checkedAt\`，别用「应该支持」凑数。`);
  L();

  /* --- 优惠 --- */
  const future = live.filter((x) => x.startAt && Date.parse(x.startAt + (String(x.startAt).length === 10 ? 'T00:00:00+08:00' : '')) > nowTs);
  const pendingQueue = sortDeals(
    live.filter(
      (x) =>
        x.verification === 'pending' &&
        ['ai', 'software', 'vps', 'other'].includes(x.category) &&
        x.costType !== 'deposit' &&
        x.costType !== 'trading'
    )
  ).slice(0, 20);
  L(`## 4. 优惠：${vLive} 条核过、${pLive} 条待核，剩下的按「值不值得核」排队`);
  L();
  L(`- 在库 **${live.length}** 条：已核实 **${vLive}** 条（${Math.round((vLive / Math.max(1, live.length)) * 100)}%）、待核实 **${pLive}** 条。`);
  L(`- 已核实精选 **${feat.length}** 条（规则：已核实 + 已开始 + 非加密银行 + 非入金交易）。`);
  L(`- 数据年龄：${dealsAge === null ? '未知（updated_at 解析不出）' : dealsAge + ' 天'}；超过 30 天页面会自曝，超过 60 天构建失败。`);
  L(`- 还没开始：**${future.length}** 条${future.length ? '（' + future.map((x) => `\`${x.id}\` ${x.startAt}`).join('、') + '）' : ''}。`);
  L(`- 属于高风险（加密 / 银行 / 入金 / 交易）：**${live.filter(isRisk).length}** 条——它们不进精选，也不该进。`);
  L();
  L('待核实但值得先核的队列（AI / 软件 / 云主机 / 其他、非入金交易，按价值分降序，最多 20 条）：');
  L();
  L('| # | 条目 | 类别 | 成本 | 价值分 | 截止 |');
  L('| --- | --- | --- | --- | --- | --- |');
  pendingQueue.forEach((x, i) => {
    L(`| ${i + 1} | ${x.title}（\`${x.id}\`） | ${x.category} | ${x.costType} | ${x.valueScore} | ${x.endAt || '未注'} |`);
  });
  L();
  L('> **下一步动作**：从上表第一条开始，打开 `source_url` 对应的官方页面核一遍条件与截止时间，核完把 `verification` 改成 `verified` 并更新 `lastVerifiedAt`。核不动的那条就留在待核实——**不要把没核的写成已核实**。');
  L();

  /* --- 精选 --- */
  L('## 5. 每周精选：下一期够不够');
  L();
  for (const it of issues) L(`- 第 ${it.no} 期 · ${it.date} · ${(it.items || []).length} 条 · ${it.theme}`);
  const last = issues[0];
  L();
  L(
    last
      ? `> **下一步动作**：第 ${last.no} 期发于 ${last.date}（${daysBetween(last.date, today)} 天前）。下一期开工会先看 \`picks.json\` 里的候选够不够 5 条、每条有没有 \`notFor\`；不够就继续攒，别为了按时发而凑数。`
      : '> **下一步动作**：还没有任何一期。先攒够 5 条候选再发。'
  );
  L();
  /* --- 每周节奏（v3.56） --- */
  const core = buildNowCore({
    guides: GUIDES,
    deals: DEALS,
    resources: RES,
    changelog: read('changelog.json'),
    today,
  });
  L('## 6. 每周节奏：把「更新」变成固定节奏');
  L();
  L(
    `- 口径：每周 **${NOW_QUOTA.guides} 篇教程实测**（\`testedBy.at\`）/ **${NOW_QUOTA.deals} 次优惠核实巡检**（已核实条目的 \`lastVerifiedAt\`，同一天核完一批算 1 次）/ **${NOW_QUOTA.resources} 个资源合集链接复核**（条目的 \`checkedAt\`）。`
  );
  L(
    `- 本周（${core.week.label}）：教程实测 **${core.week.guides}** 篇、优惠巡检 **${core.week.deals}** 条（${core.week.dealSessions} 次）、资源复核 **${core.week.resources}** 个合集（${core.week.resourceItems} 条链接）——**${core.week.complete ? '三件事齐了' : '还有缺项'}**。`
  );
  L(
    `- 连续两周更新记录有新增：**${core.weeks[0].changelog > 0 && core.weeks[1].changelog > 0 ? '是' : '否'}**（本周 ${core.weeks[0].changelog} 条 · 上周 ${core.weeks[1].changelog} 条）。`
  );
  L();
  L('| 周 | 教程实测 | 优惠核实巡检 | 资源合集复核 | 更新记录 | 三件事 |');
  L('| --- | --- | --- | --- | --- | --- |');
  for (const w of core.weeks) {
    L(
      `| ${w.index === 0 ? '**本周** ' : ''}${w.label} | ${w.guides} 篇 | ${w.deals} 条（${w.dealSessions} 次） | ${w.resources} 个（${w.resourceItems} 条链接） | ${w.changelog} 条 | ${w.complete ? '齐' : '缺'} |`
    );
  }
  L();
  L('> **下一步动作**：每周先把缺的那一项补上——一篇教程真跑一遍写进 `testedBy`、打开已核实优惠的来源页复核并更新 `lastVerifiedAt`、挑一个资源合集逐条探活后写 `checkedAt`。`/now/` 页读的是同一份口径（`scripts/lib/now-core.mjs`）。');
  L();

  /* --- 超龄未核实（v3.56） --- */
  const verifiedAll = DEALS.deals.filter((x) => x.verification === 'verified');
  const overdueDeals = verifiedAll
    .map((x) => ({ id: x.id, title: x.title, day: dayOf(x.lastVerifiedAt), age: daysBetween(dayOf(x.lastVerifiedAt), today) }))
    .filter((x) => !!x.day && x.age > 30)
    .sort((a, b) => b.age - a.age || Number(a.id) - Number(b.id));
  const resMissing = [];
  const resStale = [];
  for (const c of RES.collections) {
    for (const it of c.items || []) {
      const d = dayOf(it.checkedAt || it.lastChecked);
      if (!d) resMissing.push(`${c.title}／${it.name}`);
      else if (daysBetween(d, today) > 30) resStale.push({ key: `${c.title}／${it.name}`, d, age: daysBetween(d, today) });
    }
  }
  L('## 7. 超龄未核实条目');
  L();
  L(`以数据口径日 ${today} 为基准，超过 30 天没有核对日期的条目——它们不是「已核实」，只是「还没过期到要下架」。`);
  L();
  L('| 板块 | 超龄 / 缺失 | 判定 |');
  L('| --- | --- | --- |');
  L(`| 教程（\`lastChecked\`） | ${staleGuides.length} / ${GUIDES.length} 篇 | 超过 30 天未核对 |`);
  L(`| 已核实优惠（\`lastVerifiedAt\`） | ${overdueDeals.length} / ${verifiedAll.length} 条 | 超过 30 天未复核 |`);
  L(`| 资源（\`checkedAt\` / \`lastChecked\`） | 缺 ${resMissing.length} 条 · 超龄 ${resStale.length} 条（共 ${resItems} 条） | 缺日期或超过 30 天 |`);
  L(`| AI 能力矩阵（\`checkedAt\`） | ${staleCells.length} / ${MATRIX.entries.length} 条 | 超过 \`staleAfterDays\`（默认 180 天） |`);
  L();
  if (staleGuides.length) {
    L(`- 教程超龄清单（${staleGuides.length} 篇）：${staleGuides.slice(0, 12).map((g) => `\`${g.slug}\`（${g.lastChecked}，${daysBetween(g.lastChecked, today)} 天）`).join('、')}${staleGuides.length > 12 ? ` 等` : ''}`);
  }
  if (overdueDeals.length) {
    L(`- 优惠超龄清单（${overdueDeals.length} 条）：${overdueDeals.slice(0, 12).map((x) => `\`${x.id}\` ${x.title}（${x.day}，${x.age} 天）`).join('、')}${overdueDeals.length > 12 ? ' 等' : ''}`);
  }
  if (resStale.length) {
    L(`- 资源超龄清单（${resStale.length} 条）：${resStale.slice(0, 8).map((x) => `${x.key}（${x.d}，${x.age} 天）`).join('、')}${resStale.length > 8 ? ' 等' : ''}`);
  }
  L();
  L('> **下一步动作**：先处理优惠与矩阵里超龄的条目——它们会直接影响读者对「已核实」的判断；教程与资源按风险队列逐篇复核，复核日期写进对应字段，不要只改 \`updated\`。');
  L();

  /* --- 栏目台账（v3.57） --- */
  const COL = loadColumns(root, { today });
  const bySt = (st) => COL.columns.filter((c) => c.status === st);
  const stZh = { fresh: '有更新 · 留在「更多」', stale: '停更 · 留档', undated: '无日期 · 留档', tool: '工具型 · 不按日期判' };
  L('## 8. 栏目台账：哪些还在更新，哪些停更');
  L();
  L(
    `四根柱子（工具 / 资源 / 教程 / 优惠）之外的 ${COL.columns.length} 个栏目，按数据里的「最近更新」判新（窗口 ${COL.freshDays} 天；统计关着，不看访问量）。有更新的进「更多」卡片，停更的撤出入口、页面留档，工具型不按日期判。口径与 \`/more/\`、\`assets/data/columns.json\` 同源（\`scripts/lib/columns.mjs\`）。`
  );
  L();
  L('| 栏目 | 状态 | 最近更新 | 距今 | 存量 |');
  L('| --- | --- | --- | --- | --- |');
  for (const c of COL.columns) {
    L(`| ${c.zh} | ${stZh[c.status] || c.status} | ${c.latest || '—'} | ${c.ageDays == null ? '—' : c.ageDays + ' 天'} | ${c.stat} |`);
  }
  L();
  L(`- **有更新**：${bySt('fresh').map((c) => c.zh).join('、') || '无'}`);
  L(`- **停更 / 无日期**：${[...bySt('stale'), ...bySt('undated')].map((c) => `${c.zh}（${c.ageDays == null ? '无日期' : c.ageDays + ' 天'}）`).join('、') || '无'}`);
  L(`- **工具型**：${bySt('tool').map((c) => c.zh).join('、') || '无'}`);
  L();
  L('> **下一步动作**：停更栏目只有两条路——补上更新（刷新对应数据里的日期字段，它自动回到「更多」），或保持留档不再投入。想新开栏目，先过 `docs/COLUMN-POLICY.md` 的三条准入标准。');
  L();
  L('---');
  L();
  L(`生成方式：\`node scripts/content-debt.mjs --write --today=${today}\``);
  L('这份文件由脚本整体重写，不要手工编辑——改了下次生成就没了。');
  L();

  return out.join('\n');
}

/** 资源条目里「有核查日期」的条数。字段名在数据里没统一，两种都算。 */
function resItemsWithStamp(res) {
  return res.collections.reduce(
    (n, c) => n + (c.items || []).filter((i) => i.checkedAt || i.lastChecked).length,
    0
  );
}

/* ---------- 入口 ---------- */
function main(argv) {
  const todayArg = argv.find((a) => a.startsWith('--today='));
  const today = todayArg ? todayArg.slice(8) : todayISO();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today) || !Number.isFinite(Date.parse(today))) {
    console.error(`--today 需要一个 YYYY-MM-DD 日期（收到 ${today}）`);
    return 2;
  }
  if (!existsSync(join(root, 'assets', 'data', 'deals.json'))) {
    console.error('找不到 assets/data/deals.json——先确认在仓库根目录跑');
    return 2;
  }
  // 数据本身坏掉时不要产出一份「看起来正常」的报告：那是把故障写成结论。
  const errs = dealsValidate(DEALS, { now: Date.parse(today + 'T12:00:00+08:00') });
  if (errs.length) {
    console.error(`优惠库数据不合规（${errs.length} 处），先修数据再出报告：\n  - ${errs.join('\n  - ')}`);
    return 1;
  }

  const md = buildReport({ today });
  if (argv.includes('--write')) {
    const dir = join(root, 'docs');
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'CONTENT-DEBT.md'), md, 'utf8');
    console.log(`已写入 docs/CONTENT-DEBT.md（${Buffer.byteLength(md, 'utf8')} 字节，口径日期 ${today}）`);
  } else {
    process.stdout.write(md);
  }
  return 0;
}

if (isMainModule(import.meta.url)) process.exit(main(process.argv.slice(2)));
