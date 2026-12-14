#!/usr/bin/env node
// 构建 SEO 静态页：工具页（含长尾正文 + FAQ + JSON-LD）、关于/提交/反馈页，以及 sitemap/robots
// 用法：node scripts/build-pages.mjs [BASE_URL]
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { lintAll } from './lib/tool-lint.mjs';
import { validateToolMeta, metaSummary, PRIVACY_LABEL } from './lib/tool-meta.mjs';
import { evidenceLine } from './lib/evidence.mjs';
import { buildToolsJson } from './sync-tools.mjs';
import { buildSw } from './gen-sw.mjs';
import { genLlmsTxt } from './gen-llms-txt.mjs';
import { loadResources } from './lib/resources-data.mjs';
import { slimDirectory } from './lib/directory-boot.mjs';
import { matchPage } from './lib/pages-registry.mjs';
// v3.22：隐私页那张键名表现在由清单渲染，不再是手写的 <li> 列表。
// 构建期（这里是静态正文，爬虫与禁用 JS 时看到的）与 pages.js（站内跳转后重渲染）调的是
// 同一个 renderKeyTable()——两份文案共用一段代码，才谈得上「不可能各说各的」。
import { renderKeyTable } from '../assets/lib/store-keys.js';
// v3.40：/ai/ 的正文只写一份，静态页与 SPA（pages.js 的 ai()）调同一个 aiBody()。
// 静态页与站内跳转看到的段落必须逐字相同，否则「爬虫读到的」和「用户看到的」会慢慢分叉。
import { aiBody, countLocalAi } from '../assets/lib/pages.js';
// v3.43：/ai/matrix/ 的正文与保鲜判定。静态页与 SPA 都调这一份，谁都不许另写一张表。
import { matrixBody, validateMatrix, todayISO, MATRIX_LEAD } from '../assets/lib/ai-matrix.js';
// v3.44：决策表与成本页。同样只有一份正文——静态页与 SPA 调同一个 whereBody() / costBody()。
import { whereBody, WHERE_LEAD } from '../assets/lib/ai-where.js';
import { costBody, COST_LEAD, validateCost } from '../assets/lib/ai-cost.js';
// v3.45：AI 教程索引。它只排已有篇目，所以闸门是「每个 slug 都存在 + AI 分类一篇不漏」。
import { howBody, howValidate, HOW_LEAD } from '../assets/lib/ai-how.js';
// v3.46：精选页。正文与闸门同源，SPA 那边 import 的是同一个文件。
import { picksBody, picksValidate, PICKS_LEAD } from '../assets/lib/picks.js';
// v3.48：优惠库。与精选的区别在「数据从哪来」：这一页是外部聚合库的快照，所以闸门多两道——
// 计数自洽（文件自称 203/29/174 就必须真是）与同步时效（updated_at 超过 30 天没动就构建失败）。
import {
  dealsBody,
  dealsValidate,
  liveDeals,
  featuredDeals,
  DEAL_CATEGORIES,
  DEAL_COSTS,
  fmtDate,
  DEALS_LEAD,
} from '../assets/lib/deals.js';
// 教程正文的渲染：静态页与 SPA 共用同一段（v3.28）。围栏代码块两边都得变成 <pre><code>，
// 否则同一段正文在「爬虫看到的」和「用户看到的」之间会悄悄长出两套样子。
import { guideText, labHTML, untestedNote } from '../assets/lib/guide-text.js';
// 教程分类：分类名、顺序、锚点只在这个模块里定义一次（v3.34）。
import { groupGuides, guideNavHTML, guideAnchor } from '../assets/lib/guide-meta.js';

// 模块级 HTML 转义。注意本文件内部还有几处**函数内局部**的 `esc`（如目录页那个），
// 它们在各自作用域里有效，模块级代码里直接用会 ReferenceError——v3.21 就踩了这一次。
const escAttr = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// v3.51.1：默认域名从 CNAME 推，不再写死 workers.dev。
// 站点发布在 GitHub Pages（CNAME → toolhub.bot.cd），但 CI 跑的是不带参数的
// `node scripts/build-pages.mjs`，于是产物里 canonical / sitemap / og:url 全指向
// 早已不用的 workers.dev —— v3.50 加的 SEO 闸门当场红，而本地因为总跑 build:prod
// 一直是绿的。域名只有一个权威来源（CNAME 文件），构建就该读它；命令行参数仍可覆盖。
const SITE_FROM_CNAME = (() => {
  try {
    const host = readFileSync(join(root, 'CNAME'), 'utf8').trim();
    return host ? `https://${host}` : '';
  } catch {
    return '';
  }
})();
const BASE = (process.argv[2] || SITE_FROM_CNAME || 'https://toolhub.guyang1966.workers.dev').replace(/\/$/, '');

// 0) 构建闸门（v2.8 C1）：先由分片派生 tools/tools.json，再校验所有 manifest。
//    清单不合规就直接失败——不能等到用户打开页面才看到"工具缺少 manifest 或 run 定义"。
{
  const { payload } = buildToolsJson();
  writeFileSync(join(root, 'tools', 'tools.json'), JSON.stringify(payload, null, 2), 'utf8');
  // v3.32：目录数据也派生一份「启动副本」。证据字段（evidence / linkStatus）只有构建期与
  // 校验脚本读，浏览器一行都不读，却一直跟着目录躺在首屏六个启动 JSON 里。
  // 源文件不动（证据的读写方散在五个脚本里），改成构建期从源派生一份给浏览器看。
  const dirSrc = JSON.parse(readFileSync(join(root, 'tools', 'directory.json'), 'utf8'));
  writeFileSync(join(root, 'tools', 'directory-boot.json'), JSON.stringify(slimDirectory(dirSrc), null, 2), 'utf8');
  const schema = JSON.parse(readFileSync(join(root, 'tools', 'schema.json'), 'utf8'));
  const reg = JSON.parse(readFileSync(join(root, 'tools', 'registry.json'), 'utf8'));
  const { errors, ids } = lintAll(root, schema, reg.categories || []);
  if (errors.length) {
    console.error(`\n❌ 工具清单校验失败（${errors.length} 个问题），构建中止：\n`);
    for (const e of errors) console.error(`   ${e.file}:${e.line}  [${e.path}] ${e.message}`);
    console.error('\n   规范见 tools/schema.json，自查：node scripts/lint-tools.mjs <id>\n');
    process.exit(1);
  }
  console.log(`✅ 清单闸门：${ids.length} 个工具通过 schema + 语义校验`);
}

const tools = JSON.parse(readFileSync(join(root, 'tools', 'tools.json'), 'utf8')).tools;
const dirTools = JSON.parse(readFileSync(join(root, 'tools', 'directory.json'), 'utf8')).tools;

// 0.5) 边界字段闸门（v3.17，v3.21 加证据层）：62 条外链必须有 runtime / privacy，
//      非 local 的必须写 privacyNote，且每条都要说明这个边界标注凭什么成立。
//      这些字段是「0 字节上传服务器」这句话能站住的前提——缺一条，那句话就对某一条工具说了谎。
{
  const { errors, warns, stats } = validateToolMeta(dirTools, { localTools: tools });
  if (errors.length) {
    console.error(`\n❌ 外链边界字段校验失败（${errors.length} 个问题），构建中止：\n`);
    for (const e of errors) console.error(`   ${e}`);
    console.error('\n   语义见 scripts/lib/tool-meta.mjs；自查：node scripts/check-tool-meta.mjs\n');
    process.exit(1);
  }
  for (const w of warns) console.log(`⚠️ ${w}`);
  console.log(`✅ 边界字段：${metaSummary(stats)}`);
  console.log(`   证据：${evidenceLine(stats.evidence)}`);
}
// 0.6) AI 能力矩阵闸门（v3.43）。这一页的可信度全靠一条规矩：**没有出处的条目不许上线**。
//      所以缺 source、日期非法、七项没逐项表态，一律构建失败——不给「先占个位、以后补」留口子。
//      它同时把「过期」算出来：超期条目不删不藏，页面上标「可能已变」，构建日志里报数。
const MATRIX = JSON.parse(readFileSync(join(root, 'assets', 'data', 'ai-matrix.json'), 'utf8'));
const TODAY = todayISO();
{
  const { errors, warns, stats } = validateMatrix(MATRIX, { today: TODAY });
  if (errors.length) {
    console.error(`\n❌ AI 能力矩阵校验失败（${errors.length} 个问题），构建中止：\n`);
    for (const e of errors) console.error(`   ${e}`);
    console.error('\n   规则见 assets/lib/ai-matrix.js 的 validateMatrix；改数据：assets/data/ai-matrix.json\n');
    process.exit(1);
  }
  for (const w of warns) console.log(`⚠️ 矩阵：${w}`);
  const oldest = MATRIX.entries.map((e) => e.checkedAt).sort()[0];
  console.log(
    `✅ AI 能力矩阵：${stats.count} 条 / ${stats.count * stats.attrs} 格，已核 ${stats.known} · 待核 ${stats.unknown}` +
      `，过期 ${stats.stale.length} 条（最老 ${oldest}，今天 ${TODAY}）`
  );
  if (stats.stale.length) console.log(`   待核清单：${stats.stale.map((s) => `${s.id}(${s.age}天)`).join('、')}`);
}
// 0.7) 成本页闸门（v3.44）。规矩是用户拍板的那三条：默认单价必须带来源与取价日期、
//      必须能一键退回默认、必须明写「以官方页为准」。三条里少一条，这一页就退化成
//      「一张看起来像实时报价的静态数字」——那比不写价格更危险，所以构建直接失败。
{
  const { errors, presets } = validateCost({ today: TODAY });
  if (errors.length) {
    console.error(`\n❌ 成本页校验失败（${errors.length} 个问题），构建中止：\n`);
    for (const e of errors) console.error(`   ${e}`);
    console.error('\n   规则见 assets/lib/ai-cost.js 的 validateCost；改数据：同文件的 PRESETS / DEFAULTS\n');
    process.exit(1);
  }
  console.log(`✅ 成本页：${presets} 条默认单价，均带来源与取价日期；有恢复默认；已声明「以官方页为准」`);
}

const i18n = JSON.parse(readFileSync(join(root, 'i18n.json'), 'utf8')).en;
const articles = JSON.parse(readFileSync(join(root, 'articles.json'), 'utf8'));
// v3.12：评测拆成「索引 + 单篇」。索引给列表页和搜索面板（几个短字段），
// 正文提到 evaluations/<slug>.json，页面要用时才取。起因很实在：三篇长测评
// 让 evaluations.json 从 8 KB 涨到 16.7 KB gzip，而它是首屏启动数据之一——
// 首页根本不显示正文，却要为此多付 8 KB。构建时在这里合并回完整对象，
// 下面的渲染代码一行都不用改。
const evIndex = JSON.parse(readFileSync(join(root, 'evaluations.json'), 'utf8'));
const evaluations = {
  ...evIndex,
  evaluations: evIndex.evaluations.map((ev) => {
    const bodyPath = join(root, 'evaluations', ev.slug + '.json');
    if (!existsSync(bodyPath)) throw new Error(`评测缺少正文文件：evaluations/${ev.slug}.json`);
    return { ...ev, ...JSON.parse(readFileSync(bodyPath, 'utf8')) };
  }),
};
// 正文在 resources-notes.json，这里按合集 + 条目名合起来读；缺正文直接让构建失败。
// 静态合集页的正文是给爬虫看的，空着等于告诉搜索引擎这一页没内容。
const resources = loadResources(root, { strict: true });
const topics = JSON.parse(readFileSync(join(root, 'topics.json'), 'utf8'));
// v3.13：分类从「首页的一个筛选参数」升级成独立页面。文案放在 content/categories.json，
// name 必须与 tools.json 的 category 一致——下面立刻校验，缺文案就构建失败，
// 免得新加的分类悄悄指向 /categories//（一个回首页的死链）。
const CATS = JSON.parse(readFileSync(join(root, 'content', 'categories.json'), 'utf8')).categories;
const CAT_SLUG = new Map(CATS.map((c) => [c.name, c.slug]));
const CAT_URL = (name) => `/categories/${CAT_SLUG.get(name) || ''}/`;
// 分类内链：v3.13 起指向独立分类页，不再回到首页带 ?cat= 参数。
// 首页仍然认 ?cat=，那是给旧链接与 bookmark 兜底的，不是主路径。
const CAT_QUERY = CAT_URL;
{
  const missing = [...new Set([...tools, ...dirTools].map((t) => t.category))].filter((c) => !CAT_SLUG.has(c));
  if (missing.length) throw new Error(`分类缺文案：${missing.join('、')} —— 请在 content/categories.json 补一条`);
}
// v3.15：第三层内容「教程」。工具页回答「点开就能用」，教程页回答「要装、要刷、要配」。
// 两者的门槛完全不同，混在一起会让「标本地=文件不出你的电脑、打开即用」这个承诺失真。
const GUIDE_FILE = JSON.parse(readFileSync(join(root, 'content', 'guides.json'), 'utf8'));
const GUIDES = GUIDE_FILE.guides;
{
  const ids = new Set(tools.map((t) => t.id));
  // 指南里引用的站内工具必须真实存在：拼错一个 id 就是一条 404 死链，
  // 而它埋在正文中间，靠人工点检发现不了。
  const badTools = [...new Set(GUIDES.flatMap((g) => g.tools || []))].filter((id) => !ids.has(id));
  if (badTools.length) throw new Error(`指南引用了不存在的工具：${badTools.join('、')}`);
  // 风险等级只有三档，写错会让页面上的风险提示静默消失
  const badRisk = GUIDES.filter((g) => !['low', 'mid', 'high'].includes(g.risk)).map((g) => g.slug);
  if (badRisk.length) throw new Error(`指南风险等级非法（只允许 low/mid/high）：${badRisk.join('、')}`);
  const slugs = GUIDES.map((g) => g.slug);
  const dup = slugs.filter((s, i) => slugs.indexOf(s) !== i);
  if (dup.length) throw new Error(`指南 slug 重复：${dup.join('、')}`);
  // v3.45：AI 教程索引引用的每一篇必须存在，且「AI 与效率」分类里的一篇都不能漏。
  // 前者是死链（点进去 404），后者更隐蔽：漏一篇等于悄悄告诉读者「这条路只有这些」，
  // 页面本身完全看不出来，只有断言看得见。
  const how = howValidate(GUIDES);
  if (how.missing.length) throw new Error(`/ai/how/ 引用了不存在的教程：${how.missing.join('、')}`);
  if (how.uncovered.length) throw new Error(`「AI 与效率」分类有教程没进 /ai/how/：${how.uncovered.join('、')}`);
}

/* v3.47：实测数据。三个实验的结果由 scripts/tutorial-lab.mjs 产出，教程只存一个指针。
   指针这件事有四种坏法，页面上长得一模一样——都是一个「实测」块，区别只在块里是空的、
   是假的、还是日期在明年：
     · 指到不存在的实验（lab 名写错）
     · 指到存在但没跑出结论的实验（verdict 空）
     · 缺机器信息（读者没法把数字换算到自己机器上）
     · 日期写成未来（等于声称测了下个月的东西）
   这四种都只有构建期看得见，因为页面渲染不会因为数据不全会崩，它只会少几行字。 */
const LAB_FILE = JSON.parse(readFileSync(join(root, 'content', 'tutorial-lab.json'), 'utf8'));
const LABS = LAB_FILE.labs || {};
// 机器信息是整轮实验共享的（一台机器跑完三个实验），所以存在结果顶部，
// 渲染时要注进每个实验——否则页面上每个块都少这一行，而缺了它数字就没法换算。
const LAB_RIG = LAB_FILE.rig || {};
{
  const bad = [];
  if (!LAB_RIG.cpu) bad.push('tutorial-lab.json 顶部没有机器信息（rig.cpu）——读者没法把耗时换算到自己机器上');
  for (const g of GUIDES) {
    const t = g.testedBy;
    if (!t) continue;
    /* 两档，按「能不能脚本化」分：
         lab    —— 有实验脚本，结果在 tutorial-lab.json，别人能复现同一批数字
         manual —— 拔网线、刷路由器、点开关这类没法脚本化的验证。
                   它照样要交代清楚：什么时候、在什么环境、怎么验的、验的是哪句话。
                   不要求有脚本，因为硬要求会逼人写一个假的脚本出来。
       两档的共同底线是：读者看完得知道「这句被谁、在哪天、用什么办法验过」。 */
    const kind = t.kind === 'manual' ? 'manual' : 'lab';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(t.at || '')) bad.push(`${g.slug}：testedBy.at 不是 YYYY-MM-DD`);
    else if (t.at > TODAY) bad.push(`${g.slug}：testedBy.at 在未来（${t.at}）——不能声称测了还没到的日子`);
    if (!t.claim) bad.push(`${g.slug}：testedBy 没写 claim，读者不知道这个实验验的是哪句话`);

    if (kind === 'manual') {
      if (!t.title) bad.push(`${g.slug}：手工实测没写 title`);
      if (!t.rig) bad.push(`${g.slug}：手工实测没写在哪验的（rig）`);
      if (!t.method) bad.push(`${g.slug}：手工实测没写怎么验的（method）——没方法的实测和「据说」是同一种东西`);
      if (!t.verdict) bad.push(`${g.slug}：手工实测没写验出什么（verdict）`);
      continue;
    }

    const lab = LABS[t.lab];
    if (!lab) {
      bad.push(`${g.slug}：testedBy.lab="${t.lab}" 在 tutorial-lab.json 里不存在（先跑 node scripts/tutorial-lab.mjs）`);
      continue;
    }
    if (!lab.method) bad.push(`${t.lab}：结果里没有方法说明`);
    if (!lab.verdict) bad.push(`${t.lab}：结果里没有结论`);
  }
  if (bad.length) throw new Error(`实测数据不合规（${bad.length} 处）：\n  - ${bad.join('\n  - ')}`);

  /* 反向：正文说了「实测」，就必须有一个实验顶着。
     v3.43 那条闸门只做文本匹配——正文里同时出现「机器」和「N 次」就放行，
     于是「我实测了三台机器」这种什么都没证明的句子也能过。真正该拦的是
     「声称」与「有据」之间的缺口：说了实测，testedBy 却是空的。
     这也是为什么这一版要把实测做成数据，而不是继续加长那句正则。 */
  const claimed = GUIDES.filter((g) =>
    /我实测|我们实测|我亲自测|本站实测|本机实测/.test(JSON.stringify([g.intro, g.why, g.steps, g.pitfalls]))
  ).filter((g) => !g.testedBy);
  if (claimed.length) {
    throw new Error(
      `这些教程正文声称「实测」，但 testedBy 是空的（挂上实验，或者把那句话改成转述）：${claimed.map((g) => g.slug).join('、')}`
    );
  }
}
// 有实测的篇目把结果并进正文数据——SPA 进一篇只取一个 json，不为实测多付一次请求。
// 两档在这里合成同一个形状，渲染层只认这个形状，不关心它是脚本跑的还人手验的。
const labOf = (g) => {
  const t = g.testedBy;
  if (!t) return null;
  if (t.kind === 'manual') {
    return { id: 'manual', kind: 'manual', title: t.title, claim: t.claim, verdict: t.verdict, method: t.method, rigText: t.rig, at: t.at };
  }
  if (!LABS[t.lab]) return null;
  return { ...LABS[t.lab], rig: LAB_RIG, id: t.lab, kind: 'lab', claim: t.claim, at: t.at };
};
// v3.46：每周精选。它的腐坏长得像「内容」不像「故障」——授权写成「开源」、why 只有六个字、
// 链接指向自己站里已收录的工具，页面照常渲染，只有逐条读才发现。所以全挡在构建期。
const PICKS = JSON.parse(readFileSync(join(root, 'picks.json'), 'utf8'));
{
  // 中英两个名字都要算进「站内已收录」：只比中文名的话，一条把 name 写成 "Image Compressor"
  // 的精选条目会漏过去——而它在页面上看起来跟外站项目没有区别（v3.46 故障注入发现）。
  const takenNames = [
    ...[...tools, ...dirTools].map((t) => t.name),
    ...Object.values((i18n && i18n.tools) || {}).map((x) => x && x.name),
  ].filter(Boolean);
  const errs = picksValidate(PICKS, {
    guides: GUIDES,
    today: TODAY,
    takenNames,
  });
  if (errs.length) throw new Error(`精选页数据不合规（${errs.length} 处）：\n  - ${errs.join('\n  - ')}`);
}
// v3.48：优惠库。数据是外部聚合库的整份导出（203 条 / 194 KB），不进首屏、不进启动数据，
// 只在打开 /deals/ 时按需取。这里只在构建期读它、验它、把它画成静态页给爬虫。
// 过期判定用构建日中午 12 点：用「现在」会让同一天两次构建产出不同条数，幂等检查就没法比。
const DEALS = JSON.parse(readFileSync(join(root, 'assets', 'data', 'deals.json'), 'utf8'));
const DEALS_NOW = Date.parse(TODAY + 'T12:00:00+08:00');
const DEALS_LIVE = liveDeals(DEALS, DEALS_NOW);
// 精选与它的标签表：RSS 与首页入口卡都从这里取，不各自再写一份类别中文名。
const DEALS_FEATURED = featuredDeals(DEALS, DEALS_NOW);
const DEALS_PENDING = DEALS_LIVE.filter((x) => x.verification === 'pending').length;
const DEAL_CAT_LABEL = Object.fromEntries(DEAL_CATEGORIES.map((c) => [c.id, c.label]));
const DEAL_COST_LABEL = Object.fromEntries(DEAL_COSTS.map((c) => [c.id, c.label]));
{
  const errs = dealsValidate(DEALS, { now: DEALS_NOW });
  if (errs.length) throw new Error(`优惠库数据不合规（${errs.length} 处）：\n  - ${errs.join('\n  - ')}`);
  // 文件里混进已过期的条目不算错——按截止时间过滤掉就行，页面条数以过滤后为准。
  // 但要吭一声：正常情况下导出时就应该排除干净（这一份是 34 条），混进来多半是导出参数变了。
  const stale = DEALS.deals.length - DEALS_LIVE.length;
  if (stale) console.log(`   ⚠️ 优惠库里有 ${stale} 条已过截止时间，已从页面过滤（数据留档，下次同步时会被导出端剔除）`);
}
const changelog = JSON.parse(readFileSync(join(root, 'changelog.json'), 'utf8'));
// 目录工具正文（人工撰写，每篇 ≥400 字）：与目录数据分离，改文案不用碰代码
const dirCopyPath = join(root, 'content', 'directory-copy.json');
const DIR_COPY = existsSync(dirCopyPath) ? JSON.parse(readFileSync(dirCopyPath, 'utf8')) : {};
// 计数归一：模板里的工具数/资源数一律由数据推导，避免每加一个工具就要手改多处 meta
const TOTAL_TOOLS = tools.length + dirTools.length;
const TOTAL_RES = resources.collections.reduce((n, c) => n + c.items.length, 0);
// 上限不是「越多越好」的旋钮，而是「多少条还算精选」的判断：再多就和下方网格
// 抢同一份注意力了。v3.33 跟着右栏教程一起定在 8：两栏行式列表的行高完全一样
// （图标 + 标题 + 一句说明 + 右端元信息），条数相等才收在同一条底边上。
// 这个数字必须与 assets/app.js 的 FEATURED_MAX 一致。
const FEATURED_MAX = 8;
// 首页「教程推荐」栏的条数（v3.33）：与左栏同数。两栏行结构相同，8 对 8 底边齐。
// picks 里失效的 slug 会被跳过，条数不够就自然变短，不补位不重复。
const HOME_GUIDE_MAX = 8;
// 难度只有三档，英译放在这里而不是塞进 guides.json：它是展示层的翻译，不是内容本身。
const GUIDE_DIFF_EN = { 入门: 'Beginner', 中等: 'Intermediate', 进阶: 'Advanced' };

// v3.5：工具页专用样式拆到独立文件，首页不为它付字节。
// 工具页在构建期就把这张表引进 <head>（整页加载无闪烁）；从首页点卡片进工具的
// SPA 路径由 app.js 的 ensureCss() 先取到再画——两条路径都靠「rel + href」认亲。
const TOOL_CSS_LINK = '  <link rel="stylesheet" href="/assets/style.tool.css" />';
// v3.36：自有埋点的构建期开关。默认 off，因为它依赖 /api/e（只有 Cloudflare Workers 上有）。
// 站点目前发布在 GitHub Pages，开了就是每页一个 404，且那条请求会把 IP 带到托管方边缘。
const BEACON_ON = (() => {
  try {
    return JSON.parse(readFileSync(join(root, 'analytics.json'), 'utf8')).beacon === 'on';
  } catch {
    return false;
  }
})();
// 读回来的 index.html 是上一轮的产物，内部带的开关行要先剥掉，否则开关打开后每构建一次
// 就多叠一行（同一类问题 v3.13 在 hs: 块上踩过）。
const rawTpl = readFileSync(join(root, 'index.html'), 'utf8').replace(
  /  <script>window\.__TH_BEACON__=1<\/script>\r?\n/g,
  ''
);
// 读回来的 index.html 是上一轮的构建产物，里面已经带着首页静态化区块与首页 JSON-LD
// （WebSite / Organization / SearchAction）。不清掉的话，它们会跟着模板扩散到每一个页面 ——
// v3.13 就是这样发现全站 140 多个页面都在声明首页的 WebSite，每个页面都嵌一份 SearchAction。
// 剥掉之后剩下的正好是空容器（<div id="chips"></div> 这种），下面首页注入逻辑要的就是这个形态。
// 连同行首缩进与换行一起剥：只剥注释标记的话，每次构建都会在 </head> 前多留一个空行，
// 连跑两次 index.html 就差三字节，diff 永远不干净。
// v3.32：换行部分必须写成 \r?\n?。本机检出（core.autocrlf=true）的模板是 CRLF，
// 原来的 [ \t]*\n? 匹配不到 \r，每个区块都留下一个只含 \r 的「假空行」——
// 于是每次构建 207 个产物各多一两行空白，发版时得手工 checkout 还原（这笔账记了十几个版本）。
// 线上与 CI 是 LF，所以这个洞只在 Windows 上漏，本地绿、CI 绿、只有提交前的 diff 脏。
const stripped = rawTpl.replace(/[ \t]*<!--hs:[\w-]+-->[\s\S]*?<!--\/hs:[\w-]+-->[ \t]*\r?\n?/g, '');
// v3.51.1：模板就是上一轮的首页产物，首页那条 canonical 会被原样带进其余 233 页。
// 结果是每页两条 canonical：一条正确的（fillMeta 按各页 URL 注入），一条永远指 `/`。
// 搜索引擎对「两个 canonical 指向不同 URL」的处置是互相抵消，等于没写。
// 这里统一剥掉，canonical 只由路径决定：各页由 fillMeta 注入，首页在静态化末尾自己补。
const strippedNoCanon = stripped.replace(/[ \t]*<link rel="canonical" href="[^"]*"[^>]*>[ \t]*\r?\n?/g, '');
const tpl = strippedNoCanon
  .replace(/\d+(?= 个精选开源工具)/g, TOTAL_TOOLS)
  .replace(/\d+(?= 个开源工具)/g, TOTAL_TOOLS)
  .replace(/\d+(?= 个工具 ·)/g, TOTAL_TOOLS)
  // v3.46：首屏 hero 那句「N 个工具，M 个断网也能用」一直没人归一，停在 140/70
  // （当时是 140 个工具、70 个本地）。工具加到 144 之后，首页第一句话就在说假话。
  // 这两句里前一个数是收录总数、后一个数是本地工具数，中英各一份，四个数字同源推导。
  .replace(/\d+(?= 个工具，)/g, TOTAL_TOOLS)
  .replace(/\d+(?= 个断网也能用)/g, tools.length)
  .replace(/\d+(?= tools, \d+ of them work offline)/g, TOTAL_TOOLS)
  .replace(/(?<=tools, )\d+(?= of them work offline)/g, tools.length)
  .replace(/\d+(?= 条资源)/g, TOTAL_RES)
  // 英文那半边一直没被归一：zh 写 58、en 停在 50，差了整整一个合集的量，而且没人发现——
  // 因为没有人同时读两种语言的两行（v3.30 加合集时才发现）。凡是从数据推导的数，
  // 两种语言都得从同一个数推，手写死一个就一定会歪。
  .replace(/\d+(?= resources)/g, TOTAL_RES)
  // v3.29.1：页脚那句「全部 N 个合集 →」在模板里写死了 6。第 8 个合集进来后，
  // 首页、分类页、工具页……全部 199 个静态页的页脚都在说假话，而页脚是没人核对的地方。
  // 合集数跟条数一样从 resources 推，中英同一个源；不写死，下一个合集进来就不用再想起它。
  .replace(/\d+(?= 个合集)/g, resources.collections.length)
  .replace(/\d+(?= collections)/g, resources.collections.length)
  // v3.20：首屏那句「N 个工具」把 37 个本地工具和 62 个外链混成一个数。
  // 访客对本站的第一个事实判断，混着写等于把 v3.19「按 runtime 说实话」又推翻一次。
  // 拆成两个数，各自由数据推导：本机跑 = tools 分片数，已收录 = 两者之和。
  .replace(/\d+(?= 个在本机跑)/g, tools.length)
  .replace(/\d+(?= 个已收录)/g, TOTAL_TOOLS)
  .replace(/\d+(?= run in your browser)/g, tools.length)
  .replace(/\d+(?= listed)/g, TOTAL_TOOLS)
  // v3.48：首屏那句「N 条优惠」同样从数据推。这一页的条数会随过期自己变少，
  // 手写一个 203 就一定会比页面上实际能看到的条数多——v3.46 那句「140 个工具」抄在 232 个页上，
  // 错的就是这种数。中英两边同一个源。
  // v3.50：首屏优惠入口的卖点从「在库总数」换成「已核实数」，两个数各有各的归一规则——
  // 顺序要先于下面那条泛匹配，否则「8 条已核实优惠」会被当成「N 条优惠」。
  .replace(/\d+(?= 条已核实优惠)/g, DEALS_FEATURED.length)
  .replace(/\d+(?= verified deals)/g, DEALS_FEATURED.length)
  .replace(/\d+(?= 条优惠)/g, DEALS_LIVE.length)
  .replace(/\d+(?= deals)/g, DEALS_LIVE.length);
// 模板计数归一后暂不落盘：首页还要注入静态内容，统一在构建末尾写一次（见 6)）

function fillMeta(html, { title, desc, url, botInject, jsonld }) {
  let out = html
    .replace(/<title>[\s\S]*?<\/title>/, `<title>${title}</title>`)
    .replace(/<meta name="description" content="[^"]*" \/>/, `<meta name="description" content="${desc}" />`)
    .replace(/<meta property="og:title" content="[^"]*" \/>/, `<meta property="og:title" content="${title}" />`)
    .replace(/<meta property="og:description" content="[^"]*" \/>/, `<meta property="og:description" content="${desc}" />`)
    .replace(
      /<meta property="og:type" content="website" \/>/,
      `<meta property="og:type" content="website" />\n  <meta property="og:url" content="${url}" />\n  <link rel="canonical" href="${url}" />`
    );
  // og:image 用绝对地址，社交平台才能抓取
  out = out.replace('content="/assets/og.png"', `content="${BASE}/assets/og.png"`);
  // v3.4：首页把头部搜索框收起换成按钮，靠 body[data-view] 判断。首帧就得是对的，
  // 否则静态 HTML 先画出一个搜索框、脚本跑起来又收掉，会顶一下布局（CLS）。
  // 非首页统一先标 page；工具页由 tool-page.js 运行时改成 tool。
  out = out.replace('<body data-view="home">', '<body data-view="page">');
  if (jsonld) out = out.replace('</head>', `  <script type="application/ld+json">${JSON.stringify(jsonld)}</script>\n</head>`);
  // v3.36：只有开关打开时才注入，beacon.js 据此决定要不要发事件（见 analytics.json 的说明）
  if (BEACON_ON) out = out.replace('</head>', '  <script>window.__TH_BEACON__=1</script>\n</head>');
  // botInject 不是每页都有（如 /tools/ 总览页），以前无条件拼进去，产物里就多一行
  // `<script>undefined</script>`。空值要当「没有」，不是当字符串。
  return out.replace(
    '<script type="module" src="/assets/app.js"></script>',
    `${botInject ? `<script>${botInject}</script>\n  ` : ''}<script type="module" src="/assets/app.js"></script>`
  );
}

// 爬虫可见正文（JS 接管后会被移除）
function seoBlock({ h1, desc, article, extra = '' }) {
  let body = `<h1>${h1}</h1><p>${desc}</p>`;
  if (article) {
    body += `<h2>关于${h1}</h2><p>${article.intro}</p>`;
    if (article.steps?.length) {
      body += `<h2>使用步骤</h2><ol>${article.steps.map((s) => `<li>${s}</li>`).join('')}</ol>`;
    }
    if (article.pitfalls?.length) {
      body += `<h2>常见错误</h2>`;
      for (const p of article.pitfalls) body += `<h3>${p.title}</h3><p>${p.body}</p>`;
    }
    body += `<h2>常见问题</h2>`;
    for (const f of article.faq) body += `<h3>${f.q}</h3><p>${f.a}</p>`;
  }
  body += extra;
  return `<div id="seo-static" style="max-width:760px;margin:40px auto;padding:0 20px;font-family:system-ui,sans-serif;line-height:1.8">${body}</div>`;
}

let count = 0;

// v3.10：教程正文从每篇 2 条 FAQ 补到 5 条后，整份 articles.json 涨到 112 KB（gzip 44 KB），
// 而工具页只用到自己那一篇（raw 平均 1.2 KB）。SPA 进工具页时整份 fetch 是纯浪费，
// 所以按 id 拆成单篇——加载量降两个数量级。整份 articles.json 保留，作为兜底。
mkdirSync(join(root, 'articles'), { recursive: true });

// 1) 工具页
for (const tool of tools) {
  const dir = join(root, 'tools', tool.id);
  if (!existsSync(dir)) continue;
  const article = articles[tool.id];
  // v3.10：title / description 只留中文。原来拼成「JSON 格式化 / JSON Formatter · ToolHub」，
  // 搜索引擎不会因为写了两个词就给两份排名，只会把权重摊薄，页面语言也会被判定得不清楚。
  // 英文词条仍留在 i18n.json，等真正做 hreflang 双语站（两套 URL + 互指）时再用。
  const title = `${tool.name} · ToolHub`;
  const desc = tool.desc.replace(/"/g, '&quot;');
  const url = `${BASE}/tools/${tool.id}/`;

  const jsonld = {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: tool.name,
    description: tool.desc,
    url,
    applicationCategory: 'WebApplication',
    operatingSystem: 'Any',
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'CNY' },
    license: tool.license,
  };
  const faqLd = article
    ? {
        '@context': 'https://schema.org',
        '@type': 'FAQPage',
        mainEntity: article.faq.map((f) => ({
          '@type': 'Question',
          name: f.q,
          acceptedAnswer: { '@type': 'Answer', text: f.a },
        })),
      }
    : null;

  let html = fillMeta(tpl, {
    title,
    desc,
    url,
    botInject: `window.__TOOL__=${JSON.stringify(tool.id)};`,
    jsonld,
  });
  if (faqLd) html = html.replace('</head>', `  <script type="application/ld+json">${JSON.stringify(faqLd)}</script>\n</head>`);
  // B2：有操作步骤的教程页补 HowTo，让「怎么做 X」类查询能进富结果
  if (article && article.steps && article.steps.length) {
    const howTo = {
      '@context': 'https://schema.org',
      '@type': 'HowTo',
      name: `怎么用${tool.name}`,
      description: tool.desc,
      totalTime: 'PT3M',
      tool: [{ '@type': 'HowToTool', name: tool.name }],
      step: article.steps.map((st, i) => ({
        '@type': 'HowToStep',
        position: i + 1,
        name: st.length > 40 ? st.slice(0, 38) + '…' : st,
        text: st,
        url: `${url}#step${i + 1}`,
      })),
    };
    html = html.replace('</head>', `  <script type="application/ld+json">${JSON.stringify(howTo)}</script>\n</head>`);
  }

  // B3：本地工具页的相关阅读——同类本地工具 + 同类目录工具 + 收录它的专题/评测
  const kinLocal = tools.filter((x) => x.id !== tool.id && x.category === tool.category).slice(0, 3);
  const kinDir = dirTools.filter((x) => x.category === tool.category).slice(0, 2);
  const kinTopics = (topics.topics || []).filter((tp) => (tp.tools || []).includes(tool.id));
  const kinEvals = (evaluations.evaluations || []).filter((ev) =>
    (ev.items || []).some((it) => (it.url || '').includes(`/tools/${tool.id}/`))
  );
  const related =
    `<h2>相关阅读</h2><ul>` +
    kinLocal.map((x) => `<li><a href="/tools/${x.id}/">${x.name}</a> —— ${x.desc}</li>`).join('') +
    kinDir.map((x) => `<li><a href="/tools/${x.id}/">${x.name}</a> —— 同类第三方工具（官方在线版）</li>`).join('') +
    kinTopics.map((tp) => `<li><a href="/topics/${tp.slug}/">${tp.title}</a> —— 专题工具包</li>`).join('') +
    kinEvals.map((ev) => `<li><a href="/evaluations/${ev.slug}/">${ev.title}</a> —— 横评对比</li>`).join('') +
    `<li><a href="${CAT_QUERY(tool.category)}">全部${tool.category}类工具</a> —— 按分类浏览</li>` +
    `</ul>`;

  html = html.replace(
    /<main class="container"[^>]*>/,
    `<main class="container" id="main-content" tabindex="-1">${seoBlock({
      h1: tool.name,
      desc: tool.desc,
      article: article || null,
      extra:
        `<p>来源：${tool.source} · License: ${tool.license} · 分类：<a href="${CAT_QUERY(tool.category)}">${tool.category}</a></p>` +
        related +
        `<p><a href="/">← 返回 ToolHub 全部工具</a></p>`,
    })}`
  );
  html = html.replace('</head>', TOOL_CSS_LINK + '\n</head>');
  writeFileSync(join(dir, 'index.html'), html, 'utf8');
  // 单篇教程 JSON：只有这个工具自己的内容，工具页按需取这一份
  if (article) writeFileSync(join(root, 'articles', tool.id + '.json'), JSON.stringify(article), 'utf8');
  count++;
}

// 2) 目录工具页（第三方开源项目的官方在线版说明页）
// B1 正文：content/directory-copy.json 里每个工具一段人工撰写的 intro / 场景 / 配合 / 局限
// B2 结构化数据：SoftwareApplication + FAQPage
// B3 内链图谱：配合的本地工具 + 同类目录工具 + 收录该工具的专题与评测
const localById = new Map(tools.map((t) => [t.id, t]));
const dirById = new Map(dirTools.map((t) => [t.id, t]));
const nameOf = (id) => (localById.get(id) || dirById.get(id) || {}).name || id;
const linkTo = (id, label) =>
  localById.has(id) || dirById.has(id) ? `<a href="/tools/${id}/">${label || nameOf(id)}</a>` : label || id;
// 专题/评测里提到过这个工具的，直接算成「相关阅读」，不用手维护
const topicsByTool = new Map();
for (const tp of topics.topics || []) {
  for (const id of tp.tools || []) {
    if (!topicsByTool.has(id)) topicsByTool.set(id, []);
    topicsByTool.get(id).push({ href: `/topics/${tp.slug}/`, label: tp.title });
  }
}
const evalsByTool = new Map();
for (const ev of evaluations.evaluations || []) {
  for (const it of ev.items || []) {
    const m = /\/tools\/([^/]+)\//.exec(it.url || '');
    if (!m) continue;
    if (!evalsByTool.has(m[1])) evalsByTool.set(m[1], []);
    evalsByTool.get(m[1]).push({ href: `/evaluations/${ev.slug}/`, label: ev.title });
  }
}
const plain = (h) => h.replace(/<[^>]+>/g, '');
const shortCopy = [];

for (const tool of dirTools) {
  const dir = join(root, 'tools', tool.id);
  mkdirSync(dir, { recursive: true });
  const title = `${tool.name} · 官方在线版 · ToolHub`;
  const desc = tool.desc.replace(/"/g, '&quot;');
  const url = `${BASE}/tools/${tool.id}/`;
  let host = tool.url;
  try {
    host = new URL(tool.url).hostname;
  } catch {}

  const copy = DIR_COPY[tool.id] || {
    intro: tool.desc,
    scenes: [],
    pairs: [],
    caveat: '使用前请确认项目的许可证与数据政策，重要数据建议先备份。',
  };

  // 同分类的兄弟工具（目录内），最多 3 个
  const siblings = dirTools.filter((x) => x.id !== tool.id && x.category === tool.category).slice(0, 3);
  // 同分类的本地工具（能在浏览器里直接跑），最多 3 个
  const localKin = tools.filter((x) => x.category === tool.category).slice(0, 3);
  const topicLinks = topicsByTool.get(tool.id) || [];
  const evalLinks = evalsByTool.get(tool.id) || [];

  const sceneList = copy.scenes.length
    ? `<ol>${copy.scenes.map((x) => `<li>${x}</li>`).join('')}</ol>`
    : '';
  const pairParas = copy.pairs
    .map(
      (pr) =>
        `<p><b>${linkTo(pr.id)}</b>：${pr.why}${
          localById.has(pr.id) ? '（本地工具，文件不上传）' : ''
        }</p>`
    )
    .join('');
  const sibList = siblings.length
    ? `<ul>${siblings.map((x) => `<li>${linkTo(x.id)} —— ${x.desc}</li>`).join('')}</ul>`
    : '';
  const kinList = localKin.length
    ? `<ul>${localKin
        .map((x) => `<li>${linkTo(x.id)} —— ${x.desc}（在浏览器内执行，不联网也能用）</li>`)
        .join('')}</ul>`
    : '';

  // FAQ 只从上面已经写定的事实里取，避免编造未经验证的功能
  const faq = [
    {
      q: `${tool.name} 是免费的吗？`,
      a: `${tool.name} 是开源项目，采用 ${tool.license} 许可证，官方在线版可以免费使用，不需要为基本功能付费。ToolHub 只做收录与说明，不代管你的数据，也不提供账号或存储服务。`,
    },
    {
      q: `${tool.name} 适合什么场景？`,
      a: copy.scenes.length
        ? `最常见的是这几种：${copy.scenes.join('；')}。判断标准很简单——如果你现在正为了这件事装一个几百 MB 的桌面软件，先用它试一次。`
        : `${tool.desc}。适合临时处理、不想安装桌面软件的场景。`,
    },
    {
      q: `它和 ToolHub 的本地工具有什么区别？`,
      a: `ToolHub 的本地工具把代码放在你的浏览器里执行（WebAssembly 或原生 JS），文件不经过服务器；${
        tool.name
      } 由项目作者维护，数据在其服务器或你的浏览器中处理，具体取决于项目实现，使用前建议先看对方的数据政策。需要「绝对不上传」时可以改用站内同类工具。`,
    },
    {
      q: `用 ${tool.name} 有什么限制？`,
      a: copy.caveat,
    },
  ];

  const body =
    `<h2>它解决什么问题</h2><p>${copy.intro}</p>` +
    (tool.blurb ? `<p>${tool.blurb}</p>` : '') +
    // 数据边界上界面。构建期 v3.17 起就校验了 runtime/privacy/privacyNote，
    // 但之前没渲染出来——这正是「0 字节上传」口径能站住的前提。
    // 「怎么用上」必须按 runtime 说实话：把 desktop / selfhost 也叫「在线直达」，
    // 就是把 v3.17 刚分开的 LocalSend（要装客户端）、Stirling-PDF（要自己部署）
    // 又混回「打开网页就能用」，等于白分。
    (() => {
      const rtLabel = { web: '网页版', desktop: '桌面应用', selfhost: '可自托管', cli: '命令行', extension: '编辑器扩展', mobile: '手机应用' }[tool.runtime] || tool.runtime;
      const accessLabel = { web: '在线直达', extension: '编辑器扩展', desktop: '需安装客户端', cli: '需安装命令行', mobile: '需安装 App', selfhost: '需自行部署' }[tool.runtime] || '官网';
      // v3.25：「需 API Key」与「跑在哪」是两个维度，硬压成一个徽标就会丢掉事实
      // （Cline 是装在编辑器里的本地程序，但仍要你自备模型凭据）。所以位置一个徽标、
      // Key 一个徽标，可以同时出现。
      const keyLabel = tool.keyRequired === true ? ' · 需 API Key' : '';
      const pvLabel = PRIVACY_LABEL[tool.privacy] || '未核实';
      // local 时保留作者写的 privacyNote；没有才退到一句按 runtime 区分的话——
      // 桌面应用不可能「在浏览器内完成」，照抄那句话就是新的口径错误。
      const localNote =
        tool.runtime === 'web'
          ? '在浏览器内完成，内容不上传（可以有网络请求，但请求里不含你的数据）。'
          : '处理只在本机完成，内容不上传第三方服务器。';
      const pvNote = tool.privacyNote || (tool.privacy === 'local' ? localNote : tool.privacy === 'p2p' ? '内容在两台设备之间直传，不经站点服务器。' : '');
      // v3.21：把「这条边界凭什么成立」也写在页面上。不写的话，读者只能假设它是对的——
      // 而 v3.17 那批 62 条的 privacy 其实是批量推断的，一条都没人打开页面看过。
      // 这一行是整个「0 字节上传服务器」主张的成本明细：有多少条是真的核过的。
      const bnd = (tool.evidence || {}).boundary || {};
      const lnk = (tool.evidence || {}).link || {};
      const bndTxt =
        bnd.method === 'manual'
          ? `已核实（${bnd.at}，${escAttr(bnd.by || '')}）`
          : bnd.method === 'inferred'
            ? `按机制推断，尚未逐页核实（${bnd.at}）`
            : `取自上游清单，尚未核实（${bnd.at}）`;
      const lnkTxt = tool.linkStatus === 'dead' ? '探活返回 404，可能已失效' : lnk.at ? (lnk.method === 'manual' ? `${lnk.at} 人工打开正常` : `${lnk.at} 探活正常`) : '尚未探活';
      return (
        `<h2>数据边界</h2>` +
        `<p>怎么用上：${accessLabel}${keyLabel}（${rtLabel}，官网 ${host}）</p>` +
        `<p>数据边界：<b>${pvLabel}</b>${pvNote ? ` —— ${pvNote}` : ''}</p>` +
        // v3.25：AI 工具单独回答一句「提示词会去哪里」。上面那句 privacy 说「传不传」，
        // 这句说「传给谁」——接本地模型和填厂商 Key 是两种完全不同的后果，
        // 只写「看用法」等于什么都没说。
        (tool.promptNote ? `<h2>你的提示词会去哪里</h2><p>${tool.promptNote}</p>` : '') +
        `<p class="evi">证据：边界${bndTxt} · 链接 ${lnkTxt}</p>` +
        `<p>跳转到对方站点后，适用对方的隐私政策，ToolHub 无法控制也不负责。敏感数据请先看<a href="/privacy/">隐私说明</a>。</p>`
      );
    })() +
    (sceneList ? `<h2>三个典型使用场景</h2>${sceneList}` : '') +
    (pairParas ? `<h2>和 ToolHub 本地工具怎么配合</h2>${pairParas}` : '') +
    (sibList ? `<h2>同类可替代方案</h2>${sibList}` : '') +
    `<h2>使用时要注意什么</h2><p>${copy.caveat}</p>` +
    `<h2>常见问题</h2>${faq.map((f) => `<h3>${f.q}</h3><p>${f.a}</p>`).join('')}` +
    `<h2>相关阅读</h2><ul>` +
    `${
      kinList ||
      `<li><a href="/">ToolHub 全部 ${TOTAL_TOOLS} 个工具</a> —— ${tools.length} 个在浏览器本地执行，数据不上传，其余为目录直达</li>`
    }` +
    `<li><a href="${CAT_QUERY(tool.category)}">全部${tool.category}类工具</a> —— 按分类筛选，含本地执行与目录直达</li>` +
    `${topicLinks.map((l) => `<li><a href="${l.href}">${l.label}</a> —— 专题工具包</li>`).join('')}` +
    `${evalLinks.map((l) => `<li><a href="${l.href}">${l.label}</a> —— 横评对比</li>`).join('')}` +
    `${siblings.length ? `<li><a href="/tools/${siblings[0].id}/">${siblings[0].name}</a> —— 同类别另一个选择</li>` : ''}` +
    `</ul>`;

  const extra =
    body +
    `<p>项目来源：${tool.source} · License: ${tool.license} · 分类：${linkTo(tool.id) === tool.id ? tool.category : `<a href="${CAT_QUERY(tool.category)}">${tool.category}</a>`}</p>` +
    `<p>官网地址：<a href="${tool.url}" target="_blank" rel="noopener">${tool.url}</a>（新标签页打开 ${host}）</p>` +
    `<p>说明：本页是 ToolHub 对该开源项目的整理与推荐，工具由项目作者维护，版权与数据归原作者所有。官网无法访问时可能是临时故障或网络限制。</p>` +
    `<p><a href="/">← 返回 ToolHub 全部工具</a></p>`;

  // 正文长度守卫：低于 400 字说明文案没写够，直接让构建报出来
  const words = plain(body).replace(/\s+/g, '').length;
  if (words < 400) shortCopy.push(`${tool.id}(${words})`);

  const jsonld = {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: tool.name,
    description: tool.desc,
    url,
    sameAs: tool.url,
    applicationCategory: 'WebApplication',
    operatingSystem: 'Any',
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'CNY' },
    license: tool.license,
  };
  const faqLd = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faq.map((f) => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: { '@type': 'Answer', text: f.a },
    })),
  };

  let html = fillMeta(tpl, {
    title,
    desc,
    url,
    botInject: `window.__TOOL__=${JSON.stringify(tool.id)};`,
    jsonld,
  });
  html = html.replace('</head>', `  <script type="application/ld+json">${JSON.stringify(faqLd)}</script>\n</head>`);
  html = html.replace('</head>', TOOL_CSS_LINK + '\n</head>');
  html = html.replace(
    /<main class="container"[^>]*>/,
    `<main class="container" id="main-content" tabindex="-1">${seoBlock({
      h1: `${tool.name} · 官方在线版`,
      desc: tool.desc,
      extra,
    })}`
  );
  writeFileSync(join(dir, 'index.html'), html, 'utf8');
  count++;
}
if (shortCopy.length) {
  console.log(`   ⚠️ 目录工具正文不足 400 字：${shortCopy.join('、')}`);
}

// 3) 静态页
const staticPages = [
  {
    path: 'ai',
    title: 'AI 中心 · 能在你机器上跑的 AI · ToolHub',
    desc: '两个站内 AI 工具（浏览器内置模型做摘要翻译改写、本机能跑多大模型）、四条路径对比、跑不动时怎么退。不上传、不注册。',
    h1: 'AI 中心',
    // v3.43：决策三卡与四路对照表的样式单独成片，首页不为它付字节
    extraCss: '/assets/style.ai.css',
    content: aiBody([...tools, ...dirTools]),
  },
  {
    // v3.43：能力矩阵。唯一做静态表的地方——能力属性按季度变化，能在页面上标日期就还站得住。
    path: 'ai/matrix',
    title: 'AI 能力矩阵 · 谁支持 MCP、能不能本地跑、要不要自带 Key · ToolHub',
    desc: MATRIX_LEAD,
    h1: 'AI 能力矩阵',
    extraCss: '/assets/style.ai.css',
    pri: '0.7',
    content: matrixBody(MATRIX, TODAY),
  },
  {
    // v3.44：按任务 × 敏感度查「在哪跑」。第一列是任务不是产品——按产品排的表最后都只会说「都行」。
    path: 'ai/where',
    title: '这件事该在哪跑 · 按任务与数据敏感度查 · ToolHub',
    desc: WHERE_LEAD,
    h1: '这件事该在哪跑',
    extraCss: '/assets/style.ai.css',
    pri: '0.7',
    content: whereBody(),
  },
  {
    // v3.44：成本。不抄价格表——只给公式、三个反直觉点、换算器与官方入口。
    path: 'ai/cost',
    title: 'AI 要花多少钱 · 成本公式、三个反直觉点与换算器 · ToolHub',
    desc: COST_LEAD,
    h1: 'AI 要花多少钱',
    extraCss: '/assets/style.ai.css',
    pri: '0.6',
    content: costBody(),
  },
  {
    // v3.45：教程索引。它不写新正文，只把已有的篇目按任务重排一遍——
    // 所以「内容腐坏」的风险不是文案，是 slug 失效与篇目漏收（构建期两条闸门）。
    path: 'ai/how',
    title: 'AI 教程 · 按任务找，不按工具名 · ToolHub',
    desc: HOW_LEAD,
    h1: 'AI 教程：按任务找',
    extraCss: '/assets/style.ai.css',
    pri: '0.7',
    content: howBody(GUIDES),
  },
  {
    // v3.46：每周精选。与 /guides/、/resources/ 的区别在时间——那两页是目录（有多少算多少），
    // 这一页是编辑动作（一期五个，凑不够就不发）。
    path: 'picks',
    title: '每周精选 · 一期五个，攒够才发 · ToolHub',
    desc: PICKS_LEAD,
    h1: '每周精选',
    extraCss: '/assets/style.picks.css',
    pri: '0.7',
    content: picksBody(PICKS),
  },
  {
    // v3.48：优惠库。与 /picks/ 的区别在来源——那边是本站自己攒的编辑动作，这边是外部聚合库的
    // 整份快照（照原样搬，不改数字、不改标签）。所以正文第一屏先给计数与「来源不是官方页」的声明。
    path: 'deals',
    title: '优惠库 · 免费额度、试用、开户奖励与入金任务（标核实状态） · ToolHub',
    desc: DEALS_LEAD,
    h1: '优惠库',
    extraCss: '/assets/style.deals.css',
    pri: '0.7',
    content: dealsBody(DEALS, DEALS_NOW),
  },
  {
    path: 'about',
    title: '关于 ToolHub · 开源工具平台',
    desc: 'ToolHub 把 GitHub 上优质开源工具变成打开即用的在线工具，本地执行保护隐私，无需安装注册。',
    h1: '关于 ToolHub',
    content:
      '<h2>为什么做这个平台</h2><p>GitHub 上有大量优秀的开源小工具，但要用起来得装环境、敲命令。ToolHub 把它们做成了打开网页就能用的形态。</p>' +
      '<h2>与普通在线工具站的区别</h2><p>普通工具站把你的数据传到它的服务器；ToolHub 的本地工具在浏览器内用 WebAssembly 执行，服务端全程不接触你的输入。</p>' +
      '<h2>数据与运营</h2><p>本站不卖数据、不投广告、不加载第三方统计脚本。为了知道哪些工具真的有人用、卡在哪一步，v3.36 起用自己的接口记录少量访问事件：页面路径、事件名、本机随机号、时间戳，不记录你在工具里填的任何内容，保留 90 天。完整口径与关闭方式见<a href="/privacy/">隐私说明</a>。</p>',
  },
  {
    path: 'batch',
    title: '批量处理图片 · 限制边长、统一格式、打包下载 · ToolHub',
    desc: '一次拖入多张图片，统一限制最大边长、转 WebP/JPEG、压缩质量，最后打包成一个 zip。全部在浏览器内完成，图片不上传。',
    h1: '批量处理图片',
    extraCss: '/assets/style.batch.css',
    content:
      '<h2>它解决什么问题</h2><p>单张处理十几张截图是重复劳动：打开工具、选一张、下载、再来一张。批量模式把这些合成一步——先统一边长与格式，再按统一质量编码，最后打包成一个压缩包下载。</p>' +
      '<h2>与站内单图工具的关系</h2><p>批量页用的是同一套浏览器 canvas 编码管线，与「图片压缩」「图片改尺寸」「图片格式转换」一致；区别是一次处理多个文件并直接打包，适合成批的截图、相机照片与素材整理。</p>' +
      '<h2>隐私</h2><p>所有图片在浏览器内存中解码与编码，不上传、不写入本地磁盘，处理完即随页面释放。断网也可使用（缓存过离线包之后）。</p>' +
      '<h2>已知边界</h2><p>PNG 是无损格式，质量参数对它无效；转 JPEG 会丢失透明背景；一次处理几十张大图会占用较多内存，建议分批。</p>',
  },
  {
    path: 'my',
    title: '我的数据 · 收藏、最近与本机使用记录都在哪 · ToolHub',
    desc: 'ToolHub 没有账号也没有后端数据库：收藏、最近使用、运行次数都只存在这台设备的浏览器里。这一页逐项列出每个存储键存了什么、占多少、怎么单独删，也能按类清除。',
    h1: '我的数据',
    extraCss: '/assets/style.my.css',
    content:
      '<h2>这里能看到什么</h2><p>收藏了哪些工具、最近打开过什么、每个工具在本机跑过几次、跑成与跑挂的记录，以及这些数据在浏览器里分别占了多少空间。全部只存在这台设备，换设备不会同步，也没有「导出到另一台机器」这种功能——因为从来没有离开过这台机器。</p>' +
      '<h2>删得掉，才算你的</h2><p>只给一个「清除全部站点数据」的按钮，实际给出的选择是「全留」或者「全丢」；人一旦怕丢，就会选全留。所以这一页按类拆开：偏好设置、我的工具、本机统计、输入草稿，各删各的，也可以只删其中一条。</p>' +
      '<h2>显示的是实测值</h2><p>表格里的条数与占用是当场量的，不是抄配置里的上限。「最多 200 条」是规则，「现在 37 条」才是事实；两者对不上说明代码有问题，这种事应该被看见，而不是被一句上限盖住。</p>' +
      '<h2>「用过 N 个」是怎么算的</h2><p>不另存一份「成就」——那样就多了一份你不知道的数据。这个数字当场从运行记录里数：<b>只有成功跑完一次才算用过</b>，打开页面看一眼就退出不算。所以它会自己变小：清掉本机统计，进度就归零；工具下架了，分母也跟着变。分母只算在这个站里执行的工具，目录里的外链是别人的站点，跑没跑完我们无从得知，不该混进来。每天换三个「还没试过」的，是怕你只反复用顺手的那几个；这不影响任何排序，站里也没有广告位。</p>' +
      '<h2>自定义集合</h2><p>把「发一篇文章要用的那几个工具」存成一组，下次不必翻目录。集合只记录工具 id，不保存任何工具的输入输出，也不把几个工具串成流程——那是下一版的事，这一版先解决「找得到」。</p>' +
      '<h2>不存在的部分</h2><p>没有账号，没有登录，没有云端备份。所以也没有「找回」——清掉就是清掉。这一页把这句话摆在按钮旁边，而不是藏在隐私政策第三段。</p>' +
      '<h2>关注更新</h2><p>这个站又加了什么？<a href="/feed.xml">RSS 订阅</a> 里是新加的工具与<a href="/picks/">每周精选</a>的期号，有更新就会动——没有邮件，也不用留地址。</p>',
  },
  {
    path: 'workflows',
    title: '工作流 · 把几个工具按顺序接起来 · ToolHub',
    desc: '六条固定流程：图片发布包（去元数据 → 限边长 → 转 WebP）、照片成 PDF、二维码嵌码、表格提列转 JSON、名单去重计数、Base64 还原 JSON。参数在构建期按工具清单逐项校验，全程在本机跑完，中间结果不落盘也不上传。',
    h1: '工作流',
    extraCss: '/assets/style.workflows.css',
    content:
      '<h2>它解决什么问题</h2><p>发布一张照片其实要连做三件事：删掉 GPS 与机型、把长边限到 1200、再压成 WebP。三件事各自都有工具，但每做一次就要开三次页面、下三次文件、再上传三次——把顺序丢给了人的记性。工作流把这三步写死成一条链，你只选一次图。</p>' +
      '<h2>为什么只有这六条</h2><p>判断标准只有一条：<b>少一步就不成立</b>。单看「图片压缩」谁都能单开一页做，但连着做才是发布前真正要的那件事；单看「CSV 转 JSON」也只是个小工具，可「先挑出要的列、再转成 JSON」才是接口真能用的结果。凑数的流程只会把这一页变成另一个工具列表。现在六条，按场景分三组：图片（发布包、照片成 PDF、二维码嵌码）、数据（表格提列转 JSON）、文本（名单去重计数、Base64 还原 JSON）。</p>' +
      '<h2>参数与接线写在哪</h2><p>在 <code>workflows/workflows.json</code> 里，只写「哪几个工具、什么顺序、参数是什么、谁接谁」，不写执行代码。构建期由 <code>check-workflows.mjs</code> 按每个工具自己的 manifest 逐项校验：选项是否存在、数值是否落在上下限内、每个输入是不是都有确定的值、第一步吃不吃得下入口收的类型。工具改了表单而流程没跟着改，构建就会失败，不会等到用户点「运行」才炸。</p>' +
      '<h2>中间结果去哪了</h2><p>只在当前页面的内存里：不上传、不落盘、没有任务 id，关掉页面即释放。所以也没有「历史记录」——不是没做，是本来就不该有。</p>' +
      '<h2>失败会怎样</h2><p>停在那一步，把工具自己的原话说出来，并且不继续往下跑。半成品接下去往往不会报错，只会产出一个看起来正常、内容不对的结果——那比报错更难发现。</p>',
  },
  {
    path: 'offline',
    title: '离线包与安装 · 断网也能用的在线工具 · ToolHub',
    desc: '把 ToolHub 的本地工具全部缓存到浏览器：断网、飞行模式、内网隔离环境都能继续用，也可以安装到桌面像本地应用一样打开。',
    h1: '离线包与安装',
    extraCss: '/assets/style.offline.css',
    // 真实数字要等 sw.js 生成后才知道（它要统计刚写出的 /offline/ 页），先占位、末尾回填
    offlineMeta: true,
    content:
      '<h2>为什么需要离线包</h2><p>「本地执行」已经保证输入不上传，但页面本身还要从服务器取。离线包把全部本地工具页与执行脚本缓存进浏览器，于是断网、飞行模式、隔离内网里都能照常打开并运算——此时它才真正等同于一个装在电脑上的工具。</p>' +
      '<h2>两个概念别混淆</h2><p>安装成应用（PWA）只解决「从桌面图标直接打开」；离线包解决「没有网络也能打开」。两者独立：不安装也能离线，装了应用但没缓存离线包，断网时仍然打不开具体工具页。</p>' +
      '<h2>包含与不包含</h2><p>包含首页、全部分类页、全部本地工具页与其执行脚本、界面样式与脚本、工具注册表与多语言文件。不包含第三方官网（目录工具属于他人站点），也不包含 Python 运行时——它 13MB 起、还有可选的数据科学包，会在第一次使用 Python 工具时单独下载并缓存，不拖慢装包。</p>' +
      '<h2>更新机制</h2><p>页面导航采用「缓存优先 + 后台更新」：先给你秒开的旧版本，同时在后台取新版本存入缓存，下次打开即为新版。注册表与界面脚本采用「网络优先」，因此新增工具、调整文案在部署后立即生效，不需要等缓存过期。</p>' +
      '<h2>如何验证真的离线可用</h2><p>点「下载离线包」等进度走完，然后在开发者工具 Network 面板切成 Offline（或直接关掉 Wi-Fi）刷新页面，本地工具应照常打开与计算；此时 Network 面板不应出现任何失败的上传请求——因为本来就没有上传接口。</p>',
  },
  {
    path: 'privacy',
    title: '隐私说明 · 你的输入不会离开这台设备 · ToolHub',
    desc: 'ToolHub 的数据流向逐条说明：本地工具在浏览器内执行、不接收文件与输入；浏览器里存了什么、如何清除；访问统计记了哪四个字段、保留多久、怎么关。',
    h1: '隐私说明',
    content:
      '<h2>一句话结论</h2><p>本地工具的<b>文件</b>输入不上传、不落盘，在浏览器内存里处理完即随页面释放；<b>文本</b>类输入会留一份 ≤4 KB 的草稿在你自己的浏览器里（刷新后能接着填），文件永远不进存储。本站没有接收文件与输入内容的接口——发给服务器的只有静态资源请求和访问统计（下面第三节逐项列出）。</p>' +
      '<h2>三类工具，三种数据流向</h2><p>本地执行类工具（含 Pyodide 驱动的 Python 工具）全部在浏览器内完成，服务端不接触输入；目录类工具是第三方开源项目的官方在线版，点击「打开官网」后进入对方站点，适用对方的隐私政策；还有一类是<b>点对点直传</b>（PairDrop、LocalSend、FilePizza），文件从你的设备直接发到另一台设备，不经过站点服务器——但它确实离开了这台机器，所以不归入「本机处理」。</p>' +
      '<p>每个外链工具的详情页都标了数据边界，并写明这条标注<b>凭什么成立</b>：是人工打开页面核过的、按产品机制推断的、还是照抄上游清单的。三种说法的可信度不同，页面不会把它们混成一句「已核实」——写「尚未核实」的条目一样可以点开用，只是你得自己看一眼对方的隐私政策。</p>' +
      '<h2>浏览器里存了什么</h2><p>只有本地偏好与草稿，没有文件。完整键名清单：</p>' +
      renderKeyTable() +
      '<p>外加 Service Worker 缓存（离线包），可在<a href="/offline/">离线说明</a>里查看与清理。</p>' +
      '<p>这些数据不会上传，也不会跨设备同步。<a href="/my/">「我的数据」页</a>把每一条实际占多少、怎么单独删逐项列了出来，也能按类一次清除。</p>' +
      '<p>这张表不是手写的：它由 <code>assets/lib/store-keys.js</code> 的键清单渲染，构建期与站内跳转后的重渲染调的是同一个函数；<code>verify.mjs</code> 另有闸门核对「清单 / 代码里真实读写的键 / 这张表」三者一一对应，漏一个就构建失败。</p>' +
      '<h2>访问统计</h2><p>本站<b>不加载任何第三方统计脚本</b>。访问统计由本站自己的一个接口完成，只存四个字段：<b>页面路径、事件名</b>（打开页面 / 打开工具 / 跑完一次 / 点结果操作）、<b>本机随机号</b>、<b>时间戳</b>，外加一个<b>国家级地区码</b>（由 CDN 提供，只到国家，不含城市）。不存 IP、不存浏览器标识、不存来源页、不存你在工具里填的任何内容，也不使用 Cookie。保留 90 天，到期删除。</p>' +
      '<p>本机随机号是首次访问时随机生成的 16 位串，存在你自己的浏览器里（下面那张表里的「本机随机访客号」），换设备或删掉都会变成另一个号——我们无法用它认出你是谁。</p>' +
      '<p>三种情况一律不发：你在「我的数据」页关掉统计、浏览器发出 Do Not Track、设备断网。</p>' +
      '<h2>加密分享</h2><p>分享结果时可选择加密：内容经 AES-GCM 在本地加密后放入链接的井号片段，该片段不会随请求发送到服务器，因此服务器与 CDN 日志中不会出现明文。设置口令时，拿到链接的人还需口令才能解开。</p>' +
      '<h2>如何自行验证</h2><p>打开开发者工具的 Network 面板运行任意本地工具，不会出现上传请求；缓存过离线包后断网刷新，本地工具仍可使用。</p>',
  },
  {
    path: 'submit',
    title: '投稿 · 资源、工具、教程与测评 · ToolHub',
    desc: '四类内容都能投，门槛各不相同：资源填完当场校验并查重，工具用生成器直接产出可提交的工具包，教程要自己先跑通一遍，测评只收选题与纠错。全程在浏览器内完成，不上传任何数据。',
    h1: '投稿',
    extraCss: '/assets/style.submit.css',
    content:
      '<h2>四类内容，四种门槛</h2><p>资源填完当场校验并查重；工具要能在浏览器里跑起来；教程必须作者自己先跑通一遍；测评只收选题与事实纠正，不收正文。门槛不同是因为内容的可验证程度不同——资源的七个字段全部能自动校验，而一篇测评的结论无法由外部投稿保证。</p>' +
      '<h2>资源怎么投</h2><p>在页面上的表单里填来源、网址、协议与数据流向，粘完网址即提示是否已收录。合规内容一键生成预填好的提交链接，同时可导出 JSON，维护者审完直接并入数据。</p>' +
      '<h2>工具怎么投</h2><p>ToolHub 的工具由 Manifest 驱动，新增一个工具只需要三样东西：<code>tool.json</code>（身份与收录信息）、<code>run.js</code>（表单清单 + 执行函数）、以及一份长尾正文。页面上的生成器会把这些骨架直接生成为可下载的压缩包，同时用与构建期相同的规范做校验。</p>' +
      '<h2>接入约定</h2><p>执行函数返回 <code>{ html, text, files }</code>；<b>禁止任何网络请求</b>（fetch / XHR / WebSocket / sendBeacon），本地工具必须断网可跑；单个体积不超过 200KB。违反约定的清单会在构建阶段被拒绝，不会流到线上。</p>' +
      '<h2>本地验收</h2><p>把工具目录放进仓库后，依次运行 <code>node scripts/lint-tools.mjs &lt;id&gt;</code>、<code>node scripts/build-pages.mjs</code>、<code>node scripts/verify.mjs</code>，三条都通过就可以提交 PR。</p>',
  },
  {
    path: 'compare',
    title: '工具对比 · ToolHub',
    desc: '把同类开源工具放在一起对比：数据是否上传、能否离线、是否需要注册、开源协议与来源，帮你在几个相似工具里做选择。',
    h1: '工具对比',
    extraCss: '/assets/style.compare.css',
    content:
      '<h2>为什么需要对比同类工具</h2><p>同一个需求往往有好几个工具可选，差别在于数据处理方式、是否要装环境、协议与维护状况。把关键属性并排放，比逐个打开试要快得多。</p>' +
      '<h2>对比维度</h2><p>运行方式（浏览器内执行 / 第三方官网）、数据流向（是否上传）、离线可用性、是否需要注册、输入输出、开源协议与来源。</p>',
  },
  {
    path: 'feedback',
    title: '意见反馈与工具需求 · ToolHub',
    desc: '反馈使用问题、提交工具需求，帮助 ToolHub 变得更好用。',
    h1: '意见反馈与工具需求',
    content:
      '<h2>你可以反馈什么</h2><p>工具报错、想加的功能、希望收录的开源项目、界面与文案问题，都欢迎。</p>' +
      '<h2>怎么反馈</h2><p>首选 <a href="https://github.com/guyang1943/toolhub/issues/new/choose" target="_blank" rel="noopener">GitHub Issues</a>（选对应模板提交，带上复现步骤，站长会直接看到）。我们会把高频需求排进开发计划。</p>' +
      '<h2>反馈模板（复制可用）</h2><pre>【类型】报错 / 新功能 / 收录建议 / 文案问题\n【工具】（哪个工具的页面，如 /tools/json-format/）\n【现象】（发生了什么；期望发生什么）\n【复现步骤】1. 2. 3.\n【环境】浏览器版本 / 手机或电脑 / 是否离线包</pre>',
  },
];

for (const p of staticPages) {
  const dir = join(root, p.path);
  mkdirSync(dir, { recursive: true });
  const url = `${BASE}/${p.path}/`;
  let html = fillMeta(tpl, {
    title: p.title,
    desc: p.desc,
    url,
    botInject:
      `window.__PAGE__=${JSON.stringify(p.path)};` +
      (p.offlineMeta ? 'window.__OFFLINE_META__={"version":"__SW_VERSION__","files":__SW_FILES__,"bytes":__SW_BYTES__};' : ''),
    jsonld: { '@context': 'https://schema.org', '@type': 'WebPage', name: p.title, description: p.desc, url },
  });
  // 页面分片 CSS：批量 / 离线 / 提交三页各自带一份，首页不为它们付样式体积
  if (p.extraCss) html = html.replace('</head>', `  <link rel="stylesheet" href="${p.extraCss}" />\n</head>`);
  html = html.replace(
    /<main class="container"[^>]*>/,
    `<main class="container" id="main-content" tabindex="-1">${seoBlock({ h1: p.h1, desc: p.desc, extra: p.content })}`
  );
  writeFileSync(join(dir, 'index.html'), html, 'utf8');
  count++;
}

// 3.5) 资源库：索引页 + 各合集页
{
  const dir = join(root, 'resources');
  mkdirSync(dir, { recursive: true });
  const url = `${BASE}/resources/`;
  const list = resources.collections
    .map((c) => `<h2>${c.title}</h2><p>${c.desc}</p><p><a href="/resources/${c.slug}/">查看 ${c.items.length} 个来源 →</a></p>`)
    .join('');
  let html = fillMeta(tpl, {
    title: '资源库 · 免费可用的设计素材与开发资源 · ToolHub',
    desc: '精选免费可用的资源：图标库、免费商用字体、配色方案与调色板，每条标注授权方式与来源站点。',
    url,
    botInject: `window.__PAGE__='resources';`,
    jsonld: { '@context': 'https://schema.org', '@type': 'CollectionPage', name: 'ToolHub 资源库', description: '免费可用的设计素材与开发资源合集', url },
  });
  html = html.replace(
    /<main class="container"[^>]*>/,
    `<main class="container" id="main-content" tabindex="-1">${seoBlock({ h1: '资源库', desc: '精选免费可用的资源：图标库、免费商用字体、配色方案。与工具的区别是——工具用来做事，资源用来拿来用。', extra: list + `<p>${resources.policy}</p><p><a href="/">← 返回 ToolHub 全部工具</a></p>` })}`
  );
  writeFileSync(join(dir, 'index.html'), html, 'utf8');
  count++;

  for (const c of resources.collections) {
    const cdir = join(root, 'resources', c.slug);
    mkdirSync(cdir, { recursive: true });
    const curl = `${BASE}/resources/${c.slug}/`;
    const items = c.items
      .map((it) => `<h3>${it.name}</h3><p>${it.note}</p><p>授权：${it.license} · 来源：${it.source} · <a href="${it.url}" target="_blank" rel="noopener">访问 ↗</a></p>`)
      .join('');
    let chtml = fillMeta(tpl, {
      title: `${c.title} · 资源库 · ToolHub`,
      desc: c.desc,
      url: curl,
      botInject: `window.__RES__=${JSON.stringify(c.slug)};`,
      jsonld: {
        '@context': 'https://schema.org',
        '@type': 'ItemList',
        name: c.title,
        description: c.desc,
        url: curl,
        numberOfItems: c.items.length,
        itemListElement: c.items.map((it, i) => ({
          '@type': 'ListItem',
          position: i + 1,
          name: it.name,
          url: it.url,
        })),
      },
    });
    chtml = chtml.replace(
      /<main class="container"[^>]*>/,
      `<main class="container" id="main-content" tabindex="-1">${seoBlock({
        h1: `${c.title}`,
        desc: c.desc,
        extra:
          `<h2>合集导语</h2><p>${c.intro}</p>` +
          (c.choices?.length ? `<h2>怎么选</h2><ul>${c.choices.map((x) => `<li>${x}</li>`).join('')}</ul>` : '') +
          `<h2>全部来源</h2>${items}` +
          `<p>${resources.policy}</p><p><a href="/resources/">← 返回资源库</a></p>`,
      })}`
    );
    writeFileSync(join(cdir, 'index.html'), chtml, 'utf8');
    count++;
  }
}

// 3.5c) 工具分类页：/categories/ 总览 + 每个分类一页（v3.13）
// 之前分类只是首页的一个筛选参数（/?cat=图片），三个问题绕不过去：
//   1) 搜索结果里没有落地页，长尾词「图片压缩工具」没有可排名的 URL；
//   2) 别的站点想链过来，只能链到「首页 + 一个筛选状态」；
//   3) 用户点分类后仍停留在首页，不知道自己在哪，也没有办法把这一屏分享出去。
// 所以给它独立 URL + 自有正文（场景、挑选建议、常见问题），并进 sitemap。
{
  const allTools = [...tools.map((t) => ({ ...t, isLocal: t.runtime !== 'link' })), ...dirTools.map((t) => ({ ...t, isLocal: false }))];
  // 列表里的短标签，必须与 assets/content-pages.js 的 RUNS_SHORT 一致：
  // 静态首帧与 JS 重渲染是两份实现，写岔了就会出现「在线 · 本机处理」这种自相矛盾——
  // 桌面工具在首帧被标成在线，正是 v3.17 纠正过、v3.25 又强调过的那种口径错误。
  const RUNS_SHORT = { web: '在线', desktop: '客户端', selfhost: '自部署', cli: '命令行', extension: '扩展', mobile: 'App' };
  const catsDir = join(root, 'categories');
  mkdirSync(catsDir, { recursive: true });

  // 分类 -> 工具，构建期算一次，总览页与详情页共用
  const byCat = new Map(CATS.map((c) => [c.name, allTools.filter((t) => t.category === c.name)]));
  // 分类 -> 相关专题（专题里至少引用了 2 个该分类的工具才算相关，1 个是巧合）
  const topicsOfCat = (name) =>
    topics.topics.filter((tp) => tp.tools.filter((id) => byCat.get(name).some((t) => t.id === id)).length >= 2);

  const toolRow = (t, i) => `<a class="fl-row" href="/tools/${t.id}/">
        <span class="rank">${String(i + 1).padStart(2, '0')}</span>
        <div class="f-body"><div class="f-name">${t.name}</div><div class="f-desc">${t.desc}</div></div>
        <span class="f-meta">${t.isLocal ? '本地' : `${RUNS_SHORT[t.runtime] || RUNS_SHORT.web}${t.keyRequired ? ' · 需 Key' : ''}`}</span>
      </a>`;

  const catChips = (active) =>
    CATS.map((c) => `<a class="chip${c.name === active ? ' active' : ''}" href="${CAT_URL(c.name)}">${c.name}</a>`).join('');

  // --- 总览页 ---
  {
    const url = `${BASE}/categories/`;
    const rows = CATS.map((c, i) => {
      const xs = byCat.get(c.name);
      const nLocal = xs.filter((t) => t.isLocal).length;
      return `<a class="fl-row" href="${CAT_URL(c.name)}">
        <span class="rank">${String(i + 1).padStart(2, '0')}</span>
        <div class="f-body"><div class="f-name">${c.title}</div><div class="f-desc">${c.tagline}</div></div>
        <span class="f-meta">${nLocal} 本地 / ${xs.length - nLocal} 在线</span>
      </a>`;
    }).join('');
    let html = fillMeta(tpl, {
      title: '工具分类 · 按用途浏览全部开源工具 · ToolHub',
      desc: '按用途浏览：文本、图片、文档、数据、开发、设计、音视频、效率、网络。每个分类都标出哪些工具在浏览器内执行、哪些跳转官方在线版。',
      url,
      botInject: `window.__PAGE__='categories';`,
      jsonld: {
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: 'ToolHub 工具分类',
        url,
        hasPart: CATS.map((c) => ({ '@type': 'CollectionPage', name: c.title, url: `${BASE}${CAT_URL(c.name)}` })),
      },
    });
    html = html.replace(
      /<main class="container"[^>]*>/,
      `<main class="container" id="main-content" tabindex="-1">${seoBlock({
        h1: '工具分类',
        desc: `按用途把 ${TOTAL_TOOLS} 个工具分成 ${CATS.length} 类。每个分类页里都写清楚了它的典型场景、本地执行与在线版的区别，以及挑选时该看哪几项。`,
        extra: rows + '<p><a href="/">← 返回首页</a></p>',
      })}`
    );
    writeFileSync(join(catsDir, 'index.html'), html, 'utf8');
    // SPA 用的轻量索引：只有列表页要的四个字段。不带 intro/faq，那部分进单类 JSON。
    writeFileSync(
      join(catsDir, 'index.json'),
      JSON.stringify({ categories: CATS.map((c) => ({ name: c.name, slug: c.slug, icon: c.icon, title: c.title, tagline: c.tagline })) }),
      'utf8'
    );
    count++;
  }

  // --- 每个分类 ---
  for (const c of CATS) {
    const dir = join(catsDir, c.slug);
    mkdirSync(dir, { recursive: true });
    const curl = `${BASE}/categories/${c.slug}/`;
    const xs = byCat.get(c.name);
    const localXs = xs.filter((t) => t.isLocal);
    const linkXs = xs.filter((t) => !t.isLocal);
    const relTopics = topicsOfCat(c.name);
    const desc = c.tagline.replace(/"/g, '&quot;');

    const body =
      `<div class="crumb" style="margin-bottom:10px"><a href="/categories/">工具分类</a> / ${c.name}</div>` +
      `<div class="res-intro">${c.intro}</div>` +
      `<h2 class="res-group-title">适合这些场景</h2><ul>${c.scenarios.map((s) => `<li>${s}</li>`).join('')}</ul>` +
      (localXs.length
        ? `<h2 class="res-group-title">浏览器内执行 · ${localXs.length} 个</h2>${localXs.map((t, i) => toolRow(t, i)).join('')}`
        : '') +
      (linkXs.length
        ? `<h2 class="res-group-title">第三方官方在线版 · ${linkXs.length} 个</h2>${linkXs.map((t, i) => toolRow(t, i + localXs.length)).join('')}`
        : '') +
      `<h2 class="res-group-title">怎么挑</h2><ul>${c.howto.map((s) => `<li>${s}</li>`).join('')}</ul>` +
      `<h2 class="res-group-title">常见问题</h2>${c.faq
        .map((f) => `<div class="res-item"><div class="res-item-head"><b>${f.q}</b></div><div class="res-item-note">${f.a}</div></div>`)
        .join('')}` +
      (relTopics.length
        ? `<h2 class="res-group-title">相关专题</h2><div class="related-row">${relTopics
            .map((tp) => `<a class="related-chip" href="/topics/${tp.slug}/">${tp.title}</a>`)
            .join('')}</div>`
        : '') +
      `<h2 class="res-group-title">其他分类</h2><div class="chips">${catChips(c.name)}</div>` +
      `<div class="crumb" style="margin-top:24px"><a href="/categories/">← 全部分类</a> · <a href="/">返回首页</a></div>`;

    let html = fillMeta(tpl, {
      title: `${c.title} · ${xs.length} 个开源工具 · ToolHub`,
      desc,
      url: curl,
      botInject: `window.__CAT__=${JSON.stringify(c.slug)};`,
      jsonld: {
        '@context': 'https://schema.org',
        '@graph': [
          { '@type': 'CollectionPage', name: c.title, description: c.tagline, url: curl },
          {
            '@type': 'ItemList',
            name: `${c.name}工具`,
            numberOfItems: xs.length,
            itemListElement: xs.map((t, i) => ({
              '@type': 'ListItem',
              position: i + 1,
              name: t.name,
              url: `${BASE}/tools/${t.id}/`,
            })),
          },
          {
            '@type': 'BreadcrumbList',
            itemListElement: [
              { '@type': 'ListItem', position: 1, name: '首页', item: `${BASE}/` },
              { '@type': 'ListItem', position: 2, name: '工具分类', item: `${BASE}/categories/` },
              { '@type': 'ListItem', position: 3, name: c.title, item: curl },
            ],
          },
          {
            '@type': 'FAQPage',
            mainEntity: c.faq.map((f) => ({
              '@type': 'Question',
              name: f.q,
              acceptedAnswer: { '@type': 'Answer', text: f.a },
            })),
          },
        ],
      },
    });
    html = html.replace(/<main class="container"[^>]*>/, `<main class="container" id="main-content" tabindex="-1">${seoBlock({ h1: `${c.title}`, desc: c.tagline, extra: body })}`);
    writeFileSync(join(dir, 'index.html'), html, 'utf8');
    // SPA 接管时只取这一类的文案（~2 KB），不为另外八类买单
    writeFileSync(
      join(catsDir, c.slug + '.json'),
      JSON.stringify({
        name: c.name,
        slug: c.slug,
        icon: c.icon,
        title: c.title,
        tagline: c.tagline,
        intro: c.intro,
        scenarios: c.scenarios,
        howto: c.howto,
        faq: c.faq,
      }),
      'utf8'
    );
    count++;
  }
  console.log(`   ↻ 分类页：1 个总览 + ${CATS.length} 个分类（含场景/挑选/FAQ 正文）`);

// 3.5d 就放在 3.5c 这个块里面：它复用块内的 byCat / toolRow / catChips，不重算一遍分类映射。
// 分类页解决的是「按用途找」，这一页解决另外两件事：
//   1) 导航「工具」原来指回首页、首页入口卡只滚动到锚点——两个入口都没有自己的 URL，
//      用户点完还停在首页，也分享不出去；
//   2) 「就想从头看一遍全部工具」「把完整清单链给同事」这两种需求，首页那种带分页和
//      筛选状态的视图表达不了（分享出去带着别人的筛选条件）。
// 所以它是一份完整、稳定、可分享的清单：按分类分组，序号全局连续。
{
  const url = `${BASE}/tools/`;
  const groups = CATS.map((c) => ({ c, xs: byCat.get(c.name) })).filter((g) => g.xs.length);
  let seq = 0;
  // 顺手把显示顺序记下来给 ItemList 用：结构化数据的条目顺序应当和页面上看到的一致，
  // 另算一遍排序迟早会和渲染分叉。
  const ordered = [];
  const body = groups
    .map(({ c, xs }) => {
      const rows = xs
        .map((t) => {
          ordered.push(t);
          return toolRow(t, seq++);
        })
        .join('');
      return `<h2 class="res-group-title"><a href="${CAT_URL(c.name)}">${c.title}</a> · ${xs.length} 个</h2>${rows}`;
    })
    .join('');
  let html = fillMeta(tpl, {
    title: `全部工具 · ${TOTAL_TOOLS} 个开源工具 · ToolHub`,
    desc: `ToolHub 全部 ${TOTAL_TOOLS} 个工具，按用途分成 ${CATS.length} 类逐条列出。标「本地」的在浏览器里执行，文件不出你的电脑；标「在线」的跳转第三方官方站点。无需安装、无需注册。`,
    url,
    jsonld: {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'CollectionPage',
          name: '全部工具',
          url,
          description: `ToolHub 收录的 ${TOTAL_TOOLS} 个工具`,
          // 99 条完整清单不配 ItemList 是浪费：「开源工具大全」这类查询最认的就是它。
          // 分类页当时带了，这一页没有，属于补齐而不是新增能力。
          mainEntity: {
            '@type': 'ItemList',
            numberOfItems: ordered.length,
            itemListElement: ordered.map((t, i) => ({
              '@type': 'ListItem',
              position: i + 1,
              name: t.name,
              url: `${BASE}/tools/${t.id}/`,
            })),
          },
        },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: '首页', item: `${BASE}/` },
            { '@type': 'ListItem', position: 2, name: '全部工具', item: url },
          ],
        },
      ],
    },
  });
  html = html.replace(
    /<main class="container"[^>]*>/,
    `<main class="container" id="main-content" tabindex="-1">${seoBlock({
      h1: '全部工具',
      desc: `${TOTAL_TOOLS} 个工具，按用途分成 ${CATS.length} 类。想在浏览器里跑的，看标了「本地」的那些——文件不会离开你的电脑。`,
      extra:
        `<div class="chips">${catChips('')}</div>` +
        body +
        '<p><a href="/categories/">按分类浏览 →</a> · <a href="/">← 返回首页</a></p>',
    })}`
  );
  writeFileSync(join(root, 'tools', 'index.html'), html, 'utf8');
  count++;
  console.log(`   ↻ 全部工具页：${TOTAL_TOOLS} 个工具 / ${groups.length} 组`);
  }
}

// 3.5e) 教程：/guides/ 总览 + 每篇一页（v3.15；v3.16 从「折腾指南」改名「教程」）
// 这一层和 /tools/ 的分工必须写在脸上：工具是「点开就能用」，教程是「要走完一遍才算会」。
// 硬塞进工具清单的代价不是多一个条目，而是把「标本地=打开即用、文件不出电脑」的承诺稀释掉。
// 所以教程页的固定结构是：能做什么 → 为什么要折腾 → 开工前的门槛 → 步骤 → 翻车了怎么办 → 坑。
// 「翻车了怎么办」不是礼貌性章节：这类内容一旦省略回退路径，就是把人往不可逆的操作上推。
{
  const gDir = join(root, 'guides');
  mkdirSync(gDir, { recursive: true });
  const byId = new Map(tools.map((t) => [t.id, t]));
  const RISK = { low: { label: '低', cls: 'ok' }, mid: { label: '中', cls: 'warn' }, high: { label: '高', cls: 'danger' } };

  const guideRow = (g, i) =>
    `<a class="fl-row" href="/guides/${g.slug}/">
        <span class="rank">${String(i + 1).padStart(2, '0')}</span>
        <div class="f-body"><div class="f-name">${g.title}</div><div class="f-desc">${g.tagline}</div></div>
        <span class="f-meta">${g.difficulty} · ${g.minutes} 分钟</span>
      </a>`;

  // --- 总览页（v3.34：平铺 16 条 → 按读者意图分 5 类，每类一个锚点） ---
  {
    const url = `${BASE}/guides/`;
    const groups = groupGuides(GUIDES);
    const body =
      `<div class="res-intro">这里放的是「要先装、先配、先走一遍」才能用起来的东西：刷机、自建服务、把闲置硬件改成能干活的机器，也包括从零把一个网站发布上线。它们和工具清单不是一回事——工具是打开网页就能用，教程是给你一条走完有结果的路，所以每篇都写清楚前置条件、风险和翻车之后的回退办法。</div>` +
      guideNavHTML(groups) +
      groups
        .map(
          (c) =>
            `<h2 class="res-group-title" id="${guideAnchor(c.name)}">${c.name} · ${c.items.length} 篇</h2>` +
            `<p class="gcat-desc">${c.desc}</p>` +
            c.items.map(guideRow).join('')
        )
        .join('') +
      `<h2 class="res-group-title">这一类内容的三条纪律</h2>` +
      `<ul>` +
      `<li><b>先写前置条件。</b>芯片型号对不上、U 盘容量不够、没有网线——这些没写清楚，人会在第三步才发现白忙一场。</li>` +
      `<li><b>风险要写在动作前面。</b>「会覆盖原系统」这句话放在最后一段，等于没写。</li>` +
      `<li><b>必须有回退路径。</b>只讲怎么往前冲、不讲怎么退回来的教程，是在催人做不可逆的事。</li>` +
      `</ul>` +
      `<h2 class="res-group-title">还没写成教程的</h2>` +
      `<div class="res-intro">把网盘挂成本地盘（OpenList 一类自建服务）、把手机旧机器改成监控探头、把路由器刷成可装插件的系统——这些都在候选里。写成一篇的门槛是一样的：我自己得先跑通，并且能写清楚失败之后怎么办。</div>` +
      `<div class="crumb" style="margin-top:24px"><a href="/tools/">← 全部工具</a> · <a href="/">返回首页</a></div>`;

    let html = fillMeta(tpl, {
      title: `教程 · ${GUIDES.length} 篇 · ToolHub`,
      desc: '刷机、自建服务、把闲置硬件改成能干活的机器，也包括从零发布一个网站。每篇都写明前置条件、风险与翻车之后的回退办法——和「点开即用」的工具清单分开，是因为这两类东西的门槛完全不同。',
      url,
      botInject: `window.__PAGE__='guides';`,
      jsonld: {
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: 'ToolHub 教程',
        url,
        hasPart: GUIDES.map((g) => ({ '@type': 'TechArticle', name: g.title, url: `${BASE}/guides/${g.slug}/` })),
      },
    });
    html = html.replace(/<main class="container"[^>]*>/, `<main class="container" id="main-content" tabindex="-1">${seoBlock({ h1: '教程', desc: '要先装、先配、先走一遍才能用起来的东西', extra: body })}`);
    // 分类导航的样式只服务本页：直接写进 <head>，别让它进 style.css 让首页替它付字节。
    // SPA 路径靠 content-pages.js 的 ensureCss 现取（同一份文件，两个入口）。
    html = html.replace('</head>', `  <link rel="stylesheet" href="/assets/style.guides.css" />\n</head>`);
    writeFileSync(join(gDir, 'index.html'), html, 'utf8');
    // 总览的轻量索引：SPA 只取标题与三个数字，不为整篇正文买单
    writeFileSync(
      join(gDir, 'index.json'),
      JSON.stringify({
        guides: GUIDES.map((g) => ({
          slug: g.slug,
          icon: g.icon,
          title: g.title,
          tagline: g.tagline,
          difficulty: g.difficulty,
          minutes: g.minutes,
          // v3.34：分类给总览页分组与命令面板用；tools 让工具页能反查「用这个工具的教程」。
          // 两者都在这份只按需取的小索引里，不占首屏。
          category: g.category,
          tools: g.tools || [],
        })),
      }),
      'utf8'
    );
    count++;
  }

  // --- 每篇教程 ---
  for (const g of GUIDES) {
    const dir = join(gDir, g.slug);
    mkdirSync(dir, { recursive: true });
    const curl = `${BASE}/guides/${g.slug}/`;
    const risk = RISK[g.risk];
    const ans = (f) => f.a || f.body; // 早期条目用 a，新条目用 body，两种都收
    const desc = g.tagline.replace(/"/g, '&quot;');

    const meta =
      `<div class="guide-meta">` +
      `<span>难度 <b>${g.difficulty}</b></span>` +
      `<span>约 <b>${g.minutes}</b> 分钟</span>` +
      `<span class="gm-risk gm-${risk.cls}">风险 <b>${risk.label}</b></span>` +
      `<span>最后核对 <b>${g.lastChecked}</b></span>` +
      `</div>`;

    const lab = labOf(g);
    const body =
      `<div class="crumb" style="margin-bottom:10px"><a href="/guides/">教程</a> / ${g.title}</div>` +
      meta +
      (lab ? labHTML(lab) : '') +
      (g.risk === 'high' ? `<div class="guide-risk"><b>动手之前先看这段。</b>${g.riskNote}</div>` : '') +
      `<div class="res-intro">${g.intro}</div>` +
      `<h2 class="res-group-title">为什么值得折腾</h2><ul>${g.why.map((s) => `<li>${s}</li>`).join('')}</ul>` +
      `<h2 class="res-group-title">开工前要有的</h2><ul>${g.prereqs.map((s) => `<li>${s}</li>`).join('')}</ul>` +
      `<h2 class="res-group-title">步骤</h2><ol class="guide-steps">${g.steps
        .map((s) => `<li><b>${s.title}</b>${guideText(s.body)}</li>`)
        .join('')}</ol>` +
      `<h2 class="res-group-title">翻车了怎么办</h2><ul class="guide-fallback">${g.fallback.map((s) => `<li>${s}</li>`).join('')}</ul>` +
      `<h2 class="res-group-title">容易踩的坑</h2>${g.pitfalls
        .map((p) => `<div class="res-item"><div class="res-item-head"><b>${p.title}</b></div><div class="res-item-note">${p.body}</div></div>`)
        .join('')}` +
      (g.tools?.length
        ? `<h2 class="res-group-title">这篇里用到的站内工具</h2><div class="related-row">${g.tools
            .map((id) => `<a class="related-chip" href="/tools/${id}/">${byId.get(id).name} →</a>`)
            .join('')}</div>`
        : '') +
      (g.links?.length
        ? `<h2 class="res-group-title">参考链接</h2>` +
          g.links
            .map(
              (l) =>
                `<div class="res-item"><div class="res-item-head"><a class="guide-link" href="${l.url}" target="_blank" rel="noopener nofollow">${l.name}</a></div><div class="res-item-note">${l.note}</div></div>`
            )
            .join('')
        : '') +
      `<h2 class="res-group-title">常见问题</h2>${g.faq
        .map((f) => `<div class="res-item"><div class="res-item-head"><b>${f.q}</b></div><div class="res-item-note">${ans(f)}</div></div>`)
        .join('')}` +
      (lab ? '' : untestedNote()) +
      `<div class="crumb" style="margin-top:24px"><a href="/guides/">← 全部教程</a> · <a href="/">返回首页</a></div>`;

    let html = fillMeta(tpl, {
      title: `${g.title} · 教程 · ToolHub`,
      desc,
      url: curl,
      botInject: `window.__GUIDE__=${JSON.stringify(g.slug)};`,
      jsonld: {
        '@context': 'https://schema.org',
        '@graph': [
          {
            '@type': 'HowTo',
            name: g.title,
            description: g.tagline,
            // 时长用 ISO 8601，写 "40 分钟" 机器读不懂
            totalTime: `PT${g.minutes}M`,
            dateModified: g.lastChecked,
            supply: g.prereqs.map((p) => ({ '@type': 'HowToSupply', name: p })),
            step: g.steps.map((s, i) => ({ '@type': 'HowToStep', position: i + 1, name: s.title, text: s.body })),
          },
          {
            '@type': 'BreadcrumbList',
            itemListElement: [
              { '@type': 'ListItem', position: 1, name: '首页', item: `${BASE}/` },
              { '@type': 'ListItem', position: 2, name: '教程', item: `${BASE}/guides/` },
              { '@type': 'ListItem', position: 3, name: g.title, item: curl },
            ],
          },
          {
            '@type': 'FAQPage',
            mainEntity: g.faq.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: ans(f) } })),
          },
        ],
      },
    });
    html = html.replace(/<main class="container"[^>]*>/, `<main class="container" id="main-content" tabindex="-1">${seoBlock({ h1: `${g.title}`, desc: g.tagline, extra: body })}`);
    // v3.47：单篇页要用 style.guides.css 里的实测块样式（1.2 KB gzip）。
    // 之前单篇页只引 style.css——总览页的样式它用不上，但实测块是单篇自己的东西。
    // 不为这块去动 style.css：那是首屏文件，首页不该为教程页的样式付字节。
    html = html.replace('</head>', `  <link rel="stylesheet" href="/assets/style.guides.css" />\n</head>`);
    writeFileSync(join(dir, 'index.html'), html, 'utf8');
    // SPA 用的单篇数据：正文按篇取，不整份下发。
    // 实测结果并在这里而不是单独发一个文件——进一篇教程只该有一次请求。
    writeFileSync(join(gDir, g.slug + '.json'), JSON.stringify(lab ? { ...g, lab } : g), 'utf8');
    count++;
  }
  console.log(`   ↻ 教程：1 个总览 + ${GUIDES.length} 篇`);
}

// 3.6) 专题合集（索引 + 各专题）
{
  const dir = join(root, 'topics');
  mkdirSync(dir, { recursive: true });
  const url = `${BASE}/topics/`;
  const list = topics.topics
    .map((t) => `<h2>${t.title}</h2><p>${t.desc}</p><p><a href="/topics/${t.slug}/">查看专题 →</a></p>`)
    .join('');
  let html = fillMeta(tpl, {
    title: '专题合集 · 按场景打包的工具组合 · ToolHub',
    desc: '把工具按「要完成的事」打包：前端调试、图片处理、数据清洗、写作、接口联调、开源替代。每个专题含使用顺序、配套资源与常见问题。',
    url,
    botInject: `window.__PAGE__='topics';`,
    jsonld: { '@context': 'https://schema.org', '@type': 'CollectionPage', name: 'ToolHub 专题合集', url },
  });
  html = html.replace(/<main class="container"[^>]*>/, `<main class="container" id="main-content" tabindex="-1">${seoBlock({ h1: '专题合集', desc: '按场景打包好的工具组合，不用自己从一堆工具里挑。', extra: list + '<p><a href="/">← 返回首页</a></p>' })}`);
  writeFileSync(join(dir, 'index.html'), html, 'utf8');
  count++;

  for (const t of topics.topics) {
    const tdir = join(root, 'topics', t.slug);
    mkdirSync(tdir, { recursive: true });
    const turl = `${BASE}/topics/${t.slug}/`;
    const toolNames = t.tools.map((id) => (tools.find((x) => x.id === id) || dirTools.find((x) => x.id === id) || {}).name).filter(Boolean);
    let thtml = fillMeta(tpl, {
      title: `${t.title} · 专题 · ToolHub`,
      desc: t.desc,
      url: turl,
      botInject: `window.__TOPIC__=${JSON.stringify(t.slug)};`,
      jsonld: { '@context': 'https://schema.org', '@type': 'ItemList', name: t.title, description: t.desc, url: turl, numberOfItems: toolNames.length },
    });
    thtml = thtml.replace(/<main class="container"[^>]*>/, `<main class="container" id="main-content" tabindex="-1">${seoBlock({
      h1: t.title,
      desc: t.desc,
      extra:
        `<h2>专题说明</h2><p>${t.intro}</p>` +
        `<h2>包含工具（按建议顺序）</h2><ol>${toolNames.map((n) => `<li>${n}</li>`).join('')}</ol>` +
        (t.guides?.length ? `<h2>常见问题</h2>${t.guides.map((g) => `<h3>${g.title}</h3><p>${g.body}</p>`).join('')}` : '') +
        `<p><a href="/topics/">← 全部专题</a></p>`,
    })}`);
    writeFileSync(join(tdir, 'index.html'), thtml, 'utf8');
    count++;
  }
}

// 3.6c) 工具评测页（列表 + 每篇详情）
{
  const dir = join(root, 'evaluations');
  mkdirSync(dir, { recursive: true });
  const url = `${BASE}/evaluations/`;
  // 列表而不是卡片：评测的摘要是正文，卡片网格会把四行字压成碎片，
  // 读者扫不到「这篇在讲哪一款、结论是什么」。
  const list = evaluations.evaluations
    .map(
      (ev) => `<a class="list-row" href="/evaluations/${ev.slug}/">
        
        <div>
          <h2 class="lr-title">${ev.title}${(ev.usage || []).length ? '<span class="badge">含使用说明</span>' : ''}</h2>
          <div class="lr-desc">${ev.summary}</div>
        </div>
        <span class="lr-meta">${ev.date}<br>对比 ${ev.items.length} 款</span>
      </a>`
    )
    .join('');
  let html = fillMeta(tpl, {
    title: '工具测评 · 单款深度测评与横向实测 · ToolHub',
    desc: '开源工具怎么选：既有同类工具横向实测，也有单款深度测评与可照着做的使用说明。每篇标注测试方式与日期，结论随版本更新。',
    url,
    botInject: `window.__PAGE__='evaluations';`,
    jsonld: { '@context': 'https://schema.org', '@type': 'CollectionPage', name: 'ToolHub 工具测评', url },
  });
  html = html.replace(
    /<main class="container"[^>]*>/,
    `<main class="container" id="main-content" tabindex="-1">${seoBlock({
      h1: '工具测评',
      desc: '横向实测加单款深挖：不吹不黑，把隐私边界、速度体验和功能取舍讲清楚，该给使用说明的地方就给到能照着做的程度。',
      extra: list + '<p><a href="/">← 返回首页</a></p>',
    })}`
  );
  writeFileSync(join(dir, 'index.html'), html, 'utf8');
  count++;

  for (const ev of evaluations.evaluations) {
    const edir = join(root, 'evaluations', ev.slug);
    mkdirSync(edir, { recursive: true });
    const eurl = `${BASE}/evaluations/${ev.slug}/`;
    // v3.12：单款深度测评带「怎么测的」与「怎么用」。前者是为了不把资料核实写成实测，
    // 后者是「测评报告」和「使用说明」的分界——只讲好不好用，读者还是不知道该点哪里。
    const usage = ev.usage || [];
    const howTo = usage.length
      ? {
          '@type': 'HowTo',
          name: `怎么用 ${(ev.items[0] || {}).name || ev.title}`,
          description: ev.summary,
          step: usage.flatMap((u) => u.steps).map((s, i) => ({ '@type': 'HowToStep', position: i + 1, text: s })),
        }
      : null;
    let ehtml = fillMeta(tpl, {
      title: `${ev.title} · 工具测评 · ToolHub`,
      desc: ev.summary,
      url: eurl,
      botInject: `window.__EVAL__=${JSON.stringify(ev.slug)};`,
      jsonld: {
        '@context': 'https://schema.org',
        '@graph': [
          {
            '@type': 'Review',
            name: ev.title,
            description: ev.summary,
            url: eurl,
            datePublished: ev.date,
            itemReviewed: ev.items.filter((x) => x.url).map((x) => ({ '@type': 'SoftwareApplication', name: x.name, url: x.url })),
          },
          ...(howTo ? [howTo] : []),
        ],
      },
    });
    ehtml = ehtml.replace(
      /<main class="container"[^>]*>/,
      `<main class="container" id="main-content" tabindex="-1">${seoBlock({
        h1: ev.title,
        desc: ev.summary,
        extra:
          `<p><b>结论：</b>${ev.verdict}</p>` +
          (ev.method ? `<p><b>怎么测的：</b>${ev.method}</p>` : '') +
          `<h2>对比项</h2>` +
          ev.items
            .map(
              (x) =>
                `<h3>${x.name}（${x.type} · 隐私：${x.privacy}）</h3>` +
                `<p><b>优势</b>：${x.pros.join('；')}</p><p><b>短板</b>：${x.cons.join('；')}</p>`
            )
            .join('') +
          (usage.length
            ? `<h2>怎么用</h2>` +
              usage.map((u) => `<h3>${u.name}</h3><ol>${u.steps.map((s) => `<li>${s}</li>`).join('')}</ol>`).join('')
            : '') +
          `<h2>详细解读</h2>${ev.body.map((p) => `<p>${p}</p>`).join('')}` +
          `<p><a href="/evaluations/">← 全部测评</a></p>`,
      })}`
    );
    writeFileSync(join(edir, 'index.html'), ehtml, 'utf8');
    count++;
  }
}

// 3.7) 更新日志页
{
  const dir = join(root, 'changelog');
  mkdirSync(dir, { recursive: true });
  const url = `${BASE}/changelog/`;
  const body = changelog.entries
    // 条目字段只有 date / version / items，从来没有 title。曾经渲染成「v3.18 · undefined」，
    // 修法不是给 14 个历史版本各编一个名字，而是承认标题本来就是版本号。
    // 更新日志正文是数据，不是模板：条目里一直有 `/tools/<id>/`、`<main>`、`<script>` 这类
    // 技术写法，过去直接拼进 HTML，浏览器会把它们当标签解析——`<id>` 被吞掉、`<script>`
    // 真的注入一段脚本。v3.20 必须转义，否则一条讲修 bug 的记录会把 bug 演一遍。
    .map((e) => `<h2>${e.version}</h2><p>${e.date}</p><ul>${e.items.map((x) => `<li>${escapeXml(x)}</li>`).join('')}</ul>`)
    .join('');
  let html = fillMeta(tpl, {
    title: '更新日志 · ToolHub',
    desc: 'ToolHub 的版本更新记录：新增工具、资源合集、功能改进与修复。',
    url,
    botInject: `window.__PAGE__='changelog';`,
    jsonld: { '@context': 'https://schema.org', '@type': 'WebPage', name: 'ToolHub 更新日志', url },
  });
  html = html.replace(/<main class="container"[^>]*>/, `<main class="container" id="main-content" tabindex="-1">${seoBlock({ h1: '更新日志', desc: '这个平台在持续迭代，每次改动都记录在这里。', extra: body })}`);
  writeFileSync(join(dir, 'index.html'), html, 'utf8');
  count++;
}

// 3.8) 公开 API（供其他站点调用工具清单）
{
  const dir = join(root, 'api');
  mkdirSync(dir, { recursive: true });
  const payload = {
    site: 'ToolHub',
    version: 1,
    updated: new Date().toISOString().slice(0, 10),
    total: tools.length + dirTools.length,
    tools: [...tools, ...dirTools.map((x) => ({ ...x, runtime: 'link' }))].map((x) => ({
      id: x.id,
      name: x.name,
      desc: x.desc,
      category: x.category,
      runtime: x.runtime,
      url: x.url || `${BASE}/tools/${x.id}/`,
      source: x.source,
      license: x.license,
      tags: x.tags || [],
    })),
  };
  writeFileSync(join(dir, 'tools.json'), JSON.stringify(payload, null, 2), 'utf8');
}

// 3.9) RSS 订阅（最新工具 + 精选期号）
{
  const recent = [...tools.slice(-12)].reverse();
  const toolItems = recent
    .map(
      (t) => `    <item>
      <title>${escapeXml(t.name)}</title>
      <link>${BASE}/tools/${t.id}/</link>
      <guid>${BASE}/tools/${t.id}/</guid>
      <description>${escapeXml(t.desc)}</description>
      <pubDate>${new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z').toUTCString()}</pubDate>
    </item>`
    )
    .join('\n');
  // v3.50：精选优惠排在最前。RSS 是「现在值得看一眼」的时间线，而优惠的腐坏最快：
  // 只放 featuredDeals 里的条目（已核实、已开始、非加密银行、非入金交易），最多 5 条，
  // 按最近核实时间倒序。GUID 带 id + 核实时间——同一条被重新核过，订阅端才会当新内容。
  const dealItems = DEALS_FEATURED.slice()
    .sort((a, b) => Date.parse(b.lastVerifiedAt) - Date.parse(a.lastVerifiedAt))
    .slice(0, 5)
    .map((x) => {
      const when = x.endAt ? `截止 ${fmtDate(x.endAt)}` : x.startAt ? `${fmtDate(x.startAt)} 起` : '未注截止（长期或未公布）';
      const meta = `${DEAL_CAT_LABEL[x.category] || x.category} · ${DEAL_COST_LABEL[x.costType] || x.costType} · ${when}`;
      return `    <item>
      <title>已核实优惠 · ${escapeXml(x.title)}</title>
      <link>${BASE}/deals/?view=featured</link>
      <guid isPermaLink="false">${escapeXml(`${BASE}/deals/#d${x.id}-${x.lastVerifiedAt}`)}</guid>
      <description>${escapeXml(`${meta}。条件：${x.conditions}　（${x.sourceName}）`)}</description>
      <pubDate>${new Date(x.lastVerifiedAt).toUTCString()}</pubDate>
    </item>`;
    })
    .join('\n');
  // v3.46：精选期号排在最前。工具条目没有真实日期（`since` 字段已删），十二条全盖着同一天，
  // 读起来像「今天发了十二个」；期号带的是真实发布日期，这才是订阅该有的时间线。
  const pickItems = ((PICKS.issues || []).slice().sort((a, b) => b.no - a.no))
    .map(
      (it) => `    <item>
      <title>第 ${it.no} 期 · ${escapeXml(it.theme)}</title>
      <link>${BASE}/picks/#n${it.no}</link>
      <guid>${BASE}/picks/#n${it.no}</guid>
      <description>${escapeXml((it.items || []).map((x) => x.name).join(' / ') + '——' + (it.note || ''))}</description>
      <pubDate>${new Date(it.date + 'T00:00:00Z').toUTCString()}</pubDate>
    </item>`
    )
    .join('\n');
  // v3.50：顺序是「最快会变的先给」——优惠 → 精选期号 → 新工具。
  const items = [dealItems, pickItems, toolItems].filter(Boolean).join('\n');
  const feed = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>ToolHub · 开源工具，打开即用</title>
    <link>${BASE}/</link>
    <description>精选开源工具、每周精选与已核实优惠：本地执行保护隐私。</description>
    <language>zh-CN</language>
    <atom:link href="${BASE}/feed.xml" rel="self" type="application/rss+xml" />
${items}
  </channel>
</rss>
`;
  writeFileSync(join(root, 'feed.xml'), feed, 'utf8');
}

function escapeXml(str) {
  return String(str).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
}

// 4) sitemap
const urls = [
  { loc: `${BASE}/`, pri: '1.0', freq: 'daily' },
  ...[...tools, ...dirTools].map((t) => ({ loc: `${BASE}/tools/${t.id}/`, pri: '0.8', freq: 'weekly' })),
  // 全部工具页比单个工具更值钱：它是「开源工具大全」这类词的落地页
  { loc: `${BASE}/tools/`, pri: '0.9', freq: 'weekly' },
  ...staticPages.map((p) => ({ loc: `${BASE}/${p.path}/`, pri: p.pri || '0.4', freq: 'monthly' })),
  // 分类页与工具页同级：它们承接「图片压缩工具」这类最值钱的品类词
  { loc: `${BASE}/categories/`, pri: '0.8', freq: 'weekly' },
  ...CATS.map((c) => ({ loc: `${BASE}${CAT_URL(c.name)}`, pri: '0.8', freq: 'weekly' })),
  { loc: `${BASE}/resources/`, pri: '0.7', freq: 'weekly' },
  ...resources.collections.map((c) => ({ loc: `${BASE}/resources/${c.slug}/`, pri: '0.7', freq: 'weekly' })),
  { loc: `${BASE}/topics/`, pri: '0.7', freq: 'weekly' },
  ...topics.topics.map((t) => ({ loc: `${BASE}/topics/${t.slug}/`, pri: '0.7', freq: 'weekly' })),
  { loc: `${BASE}/evaluations/`, pri: '0.7', freq: 'weekly' },
  ...evaluations.evaluations.map((ev) => ({ loc: `${BASE}/evaluations/${ev.slug}/`, pri: '0.6', freq: 'monthly' })),
  { loc: `${BASE}/changelog/`, pri: '0.5', freq: 'weekly' },
  // 指南页承接的是「电视盒子刷 armbian」这类长尾词：搜索量大、竞争小，
  // 但有时效性（固件与项目会变），所以频率给 monthly 而不是 weekly。
  { loc: `${BASE}/guides/`, pri: '0.7', freq: 'monthly' },
  ...GUIDES.map((g) => ({ loc: `${BASE}/guides/${g.slug}/`, pri: '0.7', freq: 'monthly' })),
];
// v3.20：构建期就和页面注册表对账。sitemap 是本脚本认定的「全部页面」清单，
// 其中任何一条不在注册表里，说明有人加了页面却没登记——等着它变成下一个测试盲区。
// 放在这里而不是只放 verify：构建时就红，比跑完六套测试才发现要早十分钟。
{
  const unregistered = [...new Set(urls.map((u) => new URL(u.loc).pathname))].filter((p) => !matchPage(p));
  if (unregistered.length) {
    console.error(
      `\n❌ 这些页面没有登记在 scripts/lib/pages-registry.mjs：\n   ${unregistered.slice(0, 10).join('\n   ')}\n` +
        `   一个页面没登记，就等于离线包 / 体检 / 冒烟 / 校验四道闸门都不会管它。\n`
    );
    process.exit(1);
  }
}
const today = new Date().toISOString().slice(0, 10);
writeFileSync(
  join(root, 'sitemap.xml'),
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls
  .map(
    (u) => `  <url>
    <loc>${u.loc}</loc>
    <lastmod>${today}</lastmod>
    <changefreq>${u.freq}</changefreq>
    <priority>${u.pri}</priority>
  </url>`
  )
  .join('\n')}
</urlset>
`,
  'utf8'
);

writeFileSync(join(root, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${BASE}/sitemap.xml\n`, 'utf8');


// 6) 首页静态化（v3.0 E/D4）
// 背景：首页内容一直由 JS 渲染，route-cards / featured / res-preview 在首帧后才插入，
// 把它们下面的 trust-section 与 footer 整体下推，实测 CLS 0.249（预算 0.05）。
// 做法：把这四块 + 分类芯片 + 筛选栏在构建期直接写进 index.html。
// v3.9：原来单独注入的 hero 统计条已撤销，六个数并进入口卡（见 routeCards）。
// 收益：首帧即最终布局（CLS≈0），首页对爬虫可见，且只有首页背这份体积（工具页仍用模板生成）。
// 注意：这里的 HTML 必须与 assets/app.js 里对应渲染函数输出一致，否则 JS 重新渲染时又会位移一次。
{
  const registry = JSON.parse(readFileSync(join(root, 'tools', 'registry.json'), 'utf8'));
  const cats = registry.categories || [];
  const allTools = [...tools, ...dirTools];
  const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // --- 各区块 HTML（与 app.js 输出保持同构） ---
  // v3.9：原来的「一行统计数字 + 一行入口卡」是两块说同一件事的皮（97 出现两次），
  // 现在合成一行：每张卡以一个数字打头，精选工具/本地执行/分类/资源/数据上传/评测
  // 六个数全部落进卡片，不再单独占一行。
  // v3.16：导航收敛为「工具 / 资源 / 教程 / 测评」四栏，入口卡按同一顺序排。
  // 对比台不再是独立入口——它挪到了测评页第一屏（见 content-pages.js 的 openEvaluations）。
  const guideSteps = GUIDES.reduce((a, g) => a + g.steps.length, 0);
  // v3.38：AI 一直在分类页里，首页没有它的位置（用户原话：主页几乎看不到影子）。
  // 做法不是第五张卡——两列栅格里五格必留一个孤儿；也不是容器外的独立一条——那会被写进
  // 全部 208 个页面的模板，而只有首页会被构建期填满，从别的页面 SPA 回首页时它会是个空盒子。
  // 所以它留在容器内、用 grid-column 跨满整行：读作「四个入口 + 一条横切维度」，
  // 且与四张卡共用同一条 1px 细线，视觉上是一体的。
  const aiCount = dirTools.filter((t) => t.category === 'AI').length;
  // v3.40：横带指向 /ai/（AI 中心），数字换成「站内 AI 有几个」——外链数量留在说明里。
  // 两个数都从数据算，不写死：加一个站内 AI 工具，横带与 /ai/ 页会同时变。
  const localAiCount = countLocalAi(tools);
  const routeCards = `
    <a class="route-card rc--tools" href="/tools/">
      <span class="rc-tag" data-zh="工具箱" data-en="Toolbox">工具箱</span>
      <b><span class="rc-num">${TOTAL_TOOLS}</span><span data-zh="个工具" data-en="tools">个工具</span></b>
      <span class="rc-desc" data-zh="${tools.length} 个纯本地执行 · ${cats.length} 个分类" data-en="${tools.length} run fully in-browser · ${cats.length} categories">${tools.length} 个纯本地执行 · ${cats.length} 个分类</span>
      <em data-zh="浏览工具 →" data-en="Browse tools →">浏览工具 →</em>
    </a>
    <a class="route-card rc--res" href="/resources/">
      <span class="rc-tag" data-zh="资源库" data-en="Library">资源库</span>
      <b><span class="rc-num">${TOTAL_RES}</span><span data-zh="条资源" data-en="links">条资源</span></b>
      <span class="rc-desc" data-zh="${resources.collections.length} 个合集：图标、字体、配色、学习路线" data-en="${resources.collections.length} collections: icons, fonts, palettes, learning paths">${resources.collections.length} 个合集：图标、字体、配色、学习路线</span>
      <em data-zh="逛资源库 →" data-en="Open the library →">逛资源库 →</em>
    </a>
    <a class="route-card rc--guide" href="/guides/" data-guides="${GUIDES.length}" data-steps="${guideSteps}">
      <span class="rc-tag" data-zh="教程" data-en="Guides">教程</span>
      <b><span class="rc-num">${GUIDES.length}</span><span data-zh="篇教程" data-en="guides">篇教程</span></b>
      <span class="rc-desc" data-zh="${guideSteps} 个步骤 · 前置条件、风险标注、回退路径" data-en="${guideSteps} steps · prerequisites, risk labels and a way back">${guideSteps} 个步骤 · 前置条件、风险标注、回退路径</span>
      <em data-zh="看教程 →" data-en="Read the guide →">看教程 →</em>
    </a>
    <a class="route-card rc--deal" href="/deals/?view=featured" data-spa data-deals-verified="${DEALS_FEATURED.length}" data-deals-live="${DEALS_LIVE.length}" data-deals-pending="${DEALS_PENDING}" data-deals-updated="${fmtDate(DEALS.updated_at)}">
      <span class="rc-tag" data-zh="优惠雷达" data-en="Deals">优惠雷达</span>
      <b><span class="rc-num">${DEALS_FEATURED.length}</span><span data-zh="条已核实" data-en="verified">条已核实</span></b>
      <span class="rc-desc" data-zh="在库 ${DEALS_LIVE.length} 条 · 待核实 ${DEALS_PENDING} 条 · 更新 ${fmtDate(DEALS.updated_at)}" data-en="${DEALS_LIVE.length} live · ${DEALS_PENDING} unverified · updated ${fmtDate(DEALS.updated_at)}">在库 ${DEALS_LIVE.length} 条 · 待核实 ${DEALS_PENDING} 条 · 更新 ${fmtDate(DEALS.updated_at)}</span>
      <em data-zh="看已核实精选 →" data-en="Open verified picks →">看已核实精选 →</em>
    </a>
    <a class="route-card rc--ai" href="/ai/" data-ai="${localAiCount}" data-ai-dir="${aiCount}">
      <span class="rc-tag" data-zh="AI 中心" data-en="AI centre">AI 中心</span>
      <b><span class="rc-num">${localAiCount}</span><span data-zh="个站内 AI" data-en="on-device AIs">个站内 AI</span></b>
      <span class="rc-desc" data-zh="浏览器内跑；另有 ${aiCount} 个可自建" data-en="In-browser; ${aiCount} more to self-host">浏览器内跑；另有 ${aiCount} 个可自建</span>
      <em data-zh="进 AI 中心 →" data-en="Open AI centre →">进 AI 中心 →</em>
    </a>`;

  // v3.4：13 → 8 条，并改成行式列表（卡片形式与下方工具网格太像，会被误认成同一份列表）
  const featuredIds = (registry.featured || [])
    .filter((id) => allTools.some((x) => x.id === id))
    .slice(0, FEATURED_MAX);
  const featuredHTML = featuredIds
    .map((id, i) => {
      const tool = allTools.find((x) => x.id === id);
      // 注意：这里的 allTools 是 tools + dirTools 的原样合并，目录工具的 runtime
      // 是 web/desktop… 而不是 'link'，不能用 runtime !== 'link' 判本地——否则目录工具
      // 会被标成 🔒 本地（P0-1 口径红线）。用 dirById 判定才是对的。
      const isLocal = !dirById.has(tool.id);
      const priv = isLocal ? '' : ` · ${PRIVACY_LABEL[tool.privacy] || '未核实'}`;
      return `<div class="fl-row" data-id="${tool.id}" data-link="${isLocal ? '' : esc(tool.url)}">
        <span class="rank">${String(i + 1).padStart(2, '0')}</span>
        <div class="f-body"><div class="f-name">${esc(tool.name)}</div><div class="f-desc">${esc(tool.desc)}</div></div>
        <span class="f-meta">${isLocal ? '本地' : '在线'}${priv} · ${tool.category}</span>
      </div>`;
    })
    .join('');

  // 首页「教程推荐」栏（v3.33）：与左栏的高频工具并排，两栏各是一个「先看什么」的入口。
  // 顺序由 content/guides.json 的 picks 定，失效的 slug 直接跳过——教程改名/下线时
  // 首页宁可少一条，也不能留一条 404 或者指向别的篇目。
  const guideBySlug = new Map(GUIDES.map((g) => [g.slug, g]));
  const picks = (GUIDE_FILE.picks || []).map((s) => guideBySlug.get(s)).filter(Boolean).slice(0, HOME_GUIDE_MAX);
  const homeGuides = picks
    .map(
      (g, i) => `<a class="fl-row" href="/guides/${g.slug}/" data-spa>
        <span class="rank">${String(i + 1).padStart(2, '0')}</span>
        <div class="f-body"><div class="f-name">${esc(g.title)}</div><div class="f-desc">${esc(g.tagline)}</div></div>
        <span class="f-meta" data-zh="${g.difficulty} · ${g.minutes} 分钟" data-en="${GUIDE_DIFF_EN[g.difficulty] || g.difficulty} · ${g.minutes} min">${g.difficulty} · ${g.minutes} 分钟</span>
      </a>`
    )
    .join('');

  const resPreview = resources.collections
    .slice(0, 3)
    .map(
      (c) => `<a class="res-preview-card" href="/resources/${c.slug}/">
        <span class="rp-title">${esc(c.title)}</span>
        <span class="rp-desc">${esc(c.desc)}</span>
        <span class="rp-count">${c.items.length} 个来源 →</span>
      </a>`
    )
    .join('');

  // v3.13：分类不再只是筛选按钮，改成指向 /categories/<slug>/ 的链接。
  // 「全部」仍是按钮（它就是「不筛选」），分类则是有正文的独立页面。
  const chips =
    `<button class="chip active" data-cat="全部">全部</button>` +
    CATS.map((c) => `<a class="chip" href="${CAT_URL(c.name)}">${esc(c.name)}</a>`).join('') +
    `<a class="chip" href="/categories/">分类总览 →</a>`;

  const filterbar =
    `<span class="fb-label">运行方式</span>` +
    ['全部', '仅本机执行', '断网也能用']
      .map((x, i) => `<button type="button" class="chip ${i === 0 ? 'active' : ''}" data-rt="${['all', 'local', 'offline'][i]}">${x}</button>`)
      .join('') +
    `<span class="fb-sep"></span><span class="fb-label">排序</span>` +
    ['默认', '最常用', '最近收录']
      .map((x, i) => `<button type="button" class="chip ${i === 0 ? 'active' : ''}" data-sort="${['default', 'used', 'new'][i]}">${x}</button>`)
      .join('') +
    `<span class="fb-count" id="fb-count">共 ${TOTAL_TOOLS} 个</span>`;

  // --- 注入 ---
  let html = tpl;
  // 先清掉上一次注入的内容，保证反复构建结果一致
  html = html.replace(/<!--hs:[\w-]+-->[\s\S]*?<!--\/hs:[\w-]+-->/g, '');
  // 两个默认隐藏的区块复位，避免上一次的 display:'' 残留
  html = html.replace(/(<div class="featured-section" id="featured-section" style=")[^"]*(")/, '$1display:none$2');
  html = html.replace(/(<div class="res-preview" id="res-preview" style=")[^"]*(")/, '$1display:none$2');

  const put = (cls, id, tag, inner) => {
    const from = `<${tag} class="${cls}" id="${id}"></${tag}>`;
    if (!html.includes(from)) throw new Error(`首页静态化失败：找不到空容器 ${tag}#${id}`);
    html = html.replace(from, `<${tag} class="${cls}" id="${id}"><!--hs:${id}-->${inner}<!--/hs:${id}--></${tag}>`);
  };
  put('route-cards', 'route-cards', 'div', routeCards);
  put('featured-list', 'featured-grid', 'div', featuredHTML);
  put('guide-list', 'home-guides', 'div', homeGuides);
  put('res-preview-grid', 'res-preview-grid', 'div', resPreview);
  put('chips', 'chips', 'div', chips);
  put('filterbar', 'filterbar', 'div', filterbar);
  // 教程栏标题右侧的「全部 N 篇教程 →」也在归一化里：这个数由数据推导，
  // 手写死一个，加教程那天它就开始说假话，而它藏在标题右端，没人会去核。
  html = html.replace(/全部 \d+ 篇教程 →/g, `全部 ${GUIDES.length} 篇教程 →`);

  if (featuredIds.length) html = html.replace(/(<div class="featured-section" id="featured-section" style=")[^"]*(")/, '$1$2');
  html = html.replace(/(<div class="res-preview" id="res-preview" style=")[^"]*(")/, '$1$2');

  // v3.10：首页补结构化数据。全站 131 页里唯独首页是 0 个 ld+json——工具页早有
  // SoftwareApplication / FAQPage / HowTo，首页却什么都没有，所以「ToolHub」这个
  // 品牌词拿不到 sitelinks，也拿不到搜索结果里的站内搜索框。
  // SearchAction 指向 /?q=，这个参数在 app.js 的 renderHome 里真的会筛出结果；
  // 先让功能存在再声明——写一个抓出来是空页的 URL，Search Console 会判无效。
  // 用 <!--hs:--> 包住，复用上面的清理逻辑，保证反复构建不叠加。
  const homeLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebSite',
        '@id': `${BASE}/#website`,
        name: 'ToolHub',
        alternateName: 'ToolHub 开源工具',
        url: `${BASE}/`,
        description: '收录开源在线工具，能在本地跑的都在浏览器里跑，文件不上传服务器。',
        inLanguage: 'zh-CN',
        publisher: { '@id': `${BASE}/#org` },
        potentialAction: {
          '@type': 'SearchAction',
          target: { '@type': 'EntryPoint', urlTemplate: `${BASE}/?q={search_term_string}` },
          'query-input': 'required name=search_term_string',
        },
      },
      {
        '@type': 'Organization',
        '@id': `${BASE}/#org`,
        name: 'ToolHub',
        url: `${BASE}/`,
        logo: {
          '@type': 'ImageObject',
          url: `${BASE}/assets/icon-512.png`,
          width: 512,
          height: 512,
        },
      },
    ],
  };
  html = html.replace(
    '</head>',
    `  <!--hs:home-ld--><script type="application/ld+json">${JSON.stringify(homeLd)}</script><!--/hs:home-ld-->\n</head>`
  );

  // v3.51.1：首页不走 fillMeta（它只换 title/desc/og），canonical 得在这儿补一条。
  // 由 BASE 拼，不手写域名——手写的那条在换域名后会把每页都指回旧站。
  html = html.replace('</head>', `  <link rel="canonical" href="${BASE}/" />\n</head>`);

  writeFileSync(join(root, 'index.html'), html, 'utf8');
  console.log(`   ↻ 首页静态化：${featuredIds.length} 个推荐 / ${cats.length} 个分类 / ${resources.collections.length} 个合集（CLS 由 0.25 → ~0）`);
}

// 7) 生成 Service Worker（v3.0 E1），并把离线包的真实规模回填到 /offline/ 页。
//    顺序不能提前：/offline/ 页必须先落盘，否则它自己不在预缓存清单里，
//    会出现「装了应用、点离线下载全绿，但离线时打不开这个说明页」的怪事。
{
  const info = buildSw();
  const offFile = join(root, 'offline', 'index.html');
  if (existsSync(offFile)) {
    const h = readFileSync(offFile, 'utf8')
      .replace('"__SW_VERSION__"', JSON.stringify(info.version))
      .replace('__SW_FILES__', String(info.files.length))
      .replace('__SW_BYTES__', String(info.bytes));
    writeFileSync(offFile, h, 'utf8');
    if (!h.includes('__SW_')) console.log(`   ↻ /offline/ 统计已回填：${info.files.length} 个地址 · ${(info.bytes / 1048576).toFixed(1)} MB`);
    else console.log('   ⚠️ /offline/ 统计回填失败，页面仍显示占位符');
  } else {
    console.log('   ⚠️ 找不到 offline/index.html，离线包统计未回填');
  }
}

// 8) llms.txt（v3.24 分发层）。必须放在最后：它读的是第 0 步派生的 tools.json，
//    而且故意在 buildSw 之后写——它给 AI 抓取用，不进离线包，也不进首屏预算。
{
  const info = genLlmsTxt({ root, base: BASE, tools, dirTools });
  console.log(
    `   ↻ llms.txt：本地 ${info.counts.local} 条 / 目录 ${info.counts.directory} 条 / 工作流 ${info.counts.flows} 条`
  );
}

if (tpl !== strippedNoCanon) console.log(`   ↻ 模板计数已归一：${TOTAL_TOOLS} 个工具 / ${TOTAL_RES} 条资源`);
console.log(`✅ 生成 ${count} 个静态页面、${urls.length} 条 sitemap 记录（含长尾正文与 JSON-LD）`);
console.log(`   BASE_URL = ${BASE}`);
console.log(`   域名绑定后请重新运行：node scripts/build-pages.mjs https://你的域名`);
