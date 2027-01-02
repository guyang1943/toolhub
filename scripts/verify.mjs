#!/usr/bin/env node
// 全量校验：数据完整性 / 覆盖率 / 静态页 / sitemap / 资源 / 可疑内容
// 用法：node scripts/verify.mjs   （失败时退出码 1，可直接接 CI）
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { lintAll } from './lib/tool-lint.mjs';
import { buildToolsJson } from './sync-tools.mjs';
import { sameJsonText, normEol } from './lib/eol.mjs';
import { checkStorageKeys } from './lib/storage-keys.mjs';
// 键清单本身也要被校验，所以直接从浏览器侧那份模块读——不复制一份到 Node 侧。
import * as storeKeys from '../assets/lib/store-keys.js';
import { staticPaths, matchPage, pagePatterns } from './lib/pages-registry.mjs';
import { PRIVACY_KINDS, validateToolMeta } from './lib/tool-meta.mjs';
import { loadResources } from './lib/resources-data.mjs';
import { BOOT_DROP, buildOnlyFieldsLeft, slimDirectory } from './lib/directory-boot.mjs';
import { validateIo, PORTS } from '../assets/lib/tool-io.js';
import { COVERAGE_FLOOR } from './lib/evidence.mjs';
// 教程分类与静态页共用同一份定义（v3.34）：分类名写错、锚点对不上，两者都会红。
import { GUIDE_CATEGORIES, groupGuides, guideAnchor } from '../assets/lib/guide-meta.js';
import { featuredDeals, isRisk, notStarted, fmtDate } from '../assets/lib/deals.js';
import { loadHomeData } from './lib/home-data.mjs';
import { homeSections, HOME_ORDER, heroHot } from '../assets/lib/home-view.js';
import { searchIndex } from '../assets/lib/search-core.js';
import { loadSearchIndex } from './lib/search-index.mjs';
import { todayISO } from '../assets/lib/ai-matrix.js';
// v3.55：场景 Hub 的数据重算与闸门
import { SCENE_SLUGS } from '../assets/lib/scenes.js';
import { loadScenes } from './lib/scene-data.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => JSON.parse(readFileSync(join(root, p), 'utf8'));
let failed = 0;
const results = [];
function check(name, fn) {
  try {
    const detail = fn();
    results.push({ ok: true, name, detail });
  } catch (e) {
    failed++;
    results.push({ ok: false, name, detail: e.message });
  }
}
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};
// 少量检查需要动态 import（安全头是 ESM 纯函数模块），统一收集后在打印前顺序执行
const pending = [];
function checkAsync(name, fn) {
  pending.push({ name, fn });
}

// ---------- 1. 数据文件 ----------
const local = read('tools/tools.json');
const dir = read('tools/directory.json');
const en = read('i18n.json').en;
const det = read('i18n-detail.json').en;
const art = read('articles.json');
const evals = read('evaluations.json');
// v3.24 起正文不在 resources.json 里，用共用加载器合起来读；
// 下面「资源正文不在首屏」那一条单独盯拆分有没有被悄悄退回。
const res = loadResources(root);
const topics = read('topics.json');
const changelog = read('changelog.json');
const all = [...local.tools, ...dir.tools];
const ids = new Set(all.map((x) => x.id));
// v3.30：本地工具的 aliases 已从 tools.json 拆到 tools/aliases.json（首屏按需加载）。
// 校验侧要把它合回来——「口语词表里的变体是否真的进了别名」这条断言查的就是这里，
// 少了这一句，加工具忘了跑别名生成器会静默通过。
const ALIAS_MAP = read('tools/aliases.json');
for (const tool of local.tools) {
  if (!tool.aliases && ALIAS_MAP[tool.id]) tool.aliases = ALIAS_MAP[tool.id];
}

check('数据文件可解析', () => `${all.length} 个工具`);

check('ID 唯一', () => {
  const ids = all.map((x) => x.id);
  const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
  assert(!dup.length, '重复 ID: ' + dup.join(', '));
  return '无重复';
});

check('工具必填字段', () => {
  const need = ['id', 'name', 'desc', 'category', 'source', 'license'];
  // 目录工具的 runtime 在运行时补为 link，数据文件里可省略
  const bad = all.filter((x) => need.some((k) => !x[k]) || (!x.runtime && x.url === undefined)).map((x) => x.id);
  assert(!bad.length, '缺字段: ' + bad.join(', '));
  return '完整';
});

check('分类都在分类表内', () => {
  const cats = new Set(local.categories);
  const bad = all.filter((x) => !cats.has(x.category)).map((x) => x.id);
  assert(!bad.length, '未知分类: ' + bad.join(', '));
  return `${cats.size} 个分类`;
});

check('featured 引用有效', () => {
  const ids = new Set(all.map((x) => x.id));
  const bad = (local.featured || []).filter((id) => !ids.has(id));
  assert(!bad.length, '无效: ' + bad.join(', '));
  return `${local.featured.length} 个推荐位`;
});

check('目录工具 URL 合法', () => {
  const bad = dir.tools.filter((x) => !/^https?:\/\/[^\s]+$/.test(x.url)).map((x) => x.id);
  assert(!bad.length, 'URL 非法: ' + bad.join(', '));
  return `${dir.tools.length} 个链接`;
});

// ---------- 2. 翻译与内容覆盖 ----------
check('英文名称/简介覆盖', () => {
  const miss = all.filter((x) => !en.tools?.[x.id]).map((x) => x.id);
  assert(!miss.length, '缺译: ' + miss.join(', '));
  return `${all.length}/${all.length}`;
});

check('本地工具英文详情覆盖', () => {
  const localIds = local.tools.map((x) => x.id);
  const miss = localIds.filter((id) => {
    const d = det[id];
    return !d || !d.usage || !d.tips?.length || !d.scenarios?.length || !d.labels;
  });
  assert(!miss.length, '缺详情: ' + miss.join(', '));
  return `${localIds.length}/${localIds.length}`;
});

check('长尾正文覆盖 + 结构', () => {
  const localIds = local.tools.map((x) => x.id);
  const miss = localIds.filter((id) => {
    const a = art[id];
    return (
      !a ||
      !a.intro ||
      a.intro.length < 60 ||
      !a.steps ||
      a.steps.length < 3 ||
      !a.faq ||
      a.faq.length < 2 ||
      !a.pitfalls ||
      a.pitfalls.length < 2 ||
      a.pitfalls.some((p) => !p.title || !p.body)
    );
  });
  assert(!miss.length, '缺内容: ' + miss.join(', '));
  return `${localIds.length}/${localIds.length}（简介+步骤+FAQ+常见错误）`;
});

check('工具自身 usage/tips/scenarios', () => {
  const bad = [];
  for (const t of local.tools) {
    const mod = readFileSync(join(root, 'tools', t.id, 'run.js'), 'utf8');
    if (!mod.includes('export const manifest')) bad.push(t.id + '(manifest)');
    if (!mod.includes('export async function run')) bad.push(t.id + '(run)');
  }
  assert(!bad.length, '异常: ' + bad.join(', '));
  return `${local.tools.length} 个模块导出正常`;
});

// v3.27：上一条只查「文件里有没有 export 这两行」，查不出反引号没配对这类语法错——
// 而 run.js 是浏览器动态 import 的，构建期不解析它，于是页面生成成功、结构断言全过，
// 用户打开才看到「工具加载失败」。media-info 漏一个反引号就是这么漏过去的（浏览器测试抓到的）。
// 这里真的让 V8 解析一遍：只解析不执行（不碰 DOM），一个进程跑完 62 个约 0.25 秒。
check('工具脚本语法可解析（run.js）', () => {
  const r = spawnSync(process.execPath, ['--experimental-vm-modules', '--no-warnings', 'scripts/lib/parse-tools.cjs', root], {
    cwd: root,
    encoding: 'utf8',
  });
  const out = (r.stdout || '').trim();
  assert(r.status === 0, '有 run.js 解析失败：' + out.split('\n').slice(0, 3).join(' | '));
  return `${out.replace(/^OK /, '')} 个 run.js 通过 V8 解析`;
});

// ---------- 2.5 资源库 ----------
check('资源库数据结构', () => {
  assert(res.collections?.length, '没有 collections');
  const bad = [];
  for (const c of res.collections) {
    if (!c.slug || !c.title || !c.desc || !c.intro) bad.push(c.slug + '(缺字段)');
    else if (c.intro.length < 80) bad.push(c.slug + '(导语过短)');
    if (!c.items || c.items.length < 6) bad.push(c.slug + '(条目 <6)');
  }
  assert(!bad.length, bad.join(', '));
  return `${res.collections.length} 个合集 / ${res.collections.reduce((a, c) => a + c.items.length, 0)} 条资源`;
});

check('资源条目标注授权', () => {
  const bad = [];
  for (const c of res.collections) {
    for (const it of c.items) {
      if (!it.url || !/^https?:\/\//.test(it.url)) bad.push(`${c.slug}/${it.name}(url)`);
      if (!it.license || it.license.length < 2) bad.push(`${c.slug}/${it.name}(license)`);
      if (!it.note || it.note.length < 15) bad.push(`${c.slug}/${it.name}(note)`);
      if (!it.source) bad.push(`${c.slug}/${it.name}(source)`);
    }
  }
  assert(!bad.length, bad.slice(0, 6).join(', '));
  return '每条都有 url / 授权 / 来源 / 推荐语';
});

// v3.24：正文拆出首屏这件事必须有人盯着。否则哪天有人「顺手」把 note 写回 resources.json，
// 页面照样正常显示，只有首屏悄悄背着 3.8 KB 上路——这种退化只有断言看得见。
check('资源正文不在首屏', () => {
  const raw = read('resources.json');
  const back = raw.collections.reduce((a, c) => a + c.items.filter((i) => 'note' in i).length, 0);
  assert(!back, `${back} 条正文又写回了 resources.json（首屏会重新背上约 3.8 KB）`);

  const notes = read('resources-notes.json');
  const total = raw.collections.reduce((a, c) => a + c.items.length, 0);
  const have = raw.collections.reduce((a, c) => a + Object.keys(notes.notes[c.slug] || {}).length, 0);
  assert(have === total, `正文 ${have} 条 / 条目 ${total} 条，对不上`);

  const missing = res.__missingNotes || [];
  assert(!missing.length, `缺正文: ${missing.slice(0, 5).join(', ')}`);
  return `${total} 条正文在 resources-notes.json 按需加载`;
});

// v3.32：目录数据的证据字段必须留在源文件。evidence / linkStatus 只有构建期写页面时用得到，
// 浏览器从不读；它们要是跟着一起回到首屏，页面照样正常，只有体积悄悄涨 1 KB——
// 和「资源正文被写回首屏」是同一类退化，同样只有断言看得见。
check('目录证据不在首屏', () => {
  const budget = read('perf-budget.json');
  assert(
    !budget.bootData.includes('tools/directory.json'),
    '首屏启动数据又列了源文件 tools/directory.json——证据字段会跟着回到首屏'
  );
  assert(budget.bootData.includes('tools/directory-boot.json'), '启动数据缺 tools/directory-boot.json');

  const boot = read('tools/directory-boot.json');
  const left = buildOnlyFieldsLeft(boot);
  assert(!left.length, `启动副本里还有构建期字段（${BOOT_DROP.join(' / ')}）：${left.slice(0, 4).join(', ')}`);

  // 副本必须是源的严格派生：源改了却没重建，这里直接红。这种不同步在页面上完全看不出来
  // ——详情页的「证据」行由源文件渲染，而卡片列表读的是副本，两边各自都是对的。
  const src = read('tools/directory.json');
  const want = JSON.stringify(slimDirectory(src).tools);
  assert(JSON.stringify(boot.tools) === want, 'tools/directory-boot.json 与源不同步，重跑 npm run build');

  const client = readFileSync(join(root, 'assets', 'app.js'), 'utf8') + readFileSync(join(root, 'assets', 'my.js'), 'utf8');
  assert(!client.includes("fetch('/tools/directory.json')"), 'app.js / my.js 又去取源文件了（首屏重新背上约 1 KB）');

  const sw = readFileSync(join(root, 'sw.js'), 'utf8');
  assert(sw.includes('"/tools/directory-boot.json"'), '离线清单里没有启动副本——断网后目录工具会整片消失');
  assert(!sw.includes('"/tools/directory.json"'), '离线清单还在装源文件（多装 1 KB，且没有任何页面取它）');
  return `${boot.tools.length} 条目录首屏只带启动副本，证据字段留在源文件`;
});

check('资源库静态页', () => {
  assert(existsSync(join(root, 'resources', 'index.html')), '缺 /resources/');
  const miss = res.collections.filter((c) => !existsSync(join(root, 'resources', c.slug, 'index.html'))).map((c) => c.slug);
  assert(!miss.length, '缺合集页: ' + miss.join(', '));
  return `1 + ${res.collections.length} 页`;
});

// ---------- 2.6 专题 / 日志 / API / RSS ----------
check('专题数据结构', () => {
  assert(topics.topics?.length >= 1, '没有专题');
  const bad = [];
  for (const t of topics.topics) {
    if (!t.slug || !t.title || !t.intro || !t.desc) bad.push(t.slug + '(缺字段)');
    if (!t.tools || t.tools.length < 3) bad.push(t.slug + '(工具 <3)');
    if (!t.guides || t.guides.length < 2) bad.push(t.slug + '(常见问题 <2)');
    const miss = (t.tools || []).filter((id) => !ids.has(id));
    if (miss.length) bad.push(`${t.slug}(引用不存在: ${miss.join(',')})`);
    if (!existsSync(join(root, 'topics', t.slug, 'index.html'))) bad.push(t.slug + '(缺静态页)');
  }
  assert(!bad.length, bad.join('; '));
  return `${topics.topics.length} 个专题`;
});

check('评测数据结构', () => {
  assert(evals.evaluations?.length >= 1, '没有评测');
  const bad = [];
  for (const ev of evals.evaluations) {
    if (!ev.slug || !ev.title || !ev.summary || !ev.date) bad.push(ev.slug + '(索引缺字段)');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ev.date || '')) bad.push(ev.slug + '(日期格式)');
    if (typeof ev.itemCount !== 'number' || ev.itemCount < 2) bad.push(ev.slug + '(对比项 <2)');
    // v3.68：并入教程体系的代价是报告也吃同一套纪律——结论必须带「怎么测的、哪天测的」
    if (!ev.tested || !ev.tested.method || !/^\d{4}-\d{2}-\d{2}$/.test(ev.tested.at || '')) bad.push(ev.slug + '(缺 tested：method + at)');
    else if (ev.tested.at !== ev.date) bad.push(ev.slug + '(tested.at 与 date 不一致)');
    if (!existsSync(join(root, 'evaluations', ev.slug, 'index.html'))) bad.push(ev.slug + '(缺静态页)');
    const bodyPath = join(root, 'evaluations', ev.slug + '.json');
    if (!existsSync(bodyPath)) {
      bad.push(ev.slug + '(缺正文)');
      continue;
    }
    const full = read('evaluations/' + ev.slug + '.json');
    // 索引与正文必须指的是同一篇：两边标题对不上，说明改了正文忘了重建索引
    if (full.title !== ev.title) bad.push(ev.slug + '(索引与正文标题不一致)');
    if (!full.verdict) bad.push(ev.slug + '(缺结论)');
    if (!full.items || full.items.length !== ev.itemCount) bad.push(ev.slug + '(对比项数不一致)');
    if (!full.body || full.body.length < 2) bad.push(ev.slug + '(正文 <2 段)');
    for (const it of full.items || []) {
      if (!it.name || !it.type || !it.privacy) bad.push(`${ev.slug}(${it.name || '?'} 缺字段)`);
      if (!Array.isArray(it.pros) || !Array.isArray(it.cons)) bad.push(`${ev.slug}(${it.name || '?'} 缺优劣)`);
    }
    // 「怎么用」一旦给了，就得是能照着做的：每块至少 2 步
    for (const u of full.usage || []) {
      if (!u.name || !Array.isArray(u.steps) || u.steps.length < 2) bad.push(`${ev.slug}(使用说明不完整: ${u.name || '?'})`);
    }
    if ((full.usage || []).length && !full.method) bad.push(ev.slug + '(有使用说明但没写测试方式)');
    const miss = (full.relatedTools || []).filter((id) => !ids.has(id));
    if (miss.length) bad.push(`${ev.slug}(引用不存在: ${miss.join(',')})`);
  }
  assert(!bad.length, bad.join('; '));
  return `${evals.evaluations.length} 篇评测（索引 ${Math.round(statSync(join(root, 'evaluations.json')).size / 1024)} KB）`;
});

// 全站 HTML 清单。几条「某个东西不许出现在某些页面」的检查都要用，扫一次省得各写一遍。
const HTML_FILES = (() => {
  const out = [];
  const skip = new Set(['assets', '.git', 'node_modules', '.workbuddy']);
  const walk = (d) => {
    for (const f of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, f.name);
      if (f.isDirectory()) {
        if (!skip.has(f.name)) walk(p);
        continue;
      }
      if (f.name.endsWith('.html')) out.push(p);
    }
  };
  walk(root);
  return out;
})();

check('工具分类页（v3.13）', () => {
  // 分类从「首页筛选参数」变成独立页面后，最容易出的问题是三处对不上：
  // 文案里的 name 与 tools.json 的 category、静态页上的工具清单与真实归属、
  // 以及 SPA 那份单类 JSON 没生成。任何一处漏了，页面上就会少工具或整页空白。
  const copy = read('content/categories.json').categories;
  const allTools = [...local.tools, ...dir.tools];
  const cats = [...new Set(allTools.map((t) => t.category))];
  assert(copy.length === cats.length, `文案 ${copy.length} 条 ≠ 实际分类 ${cats.length} 个`);
  const bad = [];
  const seen = new Set();
  for (const c of copy) {
    if (seen.has(c.slug)) bad.push(`${c.slug}(slug 重复)`);
    seen.add(c.slug);
    if (!cats.includes(c.name)) bad.push(`${c.slug}(分类名对不上 tools.json)`);
    if (!c.title || !c.tagline || !c.intro) bad.push(`${c.slug}(缺标题/导语)`);
    if ((c.scenarios || []).length < 3) bad.push(`${c.slug}(场景 <3)`);
    if ((c.howto || []).length < 3) bad.push(`${c.slug}(挑选建议 <3)`);
    if ((c.faq || []).length < 3) bad.push(`${c.slug}(FAQ <3)`);
    const page = join(root, 'categories', c.slug, 'index.html');
    if (!existsSync(page)) {
      bad.push(`${c.slug}(缺静态页)`);
      continue;
    }
    const h = readFileSync(page, 'utf8');
    for (const t of ['CollectionPage', 'ItemList', 'BreadcrumbList', 'FAQPage']) {
      if (!h.includes(`"@type":"${t}"`)) bad.push(`${c.slug}(缺 ${t})`);
    }
    const mine = allTools.filter((t) => t.category === c.name);
    const linked = mine.filter((t) => h.includes(`href="/tools/${t.id}/"`)).length;
    if (linked !== mine.length) bad.push(`${c.slug}(工具内链 ${linked}/${mine.length})`);
    if (!existsSync(join(root, 'categories', c.slug + '.json'))) bad.push(`${c.slug}(缺单类 JSON)`);
  }
  if (!existsSync(join(root, 'categories', 'index.html'))) bad.push('缺分类总览页');
  if (!existsSync(join(root, 'categories', 'index.json'))) bad.push('缺分类总览 JSON');
  assert(!bad.length, bad.join('; '));
  return `${copy.length} 个分类页（场景/挑选/FAQ + 四类结构化数据）`;
});

check('分类内链不再回首页', () => {
  // /?cat=xxx 会把用户丢回首页的一个筛选状态：分类页白做，链接也没法被单独分享
  const bad = [];
  for (const p of HTML_FILES) {
    // 只认真正的链接：更新日志里会原样引用「href="/?cat=」这句话，按纯文本匹配会误报
    if (/<a[^>]+href="\/\?cat=/.test(readFileSync(p, 'utf8'))) bad.push(p.slice(root.length + 1).replace(/\\/g, '/'));
  }
  assert(!bad.length, `仍有 ?cat= 内链：${bad.slice(0, 3).join(', ')}`);
  return '全站分类链接均指向 /categories/<slug>/';
});

check('首页结构化数据不外溢', () => {
  // index.html 既是页面、又是其他页面的模板。它的 WebSite/Organization/SearchAction
  // 一旦被当成模板内容带出去，全站每个页面都会声明「我是那个网站」——十几个页面各嵌一份
  // SearchAction，语义上说不通，也是白塞的体积。v3.13 修的就是这个。
  const bad = [];
  for (const p of HTML_FILES) {
    if (p === join(root, 'index.html')) continue;
    if (readFileSync(p, 'utf8').includes('"#website"')) bad.push(p.slice(root.length + 1).replace(/\\/g, '/'));
  }
  assert(!bad.length, `首页 ld+json 出现在：${bad.slice(0, 3).join(', ')}`);
  const home = readFileSync(join(root, 'index.html'), 'utf8');
  assert(home.includes('"SearchAction"'), '首页反而丢了 SearchAction');
  return `${HTML_FILES.length - 1} 个非首页页均无首页 ld+json`;
});

check('更新日志结构', () => {
  assert(changelog.entries?.length >= 1, '没有记录');
  const bad = changelog.entries.filter((e) => !e.version || !e.date || !e.items?.length);
  assert(!bad.length, '条目字段不全');
  return `${changelog.entries.length} 条记录`;
});

check('公开 API 与 RSS', () => {
  const apiPath = join(root, 'api', 'tools.json');
  assert(existsSync(apiPath), '缺 api/tools.json');
  const api = JSON.parse(readFileSync(apiPath, 'utf8'));
  assert(api.tools.length === all.length, `API 工具数 ${api.tools.length} ≠ ${all.length}`);
  assert(api.total === all.length, 'API total 不一致');
  const feed = readFileSync(join(root, 'feed.xml'), 'utf8');
  assert(feed.includes('<rss') && feed.includes('<item>'), 'feed.xml 结构异常');
  return `API ${api.tools.length} 条 / RSS ${(feed.match(/<item>/g) || []).length} 项`;
});

// ---------- 3. 静态页与 sitemap ----------
check('每个工具都有静态页', () => {
  const miss = all.filter((t) => !existsSync(join(root, 'tools', t.id, 'index.html'))).map((t) => t.id);
  assert(!miss.length, `缺 ${miss.length} 个: ` + miss.slice(0, 8).join(', ') + (miss.length > 8 ? ' …' : ''));
  return `${all.length} 个页面`;
});

check('静态页含必备 meta', () => {
  const sample = all.slice(0, 12);
  const bad = [];
  for (const t of sample) {
    const html = readFileSync(join(root, 'tools', t.id, 'index.html'), 'utf8');
    if (!/<title>[^<]{5,}<\/title>/.test(html)) bad.push(t.id + '(title)');
    if (!/rel="canonical" href="https?:\/\//.test(html)) bad.push(t.id + '(canonical)');
    if (!/application\/ld\+json/.test(html)) bad.push(t.id + '(jsonld)');
    if (!/og:image" content="https?:\/\//.test(html)) bad.push(t.id + '(og:image)');
  }
  assert(!bad.length, '异常: ' + bad.join(', '));
  return `抽查 ${sample.length} 页均含 title/canonical/JSON-LD/og:image`;
});

check('sitemap 与页面一致', () => {
  const sm = readFileSync(join(root, 'sitemap.xml'), 'utf8');
  const locs = [...sm.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  const expect = all.length + 4; // 首页 + 84 工具 + about/submit/feedback（+尾部余量）
  assert(locs.length >= all.length, `sitemap 只有 ${locs.length} 条，少于工具数 ${all.length}`);
  return `${locs.length} 条 URL`;
});

check('静态页数（工具 + 说明页）', () => {
  const toolPages = readdirSync(join(root, 'tools')).filter((d) => existsSync(join(root, 'tools', d, 'index.html'))).length;
  // 说明页清单来自页面注册表（v3.20）。以前这里是手写数组，加一页忘一处就静默漏测。
  const miss = staticPaths().filter((p) => !existsSync(join(root, p === '/' ? 'index.html' : p.slice(1) + 'index.html')));
  assert(toolPages === all.length, `工具页 ${toolPages} ≠ 工具数 ${all.length}`);
  assert(!miss.length, `静态页缺: ${miss.join(', ')}`);
  return `${toolPages} + ${staticPaths().length - 1}`;
});

// ---------- v3.20：页面注册表反向闸门 ----------
// 「产物里有的页面，注册表里必须也有」。这是七处接线能收敛成一处的前提：
// 注册表写了但没人消费会被这个闸门发现，产物生成了但没进注册表也会。
check('产物页面都在注册表内', () => {
  const orphan = [];
  const walk = (dir, depth) => {
    if (depth > 3) return;
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === '.git' || name === 'assets') continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p, depth + 1);
      else if (name === 'index.html' && p !== join(root, 'index.html')) {
        const url = '/' + p.slice(root.length + 1).replace(/\\/g, '/').replace(/index\.html$/, '');
        if (!matchPage(url)) orphan.push(url);
      }
    }
  };
  walk(root, 0);
  assert(
    !orphan.length,
    `这些页面建出来了但没在 scripts/lib/pages-registry.mjs 里登记（等于没人测）: ${orphan.slice(0, 6).join(', ')}${orphan.length > 6 ? ` …共 ${orphan.length} 个` : ''}`
  );
  return `全部 ${pagePatterns().length} 条模式覆盖产物`;
});

check('公开文案计数与数据一致', () => {
  const total = all.length;
  const home = readFileSync(join(root, 'index.html'), 'utf8');
  // 首页三处计数（meta description / og / hero 提示）+ 所有生成页的 twitter:description
  const nums = [...home.matchAll(/(\d+) 个(?:精选)?开源工具/g)].map((m) => +m[1]);
  nums.push(...[...home.matchAll(/(\d+) 个工具 ·/g)].map((m) => +m[1]));
  // v3.20：首屏那句改成「N 个在本机跑 · M 个已收录」，总数字样变了，闸门要跟上
  nums.push(...[...home.matchAll(/(\d+) 个已收录/g)].map((m) => +m[1]));
  nums.push(...[...home.matchAll(/(\d+) listed/g)].map((m) => +m[1]));
  assert(nums.length >= 4, `首页计数只有 ${nums.length} 处，meta 可能被改动`);
  const wrong = nums.filter((n) => n !== total);
  assert(!wrong.length, `首页计数 ${[...new Set(wrong)].join('/')} ≠ 实际 ${total}`);
  // 本机执行数必须单独说清楚：把 62 条外链也算进「数据不出设备」，
  // 正是 v3.19 刚在首页修掉的错，别在这一版又混回去。
  // 中文在 data-zh 与正文里各出现一次，英文只在 data-en 里——所以判「至少一处 + 每处都对」，
  // 不判固定条数（那种断言改一次排版就红，却抓不到真错）。
  const localNums = [...home.matchAll(/(\d+) 个在本机跑/g)].map((m) => +m[1]);
  const localEn = [...home.matchAll(/(\d+) run in your browser/g)].map((m) => +m[1]);
  assert(localNums.length && localEn.length, '首屏缺少「N 个在本机跑 / N run in your browser」的分开陈述（中英都要有）');
  assert(
    [...localNums, ...localEn].every((n) => n === local.tools.length),
    `首屏「本机跑」写作 ${[...new Set([...localNums, ...localEn])].join('/')}，实际本地工具 ${local.tools.length} 个`
  );
  // 抽查生成页的 twitter:description（fillMeta 不覆盖它，历史上漏改过）
  const probe = readFileSync(join(root, 'tools', all[0].id, 'index.html'), 'utf8');
  const m = probe.match(/name="twitter:description" content="精选 (\d+) 个开源工具/);
  assert(m && +m[1] === total, `生成页 twitter:description 计数 ${m ? m[1] : '缺失'} ≠ ${total}`);
  return `${total} 个工具 / ${nums.length} 处文案`;
});

// ---------- v3.20：产物里不许出现 undefined ----------
check('产物不含 undefined', () => {
  // 真实事故：更新日志渲染 `e.version · e.title`，而条目只有 date/version/items 三个字段，
  // 于是 5 个版本在页面上写成「v3.18 · undefined」。这类错误不报错、不 404，
  // 只有人恰好点开那一页才看得见——所以交给闸门盯，别指望有人记得看。
  //
  // 判「故障形态」而不是「这个词」：更新日志自己会讨论这个词（这条记录就在讨论），
  // 全文匹配会让文案不敢提它。真正说明渲染出事的，是它出现在插值位置——
  // 分隔符后面、属性值里、或独占一个文本节点。
  const SHAPES = [/·\s*undefined/g, /="undefined"/g, />\s*undefined\s*</g, /undefined<\/(?:p|li|h2|div|span|a)>/g];
  const bad = [];
  const walk = (dir, depth) => {
    if (depth > 4) return;
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === '.git' || name === 'vendor' || name === 'assets') continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p, depth + 1);
      else if (name === 'index.html') {
        const html = readFileSync(p, 'utf8');
        const hit = SHAPES.find((re) => re.test(html));
        if (hit) bad.push(`${p.slice(root.length + 1)}（${html.match(hit)[0].trim()}）`);
      }
    }
  };
  walk(root, 0);
  assert(!bad.length, `渲染出 undefined: ${bad.slice(0, 6).join(', ')}`);
  return '全站 HTML 无 undefined 插值';
});

// ---------- v3.22：存储键四向闭合 ----------
// v3.20 只对了「隐私页 ⊇ 源码字面量」一个方向，漏掉的三个方向各自对应一类真实错法：
//   死键（清单有、代码没有）→ 隐私页在说一件已经不存在的事
//   未申报（代码有、清单没有）→ 隐私页漏说，正是当初 draft 那个矛盾的产生方式
//   绕过 store（裸 'toolhub:' 字面量）→ 前缀、迁移、兜错对它全部不生效
check('存储键四向闭合（v3.22）', () => {
  const { keys, problems } = checkStorageKeys(root);
  assert(!problems.length, problems.join('；'));
  return `${keys.length} 个键：清单 / 源码 / 隐私页 / 前缀唯一，四处一致`;
});

// 隐私页那张表必须真的是渲染出来的，不是手抄的。
// 判据：行数恰好等于清单长度。手抄的表在加键那天不会自动长出这一行。
check('隐私页键表由清单渲染（v3.22）', () => {
  const { KEYS } = storeKeys;
  const html = readFileSync(join(root, 'privacy', 'index.html'), 'utf8');
  assert(html.includes('<th>键名</th><th>存了什么</th><th>上限</th>'), '隐私页没有那张键表（还是 <ul> 手抄版？）');
  const rows = (html.match(/<tr><td><code>toolhub:/g) || []).length;
  assert(rows === KEYS.length, `表里 ${rows} 行，清单 ${KEYS.length} 个键 —— 有人手改过这张表`);
  return `${rows} 行，与清单逐条对应`;
});

// /my/ 面板同样由清单驱动：容器在、模块在、清除按钮由 clearableGroups() 生成。
// 这几条只能证明「接了线」，真正的行为（点了确实清空）由 browser-test 在真浏览器里跑。
check('我的数据页接入（v3.22）', () => {
  const html = readFileSync(join(root, 'my', 'index.html'), 'utf8');
  assert(/style\.my\.css/.test(html), '/my/ 没有引入自己的样式表');
  assert(/我的数据/.test(html), '/my/ 缺少标题');
  assert(existsSync(join(root, 'assets', 'my.js')), '缺 assets/my.js');
  const my = readFileSync(join(root, 'assets', 'my.js'), 'utf8');
  assert(/clearableGroups\(\)/.test(my), '清除按钮没有从清单生成（手写的那份迟早会漏键）');
  assert(/byGroup\(\)/.test(my), '存储明细没有从清单生成');
  // v3.37：流程参数以前存了但找不到——只有回 /workflows/ 选对那一条才看得见。
  // 这三条分别对应「有区块」「能删」「能跳回去跑」，缺任何一个，那一块就是摆设。
  assert(/flowsBlock\(\)/.test(my), '工作台没有「我的流程」区块（流程参数存了但找不到）');
  assert(/data-flow-del/.test(my), '我的流程缺删除入口（只能存不能删，等于只能增不能减）');
  assert(/workflows\/\?flow=/.test(my), '我的流程缺「去跑」深链（看得到用不上）');
  const reg = readFileSync(join(root, 'scripts', 'lib', 'pages-registry.mjs'), 'utf8');
  assert(/path: '\/my\/'/.test(reg), '/my/ 没进页面注册表（离线包与体检都会漏掉它）');
  return '容器 + 模块 + 清单驱动 + 注册表';
});

// 工作流页（v3.23）：页面 / 引擎 / 流程定义三样缺一不可，而且首屏一个字节都不该沾。
// 这几条只证明「接上了」；「点运行真的跑完、坏输入真的停住」由 browser-test 负责。
check('工作流页接入（v3.23）', () => {
  const html = readFileSync(join(root, 'workflows', 'index.html'), 'utf8');
  assert(/style\.workflows\.css/.test(html), '/workflows/ 没有引入自己的样式表');
  // 挂载点写在 pages.js 的模板里（静态产物只放给爬虫看的正文，SPA 正文由模板渲染）
  const pagesJs = readFileSync(join(root, 'assets', 'lib', 'pages.js'), 'utf8');
  assert(/id="flow-app"/.test(pagesJs), '投稿页模板里缺 #flow-app 挂载点，引擎没有地方可挂');
  assert(/<h1>工作流<\/h1>/.test(html) && /workflows\.json/.test(html), '/workflows/ 的静态正文没写清「流程定义在哪、怎么校验」');
  for (const f of ['assets/workflow.js', 'assets/lib/workflow-core.js', 'assets/style.workflows.css', 'workflows/workflows.json']) {
    assert(existsSync(join(root, f)), `缺 ${f}`);
  }
  const reg = readFileSync(join(root, 'scripts', 'lib', 'pages-registry.mjs'), 'utf8');
  assert(/path: '\/workflows\/'/.test(reg), '/workflows/ 没进页面注册表（离线包与体检都会漏掉它）');
  // 首屏不许为它付字节：引擎只能是动态 import（静态 import 会让首页多解析 10 KB）
  // v3.32：页面型路由（含页面级模块挂载表）搬到 assets/open-page.js，源码断言读合并后的两份
  const app =
    readFileSync(join(root, 'assets', 'app.js'), 'utf8') + '\n' + readFileSync(join(root, 'assets', 'open-page.js'), 'utf8');
  assert(!/^import[^\n]*workflow/m.test(app), 'app.js 静态 import 了工作流引擎——首屏会为它付解析成本');
  // 挂载侧在 v3.23 收成了一张表（容器 id → 模块 → 导出），所以「动态加载」不再长成
  // import('/assets/workflow.js') 这一行。断言对事不对形：地址在表里，且模块确实经由
  // import() 的变量形式加载。钉死某一行字面量的写法，会在下一次重构时变成假红。
  assert(/'\/assets\/workflow\.js'/.test(app), 'app.js 的挂载表里没有工作流引擎，页面会只剩空壳');
  assert(/await import\(\s*mod\s*\)/.test(app), 'app.js 没有按需 import 页面模块（工作流页会只剩空壳）');
  const sw = readFileSync(join(root, 'sw.js'), 'utf8');
  assert(sw.includes('/assets/workflow.js'), '工作流引擎没进离线包（断网打开是一片空白）');
  assert(sw.includes('/workflows/workflows.json'), '流程定义没进离线包（断网只剩空壳）');
  return '页面 + 引擎 + 流程定义 + 注册表 + 离线包';
});

// 做了的页面必须有入口（v3.22.2 的用户反馈换来的）。v3.50 起工作流退出顶级导航、
// 降到页脚——入口换位置可以，但「每个页面都找得到」这条不变。
check('工作流页在页脚有入口（v3.50 降级）', () => {
  const home = readFileSync(join(root, 'index.html'), 'utf8');
  assert(!/data-nav="workflows"/.test(home), '工作流又回到了主导航——v3.50 定的是降到页脚，改回来要连测试一起改');
  const m = home.match(/<a href="\/workflows\/"[^>]*data-zh="工作流"[^>]*>/);
  assert(m, '首页页脚没有指向 /workflows/ 的入口——做了页面却进不去，等于没做');
  assert(/data-en="Workflows"/.test(m[0]), '页脚工作流入口缺英文文案');
  for (const p of ['tools', 'about', 'submit']) {
    const f = join(root, p, 'index.html');
    if (!existsSync(f)) continue;
    assert(/href="\/workflows\/"/.test(readFileSync(f, 'utf8')), `${p}/ 页的页脚里没有工作流入口（模板改了但产物没重建）`);
  }
  return '页脚 → /workflows/，中英齐备，产物同步';
});

// ---------- v3.20：更新日志正文必须转义 ----------
// 条目里一直有 `/tools/<id>/`、`<main>`、`<script>` 这类技术写法。它们是数据，
// 但过去直接拼进 HTML，浏览器当标签解析：`<id>` 被吞掉，`<script>` 真的注入一段脚本。
check('更新日志正文已转义', () => {
  const html = readFileSync(join(root, 'changelog', 'index.html'), 'utf8');
  const raw = ['tools/<id>', '<main>', '<script>undefined'].filter((s) => html.includes(s));
  assert(!raw.length, `正文里有未转义标签: ${raw.join(', ')}`);
  assert(html.includes('tools/&lt;id&gt;'), '技术写法应当以转义形式显示，否则读者看到的内容是缺的');
  return '技术写法按文本显示';
});

// ---------- 4. 资源与可疑内容 ----------
check('关键资源存在', () => {
  const files = [
    'index.html', '404.html', 'robots.txt', 'sitemap.xml', 'site.webmanifest', 'sw.js',
    'package.json', 'analytics.json', 'perf-budget.json',
    '_worker.js/index.js', 'assets/lib/security-headers.js',
    'assets/app.js', 'assets/style.css', 'assets/pyodide-runtime.js', 'assets/og.png',
    'assets/icon-512.png', 'assets/icon-180.png', 'i18n.json', 'i18n-detail.json',
  ];
  const miss = files.filter((f) => !existsSync(join(root, f)));
  assert(!miss.length, '缺文件: ' + miss.join(', '));
  const small = files.filter((f) => existsSync(join(root, f)) && statSync(join(root, f)).size < 50);
  assert(!small.length, '文件过小可能为空: ' + small.join(', '));
  return `${files.length} 个文件`;
});

check('无占位/调试残留', () => {
  const targets = ['assets/app.js', 'index.html', '404.html'];
  const badPatterns = [/undefined<\/b>/, /lorem ipsum/i, /TODO:/, /console\.log\('debug/, /\$\{t\('三'/];
  const hits = [];
  for (const f of targets) {
    const s = readFileSync(join(root, f), 'utf8');
    for (const p of badPatterns) if (p.test(s)) hits.push(`${f} → ${p}`);
  }
  assert(!hits.length, hits.join('; '));
  return '干净';
});

check('sw 版本号与 changelog 一致', () => {
  const sw = readFileSync(join(root, 'sw.js'), 'utf8');
  const m = sw.match(/const VERSION = "([^"]+)"/);
  assert(m, '未找到 VERSION 常量');
  const latest = JSON.parse(readFileSync(join(root, 'changelog.json'), 'utf8')).entries[0].version;
  assert(m[1] === `toolhub-${latest}`, `sw 版本 ${m[1]} ≠ changelog 最新 ${latest}（忘了 npm run build？）`);
  assert(/由 scripts\/gen-sw\.mjs 生成/.test(sw), 'sw.js 不是构建期生成的（会被手改覆盖）');
  return m[1];
});

check('部署安全：不发布版本库与本地环境', () => {
  const ig = readFileSync(join(root, '.assetsignore'), 'utf8');
  const must = ['.git/', '.wrangler/', 'node_modules/'];
  const bad = must.filter((x) => !ig.split('\n').map((l) => l.trim()).includes(x));
  assert(!bad.length, '缺排除项: ' + bad.join(', '));
  // .git 若被发布，任何人都能下载完整提交历史。
  // 没有 .git 的目录多半是 git archive 导出的快照（外包 / 交接），
  // 这种场景下没有版本库可供发布，检查不适用——报红只会让收包方以为环境坏了。
  if (!existsSync(join(root, '.git'))) return '排除项已配（快照无 .git，跳过版本库检查）';
  return '.git / .wrangler / node_modules 已排除';
});

// ---------- 5. 无障碍基础 ----------
check('无障碍基础（skip link / 地标 / aria）', () => {
  const home = readFileSync(join(root, 'index.html'), 'utf8');
  const bad = [];
  if (!/class="skip-link" href="#main-content"/.test(home)) bad.push('缺 skip link');
  if (!/id="main-content"/.test(home)) bad.push('main 缺 id');
  if (!/<nav[^>]+aria-label=/.test(home)) bad.push('nav 缺 aria-label');
  if (!/id="search"[^>]+aria-label=/.test(home)) bad.push('搜索框缺 aria-label');
  if (!/id="gsearch"[^>]+role="dialog"/.test(home)) bad.push('搜索面板 #gsearch 缺 dialog 语义');
  // 工具页（由模板生成）同样具备
  const sample = all.slice(0, 6);
  const miss = sample.filter((t) => {
    const h = readFileSync(join(root, 'tools', t.id, 'index.html'), 'utf8');
    return !/class="skip-link"/.test(h) || !/id="main-content"/.test(h);
  }).map((t) => t.id);
  if (miss.length) bad.push('工具页缺: ' + miss.join(','));
  // 结果区 aria-live
  // v3.3：工具页（结果区 aria-live 等）已拆到 assets/tool-page.js，源码断言要读合并后的两份
  const appSrc =
    readFileSync(join(root, 'assets', 'app.js'), 'utf8') + '\n' + readFileSync(join(root, 'assets', 'tool-page.js'), 'utf8');
  if (!/id="tool-result"[^>]+aria-live="polite"/.test(appSrc)) bad.push('结果区缺 aria-live');
  // 卡片键盘可达（div 卡片需要 tabindex + role + Enter/Space）
  if (!/function kbLink\(/.test(appSrc)) bad.push('缺 kbLink 辅助函数');
  if (!/tabIndex = 0/.test(appSrc) || !/setAttribute\('role', 'link'\)/.test(appSrc)) bad.push('卡片缺键盘可达处理');
  // 焦点样式
  const css = readFileSync(join(root, 'assets/style.css'), 'utf8');
  if (!/:focus-visible/.test(css)) bad.push('缺 focus-visible 样式');
  if (!/prefers-reduced-motion/.test(css)) bad.push('缺 reduced-motion');
  assert(!bad.length, bad.join('; '));
  return 'skip link + landmark + aria + focus-visible';
});

check('页面型路由按需加载（v3.32）', () => {
  // 这八个页面首页一次都进不去（about / submit / feedback / privacy / batch / offline / my / workflows），
  // 它们的渲染代码搬到了 assets/open-page.js。**这里防的是它被谁「顺手」搬回来**：
  // 首屏脚本每多 1 KB，所有访客都要付；而页面的使用频率是「偶尔」。
  const shell = readFileSync(join(root, 'assets', 'app.js'), 'utf8');
  const modPath = join(root, 'assets', 'open-page.js');
  assert(existsSync(modPath), '缺 assets/open-page.js：页面型路由无处可去');
  const mod = readFileSync(modPath, 'utf8');
  assert(/export async function openPage\(/.test(mod), 'open-page.js 没有导出 openPage');
  // 依赖必须显式传入：模块里一旦出现「以为 app.js 的变量还在」的写法，只有当用户真的点进
  // 某个页面才会 ReferenceError —— 首页与工具页测试全绿，最难发现。抽几个关键名钉住。
  for (const dep of ['loadRegistry', 'makePages', 'stateHTML', 'ensureCss']) {
    assert(new RegExp('\\b' + dep + '\\b').test(mod), 'open-page.js 没用到 ' + dep + '，依赖注入怕是漏了');
  }
  assert(/import\('\/assets\/open-page\.js'\)/.test(shell), '首屏没有按需加载 open-page.js 的入口（这些页面会打不开）');
  assert(!/makePages\(reg/.test(shell), '页面渲染实体又写回了 app.js——首屏会重新背上约 1.3 KB');
  const sw = readFileSync(join(root, 'sw.js'), 'utf8');
  assert(sw.includes('/assets/open-page.js'), '按需模块没进离线包：断网打开这八个页面会白屏');
  const tpl = readFileSync(join(root, 'index.html'), 'utf8');
  assert(!/src="[^"]*open-page\.js/.test(tpl), '首屏 <script> 里不该出现 open-page.js');
  return '8 个页面型路由走按需模块，首屏只留薄壳';
});
check('结果出口契约（text / files）', () => {
  const localDirs = readdirSync(join(root, 'tools')).filter((d) => existsSync(join(root, 'tools', d, 'run.js')));
  const src = (d) => readFileSync(join(root, 'tools', d, 'run.js'), 'utf8');
  const covered = localDirs.filter((d) => /^\s{2,6}(text|files)\s*[:,]/m.test(src(d)));
  const bad = [];
  if (covered.length < 30) bad.push(`仅 ${covered.length}/${localDirs.length} 个工具返回 text/files`);
  // 不允许回退成工具自绘复制按钮或下载链接（否则无法统一回收 objectURL）
  const legacy = localDirs.filter((d) => /id="copy-btn"/.test(src(d)));
  if (legacy.length) bad.push('自绘复制按钮: ' + legacy.join(','));
  const appSrc2 =
    readFileSync(join(root, 'assets', 'app.js'), 'utf8') + '\n' + readFileSync(join(root, 'assets', 'tool-page.js'), 'utf8');
  if (!/function renderResultActions\(/.test(appSrc2)) bad.push('缺统一结果出口');
  if (!/releaseResultUrls\(\)/.test(appSrc2)) bad.push('缺 objectURL 回收');
  // v3.5：工具页样式拆到 assets/style.tool.css，结果区的样式在那边；断言按「全站样式」合并读
  const css2 =
    readFileSync(join(root, 'assets/style.css'), 'utf8') + '\n' + readFileSync(join(root, 'assets/style.tool.css'), 'utf8');
  if (!/\.result-actions\s*\{/.test(css2)) bad.push('缺 .result-actions 样式');
  assert(!bad.length, bad.join('; '));
  return `${covered.length}/${localDirs.length} 工具走标准出口`;
});

check('目录工具正文（v2.7 B1）', () => {
  const dirPath = join(root, 'content', 'directory-copy.json');
  assert(existsSync(dirPath), '缺 content/directory-copy.json');
  const copy = JSON.parse(readFileSync(dirPath, 'utf8'));
  const dirs = JSON.parse(readFileSync(join(root, 'tools', 'directory.json'), 'utf8')).tools;
  const local = JSON.parse(readFileSync(join(root, 'tools', 'tools.json'), 'utf8')).tools;
  const names = new Set([...local.map((x) => x.id), ...dirs.map((x) => x.id)]);
  const bad = [];
  for (const t of dirs) {
    const c = copy[t.id];
    if (!c) {
      bad.push(t.id + '(缺正文)');
      continue;
    }
    const chars = (c.intro + c.caveat + (c.scenes || []).join('')).length;
    if (chars < 220) bad.push(t.id + `(${chars}字偏少)`);
    if (!Array.isArray(c.scenes) || c.scenes.length < 3) bad.push(t.id + '(场景不足3)');
    if (!Array.isArray(c.pairs) || c.pairs.length < 1) bad.push(t.id + '(缺配合工具)');
    for (const pr of c.pairs || []) if (!names.has(pr.id)) bad.push(t.id + '→' + pr.id + '(指向不存在的工具)');
  }
  assert(!bad.length, bad.slice(0, 8).join('; '));
  return `${dirs.length} 个目录工具全部有人工正文`;
});

check('内链与结构化数据（v2.7 B2/B3）', () => {
  const dirs = JSON.parse(readFileSync(join(root, 'tools', 'directory.json'), 'utf8')).tools;
  const missing = dirs.filter((t) => !existsSync(join(root, 'tools', t.id, 'index.html')));
  assert(!missing.length, '未构建的目录页: ' + missing.map((x) => x.id).join(','));
  const bad = [];
  let minChars = 1e9;
  let minId = '';
  for (const t of dirs) {
    const html = readFileSync(join(root, 'tools', t.id, 'index.html'), 'utf8');
    const i = html.indexOf('seo-static');
    const seg = i >= 0 ? html.slice(i, i + 20000) : '';
    const text = seg.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, '').replace(/\s+/g, '');
    if (text.length < 400) bad.push(t.id + `(${text.length}字)`);
    if (text.length < minChars) {
      minChars = text.length;
      minId = t.id;
    }
    const links = (seg.match(/href="\/(?:tools|topics|evaluations)\//g) || []).length;
    if (links < 3) bad.push(t.id + `(内链${links})`);
    if (!/FAQPage/.test(html)) bad.push(t.id + '(缺 FAQPage)');
    if (!/SoftwareApplication/.test(html)) bad.push(t.id + '(缺 SoftwareApplication)');
  }
  assert(!bad.length, bad.slice(0, 8).join('; '));
  return `全部 ≥400 字，最短 ${minId} ${minChars} 字`;
});

check('本地工具页相关阅读（v2.7 B3）', () => {
  const local = JSON.parse(readFileSync(join(root, 'tools', 'tools.json'), 'utf8')).tools;
  const bad = [];
  let howTo = 0;
  for (const t of local) {
    const f = join(root, 'tools', t.id, 'index.html');
    if (!existsSync(f)) continue;
    const html = readFileSync(f, 'utf8');
    const i = html.indexOf('seo-static');
    const seg = i >= 0 ? html.slice(i, i + 20000) : '';
    if (!/相关阅读/.test(seg)) bad.push(t.id + '(缺相关阅读)');
    const links = (seg.match(/href="\/tools\//g) || []).length;
    if (links < 2) bad.push(t.id + `(内链${links})`);
    if (/HowTo/.test(html)) howTo++;
  }
  assert(!bad.length, bad.slice(0, 8).join('; '));
  return `${local.length} 个本地工具页有相关阅读，${howTo} 个带 HowTo`;
});

check('工具清单合规（v2.8 C1）', () => {
  const schema = read('tools/schema.json');
  const reg = read('tools/registry.json');
  const { errors, ids } = lintAll(root, schema, reg.categories || []);
  if (errors.length) {
    throw new Error(
      `${errors.length} 个问题：` + errors.slice(0, 4).map((e) => `${e.file}:${e.line} ${e.message}`).join('; ')
    );
  }
  return `${ids.length} 个 manifest 通过 schema + 语义校验`;
});

check('注册表与工具分片同步（v2.8 C2）', () => {
  const { payload, aliases, io, unknown } = buildToolsJson();
  const cur = readFileSync(join(root, 'tools', 'tools.json'), 'utf8').trim();
  // 忽略行尾：Windows 上 core.autocrlf=true 的机器 clone 出来就是 CRLF，
  // 逐字节比会误报成「分片不一致」，把新接手的人引到完全错误的方向（v3.5.1）
  assert(sameJsonText(cur, JSON.stringify(payload, null, 2)), 'tools/tools.json 与 tool.json 分片不一致，请跑 node scripts/sync-tools.mjs');
  // 别名单独一个文件，就得多一道「它也跟着同步了吗」的闸门：少这道，改了 tool.json 的别名
  // 但忘了同步，搜索会静默退回「只能按名称搜」——页面上完全看不出来。
  const aliasCur = readFileSync(join(root, 'tools', 'aliases.json'), 'utf8').trim();
  assert(sameJsonText(aliasCur, JSON.stringify(aliases)), 'tools/aliases.json 与 tool.json 分片不一致，请跑 node scripts/sync-tools.mjs');
  // v3.31：端口同理。它不在首屏，所以「页面上看着不对」永远不会发生——
  // 忘了同步的后果是流程闸门与助手拿到旧端口，安静地推荐一条接不上的链。
  assert(existsSync(join(root, 'tools', 'io.json')), '缺 tools/io.json，请跑 node scripts/sync-tools.mjs');
  const ioCur = readFileSync(join(root, 'tools', 'io.json'), 'utf8').trim();
  assert(sameJsonText(ioCur, JSON.stringify(io)), 'tools/io.json 与 tool.json 分片不一致，请跑 node scripts/sync-tools.mjs');
  assert(!unknown.length, `未登记在 registry.order：${unknown.join(', ')}`);
  return `${payload.tools.length} 个工具 / 排序已登记 / ${Object.keys(io).length} 组端口`;
});

check('工具端口声明（v3.31）', () => {
  const errs = [];
  const ids = readdirSync(join(root, 'tools')).filter((d) => existsSync(join(root, 'tools', d, 'tool.json')));
  for (const id of ids) {
    const meta = read(`tools/${id}/tool.json`);
    // 本地工具必须声明；外链目录工具没有 run.js，也就没有端口，不要求
    const local = meta.runtime !== 'link' && existsSync(join(root, 'tools', id, 'run.js'));
    if (!local) continue;
    if (!meta.io) {
      errs.push(`${id} 没有 io 声明（端口是流程闸门与助手的唯一依据，不能缺）`);
      continue;
    }
    errs.push(...validateIo(meta.io, id));
  }
  assert(!errs.length, `端口声明有问题：${errs.slice(0, 5).join('；')}`);
  return `${ids.length} 个工具端口合法（词表 ${PORTS.length} 类：${PORTS.join(' / ')}）`;
});

check('接入闭环（v2.8 C3）', () => {
  const bad = [];
  if (!existsSync(join(root, 'docs', 'TOOL-CONTRACT.md'))) bad.push('缺 docs/TOOL-CONTRACT.md');
  if (!existsSync(join(root, 'scripts', 'new-tool.mjs'))) bad.push('缺脚手架 scripts/new-tool.mjs');
  if (!existsSync(join(root, 'scripts', 'sync-tools.mjs'))) bad.push('缺注册表同步脚本');
  // 生成器必须复用构建期的校验器与规范，否则「页面通过、构建失败」
  const builder = existsSync(join(root, 'assets', 'toolbuilder.js')) ? readFileSync(join(root, 'assets', 'toolbuilder.js'), 'utf8') : '';
  if (!builder) bad.push('缺提交页生成器 assets/toolbuilder.js');
  else {
    if (!/from '\.\/lib\/json-schema\.js'/.test(builder)) bad.push('生成器没有复用共享校验器');
    if (!/\/tools\/schema\.json/.test(builder)) bad.push('生成器没有加载 tools/schema.json');
    // zip 实现抽到了 assets/lib/zip.js（v3.0 E3 起结果区与批量页复用同一份）
    if (!/from '\.\/lib\/zip\.js'/.test(builder)) bad.push('生成器没有复用共享 zip 库');
    const zipLib = existsSync(join(root, 'assets', 'lib', 'zip.js')) ? readFileSync(join(root, 'assets', 'lib', 'zip.js'), 'utf8') : '';
    if (!zipLib) bad.push('缺 assets/lib/zip.js');
    else if (!/06054b50/.test(zipLib) || !/04034b50/.test(zipLib)) bad.push('zip 库缺目录结束/本地文件头签名');
  }
  // 脚手架模板必须自带契约要求的导出
  const cli = existsSync(join(root, 'scripts', 'new-tool.mjs')) ? readFileSync(join(root, 'scripts', 'new-tool.mjs'), 'utf8') : '';
  if (cli && !/export const manifest/.test(cli)) bad.push('脚手架模板缺 export const manifest');
  if (cli && !/export async function run/.test(cli)) bad.push('脚手架模板缺 export async function run');
  // 规范文件必须同时覆盖 manifest 与 toolMeta
  const schema = read('tools/schema.json');
  for (const k of ['manifest', 'toolMeta', 'input', 'scenario', 'option']) {
    if (!schema.$defs || !schema.$defs[k]) bad.push(`schema.json 缺 $defs.${k}`);
  }
  // 对外可见的契约：schema 已进发布包（爬虫与提交者都能直接取）
  const ig = readFileSync(join(root, '.assetsignore'), 'utf8');
  if (/^tools\/$/m.test(ig)) bad.push('tools/ 被整体排除，schema.json 会 404');
  assert(!bad.length, bad.join('; '));
  return '契约文档 + 脚手架 + 生成器 + 规范文件齐备';
});

// ---------- 7. 运维与合规（v2.9 D） ----------
check('安全头定义一致（D5）', () => {
  const secPath = join(root, 'assets', 'lib', 'security-headers.js');
  assert(existsSync(secPath), '缺 assets/lib/security-headers.js');
  const workerPath = join(root, '_worker.js', 'index.js');
  assert(existsSync(workerPath), '缺 _worker.js/index.js（安全头靠它注入）');
  const worker = readFileSync(workerPath, 'utf8');
  assert(/securityHeaders/.test(worker), 'Worker 没有复用共享的安全头定义');
  // 本地服务器必须用同一份，否则「本地能跑、线上被 CSP 拦」
  const serve = readFileSync(join(root, 'scripts', 'serve.mjs'), 'utf8');
  assert(/assets\/lib\/security-headers\.js/.test(serve), '本地服务器没有复用共享的安全头定义');
  // _headers 无法按查询串区分，会与工具页的嵌入需求冲突，故已移除
  assert(!existsSync(join(root, '_headers')), '_headers 仍存在，会与 Worker 的 CSP 叠加（frame-ancestors 取交集后嵌入失效）');
  return 'Worker + 本地服务器共用一份定义';
});

checkAsync('CSP 与嵌入规则（D5）', async () => {
  // 静态读一份即可：模块是纯函数，不依赖 DOM
  const mod = await import(pathToFileURL(join(root, 'assets', 'lib', 'security-headers.js')).href);
  const cspOf = (p) => mod.securityHeaders(p)['Content-Security-Policy'] || '';
  const home = cspOf('/');
  const tool = cspOf('/tools/json-format/');
  const issues = [];
  for (const token of ["'wasm-unsafe-eval'", 'blob:', "'self'", 'object-src', 'frame-ancestors']) {
    if (!home.includes(token)) issues.push(`首页 CSP 缺 ${token}`);
  }
  if (!/frame-ancestors 'self'/.test(home)) issues.push("首页 frame-ancestors 应为 'self'");
  // 工具页要能被第三方嵌入（?embed=1 的嵌入代码才有意义）
  if (!/frame-ancestors \*/.test(tool)) issues.push('工具页 frame-ancestors 应为 *，否则复制出去的嵌入代码被浏览器拦掉');
  // X-Frame-Options 无法按路径变化，会把工具页一起锁死
  const all = Object.keys(mod.securityHeaders('/'));
  if (all.includes('X-Frame-Options')) issues.push('不应再发 X-Frame-Options，改用 CSP frame-ancestors');
  if (!all.includes('Strict-Transport-Security')) issues.push('缺 HSTS');
  assert(!issues.length, issues.join('; '));
  return 'CSP 放行 wasm/blob，工具页可嵌入，其余同源';
});

checkAsync('统计配置与 CSP 对齐（D3）', async () => {
  const cfg = read('analytics.json');
  const allowed = ['none', 'cloudflare', 'plausible', 'umami'];
  assert(allowed.includes(cfg.provider), `provider=${cfg.provider} 不在 ${allowed.join('/')} 内`);
  assert(typeof cfg.honorDNT === 'boolean', 'honorDNT 必须是布尔值');
  if (cfg.provider === 'none') {
    // 默认状态下必须零第三方脚本：CSP 里也不需要任何统计域名
    const app = readFileSync(join(root, 'assets', 'app.js'), 'utf8');
    assert(/provider === 'none'/.test(app) || /!provider \|\| provider === 'none'/.test(app), 'app.js 没有处理 provider=none 的分支');
    return '默认关闭（零第三方请求）';
  }
  // 开启时：CSP 必须放行对应域名，否则脚本会被静默拦掉（用户以为有数据，其实一条都没有）
  const mod = await import(pathToFileURL(join(root, 'assets', 'lib', 'security-headers.js')).href);
  const csp = mod.securityHeaders('/')['Content-Security-Policy'];
  const need = {
    cloudflare: 'static.cloudflareinsights.com',
    plausible: cfg.scriptUrl ? new URL(cfg.scriptUrl).host : 'plausible.io',
    umami: cfg.scriptUrl ? new URL(cfg.scriptUrl).host : '',
  }[cfg.provider];
  assert(need, `${cfg.provider} 需要填写 scriptUrl`);
  assert(csp.includes(need), `CSP 未放行 ${need}，统计脚本会被拦掉`);
  return `${cfg.provider} 已放行 ${need}`;
});

check('首屏性能预算（D4）', () => {
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  const srcs = [...html.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)].map((m) => m[1]);
  const vendor = srcs.filter((s) => s.includes('/assets/vendor/'));
  assert(!vendor.length, `首屏又引入了第三方库：${vendor.join(', ')}（应在工具内按需加载）`);
  assert(existsSync(join(root, 'perf-budget.json')), '缺 perf-budget.json');
  assert(existsSync(join(root, 'scripts', 'perf-budget.mjs')), '缺 scripts/perf-budget.mjs');
  return `${srcs.length} 个首屏脚本，无第三方库`;
});

// ---------- v3.5：工具页样式分片 ----------
check('工具页样式分片（v3.5）', () => {
  const TOOL_CSS = 'assets/style.tool.css';
  assert(existsSync(join(root, TOOL_CSS)), '缺 assets/style.tool.css');
  const toolCss = readFileSync(join(root, TOOL_CSS), 'utf8');
  const base = readFileSync(join(root, 'assets/style.css'), 'utf8');
  assert(toolCss.length > 4000, `style.tool.css 只有 ${toolCss.length} 字节，不像是真拆过`);
  // 首页必须不为它付字节——这是整个拆分的目的
  const home = readFileSync(join(root, 'index.html'), 'utf8');
  assert(!home.includes('style.tool.css'), '首页又引入了工具页样式，首屏预算白省了');
  // 每个工具页（本地 + 目录）构建期就要带上它，否则整页加载会先闪一下裸结构
  const bad = [];
  for (const t of all) {
    const p = join(root, 'tools', t.id, 'index.html');
    if (!existsSync(p)) continue;
    if (!readFileSync(p, 'utf8').includes('href="/assets/style.tool.css"')) bad.push(t.id);
  }
  assert(
    !bad.length,
    `工具页没引 style.tool.css：${bad.slice(0, 5).join(', ')}${bad.length > 5 ? ` 等 ${bad.length} 个` : ''}`
  );
  // 内容页用不到它，引了就是白加一个请求
  for (const p of ['submit/index.html', 'about/index.html', 'compare/index.html']) {
    const f = join(root, p);
    if (existsSync(f)) assert(!readFileSync(f, 'utf8').includes('style.tool.css'), `${p} 引了工具页样式`);
  }
  // 防回流：这几个只服务工具页的规则不许再长回基础表
  const leaked = ['.result-actions', '.tax-hero', '.md-preview', '.enc-modal', '.pitfall-item', '.doc-body'].filter(
    (sel) => new RegExp(`\\${sel}\\s*[,{]`).test(base)
  );
  assert(!leaked.length, `这些只服务工具页的规则又回到 style.css：${leaked.join(', ')}`);
  // 断网打开工具页也得有样式
  const sw = readFileSync(join(root, 'sw.js'), 'utf8');
  assert(sw.includes('/assets/style.tool.css'), 'sw.js 预缓存缺 style.tool.css（断网后工具页没样式）');
  return `${(toolCss.length / 1024).toFixed(1)} KB 已拆出，${all.length} 个工具页逐页引入`;
});

// ---------- v3.8：样式预算口径 ----------
// 这一条守的不是数字，是「上限得给人留活路」这件事本身。
// v3.7 收尾时 styles 只剩 0.6 KB，于是三个新工具里每加一条样式都要先掂量——
// 上限一旦贴着实际值，它就从「提醒」变成了「禁令」，谁都不敢改样式了。
check('样式预算口径（v3.8）', () => {
  const budget = read('perf-budget.json').budgets;
  // 按 LF 归一后再压：与 perf-budget.mjs 同一口径。工作区被 autocrlf 转成 CRLF 时，
  // 同一份样式表会凭空多出约 48 B gzip（921 行 × 一个 \r），余量就在 0.5 KB 这条线
  // 上下摆动——文件内容没变，本地红线上绿，这种红会把人引到错误的方向。
  const cssGz = gzipSync(normEol(readFileSync(join(root, 'assets/style.css'), 'utf8')), { level: 9 }).length;
  const headroom = budget.styles - cssGz;
  assert(
    headroom >= 512,
    `styles 只剩 ${(headroom / 1024).toFixed(2)} KB 余量（下限 0.5 KB）。加一条新样式就会顶到上限——` +
      '这时候该做的不是压着不改，而是要么搬进分片、要么重新定档并写明理由。'
  );
  // 总量必须严格小于各分项之和。否则四条单项可以同时贴着上限，总量那条线永远碰不到，等于没有刹车。
  const sum = budget.document + budget.styles + budget.scripts + budget.bootData;
  assert(
    budget.total < sum,
    `total ${(budget.total / 1024).toFixed(1)} KB 已经不小于各分项之和 ${(sum / 1024).toFixed(1)} KB，` +
      '总量预算失去意义（分项一起贴顶也不会触发它）'
  );
  return `styles ${(cssGz / 1024).toFixed(1)} / ${(budget.styles / 1024).toFixed(1)} KB，余量 ${(headroom / 1024).toFixed(2)} KB`;
});

// ---------- v3.8：基础样式表不许有死规则 ----------
// 预算膨胀最常见的来源不是「加了一条大样式」，而是「删了功能、样式留着」。
// 这类规则留着没有任何好处，直接卡在发版前。
check('基础样式表无死规则（v3.8）', () => {
  const r = spawnSync(process.execPath, [join(root, 'scripts/css-coverage.mjs'), '--fail'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert(r.status === 0, (r.stdout || '').split('\n').filter((l) => l.trim()).slice(-12).join('\n'));
  return 'style.css 里每条规则都有引用';
});

check('隐私说明与统计口径（D3）', () => {  const page = join(root, 'privacy', 'index.html');
  assert(existsSync(page), '缺 /privacy/ 静态页（构建后再校验）');
  const body = readFileSync(page, 'utf8');
  assert(/不上传/.test(body), '隐私页没有说明数据不上传');
  assert(/analytics-optout|统计/.test(body), '隐私页没有提到统计与关闭方式');
  const sm = readFileSync(join(root, 'sitemap.xml'), 'utf8');
  assert(/\/privacy\/<\/loc>/.test(sm), 'sitemap 缺 /privacy/');
  // v3.32：页面型路由（含页面级模块挂载表）搬到 assets/open-page.js，源码断言读合并后的两份
  const app =
    readFileSync(join(root, 'assets', 'app.js'), 'utf8') + '\n' + readFileSync(join(root, 'assets', 'open-page.js'), 'utf8');
  // v3.22：统计开关改走 store，常量 ANALYTICS_OPT_OUT 已删除。断言改成分别判读与写两个故障形态——
  // 只判一个字符串在不在，会让「能读不能写」这种半残实现照样通过。
  assert(/store\.set\('no-analytics'/.test(app), 'app.js 缺「在本机关闭统计」的写入路径（按钮点了不生效）');
  assert(/store\.get\('no-analytics'/.test(app), 'app.js 缺「本机关闭了统计」的读取路径（开关永远读成未关闭）');
  return '隐私页 + sitemap + 退出开关';
});

// ---------- v3.36：定位改成「本地优先」，并开始有自己的访问统计 ----------
// 为什么要有这一条：v3.35 之前全站靠一句「不装软件，也不上传文件」立信，而 v3.36 起
// 会向自己的接口发访问事件。**说法必须跟着行为改**，否则就是拿旧的绝对化承诺盖住新的行为——
// 那正是 v3.20 修过的同一类错（行为对、说法错）。所以这里查两件事：
//   ① 绝对化表述不能再出现在任何要给人看的页面里；
//   ② 隐私页必须把「存了哪四个字段、保留多久」写清楚，少一个词都不行。
check('本地优先口径与访问统计（v3.36）', () => {
  const BANNED = /零第三方请求|永不联网|任何情况下都不会联网/;
  for (const f of ['index.html', 'privacy/index.html', 'about/index.html', 'my/index.html']) {
    const p = join(root, f);
    if (!existsSync(p)) continue;
    const h = readFileSync(p, 'utf8');
    assert(!BANNED.test(h), `${f} 还写着绝对化的隐私承诺（行为变了，说法要跟着改）`);
  }

  const home = readFileSync(join(root, 'index.html'), 'utf8');
  assert(/能本地跑的/.test(home), '首页标题还是旧口径（应为「能本地跑的，都在你电脑上跑」）');

  const pv = readFileSync(join(root, 'privacy/index.html'), 'utf8');
  for (const kw of ['本机随机号', '90 天', '不存 IP', '事件名']) {
    assert(pv.includes(kw), `隐私页缺「${kw}」——统计口径必须逐项写清，不能只说「少量数据」`);
  }

  const beacon = readFileSync(join(root, 'assets', 'lib', 'beacon.js'), 'utf8');
  const code = beacon.replace(/^\s*\/\/.*$/gm, ''); // 去掉整行注释再判外部地址
  assert(!/https?:\/\//.test(code), 'beacon.js 里出现了外部地址（统计必须同域）');
  assert(!/document\.cookie/.test(beacon), 'beacon.js 用了 cookie');
  assert(/no-analytics/.test(beacon), 'beacon.js 没读「在本机关闭统计」的开关');
  assert(/doNotTrack/.test(beacon), 'beacon.js 没检查 Do Not Track');
  assert(/sendBeacon/.test(beacon) && /\.catch\(/.test(beacon), 'beacon.js 缺 sendBeacon 或失败兜底');
  assert(/onLine === false/.test(beacon), 'beacon.js 没在断网时跳过（离线包里不该发请求）');

  const worker = readFileSync(join(root, '_worker.js', 'index.js'), 'utf8');
  assert(/EVENTS = new Set\(\[/.test(worker), '_worker.js 缺事件白名单');
  assert(!/cf-connecting-ip|user-agent|referer/i.test(worker), '_worker.js 读了 IP / UA / referer');
  assert(/Cache-Control': 'no-store'/.test(worker), '/api 与 /admin 必须 no-store（否则会被边缘缓存或泄露）');

  // 开关必须与产物一致：off 时产物里不许有注入行，否则线上会对着 GitHub Pages 打 404，
  // 而那条请求会把 IP 带到托管方——恰好违反隐私页写的那句「不存 IP」。
  const cfg = JSON.parse(readFileSync(join(root, 'analytics.json'), 'utf8'));
  const injected = /__TH_BEACON__/.test(home);
  assert(
    injected === (cfg.beacon === 'on'),
    `analytics.json beacon=${cfg.beacon}，但产物${injected ? '注入' : '没注入'}了开关 —— 两者必须一致`
  );
  assert(/window\.__TH_BEACON__/.test(beacon), 'beacon.js 没读构建期开关（关闭时仍会发事件）');
  return '本地优先口径 + 四字段 + 白名单 + no-store + 开关一致';
});

// ---------- v3.21 外链证据层 ----------
// 已经人工核过的条目，id 写在这里。改回 imported 就是「把核过的又变回没核过」，
// 等于让「0 字节上传服务器」这句话重新失去依据——所以只许加，不许减。
const BOUNDARY_VERIFIED_BASELINE = ['excalidraw', 'filepizza', 'localsend', 'pairdrop'];

// v3.32：边界「已核」条数下限。未核（imported / inferred）可以躺着不动，但不能变多；
// 新增一条外链就必须真核一条，否则这条红。数字只许往上调。
// v3.34.1：25 → 70。这一版把 41 条 imported 与 4 条 inferred 逐条核成 manual（读 README / 官方页面，
// 引文由脚本比对原文），覆盖率 36% → 100%。下限跟着抬到 70，含义从「别把核过的退回」
// 变成「这 70 条的事实基线」：以后谁把某条改回 imported，条数立刻掉下来。
const BOUNDARY_MANUAL_FLOOR = 70;

check('外链证据：结构完整、旧字段已清除（v3.21）', () => {
  const stale = dir.tools.filter((t) => 'checkedAt' in t);
  assert(!stale.length, `仍有 ${stale.length} 条在用旧的 checkedAt：${stale.slice(0, 3).map((t) => t.id).join('、')}`);
  const missing = dir.tools.filter((t) => !t.evidence?.link?.at || !t.evidence?.boundary?.at);
  assert(!missing.length, `缺 evidence.link/boundary 的有 ${missing.length} 条：${missing.slice(0, 3).map((t) => t.id).join('、')}`);
  // 探活只证明「站点活着」，不能拿去覆盖边界标注——这是整个模型的核心区分。
  const wrong = dir.tools.filter((t) => t.evidence.boundary.method === 'probe');
  assert(!wrong.length, `boundary.method 不允许是 probe（探活证明不了隐私边界）：${wrong.map((t) => t.id).join('、')}`);
  const manual = dir.tools.filter((t) => t.evidence.boundary.method === 'manual').map((t) => t.id);
  const dropped = BOUNDARY_VERIFIED_BASELINE.filter((id) => !manual.includes(id));
  assert(!dropped.length, `这些条目曾人工核实过，现在退回了未核实：${dropped.join('、')}`);
  // v3.32：把「未核」从定时炸弹改成持续约束。旧写法是给 imported 定 90/180 天到期报错——
  // 54 条同一天到期，那不是「该复检了」，是「从来没人核过」。这两种事必须分开处理：
  // 已核的按 365/730 天复检，未核的只提醒、另由下面两条盯住总量。
  assert(
    manual.length >= BOUNDARY_MANUAL_FLOOR,
    `边界已核 ${manual.length} 条，低于下限 ${BOUNDARY_MANUAL_FLOOR} 条：未核条目只许减少，不许增加`,
  );
  const ratio = manual.length / dir.tools.length;
  assert(
    ratio >= COVERAGE_FLOOR,
    `边界已核 ${manual.length}/${dir.tools.length}（${(ratio * 100).toFixed(0)}%），低于下限 ${(COVERAGE_FLOOR * 100).toFixed(0)}%：新增外链要顺手核一条`,
  );
  return `${dir.tools.length} 条证据结构合法 · 边界已核 ${manual.length}/${dir.tools.length}（${(ratio * 100).toFixed(0)}%）· 无检查探活冒充核实`;
});

check('外链证据：页面与数据一致（v3.21）', () => {
  let n = 0;
  for (const t of dir.tools) {
    const p = join(root, 'tools', t.id, 'index.html');
    assert(existsSync(p), `缺详情页 tools/${t.id}/index.html（先构建再校验）`);
    const body = readFileSync(p, 'utf8');
    assert(body.includes('class="evi"'), `${t.id} 详情页没有「证据：」行`);
    const m = t.evidence.boundary.method;
    // 三种方法对应三种说法，页面上必须说同一种——数据改了页面没改是这类站最典型的漂移。
    const want = m === 'manual' ? '边界已核实' : m === 'inferred' ? '尚未逐页核实' : '尚未核实';
    assert(body.includes(want), `${t.id} 页面证据与数据不符：method=${m}，页面上应出现「${want}」`);
    n++;
  }
  return `${n} 个详情页的证据行与 boundary.method 一致`;
});

// v3.63：v3.24 的回写方案是「推 chore/evidence-<日期> 分支，再建 PR 等人工复核」，
// 但仓库不允许 Actions 建 PR——2026-11-30 到 12-28 连续 5 周分支都在、PR 一条没有，
// 证据停在 2026-11-24，再拖 8 天就撞 45 天失败线。改成直推 main 之后加这条钉住，
// 免得下次有人「为了留一个人工复核入口」又把它改回 PR 路径。
check('外链巡检工作流直推证据到 main（v3.63）', () => {
  const yml = readFileSync(join(root, '.github', 'workflows', 'links.yml'), 'utf8');
  assert(/sync-evidence\.mjs/.test(yml), 'links.yml 没调 sync-evidence.mjs：探活成功也不回写证据');
  assert(
    !/gh\s+pr\s+create/.test(yml),
    'links.yml 又回到了 gh pr create：仓库不允许 Actions 建 PR，分支只会堆着不合（v3.63 前堆了 5 周）',
  );
  assert(
    /build-pages\.mjs https:\/\/toolhub\.bot\.cd/.test(yml),
    'links.yml 回写证据后没重建静态页：directory.json 与 70 个工具页的探活日期会脱节',
  );
  assert(/git push origin HEAD:main/.test(yml), 'links.yml 没把回写提交到 main');
  return 'sync-evidence → 重建 → 直推 main（不再依赖 Actions 建 PR）';
});

check('数据边界枚举与前端一致（v3.21）', () => {
  // 枚举以 lib/tool-meta.mjs 为唯一来源，这里只是核对前端与 i18n 有没有跟上。
  // 三处不同步的后果很隐蔽：徽标会静默退回「未核实」，页面看起来正常，只是在说谎。
  const app = readFileSync(join(root, 'assets', 'app.js'), 'utf8');
  for (const k of PRIVACY_KINDS) {
    assert(new RegExp(`\\b${k}:\\s*\\['`).test(app), `app.js 的 PV 少了枚举值 ${k}`);
  }
  assert(en.ui.privacyP2P, 'i18n 缺 ui.privacyP2P（英文徽标会退回「未核实」）');
  const used = new Set(dir.tools.map((t) => t.privacy));
  const unknown = [...used].filter((k) => !PRIVACY_KINDS.includes(k));
  assert(!unknown.length, `数据里出现枚举外的 privacy：${unknown.join('、')}`);
  const { errors } = validateToolMeta(dir.tools, { localTools: local.tools });
  assert(!errors.length, `边界字段校验不通过：${errors.slice(0, 3).join(' / ')}`);
  return `${PRIVACY_KINDS.length} 个枚举值：前端 / i18n / 数据三处对齐`;
});

check('AI 分类的运行位置与提示词去向（v3.25）', () => {
  // 这一栏的立栏理由是「每条都能回答跑在哪、提示词去哪」。数据层已由 lib/tool-meta.mjs 验过，
  // 这里验的是**渲染出来的页面**——字段写对了但没渲染出去，用户看到的还是空白。
  // 最要紧的一条是否定式断言：非 web 的条目绝不能出现「怎么用上：在线直达」。
  // 那正是这一版要修的口径错误（Ollama 要装客户端、Dify 要自己部署）。
  const ai = dir.tools.filter((t) => t.category === 'AI');
  assert(ai.length >= 6, `AI 分类只有 ${ai.length} 条`);
  const ACCESS = {
    web: '在线直达',
    desktop: '需安装客户端',
    selfhost: '需自行部署',
    cli: '需安装命令行',
    extension: '编辑器扩展',
    mobile: '需安装 App',
  };
  const bad = [];
  for (const t of ai) {
    const p = join(root, 'tools', t.id, 'index.html');
    if (!existsSync(p)) {
      bad.push(`${t.id}(缺详情页)`);
      continue;
    }
    const h = readFileSync(p, 'utf8');
    if (!h.includes(ACCESS[t.runtime])) bad.push(`${t.id}(没写「${ACCESS[t.runtime]}」)`);
    if (t.runtime !== 'web' && h.includes('怎么用上：在线直达')) bad.push(`${t.id}(被写成在线直达)`);
    if (!h.includes('你的提示词会去哪里')) bad.push(`${t.id}(缺提示词去向)`);
    if (t.keyRequired && !h.includes('需 API Key')) bad.push(`${t.id}(缺 Key 徽标)`);
  }
  assert(!bad.length, bad.join(' / '));
  // 列表侧也要跟上：卡片不再把目录工具一律标成「在线直达」，靠的是保留真实 runtime。
  const app = readFileSync(join(root, 'assets', 'app.js'), 'utf8');
  assert(/runsOn: t\.runtime/.test(app), 'app.js 没保留目录工具的真实运行位置（runsOn）');
  assert(/RUNS\[x\.runsOn\]/.test(app), 'app.js 的徽标没按 runsOn 分档');
  return `${ai.length} 条 AI 工具：位置徽标 / 提示词去向 / Key 标记都在`;
});

// ---------- v3.0 E1–E4 ----------
check('离线包清单（E1）', () => {
  const sw = readFileSync(join(root, 'sw.js'), 'utf8');
  const full = JSON.parse(sw.match(/const FULL = (\[[\s\S]*?\n\]);/)[1]);
  const core = JSON.parse(sw.match(/const CORE = (\[[\s\S]*?\n\]);/)[1]);
  const set = new Set(full);
  const bad = [];
  // 每个本地工具页与执行文件都必须在清单里——漏一个就是「装了应用，那个工具离线打不开」
  for (const t of all.filter((x) => existsSync(join(root, 'tools', x.id, 'run.js')))) {
    if (!set.has(`/tools/${t.id}/`)) bad.push(`${t.id} 页`);
    if (!set.has(`/tools/${t.id}/run.js`)) bad.push(`${t.id} run.js`);
    // 工具目录里自带的同源脚本（v3.27 起 barcode-gen 的 jsbarcode.min.js）：
    // 它们是动态 <script> 注入的，漏了不白屏，只是「断网点运行没反应」。
    // 断言在这里而不是只在 gen-sw 里扫：扫目录写错一处，闸门要能喊。
    for (const f of readdirSync(join(root, 'tools', t.id))) {
      if (f.endsWith('.js') && f !== 'run.js' && !set.has(`/tools/${t.id}/${f}`)) bad.push(`${t.id}/${f} 不在离线清单`);
    }
  }
  for (const p of ['/', '/offline/', '/site.webmanifest', '/assets/app.js', '/assets/style.css']) {
    if (!set.has(p)) bad.push(p);
  }
  // SW 自己不能被自己缓存，否则永远拿不到新版本
  assert(!set.has('/sw.js'), '预缓存清单不应包含 /sw.js');
  assert(sw.includes("url.pathname === '/sw.js'"), 'fetch 事件没有跳过 /sw.js');
  assert(core.length >= 10 && core.length < full.length, `首屏清单 ${core.length} 项不合理`);
  // Pyodide 运行时不能进包（核心 13MB + pandas 36MB），否则「安装」会变成几分钟；
  // 但 assets/pyodide-runtime.js（4KB 的共享加载器，app.js 的静态 import）必须进首屏，
  // pyodide-loader.js 也要进——否则离线打开 Python 工具连报错都报不出来。
  // 注意运行时本体在 /assets/vendor/pyodide/ 下，不在 assets/ 根目录，别把加载器误判成运行时。
  assert(!full.some((u) => /^\/assets\/vendor\/pyodide\//.test(u) || /\.whl$/i.test(u)), '离线包不应包含 Pyodide 运行时');
  assert(full.some((u) => /pyodide-loader\.js$/.test(u)), '离线包缺 pyodide-loader.js（离线时 Python 工具会静默失败）');

  // v3.41：ONNX 推理内核（10.06 MB）与两个权重（4.36 MB + 0.23 MB）同样不能进包——
  // 进了就从 6.4 MB 变 16.6 MB，「下载离线包」这个按钮会变得没人敢按。
  // 它们按需取，但 SW 的 fetch 处理器会把第一次取到的收进缓存，所以用过一次之后离线仍可用。
  // 反过来，加载器 assets/onnx-runtime.js 必须是包里的——它只有几 KB，缺了就是「离线点运行没反应」。
  assert(
    !full.some((u) => /^\/assets\/vendor\/onnx\//.test(u) || /^\/assets\/models\//.test(u) || /\.onnx$/i.test(u)),
    '离线包不应包含 ONNX 运行时或模型权重（会把离线包从 6.4 MB 撑到 16.6 MB）'
  );
  assert(full.some((u) => /\/assets\/onnx-runtime\.js$/.test(u)), '离线包缺 assets/onnx-runtime.js');
  // 权重和内核真的在磁盘上：缺席时工具不会报 404，而是「下载失败」——两种错看起来一样，
  // 但修法完全不同（一个是构建漏拷，一个是网络）。这一条把构建的问题钉在构建这一侧。
  for (const [rel, minBytes] of [
    ['assets/vendor/onnx/ort-wasm-simd.wasm', 9 * 1048576],
    ['assets/vendor/onnx/ort.wasm.min.js', 100 * 1024],
    ['assets/models/u2netp.onnx', 4 * 1048576],
    ['assets/models/yunet.onnx', 200 * 1024],
  ]) {
    const p = join(root, rel);
    assert(existsSync(p), `缺 ${rel}（去背景 / 人脸打码要用）`);
    const sz = statSync(p).size;
    assert(sz >= minBytes, `${rel} 只有 ${sz} B，像是下成了 HTML 错误页或 LFS 指针`);
  }

  // 应用自身的按需模块（batch / drop / zip / 加密分享 / 意图解析 …）也必须在包里。
  // 这些是 import() 加载的，缺了不会白屏，而是「离线点一下没反应」——更难发现也更容易漏。
  const appModules = readdirSync(join(root, 'assets'))
    .filter((f) => f.endsWith('.js'))
    .map((f) => `/assets/${f}`);
  for (const f of readdirSync(join(root, 'assets', 'lib'))) {
    if (f.endsWith('.js') && !['json-schema.js', 'security-headers.js'].includes(f)) appModules.push(`/assets/lib/${f}`);
  }
  for (const m of appModules) if (!set.has(m)) bad.push(`${m} 不在离线清单`);

  // 静态 import 是启动链的一部分：缺一个整页白屏，必须在**首屏**清单里（而不是「按需补」）
  const bootImports = [...readFileSync(join(root, 'assets', 'app.js'), 'utf8').matchAll(/^import .* from '(\/assets\/[\w./-]+)';$/gm)].map(
    (m) => m[1]
  );
  for (const b of bootImports) if (!core.includes(b)) bad.push(`${b} 是静态 import，却没进首屏清单`);

  assert(!bad.length, '清单缺失: ' + bad.slice(0, 6).join(', '));
  return `${full.length} 个地址 / 首屏 ${core.length} 项`;
});

check('PWA 可安装（E1）', () => {
  const mf = JSON.parse(readFileSync(join(root, 'site.webmanifest'), 'utf8'));
  const sizes = mf.icons.map((i) => i.sizes);
  const bad = [];
  if (!sizes.includes('192x192')) bad.push('缺 192 图标');
  if (!sizes.includes('512x512')) bad.push('缺 512 图标');
  if (!mf.icons.some((i) => i.purpose === 'maskable')) bad.push('缺 maskable 图标');
  for (const i of mf.icons.filter((x) => x.src.startsWith('/'))) {
    if (!existsSync(join(root, i.src.replace(/^\//, '')))) bad.push(`图标文件不存在 ${i.src}`);
  }
  const app = readFileSync(join(root, 'assets', 'app.js'), 'utf8');
  if (!/beforeinstallprompt/.test(app)) bad.push('app.js 未捕获 beforeinstallprompt');
  if (!/__OFFLINE_META__/.test(readFileSync(join(root, 'offline', 'index.html'), 'utf8'))) bad.push('/offline/ 页缺离线统计注入');
  assert(!bad.length, bad.join('; '));
  return `${mf.icons.length} 个图标 + 安装入口`;
});

check('加密分享实现（E2）', () => {
  const src = readFileSync(join(root, 'assets', 'lib', 'secure-share.js'), 'utf8');
  const bad = [];
  if (!/AES-GCM/.test(src)) bad.push('未使用 AES-GCM');
  if (!/256/.test(src)) bad.push('密钥长度不是 256');
  if (!/PBKDF2/.test(src)) bad.push('口令派生未用 PBKDF2');
  if (!/ENC_PREFIX = '#enc='/.test(src)) bad.push('片段前缀不是 #enc=（片段不随请求发送，是这套方案的前提）');
  const app =
    readFileSync(join(root, 'assets', 'app.js'), 'utf8') + '\n' + readFileSync(join(root, 'assets', 'tool-page.js'), 'utf8');
  if (!/applyEncryptedShare/.test(app)) bad.push('未接入收链接自动解密');
  if (!/share-enc/.test(app)) bad.push('结果区缺加密分享入口');
  // 明文绝不能出现在 query string 里（那会进服务器日志）
  if (/location\.search\s*=\s*[^;]*enc=/.test(app)) bad.push('密文被写进了 query string');
  assert(!bad.length, bad.join('; '));
  return 'AES-GCM 256 + PBKDF2 + # 片段';
});

check('批量处理与 ZIP（E3）', () => {
  const zip = readFileSync(join(root, 'assets', 'lib', 'zip.js'), 'utf8');
  const batch = readFileSync(join(root, 'assets', 'batch.js'), 'utf8');
  const bad = [];
  // 本地文件头 + 中央目录结束记录：两个签名都在，才说明真的产出了可解压的 zip
  if (!zip.includes('04034b50')) bad.push('缺本地文件头签名');
  if (!zip.includes('06054b50')) bad.push('缺中央目录结束签名');
  if (!zip.includes('\\u0800') && !zip.includes('0x0800')) bad.push('缺 UTF-8 文件名标记（中文文件名会乱码）');
  if (!/export (async )?function zipBlob/.test(zip)) bad.push('未导出 zipBlob');
  // 三处复用同一份实现，不允许再出现第二份手写 zip
  for (const f of ['assets/batch.js', 'assets/toolbuilder.js', 'assets/tool-page.js']) {
    if (!/lib\/zip\.js/.test(readFileSync(join(root, f), 'utf8'))) bad.push(`${f} 未复用 lib/zip.js`);
  }
  if (!/export (async )?function mountBatch/.test(batch)) bad.push('batch.js 未导出 mountBatch');
  assert(!bad.length, bad.join('; '));
  return 'STORE + CRC32 单一实现';
});

// ---------- SEO：结构化数据 ----------
// v3.10：全站 131 页原来只有首页没有 ld+json——工具页早有 SoftwareApplication /
// FAQPage / HowTo，首页反而空着，品牌词就拿不到 sitelinks 与搜索框。
check('首页结构化数据（SEO）', () => {
  const h = readFileSync(join(root, 'index.html'), 'utf8');
  const m = h.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  assert(m, '首页没有 ld+json');
  const d = JSON.parse(m[1]);
  const nodes = d['@graph'] || [d];
  const types = new Set(nodes.map((x) => x['@type']));
  assert(types.has('WebSite'), '缺 WebSite');
  assert(types.has('Organization'), '缺 Organization');
  const site = nodes.find((x) => x['@type'] === 'WebSite');
  const tpl = site.potentialAction?.target?.urlTemplate || '';
  assert(tpl.includes('?q={search_term_string}'), `SearchAction 未指向 ?q=，实际 ${tpl || '(无)'}`);
  // 声明了站内搜索，就必须真的能搜。写一个抓出来是空页的 URL 会被 Search Console 判无效。
  const js = readFileSync(join(root, 'assets', 'app.js'), 'utf8');
  assert(
    /URLSearchParams\(location\.search\)\.get\('q'\)/.test(js),
    'SearchAction 声明了站内搜索，但 app.js 不读 ?q= —— 属于无效声明'
  );
  return 'WebSite + Organization + SearchAction(?q= 已接线)';
});

// ---------- SEO：标题语言单一 ----------
// 中英挤在一个 title 里（「JSON 格式化 / JSON Formatter · ToolHub」）拿不到两份排名，
// 只会把权重摊薄，页面语言也判不清楚。英文词条留在 i18n.json，等 hreflang 双语站再用。
check('标题不中英混排（SEO）', () => {
  const files = ['index.html', ...all.map((t) => `tools/${t.id}/index.html`)];
  // 旧格式是「中文名 / 英文名 · ToolHub」——特征是斜杠**右侧是一段纯英文**，
  // 即同一个工具用两种语言说了两遍。判据就只抓这一种，别的都不算：
  //   「JSON 格式化 / JSON Formatter」→ 右段纯英 → 混排
  //   「Base64 / URL 编解码」        → 右段含中文，是名字内部并列，不是混排
  //   「OKLCH Color Picker · …」    → 产品名本来就是英文，合法
  const CJK = /[\u4e00-\u9fa5]/;
  const bad = [];
  let n = 0;
  for (const f of files) {
    const p = join(root, f);
    if (!existsSync(p)) continue;
    n++;
    const m = readFileSync(p, 'utf8').match(/<title>([\s\S]*?)<\/title>/);
    if (!m) { bad.push(`${f} 无 title`); continue; }
    const head = m[1].split(' · ')[0];
    const slash = head.indexOf(' / ');
    if (slash < 0) continue;
    const right = head.slice(slash + 3).trim();
    if (right && !CJK.test(right)) bad.push(`${f}: ${m[1]}`);
  }
  assert(!bad.length, `中英混排 ${bad.length} 处：` + bad.slice(0, 4).join(' | '));
  return `${n} 个页面均为单一语言`;
});

// ---------- SEO：工具页问答深度 ----------
// v3.10：本地工具的 FAQ 从每篇 2 条补到 5 条（共 185 条）。FAQPage 结构化数据是
// 工具页唯一能拿到富结果的抓手，条数掉了直接反映在搜索结果里，所以钉成断言。
check('工具页 FAQ 深度（SEO）', () => {
  const thin = [];
  let n = 0;
  for (const tool of local.tools) {
    const p = join(root, 'tools', tool.id, 'index.html');
    if (!existsSync(p)) continue;
    const h = readFileSync(p, 'utf8');
    const blocks = [...h.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
    const faq = blocks.map((b) => JSON.parse(b[1])).find((d) => d['@type'] === 'FAQPage');
    if (!faq) { thin.push(`${tool.id}(无 FAQPage)`); continue; }
    const c = (faq.mainEntity || []).length;
    n += c;
    if (c < 5) thin.push(`${tool.id}(${c} 条)`);
  }
  assert(!thin.length, `FAQ 不足 5 条 ${thin.length} 个：` + thin.slice(0, 6).join(' '));
  // 单篇 JSON 也要在：工具页按 id 取自己那一篇，缺了就是「SPA 进来没有使用步骤」
  const noFile = local.tools.filter((t) => !existsSync(join(root, 'articles', t.id + '.json'))).map((t) => t.id);
  assert(!noFile.length, '缺单篇教程 JSON：' + noFile.slice(0, 6).join(' '));
  return `${local.tools.length} 个工具页共 ${n} 条问答`;
});

// v3.11：口语词表是「配置」，最难查的不是写错，是写了却不生效——
// 主词如果不在任何工具名/标签里，这条映射永远命中不了；变体如果没重跑生成器，
// 就别指望搜索能搜到。这两种都只有机器能发现，所以让机器盯着。
checkAsync('搜索口语词表（v3.11）', async () => {
  const { SPOKEN } = await import(pathToFileURL(join(root, 'scripts', 'lib', 'search-lexicon.mjs')).href);
  const dead = Object.keys(SPOKEN).filter((k) => !all.some((t) => (t.name + ' ' + (t.tags || []).join(' ')).includes(k)));
  assert(!dead.length, `主词不在任何工具名/标签里（映射永不生效，属于死配置）：${dead.join('、')}`);
  const missing = [];
  for (const variants of Object.values(SPOKEN)) {
    for (const v of variants) if (!all.some((t) => (t.aliases || []).includes(v))) missing.push(v);
  }
  assert(!missing.length, `变体没写进别名（忘了重跑 gen-search-aliases + sync-tools？）：${missing.slice(0, 10).join('、')}`);
  return `${Object.keys(SPOKEN).length} 组 / ${Object.values(SPOKEN).flat().length} 个口语词已并入 ${all.length} 个工具`;
});

check('全部工具页（v3.14）', () => {
  // 导航「工具」和首页入口卡原来都只是回到首页、滚到工具区：点完还在首页，也分享不出去。
  // 这一页是它们的落地页，所以最要紧的是「列全」——少列一个工具，就少一条入口。
  const p = join(root, 'tools', 'index.html');
  assert(existsSync(p), '缺 tools/index.html');
  const html = readFileSync(p, 'utf8');
  const total = local.tools.length + dir.tools.length;
  const cats = read('content/categories.json').categories;
  const rows = (html.match(/class="fl-row"/g) || []).length;
  assert(rows === total, `列了 ${rows} 个，清单里是 ${total} 个`);
  const groups = (html.match(/class="res-group-title"/g) || []).length;
  assert(groups >= cats.length, `只分了 ${groups} 组，分类有 ${cats.length} 个`);
  assert(html.includes('全部工具'), '标题里没有「全部工具」');
  for (const k of ['CollectionPage', 'BreadcrumbList', 'ItemList']) assert(html.includes(`"${k}"`), `缺 ${k}`);
  // ItemList 的条数必须和页面上真的行数一致：99 条清单写少一个，搜索引擎与用户看到的就是两份东西。
  assert(html.includes(`"numberOfItems":${rows}`), `ItemList 条数与页面 ${rows} 行对不上`);
  const links = (html.match(/class="fl-row" href="\/tools\/[\w-]+\/"/g) || []).length;
  assert(links === rows, `${rows} 行里只有 ${links} 行带工具链接`);
  return `${rows} 个工具 / ${groups} 组`;
});

check('折腾指南（v3.15）', () => {
  // 这一层的价值不在「多了一个页面」，而在「回退路径有没有写」。
  // 所以除了完整性，额外钉死两件事：风险等级高的必须有显式风险块，
  // 每篇必须带「翻车了怎么办」——缺了它，教程就是在催人做不可逆的操作。
  const g = JSON.parse(readFileSync(join(root, 'content', 'guides.json'), 'utf8')).guides;
  assert(g.length, 'guides.json 是空的');
  const rootIdx = join(root, 'guides', 'index.html');
  assert(existsSync(rootIdx), '缺 guides/index.html');
  assert(existsSync(join(root, 'guides', 'index.json')), '缺 guides/index.json（总览的轻量索引）');
  const idxHtml = readFileSync(rootIdx, 'utf8');
  const ids = new Set([...local.tools, ...dir.tools].map((t) => t.id));

  for (const x of g) {
    const p = join(root, 'guides', x.slug, 'index.html');
    assert(existsSync(p), `${x.slug} 没有静态页`);
    const html = readFileSync(p, 'utf8');
    // 步骤以 li 承载，数量必须与数据源一致：漏渲染一步，读者就卡在那一步
    const steps = (html.match(/<li><b>/g) || []).length;
    assert(steps === x.steps.length, `${x.slug} 渲染了 ${steps} 步，数据里是 ${x.steps.length} 步`);
    for (const k of ['HowTo', 'HowToStep', 'BreadcrumbList', 'FAQPage']) assert(html.includes(`"${k}"`), `${x.slug} 缺 ${k}`);
    assert(html.includes(`PT${x.minutes}M`), `${x.slug} 的 HowTo 时长不是 ISO 8601`);
    assert(html.includes('翻车了怎么办'), `${x.slug} 没有回退章节`);
    assert(html.includes('最后核对'), `${x.slug} 没有标注最后核对日期`);
    // 围栏代码块（```lang … ```）必须渲染成 <pre><code>：
    // 教程正文是按 HTML 拼进去的，原样输出会让示例里的 <html>/<title> 被浏览器当成真标签，
    // 整段示例在页面上消失、后面的正文被挤到步骤外面。v3.28 的 GitHub Pages 篇就踩了这个。
    // 只看 <main> 之内：JSON-LD 里的 HowToStep 文本本来就该带着原文（换行在 JSON 里是 \n 转义）。
    const visible = html.slice(html.indexOf('<main'), html.lastIndexOf('</main>'));
    assert(!visible.includes('```'), `${x.slug} 页面上出现了字面的三反引号（围栏没被渲染）`);
    if (x.steps.some((s) => /^\s*```/m.test(s.body))) {
      assert(visible.includes('<pre><code>'), `${x.slug} 有围栏代码块，但页面上没有 <pre><code>`);
    }
    // 数量也要对上，不只是「有没有」。v3.39 之前渲染器先按空行切块再判断围栏，
    // 块内带空行的代码（教程里两条不相关命令分两组）会被切成两半，两半都漏成字面反引号——
    // 那时「有没有 <pre><code>」是过的，因为同一篇里别的块渲染成功了。只查存在会漏掉这种。
    const fences = x.steps.reduce(
      (n, s) => n + Math.floor((String(s.body).match(/^```/gm) || []).length / 2),
      0
    );
    const pres = (visible.match(/<pre><code>/g) || []).length;
    assert(pres === fences, `${x.slug} 正文有 ${fences} 个代码块，页面上只渲染出 ${pres} 个`);
    // 反过来的坑：缩进块（YAML、命令行、目录树）忘了加围栏。正文只有「围栏」一种块级语法，
    // 没围栏的缩进行会被 HTML 折叠成一段连排文字——教程里那句「把下面这份内容完整粘贴」
    // 就成了让人复制一段没有缩进的跑马灯。guides 第四批的 GitHub Actions 篇漏了 27 行 YAML，
    // 因为当时没有任何闸门看这个方向，全绿上线。这里按「4 空格缩进 + 没有围栏」认。
    const unfenced = x.steps
      .map((s, i) => [i + 1, s.body || ''])
      .filter(([, b]) => /^\s{4,}\S/m.test(b) && !b.includes('```'))
      .map(([i]) => i);
    assert(!unfenced.length, `${x.slug} 第 ${unfenced.join('/')} 步有缩进代码块但没加围栏（会被折叠成一段）`);
    // v3.45：项目符号必须渲染成 <ul>。之前正文里「- xxx」只是一行普通文字，
    // 被 HTML 折叠成一串，读者得自己数到第几个才分得清；30 篇里大半有列表，
    // 这个缺陷一直存在，只是没人盯着截图看。断言按「有列表行就必须有 <ul>」钉住。
    const hasListLine = x.steps.some((s) => /^\s*[-*]\s+\S/m.test(String(s.body || '').replace(/```[\s\S]*?```/g, '')));
    if (hasListLine) assert(visible.includes('<ul><li>'), `${x.slug} 正文有项目符号，但页面上没有渲染成列表`);
    if (x.risk === 'high') assert(html.includes('guide-risk'), `${x.slug} 风险为 high 但没有风险提示块`);
    // riskNote 只给 high 用。构建只在 high 时渲染这个字段，mid/low 写了就是没人看得见的死数据
    // （cloudflare-free 这么躺了两个版本）。低/中风险的风险提示要写进 intro / prereqs / 步骤正文，
    // 并且放在动作前面——先说会出什么事，再说怎么做。
    assert(
      x.risk === 'high' || !x.riskNote,
      `${x.slug} 的 risk 是 ${x.risk}，不该有 riskNote 字段（改写进 intro / prereqs / 步骤正文，放在动作之前）`,
    );
    // 站内工具引用必须真的渲染出链接，并且 id 存在（构建期已校验，这里查产物）
    for (const id of x.tools || []) {
      assert(ids.has(id), `${x.slug} 引用了不存在的工具 ${id}`);
      assert(html.includes(`href="/tools/${id}/"`), `${x.slug} 没有把 ${id} 渲染成链接`);
    }
    assert(existsSync(join(root, 'guides', x.slug + '.json')), `${x.slug} 缺单篇 JSON`);
    assert(idxHtml.includes(`/guides/${x.slug}/`), `总览页没有列出 ${x.slug}`);
  }
  const listed = (idxHtml.match(/class="fl-row"/g) || []).length;
  assert(listed === g.length, `总览列了 ${listed} 篇，数据里 ${g.length} 篇`);

  // ---------- v3.34：教程分类 ----------
  // 16 篇平铺时，读者扫完还是不知道「哪篇是我要的」。分类是这一版的全部意义，
  // 所以它必须被钉死：白名单、锚点、篇数、索引字段、导航条数，一样都不能漂。
  const allowed = new Set(GUIDE_CATEGORIES.map((c) => c.name));
  for (const x of g) {
    assert(allowed.has(x.category), `${x.slug} 的分类「${x.category}」不在白名单内（会掉进页面上不该出现的「未分类」组）`);
  }
  const groups = groupGuides(g);
  assert(groups.length === GUIDE_CATEGORIES.length, `只渲染了 ${groups.length} 组，白名单有 ${GUIDE_CATEGORIES.length} 类`);
  for (const c of groups) {
    assert(c.items.length >= 2, `${c.name} 只有 ${c.items.length} 篇——一类的意义是「这条路有得挑」，单篇该并进相邻类`);
    assert(idxHtml.includes(`id="${guideAnchor(c.name)}"`), `总览页缺 ${c.name} 的锚点 ${guideAnchor(c.name)}`);
    assert(idxHtml.includes(`${c.name} · ${c.items.length} 篇`), `${c.name} 标题里的篇数与数据对不上`);
  }
  assert(
    (idxHtml.match(/class="gcat-chip"/g) || []).length === groups.length,
    '分类导航的 chip 数与分组数不一致（点进去会落到不存在的锚点）'
  );
  // 轻量索引要带上分类与站内工具：总览分组、工具页反查、命令面板三处都吃这一份。
  // 少一个字段不会报错，只会安静地少一组、少一条相关教程——最难发现的那种坏。
  const idxJson = JSON.parse(readFileSync(join(root, 'guides', 'index.json'), 'utf8')).guides;
  assert(idxJson.length === g.length, `索引 ${idxJson.length} 条，数据 ${g.length} 条`);
  const referenced = new Set();
  for (const it of idxJson) {
    assert(allowed.has(it.category), `索引里 ${it.slug} 的分类缺失或非法`);
    assert(Array.isArray(it.tools), `索引里 ${it.slug} 缺 tools 数组（工具页反查会永远是空）`);
    for (const id of it.tools) {
      assert(ids.has(id), `索引里 ${it.slug} 引用了不存在的工具 ${id}`);
      referenced.add(id);
    }
  }
  // 反向链接不能是「一片空白也算过」：至少要有几篇真的能反查到工具页上
  assert(referenced.size >= 5, `只有 ${referenced.size} 个工具被教程引用，工具页的「相关教程」会大片为空`);

  return `${g.length} 篇 / ${groups.length} 类 / ${g.reduce((n, x) => n + x.steps.length, 0)} 步`;
});

// ---------- v3.43：教程里的「我实测」必须有方法 ----------
// 用户拍板的第三条：可以写「我实测」，但必须附机器配置、量化档、测了几次。
// 为什么做成闸门而不是写进文档：AI 内容里最廉价的一句话就是「我实测」——
// 没有方法说明的实测，和「据说」是同一种东西。文档拦不住，断言拦得住。
//
// 两档，都按「谁在测」区分（第一版一刀切，把「社区实测」也判红了）：
//   · 第一人称「我实测 / 我们实测」→ 必须同时给环境（机器/配置/显存/内存/显卡）与「N 次」
//   · 「本站实测 / 本机实测」→ 必须给日期（YYYY-MM-DD），能追到哪一天的哪个版本
// 「社区实测」「据实测」这类转述不拦——它本来就不声称是站长的测试，拦它等于逼人改写事实。
// 双分支：现在 0 篇触发，闸门空转也照跑，等 v3.45 的 AI 教程进来才真的开始拦人。
check('教程里的「我实测」必须附方法（v3.43 硬规则）', () => {
  const g = JSON.parse(readFileSync(join(root, 'content', 'guides.json'), 'utf8')).guides;
  const bad = [];
  let mine = 0;
  let site = 0;
  for (const x of g) {
    const text = JSON.stringify([x.intro, x.why, x.steps, x.pitfalls, x.fallback, x.faq]);
    if (/我实测|我们实测|我亲自测/.test(text)) {
      mine++;
      const noRig = !/机器|配置|硬件|显存|内存|显卡/.test(text);
      const noTimes = !/\d+\s*次/.test(text);
      if (noRig || noTimes) bad.push(`${x.slug}（我实测缺${[noRig ? '机器配置' : '', noTimes ? '测了几次' : ''].filter(Boolean).join('、')}）`);
    }
    if (/本站实测|本机实测/.test(text)) {
      site++;
      if (!/\d{4}-\d{2}-\d{2}/.test(text)) bad.push(`${x.slug}（本站实测缺日期）`);
    }
  }
  assert(!bad.length, `这些教程写了「实测」却没有可追的方法：${bad.join('、')}——补上方法，或者别用这个词`);
  return `${g.length} 篇：第一人称实测 ${mine} 篇 · 本站实测 ${site} 篇，均附方法`;
});

// ---------- v3.47：教程实测（数据、产物、脚本三处对齐）----------
// 上面那条 v3.43 的闸门管的是「正文有没有交代方法」，这一组管的是另一件事：
// 页面上那块「实测」里的数字，和 tutorial-lab.json 里的数字是不是同一批。
// 这条最容易被忽略——改了脚本重跑，忘了重建；或者重建了，脚本又没跑。
// 两种情况下页面都正常显示，只是显示的是上一次的数字。
check('教程实测（v3.47）', () => {
  const gf = JSON.parse(readFileSync(join(root, 'content', 'guides.json'), 'utf8')).guides;
  const labFile = JSON.parse(readFileSync(join(root, 'content', 'tutorial-lab.json'), 'utf8'));
  const labs = labFile.labs || {};
  const withLab = gf.filter((g) => g.testedBy);
  const without = gf.filter((g) => !g.testedBy);

  assert(withLab.length > 0, '一篇挂实测的教程都没有——机制没数据撑着，等于没做');
  assert(!!labFile.rig?.cpu, 'tutorial-lab.json 缺机器信息');
  assert(
    /^\d{4}-\d{2}-\d{2}$/.test(labFile.day || ''),
    'tutorial-lab.json 的 day 不是 YYYY-MM-DD'
  );

  const bad = [];
  for (const g of withLab) {
    const t = g.testedBy;
    const file = join(root, 'guides', g.slug, 'index.html');
    const html = readFileSync(file, 'utf8');
    const hasBlock = html.includes('class="guide-lab"');
    if (!hasBlock) {
      bad.push(`${g.slug}：数据里有 testedBy，页面上没有实测块`);
      continue;
    }
    // 单篇 json 是 SPA 的数据源，和静态页必须同源
    const one = JSON.parse(readFileSync(join(root, 'guides', g.slug + '.json'), 'utf8'));
    if (!one.lab) bad.push(`${g.slug}：静态页有实测块，但 SPA 的单篇 json 里没有 lab（进站后看不到）`);

    if (t.kind === 'manual') {
      if (!html.includes('实测·手工')) bad.push(`${g.slug}：手工实测没有标出「手工」——读者看不出这条没法复现`);
    } else {
      const lab = labs[t.lab];
      if (!lab) {
        bad.push(`${g.slug}：testedBy.lab="${t.lab}" 在 tutorial-lab.json 里不存在`);
        continue;
      }
      // 关键一条：页面上的结论必须和结果文件逐字一致。
      // 重跑脚本改了数字却忘了重建时，这条是唯一能发现的地方。
      const head = String(lab.verdict || '').slice(0, 24);
      if (head && !html.includes(head.replace(/&/g, '&amp;').replace(/</g, '&lt;'))) {
        bad.push(`${g.slug}：页面上的实测结论和 tutorial-lab.json 不一致（脚本重跑过但没重建？）`);
      }
      if (!html.includes(String(labFile.rig.cpu).replace(/&/g, '&amp;'))) {
        bad.push(`${g.slug}：页面上没有机器信息`);
      }
    }
  }

  // 没实测的篇目必须明说，不能悄悄留白
  const silent = without.filter((g) => !readFileSync(join(root, 'guides', g.slug, 'index.html'), 'utf8').includes('guide-untested'));
  assert(
    !silent.length,
    `这些教程既没实测、也没说明「没实测」：${silent.map((g) => g.slug).join('、')}——读者会以为全篇都验过`
  );

  // 脚本本身必须是能跑的：它语法坏了构建不会报，只有真跑一次才知道
  assert(/export |import /.test(readFileSync(join(root, 'scripts', 'tutorial-lab.mjs'), 'utf8')), 'tutorial-lab.mjs 不存在或不是 ESM');

  assert(!bad.length, `实测数据与产物不一致：${bad.join('；')}`);
  return `${withLab.length} 篇有实测（脚本 ${withLab.filter((g) => g.testedBy.kind !== 'manual').length} · 手工 ${withLab.filter((g) => g.testedBy.kind === 'manual').length}）· ${without.length} 篇明说没测`;
});

// ---------- v3.64：MCP 教程的「只读」必须有 --read-only 顶着 ----------
// 实测（mcp-fs-readonly）发现 @modelcontextprotocol/server-filesystem 2.6.0 默认启动
// 会带 8 个写/删工具（write_file 直接写入成功），只读是靠 --read-only 参数给的。
// 教程第 3 步的配置因此必须保留 "--read-only"；删掉它页面照常渲染，只有这条断言看得见。
// 另外把实测的两组对照钉住：默认有写工具、--read-only 没有——数据变了就得重跑、重写。
check('MCP 只读配置与实测一致（v3.64）', () => {
  const gf = JSON.parse(readFileSync(join(root, 'content', 'guides.json'), 'utf8')).guides;
  const g = gf.find((x) => x.slug === 'ai-mcp-first');
  assert(g, 'ai-mcp-first 不在 guides.json 里');
  assert(g.testedBy && g.testedBy.lab === 'mcp-fs-readonly', 'ai-mcp-first 没挂 mcp-fs-readonly 实测');
  const cfg = (g.steps || []).map((s) => s.body).join('\n');
  assert(cfg.includes('"--read-only"'), '教程配置里没有 --read-only——默认启动的文件系统 server 带写/删工具，实测过的事不能改回去');
  const labFile = JSON.parse(readFileSync(join(root, 'content', 'tutorial-lab.json'), 'utf8'));
  const lab = (labFile.labs || {})['mcp-fs-readonly'];
  assert(lab, 'tutorial-lab.json 缺 mcp-fs-readonly 实验');
  const m = lab.metrics || {};
  assert(m.default && m.readOnly, 'mcp-fs-readonly 缺默认 / --read-only 两组对照数据');
  assert(
    m.default.writeTools > 0 && m.default.writeFileSucceeded === true,
    `默认启动应带写工具且 write_file 能写入（实测 ${m.default.writeTools} 个写工具）`
  );
  assert(
    m.readOnly.writeTools === 0 && m.readOnly.writeFileSucceeded === false,
    '加 --read-only 后不应有写工具、不应写入成功'
  );
  const html = readFileSync(join(root, 'guides', 'ai-mcp-first', 'index.html'), 'utf8');
  assert(html.includes('--read-only'), '教程静态页没有 --read-only');
  return `默认 ${m.default.tools} 工具 / ${m.default.writeTools} 个可写 → --read-only ${m.readOnly.tools} 工具 / 0 可写`;
});

// ---------- v3.65：微信云开发「免费体验」截止日与配额，必须和计费页对得上 ----------
// 实测（wxcloud-free-tier）抓官方计费页核对：活动截止日 2026-12-31 已过期、基础套餐配额
// 20 万次 / 2GB / 10 万 GBs、按量 0.00011108 元/GBs 与 0.8 元/GB。
// 活动过期后教程必须写「以控制台为准」，不能再写「开发阶段免费环境一直能用」。
check('云开发免费体验截止日与配额与实测一致（v3.65）', () => {
  const gf = JSON.parse(readFileSync(join(root, 'content', 'guides.json'), 'utf8')).guides;
  const g = gf.find((x) => x.slug === 'miniprogram-cloud');
  assert(g, 'miniprogram-cloud 不在 guides.json 里');
  assert(g.testedBy && g.testedBy.lab === 'wxcloud-free-tier', 'miniprogram-cloud 没挂 wxcloud-free-tier 实测');
  const text = JSON.stringify(g);
  assert(text.includes('2026 年 12 月 31 日'), '教程没有写免费体验活动的截止日 2026-12-31');
  assert(text.includes('20 万次') && text.includes('10 万 GBs'), '教程没有写基础套餐配额 20 万次 / 10 万 GBs');
  assert(!text.includes('开发阶段免费环境一直能用'), '活动已过期，教程还写「一直能用」');
  assert(text.includes('以控制台') || text.includes('控制台为准'), '教程没写「过期后以控制台为准」的口径');
  const labFile = JSON.parse(readFileSync(join(root, 'content', 'tutorial-lab.json'), 'utf8'));
  const lab = (labFile.labs || {})['wxcloud-free-tier'];
  assert(lab, 'tutorial-lab.json 缺 wxcloud-free-tier 实验');
  const m = lab.metrics || {};
  assert(m.activity && m.activity.endDate === '2026-12-31', `活动截止日应为 2026-12-31（实测 ${m.activity && m.activity.endDate}）`);
  assert(m.activity.expired === true, '活动应已过期（expired）——没过期就重跑脚本并改文案');
  assert(
    m.matchesTutorial &&
      m.matchesTutorial.calls20w &&
      m.matchesTutorial.storage2GB &&
      m.matchesTutorial.computePrice &&
      m.matchesTutorial.outboundPrice,
    '官方配额/单价与教程写的数字对不上'
  );
  const html = readFileSync(join(root, 'guides', 'miniprogram-cloud', 'index.html'), 'utf8');
  assert(html.includes('2026 年 12 月 31 日'), '教程静态页没有免费体验截止日');
  assert(html.includes('guide-lab'), '教程静态页没有实测块');
  return `截止 ${m.activity.endDate}（过期 ${m.activity.daysOver} 天）· 配额 ${m.baseQuota.calls} / ${m.baseQuota.storage} / ${m.baseQuota.compute} · 活动价 ${m.price.promoYuan} 元/月`;
});


// ---------- v3.70：MCP server 与站内目录必须同源 ----------
// scripts/mcp-server.mjs 读的是构建产物（api/tools.json / guides/index.json / deals.json），
// 教程 mcp-toolhub 钉的是这套实测。「发现层」的清单如果和站内对不上，MCP 给出的
// 每一条链接都是在替站点说谎——所以条数对账钉死。
check('MCP server 与站内目录同源（v3.70）', () => {
  const hasFile = (f) => existsSync(join(root, f));
  assert(hasFile('scripts/mcp-server.mjs'), 'scripts/mcp-server.mjs 不存在——教程 mcp-toolhub 教的东西没有实体');
  const src = readFileSync(join(root, 'scripts', 'mcp-server.mjs'), 'utf8');
  assert(src.includes("from '../assets/lib/deals.js'") && src.includes('verifiedDeals'), 'MCP 的优惠清单没有走 verifiedDeals()——另写第二套筛选迟早和站内分叉');
  for (const f of ['api/tools.json', 'guides/index.json', 'assets/data/deals.json']) {
    assert(hasFile(f), `MCP 依赖的构建产物 ${f} 缺失（先跑 npm run build:prod）`);
  }
  const gf = JSON.parse(readFileSync(join(root, 'content', 'guides.json'), 'utf8')).guides;
  const g = gf.find((x) => x.slug === 'mcp-toolhub');
  assert(g, 'mcp-toolhub 不在 guides.json 里');
  assert(g.testedBy && g.testedBy.lab === 'mcp-toolhub', 'mcp-toolhub 没挂 mcp-toolhub 实测');
  const labFile = JSON.parse(readFileSync(join(root, 'content', 'tutorial-lab.json'), 'utf8'));
  const m = (labFile.labs || {})['mcp-toolhub'];
  assert(m && m.metrics && m.metrics.consistent === true, 'mcp-toolhub 实测结果是「不一致」或缺失——server 改了没重跑实测？');
  assert(m.metrics.toolNames.length === 5, `MCP 工具数 ${m.metrics.toolNames.length}，应为 5`);
  const api = JSON.parse(readFileSync(join(root, 'api', 'tools.json'), 'utf8'));
  assert(m.metrics.catalogTools === (api.tools || []).length, '实测记录的目录数与 api/tools.json 不一致——数据变了没重跑实验');
  return `5 工具 · 搜索命中 ${m.metrics.searchHits} 行 · 教程 ${m.metrics.guideSteps} 步 · 优惠 ${m.metrics.dealsCount} 条 · 目录 ${m.metrics.catalogLocal}/${m.metrics.catalogTools} 对账一致`;
});

// ---------- v3.53：首页重构后，精选卡与统计仍必须从数据推出来 ----------
// 旧版（v3.33）钉的是「教程栏 + 入口卡」；首页改成「本期精选 3–5 张 + 各模块」后，同样的风险还在：
// 精选里写了不存在的 slug、混进待核实优惠或没实测的教程、改了数据忘了重建、手写死数字。
// 这里直接读磁盘上的首页注入块，再逐项回查源数据（deals / guides / picks）：
// 任何一项对不上都说明「页面上的东西不是这份数据推出来的」。
check('首页精选与数据同源（v3.53）', () => {
  const home = readFileSync(join(root, 'index.html'), 'utf8');
  const block = home.match(/<!--hs:home-picks-->([\s\S]*?)<!--\/hs:home-picks-->/);
  assert(block && block[1].trim(), '首页没有 #home-picks 本期精选（或它是空的）');
  const unesc = (s) =>
    String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  const cards = [...block[1].matchAll(/<a class="hp-card" href="([^"]+)"([^>]*)>([\s\S]*?)<\/a>/g)].map((m) => ({
    href: m[1],
    attrs: m[2],
    title: unesc(((m[3].match(/<span class="hp-t">([\s\S]*?)<\/span>/) || [])[1] || '').trim()),
  }));
  assert(cards.length >= 3 && cards.length <= 5, `本期精选 ${cards.length} 张，应为 3–5 张（凑不满宁可少放，不拿待核实凑）`);
  assert(block[1].includes(`data-count="${cards.length}"`), '精选容器 data-count 与卡片数不一致');
  const kinds = cards.map((c) => (c.attrs.match(/data-kind="([^"]+)"/) || [])[1]);
  assert(kinds.every(Boolean), '精选卡缺 data-kind');
  assert(new Set(kinds).size >= 2, `本期精选只有一种方向（${kinds.join('、')}）——要求跨方向混排`);
  for (let i = 1; i < kinds.length; i++) assert(kinds[i] !== kinds[i - 1], `精选第 ${i} 与第 ${i + 1} 张同方向（${kinds[i]}）——未混排`);

  const guides = read('content/guides.json').guides || [];
  const bySlug = new Map(guides.map((g) => [g.slug, g]));
  const picksData = read('picks.json');
  const latest = (picksData.issues || []).slice().sort((a, b) => b.no - a.no)[0];
  const data = read('assets/data/deals.json');
  const today = todayISO();
  const now = Date.parse(today + 'T12:00:00+08:00');
  const feat = featuredDeals(data, now);
  const featByTitle = new Map(feat.map((x) => [x.title, x]));
  for (const c of cards) {
    const kind = (c.attrs.match(/data-kind="([^"]+)"/) || [])[1];
    const ev = (c.attrs.match(/data-ev="([^"]+)"/) || [])[1];
    const date = (c.attrs.match(/data-date="([^"]+)"/) || [])[1];
    assert(date && /^\d{4}-\d{2}-\d{2}$/.test(date), `精选卡日期不合法：${c.href}`);
    assert(c.title, `精选卡缺标题：${c.href}`);
    if (kind === 'deal') {
      assert(ev === 'verified', `优惠精选卡的证据态是 ${ev}，应为 verified`);
      assert(c.href === '/deals/?view=featured', `优惠精选卡应指向精选视图，实际 ${c.href}`);
      const hit = featByTitle.get(c.title);
      assert(hit, `优惠精选「${c.title}」不在已核实精选里（待核实 / 高风险 / 未开始 / 已过期都不许上首页）`);
      assert(fmtDate(hit.lastVerifiedAt) === date, `优惠精选「${hit.title}」日期应为 ${fmtDate(hit.lastVerifiedAt)}，页面写 ${date}`);
      assert(hit.verification === 'verified' && !isRisk(hit) && !notStarted(hit, now), `优惠精选「${hit.title}」不是已核实、非高风险、已开始`);
    } else if (kind === 'guide') {
      assert(ev === 'tested', `教程精选卡的证据态是 ${ev}，应为 tested`);
      const m = c.href.match(/^\/guides\/([\w-]+)\/$/);
      assert(m, `教程精选卡链接不是教程页：${c.href}`);
      const g = bySlug.get(m[1]);
      assert(g, `精选里的教程 ${m[1]} 在 guides.json 里不存在`);
      assert(g.testedBy, `教程精选「${g.title}」没有 testedBy——未实测的教程不许标实测上首页`);
      assert(g.testedBy.at === date, `教程精选「${g.title}」日期应为 ${g.testedBy.at}，页面写 ${date}`);
      assert(existsSync(join(root, 'guides', m[1], 'index.html')), `教程精选指向的 ${m[1]} 没有生成页面`);
    } else if (kind === 'pick') {
      assert(ev === 'picks', `每周精选卡的证据态是 ${ev}，应为 picks`);
      assert(latest, 'picks.json 没有任何一期');
      const mm = c.href.match(/^\/picks\/#n(\d+)$/);
      assert(mm && Number(mm[1]) === latest.no, `每周精选卡应指向最新一期 #n${latest.no}，实际 ${c.href}`);
      assert(date === latest.date, `每周精选卡日期应为 ${latest.date}，页面写 ${date}`);
      assert((latest.items || []).some((it) => it.name === c.title), `每周精选卡「${c.title}」不在第 ${latest.no} 期条目里`);
      assert(existsSync(join(root, 'picks', 'index.html')), '/picks/ 没有产物');
    } else {
      assert(false, `精选卡出现未知方向：${kind}`);
    }
    const clean = c.href.split('#')[0].split('?')[0].replace(/\/+$/, '');
    assert(existsSync(join(root, clean.slice(1), 'index.html')), `精选卡指向的 ${c.href} 没有产物`);
  }
  return `${cards.length} 张精选（${kinds.join(' / ')}），证据态与日期全部回查通过`;
});
// ---------- v3.53：首页 AI 决策区 → v3.57 撤出首页，收进「更多」 ----------
// AI 在 v3.53 是首页四张决策卡；v3.57 把导航收敛成 4 + 更多，AI 中心连同矩阵 / 选址 / 成本 / 教程
// 四页一起收进 /more/ 的台账（矩阵 23 天前核查，仍在 30 天窗口内，所以是「有更新」的卡片）。
// 这里反向钉住：首页不许再长出 #home-ai（首页位只给有真实更新的区块），但 /ai/ 各页与入口必须还在。
check('首页 AI 决策区撤出、/ai/ 仍可达（v3.57）', () => {
  const home = readFileSync(join(root, 'index.html'), 'utf8');
  assert(!/id="home-ai"|<!--hs:home-ai-->|hm--ai/.test(home), '首页又出现了 AI 决策区（#home-ai）——v3.57 起收进「更多」');
  const viewSrc = readFileSync(join(root, 'assets', 'lib', 'home-view.js'), 'utf8');
  assert(!/home-ai/.test(viewSrc) && !/function ai\(/.test(viewSrc), 'home-view.js 里还留着 AI 决策区的渲染函数');
  for (const p of ['ai/where/index.html', 'ai/cost/index.html', 'ai/matrix/index.html', 'ai/index.html']) {
    const href = '/' + p.replace('index.html', '');
    assert(existsSync(join(root, p)), `${href} 没有产物——撤出入口不等于删页`);
  }
  const more = readFileSync(join(root, 'more', 'index.html'), 'utf8');
  assert(more.includes('href="/ai/"') && more.includes('data-column="ai"'), '/more/ 没有 AI 中心的入口');
  const hu = home.match(/<!--hs:home-updates-->([\s\S]*?)<!--\/hs:home-updates-->/);
  assert(hu && hu[1].includes('href="/ai/matrix/"'), '首页更新流没有指向 /ai/matrix/ 的入口——AI 在首页完全没有落点了');
  assert(home.includes('href="/ai/"'), '首页（含页脚）没有 /ai/ 入口');
  const app = readFileSync(join(root, 'assets', 'app.js'), 'utf8');
  assert(!/rc--ai|rc--deal|route-cards/.test(home), '旧入口卡（route-cards / rc--ai / rc--deal）又回到了首页');
  assert(!/rc--ai|rc--deal|route-cards/.test(app), 'app.js 里还留着旧入口卡渲染代码');
  assert(app.includes('/assets/data/home.json') && app.includes('homeSections('), 'app.js 没取 home.json / 没复用 homeSections()——SPA 回首页不会与静态页同构');
  return '首页无 #home-ai · /ai/ 经页脚、首页更新流与 /more/ 卡片可达 · AI 四页产物齐全';
});
checkAsync('AI 中心页（v3.40）', async () => {
  const pagePath = join(root, 'ai', 'index.html');
  assert(existsSync(pagePath), '/ai/ 没有产物——注册表加了页面，但 build-pages 没生成');
  const html = readFileSync(pagePath, 'utf8');
  for (const s of ['AI 中心', '四条路，别混着走', '跑不动怎么办', '这一页不做什么']) {
    assert(html.includes(s), `/ai/ 正文缺少「${s}」——内容被删或被截断`);
  }
  // 站内两个工具的入口必须在，而且产物真的存在（不是写了个会 404 的链接）
  for (const id of ['ai-local', 'ai-hw-check']) {
    assert(html.includes(`/tools/${id}/`), `/ai/ 页没有链到 ${id}`);
    assert(existsSync(join(root, 'tools', id, 'index.html')), `${id} 的页面没生成`);
  }
  for (const g of ['ollama-local-ai', 'local-ai-coding']) {
    assert(existsSync(join(root, 'guides', g, 'index.html')), `/ai/ 页链到的教程 ${g} 没有产物`);
  }
  assert(html.includes('/categories/ai/'), '/ai/ 页必须能走到 8 条外链的分类页');

  // 正文只有一份：静态页里的每个 h2 都必须来自 pages.js 的 aiBody()。
  // 这一条比「看起来差不多」硬——哪里偷偷写了第二份正文，这里就会多出一个对不上的标题。
  const { aiBody } = await import(pathToFileURL(join(root, 'assets', 'lib', 'pages.js')).href);
  const localTools = JSON.parse(readFileSync(join(root, 'tools', 'tools.json'), 'utf8')).tools || [];
  const dirTools = JSON.parse(readFileSync(join(root, 'tools', 'directory.json'), 'utf8')).tools || [];
  const body = aiBody([...localTools, ...dirTools]);
  const heads = [...body.matchAll(/<h2>([^<]+)<\/h2>/g)].map((m) => m[1]);
  assert(heads.length >= 5, `aiBody() 只产出 ${heads.length} 个小标题，正文被删短了`);
  for (const h of heads) assert(html.includes(h), `静态页缺少 aiBody() 里的「${h}」——两份正文开始分叉了`);

  // 五处接线：路由 / SPA 页面函数 / 标题表 / 页面注册表 / sitemap
  const appSrc = readFileSync(join(root, 'assets', 'app.js'), 'utf8');
  assert(/workflows/.test(appSrc), 'app.js 路由没接工作流页');
  // 页面型路由是同一条正则里的分支列表。核「ai 在这个列表里」，不核「ai 是最后一个」——
  // 后者每加一个页面就红一次，而红的原因不是故障，是加了页面（v3.46 踩过）。
  const pageRoute = (appSrc.match(/const page = p\.match\(\/\^\\\/\(([^)]+)\)\$\/\)/) || [])[1] || '';
  assert(pageRoute.split('|').includes('ai'), `app.js 路由没接 /ai/——直接访问会被兜底成首页（当前分支：${pageRoute || '无'}）`);
  const pagesSrc = readFileSync(join(root, 'assets', 'lib', 'pages.js'), 'utf8');
  assert(pagesSrc.includes('ai: () =>'), 'pages.js 没有 ai 页面函数');
  const openSrc = readFileSync(join(root, 'assets', 'open-page.js'), 'utf8');
  assert(openSrc.includes("ai: 'AI 中心'"), 'open-page.js 的标题表没有 ai');
  const reg = readFileSync(join(root, 'scripts', 'lib', 'pages-registry.mjs'), 'utf8');
  assert(reg.includes("path: '/ai/'"), '页面注册表没登记 /ai/');
  const sm = readFileSync(join(root, 'sitemap.xml'), 'utf8');
  assert(sm.includes('/ai/'), 'sitemap 里没有 /ai/');

  return `正文 ${heads.length} 段，两份同源，五处接线齐全`;
});

// ---------- v3.43：AI 能力矩阵 ----------
// 这一页的价值全在「三态」和「出处」上，所以断言也钉这两件：
//   1) 格数必须与数据逐态对得上——`?` 被画成 `✕` 是这张表变成第二个不可信表格的最短路径；
//   2) 每条出处必须真的渲染在页面上。数据里有、页面没渲染，等于没有。
checkAsync('AI 能力矩阵（v3.43）', async () => {
  const pagePath = join(root, 'ai', 'matrix', 'index.html');
  assert(existsSync(pagePath), '/ai/matrix/ 没有产物——注册表加了页面，但 build-pages 没生成');
  const html = readFileSync(pagePath, 'utf8');
  const mod = await import(pathToFileURL(join(root, 'assets', 'lib', 'ai-matrix.js')).href);
  const data = read('assets/data/ai-matrix.json');
  const today = mod.todayISO();
  const st = mod.matrixStats(data, today);
  assert(st.count >= 20, `矩阵只有 ${st.count} 条，太少——按官方文档核到哪算哪，但别低于 20 条`);
  assert(data.groups.length >= 3, `只有 ${data.groups.length} 个分组，三类（Agent / MCP / 引擎）应各有一组`);

  // 正文同源：静态页里的每个 h2 都必须来自 matrixBody()
  const body = mod.matrixBody(data, today);
  const heads = [...body.matchAll(/<h2[^>]*>([^<]+)<\/h2>/g)].map((m) => m[1]);
  assert(heads.length >= 4, `matrixBody() 只产出 ${heads.length} 个小标题`);
  for (const h of heads) assert(html.includes(h), `静态页缺少 matrixBody() 里的「${h}」——两份正文开始分叉了`);

  // 三态没被压成二态
  let t = 0, f = 0, u = 0;
  for (const e of data.entries) for (const k of mod.MATRIX_KEYS) {
    const v = mod.attrState(e, k);
    if (v === true) t++; else if (v === false) f++; else u++;
  }
  const cells = (v) => (html.match(new RegExp(`data-v="${v}"`, 'g')) || []).length;
  assert(
    cells('y') === t && cells('n') === f && cells('u') === u,
    `三态格数与数据对不上：页面 ✓${cells('y')}/✕${cells('n')}/?${cells('u')}，数据 ✓${t}/✕${f}/?${u}`
  );
  assert(u > 0, '一条 ? 都没有——要么每条都核到了，要么把「没核到」悄悄改成了 ✕。后者才是常见的那种退化。');
  assert(t > 0, '一条 ✓ 都没有——这不像矩阵，像一份免责声明');

  // 每条出处必须在页面上
  for (const e of data.entries) {
    assert(/^https?:\/\//.test(e.source || ''), `${e.id} 没有出处链接（构建期该拦下的，跑到这里说明闸门被绕过了）`);
    assert(html.includes(`href="${e.source}"`), `${e.id} 的出处没渲染到页面上——数据里有、页面没有，等于没有`);
  }

  // 过期机制：双分支，不因「当前没超期」而消失。
  // 注意别拿「可能已变」这四个字判页面有没有超期行——说明文字里本来就有这个词
  // （「只在后面标一句『可能已变』」），第一版因此误判。判的是带 mx-old 的行数。
  const oldRows = (html.match(/class="mx-old"/g) || []).length;
  assert(
    oldRows === st.stale.length,
    `页面标了 ${oldRows} 行「已过期」，数据里是 ${st.stale.length} 条——保鲜标记必须由 checkedAt 算出来，不能另有来源`
  );
  // 单元级：400 天前的条目必须被认出来（这条与真实数据无关，数据变好也不会失效）
  const attrsAll = Object.fromEntries(mod.MATRIX_KEYS.map((k) => [k, '?']));
  const old = mod.matrixBody(
    { groups: [{ id: 'g', title: 'G' }], entries: [{ id: 'x', name: 'X', group: 'g', attrs: attrsAll, source: 'https://example.com', checkedAt: '2024-01-01' }] },
    today
  );
  assert(old.includes('可能已变'), '超期判定失效：400 天前的条目渲染不出「可能已变」——保鲜机制等于没有');
  assert(/data-v="u"/.test(old), '三态渲染失效：全 ? 的条目没画成问号格');

  // 接线六处：/ai/ 入口 / 路由 / 页面函数 / 标题表 / 注册表 / sitemap / 离线包
  const aiHtml = readFileSync(join(root, 'ai', 'index.html'), 'utf8');
  assert(aiHtml.includes('/ai/matrix/'), '/ai/ 页没有指向能力矩阵的入口——建了页面没人走得进去');
  const appSrc = readFileSync(join(root, 'assets', 'app.js'), 'utf8');
  // v3.44 起路由收成一条子页通配（/ai/(matrix|where|cost|how)），所以这里核「被这条正则覆盖」，
  // 而不是核某个字面路径——每加一个子页就改一次断言，改着改着就没人改了（v3.45 就红了一次）。
  // 解析出改写里的分支列表再判断，新增子页不会误伤旧断言。
  const aiRoute = (appSrc.match(/const aiSub = p\.match\(\/\^\\\/ai\\\/\(([^)]+)\)\$\/\)/) || [])[1] || '';
  assert(aiRoute.split('|').includes('matrix'), `app.js 路由没接 /ai/matrix（当前分支：${aiRoute || '无'}）——直接访问会被兜底成首页`);
  assert(appSrc.includes("openPage('ai-' + aiSub[1])"), 'app.js 的子页路由没有拼成 ai-<子页> 的页面名');
  assert(appSrc.includes("'ai-matrix': '/assets/style.ai.css'"), 'app.js 的 PAGE_CSS 没有 ai-matrix——SPA 进来会没样式');
  const pagesSrc = readFileSync(join(root, 'assets', 'lib', 'pages.js'), 'utf8');
  assert(pagesSrc.includes("'ai-matrix': async"), 'pages.js 没有 aiMatrix 页面函数');
  const openSrc = readFileSync(join(root, 'assets', 'open-page.js'), 'utf8');
  assert(openSrc.includes("'ai-matrix': 'AI 能力矩阵'"), 'open-page.js 的标题表没有 ai-matrix');
  assert(openSrc.includes('await fn()'), 'open-page.js 没支持 async 页面函数——矩阵页会在页面上渲染出 "[object Promise]"');
  const reg = readFileSync(join(root, 'scripts', 'lib', 'pages-registry.mjs'), 'utf8');
  assert(reg.includes("path: '/ai/matrix/'"), '页面注册表没登记 /ai/matrix/');
  const sm = readFileSync(join(root, 'sitemap.xml'), 'utf8');
  assert(sm.includes('/ai/matrix/'), 'sitemap 里没有 /ai/matrix/');
  const sw = readFileSync(join(root, 'sw.js'), 'utf8');
  assert(sw.includes('/assets/data/ai-matrix.json'), '矩阵数据没进离线包——断网打开这一页会是一张空表');

  return `${st.count} 条 / ${data.groups.length} 组，已核 ${st.known} 格 · 待核 ${st.unknown} 格，过期 ${st.stale.length} 条`;
});

// ---------- v3.44：/ai/where/ 决策表 ----------
// 这一页最容易坏的地方不是文案，是链接：半年后工具改名、教程下架，表还在、点进去是 404。
// 所以这里逐条核磁盘产物，而不是核「有没有 href」。
checkAsync('AI 决策表（v3.44）', async () => {
  const pagePath = join(root, 'ai', 'where', 'index.html');
  assert(existsSync(pagePath), '/ai/where/ 没有产物——注册表加了页面，但 build-pages 没生成');
  const html = readFileSync(pagePath, 'utf8');
  const mod = await import(pathToFileURL(join(root, 'assets', 'lib', 'ai-where.js')).href);

  // 正文同源：静态页里的每个 h2 都必须来自 whereBody()
  const heads = [...mod.whereBody().matchAll(/<h2>([^<]+)<\/h2>/g)].map((m) => m[1]);
  assert(heads.length >= 4, `whereBody() 只产出 ${heads.length} 个小标题，正文被删短了`);
  for (const h of heads) assert(html.includes(h), `静态页缺少 whereBody() 里的「${h}」——两份正文开始分叉了`);

  // 行数、敏感度分档
  assert(mod.WHERE_ROWS.length >= 6, `决策表只有 ${mod.WHERE_ROWS.length} 行`);
  for (const r of mod.WHERE_ROWS) {
    assert(['高', '中', '低', '—'].includes(r.level), `「${r.task}」的敏感度是 ${r.level}，只能是 高/中/低/—`);
    assert(r.links && r.links.length, `「${r.task}」没有任何「去哪」入口——这一行等于只说了「别在这跑」`);
  }
  const lv = (v) => (html.match(new RegExp(`data-lv="${v}"`, 'g')) || []).length;
  for (const k of ['高', '中', '低']) {
    const n = mod.WHERE_ROWS.filter((r) => r.level === k).length;
    assert(lv(k) === n, `敏感度「${k}」页面 ${lv(k)} 行、数据 ${n} 行——渲染与数据对不上`);
    assert(n > 0, `敏感度「${k}」一行都没有——三档里少一档，这张表就没法按敏感度查了`);
  }

  // 每一行的链接必须真的有产物。这是这一页最会腐烂的地方。
  const bad = [];
  for (const r of mod.WHERE_ROWS) {
    for (const l of r.links) {
      const p = l.href.split('#')[0].replace(/\?.*$/, '');
      if (!p.startsWith('/')) continue;
      const f = p === '/' ? 'index.html' : p.replace(/^\//, '').replace(/\/$/, '') + '/index.html';
      if (!existsSync(join(root, f))) bad.push(`「${r.task}」→ ${l.href}（缺 ${f}）`);
    }
  }
  assert(!bad.length, `决策表指向了不存在的页面：\n     ${bad.join('\n     ')}`);

  // 接线：/ai/ 入口 / 路由 / 样式 / 页面函数 / 标题表 / 注册表 / sitemap / 离线包
  const aiHtml = readFileSync(join(root, 'ai', 'index.html'), 'utf8');
  assert(aiHtml.includes('/ai/where/'), '/ai/ 页没有指向决策表的入口——建了页面没人走得进去');
  const appSrc = readFileSync(join(root, 'assets', 'app.js'), 'utf8');
  assert(
    ((appSrc.match(/const aiSub = p\.match\(\/\^\\\/ai\\\/\(([^)]+)\)\$\/\)/) || [])[1] || '').split('|').includes('where'),
    'app.js 路由没接 /ai/where——直接访问会被兜底成首页'
  );
  assert(appSrc.includes("'ai-where': '/assets/style.ai.css'"), 'app.js 的 PAGE_CSS 没有 ai-where——直达时没样式');
  const pagesSrc = readFileSync(join(root, 'assets', 'lib', 'pages.js'), 'utf8');
  assert(pagesSrc.includes("'ai-where': async"), 'pages.js 没有 ai-where 页面函数');
  const openSrc = readFileSync(join(root, 'assets', 'open-page.js'), 'utf8');
  assert(openSrc.includes("'ai-where': '这件事该在哪跑'"), 'open-page.js 的标题表没有 ai-where');
  const reg = readFileSync(join(root, 'scripts', 'lib', 'pages-registry.mjs'), 'utf8');
  assert(reg.includes("path: '/ai/where/'"), '页面注册表没登记 /ai/where/');
  const sm = readFileSync(join(root, 'sitemap.xml'), 'utf8');
  assert(sm.includes('/ai/where/'), 'sitemap 里没有 /ai/where/');
  const sw = readFileSync(join(root, 'sw.js'), 'utf8');
  assert(sw.includes('/ai/where/'), '决策表没进离线包——断网时「查这件事该在哪跑」正是它的用处');

  return `${mod.WHERE_ROWS.length} 行 · 链接 ${mod.WHERE_ROWS.reduce((n, r) => n + r.links.length, 0)} 条全部有产物`;
});

// ---------- v3.44：/ai/cost/ 成本页 ----------
// 三条硬规矩（用户拍板）：默认单价带来源与取价日期 / 能一键恢复默认 / 明写以官方页为准。
// 这三条在构建期是闸门（validateCost），在这里再核一遍页面产物——
// 闸门管的是数据，这里管的是「渲染出来还在不在」。
checkAsync('AI 成本页（v3.44）', async () => {
  const pagePath = join(root, 'ai', 'cost', 'index.html');
  assert(existsSync(pagePath), '/ai/cost/ 没有产物——注册表加了页面，但 build-pages 没生成');
  const html = readFileSync(pagePath, 'utf8');
  const mod = await import(pathToFileURL(join(root, 'assets', 'lib', 'ai-cost.js')).href);

  // 1) 数据规矩：闸门函数本身也要是绿的（构建期跑过，这里再跑一次防「构建用的是旧产物」）
  const { errors } = mod.validateCost();
  assert(!errors.length, `成本页规矩被破坏：${errors.join('；')}`);

  // 2) 算得对：这是纯函数，可以直接对账。命中率最容易乘错位置（乘到总价上而不是输入上）。
  const c = mod.costOf({ inTok: 2000, outTok: 500, reqs: 10000, inPrice: 0.15, outPrice: 0.6, hitRate: 0, hitPrice: 0.003 });
  assert(Math.abs(c.perReq - 0.0006) < 1e-9, `单次成本算成了 ${c.perReq}，应为 0.0006（(2000×0.15+500×0.6)/1e6）`);
  assert(Math.abs(c.monthly - 6) < 1e-6, `月成本算成了 ${c.monthly}，应为 6`);
  assert(Math.abs(c.outShare - 0.5) < 1e-9, `输出占比算成了 ${c.outShare}，应为 0.5`);
  const allHit = mod.costOf({ inTok: 1e6, outTok: 0, reqs: 1, inPrice: 0.15, outPrice: 0.6, hitRate: 100, hitPrice: 0.003 });
  assert(Math.abs(allHit.perReq - 0.003) < 1e-9, `100% 命中时单价应按命中价算：得到 ${allHit.perReq}，应为 0.003`);

  // 3) 页面上的初始数字必须与算出来的一致——禁用 JS 时看到的不能是另一个数
  assert(html.includes('$0.00060'), '静态页没有渲染初始的单次成本（禁用 JS 时结果区会是空的）');
  assert(html.includes('$6.00'), '静态页没有渲染初始的月成本');
  assert(html.includes('id="cost-out"'), '静态页缺少结果区容器 #cost-out');
  for (const id of ['c-in-tok', 'c-out-tok', 'c-reqs', 'c-in-price', 'c-out-price', 'c-hit-rate', 'c-hit-price']) {
    assert(html.includes(`id="${id}"`), `计算器缺输入框 ${id}`);
  }
  assert(html.includes('id="c-reset"'), '缺「恢复默认」——改完单价退不回去，这一页就只进不出');
  assert(html.includes('以官方页为准'), '缺「以官方页为准」的声明');
  assert(html.includes('没有给默认值'), '没有交代哪几家没给默认值——读者会把表里那三条当成全部');

  // 4) 四个官方入口都得在页面上（只给链接不抄数字，是这一页的设计）
  for (const u of [
    'https://api-docs.deepseek.com/quick_start/pricing',
    'https://platform.claude.com/docs/en/about-claude/pricing',
    'https://platform.openai.com/docs/pricing',
    'https://ai.google.dev/gemini-api/docs/pricing',
  ]) {
    assert(html.includes(`href="${u}"`), `官方定价入口缺 ${u}`);
  }
  // 每条默认单价都要标核对日期（日期渲染在表格里，和 PRESETS 对得上）
  for (const p of mod.PRESETS) {
    assert(html.includes(`$${p.in}`) && html.includes(`$${p.out}`), `默认单价表里没有 ${p.name} 的价格`);
  }

  // 5) 接线
  const aiHtml = readFileSync(join(root, 'ai', 'index.html'), 'utf8');
  assert(aiHtml.includes('/ai/cost/'), '/ai/ 页没有指向成本页的入口');
  const appSrc = readFileSync(join(root, 'assets', 'app.js'), 'utf8');
  assert(appSrc.includes("'ai-cost': '/assets/style.ai.css'"), 'app.js 的 PAGE_CSS 没有 ai-cost');
  const pagesSrc = readFileSync(join(root, 'assets', 'lib', 'pages.js'), 'utf8');
  assert(pagesSrc.includes("'ai-cost': async"), 'pages.js 没有 ai-cost 页面函数');
  const openSrc = readFileSync(join(root, 'assets', 'open-page.js'), 'utf8');
  assert(openSrc.includes("'ai-cost': 'AI 要花多少钱'"), 'open-page.js 的标题表没有 ai-cost');
  assert(openSrc.includes("['cost-app'"), 'open-page.js 的挂载表没有 cost-app——按钮会一个都不动');
  const reg = readFileSync(join(root, 'scripts', 'lib', 'pages-registry.mjs'), 'utf8');
  assert(reg.includes("path: '/ai/cost/'"), '页面注册表没登记 /ai/cost/');
  const sm = readFileSync(join(root, 'sitemap.xml'), 'utf8');
  assert(sm.includes('/ai/cost/'), 'sitemap 里没有 /ai/cost/');
  const sw = readFileSync(join(root, 'sw.js'), 'utf8');
  assert(sw.includes('/ai/cost/'), '成本页没进离线包');

  return `${mod.PRESETS.length} 条默认单价 · 单次 $0.00060 / 每月 $6.00 对账通过 · 三条免责齐全`;
});

// ---------- v3.45：/ai/how/ 教程索引 ----------
// 这一页没有新正文，全部内容都是「把已有篇目重新排一遍」。所以它会以两种方式腐坏：
// ① 引用了不存在的 slug（死链，点进去 404）；② AI 分类里新增了一篇却没排进来
//    （页面完全看不出来，读者以为这条路只有这些）。
// 两条都在构建期拦，这里再核一遍产物——闸门管数据，这里管「渲染出来还在不在」。
checkAsync('AI 教程索引（v3.45）', async () => {
  const pagePath = join(root, 'ai', 'how', 'index.html');
  assert(existsSync(pagePath), '/ai/how/ 没有产物——注册表加了页面，但 build-pages 没生成');
  const html = readFileSync(pagePath, 'utf8');
  const mod = await import(pathToFileURL(join(root, 'assets', 'lib', 'ai-how.js')).href);
  const guides = read('content/guides.json').guides;

  // 1) 数据规矩：slug 都在、AI 分类一篇不漏
  const { missing, uncovered } = mod.howValidate(guides);
  assert(!missing.length, `/ai/how/ 引用了不存在的教程：${missing.join('、')}`);
  assert(!uncovered.length, `「AI 与效率」有教程没进 /ai/how/：${uncovered.join('、')}`);

  // 2) 正文同源：页面的每个 h2 都来自 howBody()
  const body = mod.howBody(guides);
  const heads = [...body.matchAll(/<h2>([^<]+)<\/h2>/g)].map((m) => m[1]);
  assert(heads.length >= 3, `howBody() 只产出 ${heads.length} 个小标题`);
  for (const h of heads) assert(html.includes(h), `静态页缺少 howBody() 里的「${h}」——两份正文开始分叉了`);

  // 3) 每一篇都要真的渲染成链接，且行数等于 slug 总数
  const slugs = mod.howSlugs();
  for (const s of slugs) assert(html.includes(`href="/guides/${s}/"`), `/ai/how/ 没有链到 ${s}——索引里写了、页面上没有等于没写`);
  const rows = (html.match(/class="fl-row"/g) || []).length;
  assert(rows === slugs.length, `页面上 ${rows} 行，索引数据 ${slugs.length} 篇——有篇目被渲染丢了`);
  // 组标题与「什么时候看这组」的说明也得在
  for (const g of mod.HOW_GROUPS) {
    assert(html.includes(g.title), `缺分组「${g.title}」`);
    assert(html.includes(g.when.slice(0, 12)), `分组「${g.title}」缺「什么时候看这组」的说明`);
  }

  // 4) 六篇新教程本身：步骤不能太少、必须有回退章节（内容质量的底线）
  for (const s of ['ai-model-pick', 'ai-local-rag', 'ai-write-draft', 'ai-cost-control', 'ai-mcp-first', 'ai-team-gateway']) {
    const g = guides.find((x) => x.slug === s);
    assert(g, `新教程 ${s} 不在 guides.json 里`);
    assert(g.steps.length >= 6, `${s} 只有 ${g.steps.length} 步——这类内容少于 6 步通常意味着漏了前置或验证`);
    assert(g.fallback && g.fallback.length >= 2, `${s} 缺「翻车了怎么办」（至少 2 条）`);
    assert(g.prereqs && g.prereqs.length >= 3, `${s} 缺前置条件`);
  }

  // 5) 接线：/ai/ 入口 / 路由 / 样式 / 页面函数 / 标题表 / 注册表 / sitemap / 离线包
  const aiHtml = readFileSync(join(root, 'ai', 'index.html'), 'utf8');
  assert(aiHtml.includes('/ai/how/'), '/ai/ 页的第四张卡没指向 /ai/how/——建了页面没人走得进去');
  const appSrc = readFileSync(join(root, 'assets', 'app.js'), 'utf8');
  const aiRoute = (appSrc.match(/const aiSub = p\.match\(\/\^\\\/ai\\\/\(([^)]+)\)\$\/\)/) || [])[1] || '';
  assert(aiRoute.split('|').includes('how'), `app.js 路由没接 /ai/how（当前分支：${aiRoute || '无'}）`);
  assert(appSrc.includes("'ai-how': '/assets/style.ai.css'"), 'app.js 的 PAGE_CSS 没有 ai-how——直达时没样式');
  const pagesSrc = readFileSync(join(root, 'assets', 'lib', 'pages.js'), 'utf8');
  assert(pagesSrc.includes("'ai-how': async"), 'pages.js 没有 ai-how 页面函数');
  assert(pagesSrc.includes("fetch('/guides/index.json')"), 'ai-how 没有从 /guides/index.json 取数据——SPA 会渲染出一页「缺数据」');
  const openSrc = readFileSync(join(root, 'assets', 'open-page.js'), 'utf8');
  assert(openSrc.includes("'ai-how': 'AI 教程'"), 'open-page.js 的标题表没有 ai-how');
  const reg = readFileSync(join(root, 'scripts', 'lib', 'pages-registry.mjs'), 'utf8');
  assert(reg.includes("path: '/ai/how/'"), '页面注册表没登记 /ai/how/');
  const sm = readFileSync(join(root, 'sitemap.xml'), 'utf8');
  assert(sm.includes('/ai/how/'), 'sitemap 里没有 /ai/how/');
  const sw = readFileSync(join(root, 'sw.js'), 'utf8');
  assert(sw.includes('/ai/how/'), '教程索引没进离线包');

  return `${slugs.length} 篇 / ${mod.HOW_GROUPS.length} 组 · AI 分类 ${guides.filter((g) => g.category === 'AI 与效率').length} 篇全覆盖`;
});

checkAsync('每周精选（v3.46）', async () => {
  const pagePath = join(root, 'picks', 'index.html');
  assert(existsSync(pagePath), '/picks/ 没有产物——注册表加了页面，但 build-pages 没生成');
  const html = readFileSync(pagePath, 'utf8');
  const mod = await import(pathToFileURL(join(root, 'assets', 'lib', 'picks.js')).href);
  const picks = read('picks.json');
  const guides = read('content/guides.json').guides;
  const allTools = [...read('tools/tools.json').tools, ...read('tools/directory.json').tools];
  // 中英两个名字都算「站内已收录」——与 build-pages 的闸门同一口径，两处不一致就会出现
  // 「构建过了、校验红」这种自相矛盾的失败。
  const enNames = Object.values((read('i18n.json').en || {}).tools || {})
    .map((x) => x && x.name)
    .filter(Boolean);
  const takenNames = [...allTools.map((t) => t.name), ...enNames];
  const today = (await import(pathToFileURL(join(root, 'assets', 'lib', 'ai-matrix.js')).href)).todayISO();
  // 用本地日历日，不用 toISOString()：UTC 比东八区晚一天，凌晨跑会把它判成「未来」（v3.46 踩过）。

  // 1) 数据规矩（构建期已经挡过一次，这里核的是「产物是不是这份数据画出来的」）
  const errs = mod.picksValidate(picks, { guides, today, takenNames });
  assert(!errs.length, `picks.json 不合规：${errs.slice(0, 3).join(' / ')}`);

  // 2) 正文同源：picksBody() 的每个小标题都要在页面上，否则两处正文已经分叉
  const body = mod.picksBody(picks);
  const heads = [...body.matchAll(/<h2[^>]*>([^<]+)<\/h2>/g)].map((m) => m[1]);
  assert(heads.length >= 3, `picksBody() 只产出 ${heads.length} 个小标题`);
  for (const h of heads) assert(html.includes(h), `静态页缺少 picksBody() 里的「${h}」`);

  // 3) 每条都要真的画出来：名称、外链、「不适合谁」三样缺一不可
  //    （「不适合」是这一页区别于推荐位的地方，漏了它就只剩吹捧）
  const items = picks.issues.flatMap((i) => i.items);
  for (const x of items) {
    assert(html.includes(`href="${x.url}"`), `精选页没有 ${x.name} 的外链`);
    assert(html.includes(x.notFor.slice(0, 10)), `${x.name} 的「不适合谁」没渲染出来`);
    assert(html.includes(x.license), `${x.name} 的授权没渲染出来`);
  }
  const rows = (html.match(/class="pk-row"/g) || []).length;
  assert(rows === items.length, `页面上 ${rows} 条，数据里 ${items.length} 条`);
  // 期号锚点要给 RSS 用，缺了 feed 里的链接就跳不到具体那一期
  for (const it of picks.issues) assert(html.includes(`id="n${it.no}"`), `缺第 ${it.no} 期的锚点 #n${it.no}`);

  // 4) 接线：路由 / 样式 / 页面函数 / 标题表 / 注册表 / sitemap / 离线包（页面 + 数据）
  const appSrc = readFileSync(join(root, 'assets', 'app.js'), 'utf8');
  const pageList = (appSrc.match(/const page = p\.match\(\/\^\\\/\(([^)]+)\)\$\/\)/) || [])[1] || '';
  assert(pageList.split('|').includes('picks'), `app.js 的路由没接 /picks（当前分支：${pageList || '无'}）`);
  assert(appSrc.includes("picks: '/assets/style.picks.css'"), 'app.js 的 PAGE_CSS 没有 picks——直达时没样式');
  const pagesSrc = readFileSync(join(root, 'assets', 'lib', 'pages.js'), 'utf8');
  assert(pagesSrc.includes('picks: async'), 'pages.js 没有 picks 页面函数');
  assert(pagesSrc.includes("fetch('/picks.json')"), 'picks 页面没有取 /picks.json——SPA 会画一页「没取到」');
  const openSrc = readFileSync(join(root, 'assets', 'open-page.js'), 'utf8');
  assert(openSrc.includes("picks: '每周精选'"), 'open-page.js 的标题表没有 picks');
  const regSrc = readFileSync(join(root, 'scripts', 'lib', 'pages-registry.mjs'), 'utf8');
  assert(regSrc.includes("path: '/picks/'"), '页面注册表没登记 /picks/');
  assert(readFileSync(join(root, 'sitemap.xml'), 'utf8').includes('/picks/'), 'sitemap 里没有 /picks/');
  const sw = readFileSync(join(root, 'sw.js'), 'utf8');
  assert(sw.includes('/picks/'), '精选页没进离线包');
  assert(sw.includes('/picks.json'), '精选数据没进离线包——断网打开这一页只会看到「没取到」');

  // 5) 入口：页脚（全站每页都带）+ /my/ 的关注更新
  const home = readFileSync(join(root, 'index.html'), 'utf8');
  assert(home.includes('href="/picks/"'), '页脚没有精选入口——页面建了没人走得进去');
  const myPage = readFileSync(join(root, 'my', 'index.html'), 'utf8');
  assert(myPage.includes('href="/picks/"'), '/my/ 的关注更新没提到精选');

  // 6) RSS（v3.56 起按日期倒序）：期号带的是那一期的真实发布日期，不再恒定排第一条。
  const feed = readFileSync(join(root, 'feed.xml'), 'utf8');
  const newest = picks.issues.slice().sort((a, b) => b.no - a.no)[0];
  const pickXml = `<title>第 ${newest.no} 期 · ${newest.theme}</title>`;
  assert(feed.includes(pickXml), 'feed.xml 没有最新一期');
  const pub = new Date(newest.date + 'T00:00:00Z').toUTCString();
  assert(feed.includes(pub), `feed 里的期号日期不是 ${newest.date}（找不到 ${pub}）`);

  return `${picks.issues.length} 期 / ${items.length} 条 · 授权枚举 ${mod.PICKS_LICENSE.length} 种 · feed 带第 ${newest.no} 期（真实日期 ${newest.date}）`;
});

checkAsync('优惠库（v3.48 / 数据年龄 v3.49）', async () => {
  const pagePath = join(root, 'deals', 'index.html');
  assert(existsSync(pagePath), '/deals/ 没有产物——注册表加了页面，但 build-pages 没生成');
  const html = readFileSync(pagePath, 'utf8');
  const mod = await import(pathToFileURL(join(root, 'assets', 'lib', 'deals.js')).href);
  const data = read('assets/data/deals.json');
  const today = (await import(pathToFileURL(join(root, 'assets', 'lib', 'ai-matrix.js')).href)).todayISO();
  // 构建期用的是「当天 12:00 +08:00」（build-pages 的 DEALS_NOW），这里必须用同一个时刻：
  // 用 Date.now() 的话，跨零点跑 verify 会因为「页面比数据少一条」假红。
  const now = Date.parse(today + 'T12:00:00+08:00');
  const esc = (s) =>
    String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // 1) 数据规矩（构建期挡过一次，这里核的是「产物是不是这份数据画的」）
  const errs = mod.dealsValidate(data, { now });
  assert(!errs.length, `优惠库数据不合规：${errs.slice(0, 3).join(' / ')}`);

  // 2) 在页条数 = 按打开时刻过滤后的条数；顶部四个计数必须都由数据推，不许手写。
  //    counts.live 是「导出那一刻」的在库数，页面会按当下再过滤一次，所以两者只会相等或更少
  //    （条目只会到期，不会复活）。这里原本写成 live.length === counts.live，导出当天恰好成立，
  //    第二天一条 endAt 到期就红——v3.49 第一次真撞上（Bitget 那条 2026-12-11 到期）。
  const live = mod.sortDeals(mod.liveDeals(data, now));
  assert(live.length <= data.counts.live, `在页 ${live.length} 条比导出时的 ${data.counts.live} 条还多——数据被动过`);
  // v3.50：页面里有两份列表——结果区是已核实精选，<details> 静态区是完整在库列表。
  // 分开数：加总会得到「210 条」，而任何一个视图里都不是 210。
  const staticIdx = html.indexOf('<details class="dl-static"');
  assert(staticIdx > 0, '页面没有静态完整列表（.dl-static）——没启用脚本时只剩精选可读，完整列表丢了');
  // v3.51：这 202 条必须待在 <noscript> 里。脚本可用时 noscript 的内容按纯文本处理，
  // 不建元素——量过：DOM 从 6,953 掉到 528，DOMReady 少约 0.4 s。挪出来不报错、页面照常，
  // 只是每个访客都白背 5,000 个节点，所以这里钉死。
  const nsIdx = html.indexOf('<noscript id="dl-static"');
  assert(nsIdx > 0 && nsIdx < staticIdx, '静态完整列表不在 <noscript> 里——有脚本时它会变成 5,000 个真实节点，手机白慢一截');
  const rowsOf = (x) => [...x.matchAll(/<article class="dl-row[^"]*" data-id="([^"]+)">([\s\S]*?)<\/article>/g)];
  const rows = rowsOf(html.slice(staticIdx));
  assert(rows.length === live.length, `静态完整列表 ${rows.length} 条，未过期 ${live.length} 条——为了默认精选把全量删了`);
  const frows = rowsOf(html.slice(0, staticIdx));
  const feat = mod.featuredDeals(data, now);
  assert(
    frows.length === feat.length && frows.map((m) => String(m[1])).join(',') === feat.map((x) => String(x.id)).join(','),
    `结果区 ${frows.length} 条，与 featuredDeals 的 ${feat.length} 条（${feat.map((x) => x.id).join(',')}）对不上`
  );
  const byId = new Map(rows.map((m) => [String(m[1]), m[2]]));
  const strip = (s) =>
    s.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
  const nv = live.filter((x) => x.verification === 'verified').length;
  const np = live.length - nv;
  assert(html.includes(`<b>${live.length}</b> 条在库`), `顶部的「${live.length} 条在库」不是从数据推的`);
  assert(html.includes(`<b>${nv}</b> 条已核实`), `顶部的「${nv} 条已核实」不是从数据推的`);
  assert(html.includes(`<b>${np}</b> 条待核实`), `顶部的「${np} 条待核实」不是从数据推的`);
  assert(html.includes(`<b>${feat.length}</b> 条已核实精选`), `顶部的「${feat.length} 条已核实精选」没写或不是从数据推的`);
  assert(html.includes(mod.FEATURED_RULE), '页头没有用一句话说明精选规则——读者不知道这 8 条凭什么入选');

  // 2b) 筛选与排序：这是这一页唯一的交互。断言落在纯函数上，不用为了「下拉框有没有用」
  //     去搭一个浏览器；DOM 那层只负责把值传进来。
  const all = mod.sortDeals(mod.liveDeals(data, now));
  const byVer = mod.filterDeals(all, { ver: 'verified' }, now);
  assert(byVer.length === nv && byVer.every((x) => x.verification === 'verified'), `「只看已核实」筛出 ${byVer.length} 条，应为 ${nv} 条且全是已核实`);
  const byPend = mod.filterDeals(all, { ver: 'pending' }, now);
  assert(byPend.length === np, `「只看待核实」筛出 ${byPend.length} 条，应为 ${np} 条`);
  assert(byPend.every((x) => x.verification === 'pending'), '「只看待核实」里混进了已核实条目');
  for (const c of ['crypto', 'bank']) {
    const s = mod.filterDeals(all, { cat: c }, now);
    assert(s.length > 0 && s.every((x) => x.category === c), `类别筛选 ${c} 结果为空或混进了别的类别`);
  }
  const s7 = mod.filterDeals(all, { due: '7' }, now);
  assert(s7.every((x) => mod.endTs(x) !== null && mod.endTs(x) - now <= 7 * 86400000), '「7 天内到期」里混进了更远的条目');
  const hit = mod.filterDeals(all, { q: 'bitget' }, now);
  assert(hit.length >= 1 && hit.some((x) => x.title.toLowerCase().includes('bitget')), '搜索没有按标题命中');
  assert(mod.filterDeals(all, { q: 'zzz-不存在-zzz' }, now).length === 0, '搜不到东西时没有清空（筛选器会留一页旧数据）');
  assert(mod.filterDeals(all, {}, now).length === all.length, '空筛选条件改变了条数');
  assert(all.every((x, i) => i === 0 || all[i - 1].valueScore >= x.valueScore), '默认排序不是价值分降序');
  assert(mod.sortFor(all, 'ver')[0].verification === 'verified', '「已核实在前」的第一条不是已核实');
  // 下拉框的选项必须是 [value, label] 一对。这里踩过一次：把一个字符串当一对传进去，
  // 字符串被逐字解构，页面出现 value="全" 的 option，下拉框看着是空的但渲染不报错。
  const fo = mod.filterOptions(all);
  assert(fo.cats[0][0] === '' && fo.cats[0][1] === `全部类别（${all.length}）`, '类别下拉框的第一项不是「全部类别（N）」');
  for (const [name, pairs] of [['类别', fo.cats], ['成本', fo.costs]]) {
    assert(pairs.every((p) => Array.isArray(p) && p.length === 2), `${name}下拉框的选项不是 [value, label] 对——会被拆成单字`);
    assert(pairs.every(([v]) => v === '' || v.length > 1), `${name}下拉框出现了单字 value（${pairs.map((p) => p[0]).join(' / ')}）`);
  }

  // 2c) 已核实精选（v3.50）。五条规则各给一个反例——用合成条目，不靠「现在正好有 8 条」：
  //     真实数据一换，靠它撑着的断言就空转了，而规则本身早就被改坏。
  const base = {
    title: '合成条目用于闸门校验', valueText: '给什么', offerContent: '这条优惠是什么',
    conditions: '要满足什么', riskNote: '暂无特别提示', regions: '全球/未注明',
    sourceName: 'example.com', source_url: 'https://example.com/x', valueScore: 50,
    status: 'active', lastVerifiedAt: '2026-12-01T00:00:00.000Z',
    firstSeenAt: '2026-12-01T00:00:00.000Z', startAt: null, endAt: null,
  };
  const mk = (o) => ({ ...base, ...o });
  const cand = (id, o) => mk({ id, category: 'ai', costType: 'free', verification: 'verified', ...o });
  const featIds = (list) => mod.featuredDeals({ updated_at: data.updated_at, deals: list }, now).map((x) => x.id);
  assert(featIds([cand(1)])[0] === 1, '已核实 + AI + 免费 + 已开始 的条目没进精选');
  assert(!featIds([cand(2, { verification: 'pending' })]).length, '待核实条目进了精选——这条库的全部价值就是「哪条真核过」');
  for (const c of mod.FEATURED_COST_BLOCK) {
    assert(!featIds([cand(3, { costType: c })]).length, `成本类型 ${c} 的条目进了精选——精选不该让人先出钱`);
  }
  for (const c of ['crypto', 'bank']) {
    assert(!featIds([cand(4, { category: c })]).length, `类别 ${c} 的条目进了精选——金融风险类只该出现在「高风险」视图`);
  }
  assert(!featIds([cand(5, { startAt: '2099-01-01' })]).length, '还没开始的条目进了精选——读者会以为现在就能领');
  assert(
    mod.FEATURED_CATS.every((c) => featIds([cand(6, { category: c })]).length === 1),
    `四个类别里有的进不了精选（${mod.FEATURED_CATS.join('/')}）`
  );
  assert(
    feat.every((x) => x.verification === 'verified' && !mod.isRisk(x) && !mod.notStarted(x, now)),
    '真实数据的精选里混进了待核实 / 高风险 / 还没开始的条目'
  );
  // 未来开始的那条真实数据：不许进精选；在「全部在库」里必须写得出现在还没开始。
  for (const x of data.deals.filter((d) => mod.notStarted(d, now))) {
    assert(!feat.some((f) => f.id === x.id), `${x.title} 还没开始（${x.startAt}），却出现在精选里`);
    const body = byId.get(String(x.id));
    if (!body) continue; // 它可能已过截止时间，不在库
    const text = strip(body);
    assert(text.includes(mod.fmtDate(x.startAt)), `${x.title} 没显示开始日期 ${mod.fmtDate(x.startAt)}`);
    assert(text.includes('尚未开始'), `${x.title} 的开始日期在未来，页面却看不出还没开始`);
  }

  // 2c-2) v3.59：重复来源去重、数据日期跟上核实、剩余天数与数据年龄按传入时刻算。
  const dupA = cand(21, { source_url: 'https://example.com/same-promo' });
  const dupB = cand(22, { source_url: 'https://example.com/same-promo?utm=1' });
  assert(featIds([dupA, dupB]).length === 2, '对照：同来源页两条都没标 dupOf 时本该都进精选');
  assert(featIds([dupA, { ...dupB, dupOf: 21 }]).length === 1, '同来源页标了 dupOf 的重复条目仍进了精选——dupOf 没生效');
  assert(
    mod.dealsValidate({ updated_at: data.updated_at, deals: [dupA, dupB] }, { now }).some((e) => e.includes('同一来源页')),
    '同一来源页的两条已核实条目没有 dupOf 却通过了校验——重复会混进精选'
  );
  assert(
    mod.dealsValidate({ updated_at: data.updated_at, deals: [dupA, { ...dupB, dupOf: 999 }] }, { now }).some((e) => e.includes('不存在的条目')),
    'dupOf 指向不存在的 id 没被拦'
  );
  const featKeys = feat.map((x) => mod.dealSourceKey(x.source_url));
  assert(
    new Set(featKeys).size === featKeys.length,
    `已核实精选里仍有同一来源页的重复：${featKeys.filter((k, i) => featKeys.indexOf(k) !== i).join('、')}`
  );
  const staleUp = JSON.parse(JSON.stringify(data));
  staleUp.updated_at = '2026-01-01T00:00:00+08:00';
  assert(
    mod.dealsValidate(staleUp, { now }).some((e) => e.includes('早于最新核实时间')),
    'updated_at 落后于 lastVerifiedAt 没被拦——页头会一直说旧日期'
  );
  const latestLv = Math.max(...data.deals.map((x) => Date.parse(x.lastVerifiedAt || '')).filter(Number.isFinite));
  assert(Date.parse(data.updated_at) >= latestLv, `数据 updated_at（${data.updated_at}）早于最新核实时间`);
  const timeProbe = (t) =>
    strip(
      mod.dealsBody(
        { updated_at: '2026-12-23T12:00:00+08:00', deals: [cand(901, { endAt: '2026-12-31' })] },
        Date.parse(t)
      )
    );
  const pNow = timeProbe('2026-12-24T12:00:00+08:00');
  const pNext = timeProbe('2026-12-25T12:00:00+08:00');
  assert(pNow.includes('还剩 7 天') && pNext.includes('还剩 6 天'), '剩余天数没按传入的 now 重算（12-24 应 7 天、12-25 应 6 天）');
  assert(pNow.includes('（1 天前）') && pNext.includes('（2 天前）'), '数据年龄没按传入的 now 重算');

  // 2d) 期限一行的四种组合（v3.50）。旧版只认 endAt，有开始没截止的条目会把开始日期整个吞掉。
  const periodOf = (o) =>
    strip(mod.dealsBody({ updated_at: data.updated_at, deals: [mk({ id: 900, ...o })] }, now)).replace(/\s+/g, ' ');
  assert(periodOf({ startAt: '2026-12-01' }).includes('2026-12-01 起 · 未注截止'), '有开始无截止的条目丢了开始日期');
  assert(periodOf({ startAt: '2099-01-01' }).includes('尚未开始'), '开始日期在未来的条目没写「尚未开始」');
  assert(periodOf({ startAt: '2026-12-01', endAt: '2099-01-01' }).includes('2026-12-01 起'), '有开始有截止的条目丢了开始日期');
  assert(periodOf({ startAt: '2099-01-01', endAt: '2099-02-01' }).includes('尚未开始'), '未来开始且有截止的条目没写「尚未开始」');
  assert(!periodOf({ startAt: '2026-12-01' }).includes('尚未开始'), '已经开始（过去日期）的条目被标成「尚未开始」');
  assert(periodOf({ endAt: '2099-01-01' }).includes('2099-01-01 截止'), '只有截止的条目没显示截止日期');
  assert(periodOf({}).includes('未注截止'), '两者都没有的条目没写「未注截止」');

  // 2e) 三个视图的接线（v3.50）。这里能测的是「有没有接」，「点了会不会变」交给 SPA 与真浏览器。
  const tabsHTML = html.match(/<nav class="dl-views"[^>]*>([\s\S]*?)<\/nav>/);
  assert(tabsHTML, '页面没有视图切换条（dl-views）——默认精选只是内容，读者换不回全量');
  for (const v of mod.DEAL_VIEW_IDS) {
    assert(new RegExp(`data-view="${v}"`).test(tabsHTML[1]), `视图切换条缺 ${v}`);
  }
  assert(/id="dl-views"[^>]*hidden/.test(html), '视图切换条在静态页里没有 hidden——没脚本时它按不动，画出来等于骗人');
  const dealsSrc = readFileSync(join(root, 'assets', 'lib', 'deals.js'), 'utf8');
  assert(dealsSrc.includes('new URLSearchParams(location.search)') && dealsSrc.includes("qs.get('view')"), 'deals.js 没读 ?view= 参数——直达 ?view=all 会停在精选');
  assert(dealsSrc.includes("qs.get('q')") && dealsSrc.includes("qs.get('ver')"), 'deals.js 没读 ?q= / ?ver= 初值——站内搜索点优惠进不去筛选态');
  assert(dealsSrc.includes("DEAL_VIEW_IDS.includes(want) ? want : 'featured'"), '非法 ?view= 没有回退到 featured');
  // v3.51 把「每个视图的底表只算一次」抽成 baseOf()，筛选仍然从当前视图的底表出发——
  // 钉的是这个语义，不是原来那行字面写法（形状变了、行为没变，断言不该因此变红）。
  assert(
    dealsSrc.includes('viewDeals(data, v, now)') && dealsSrc.includes('filterDeals(baseOf(state.view)'),
    '筛选没有在当前视图内生效'
  );
  // 分页与防抖是 v3.51 的「卡顿」修复本身，退化回去页面照常能看，只有这里会红。
  assert(dealsSrc.includes('DEALS_PAGE_SIZE'), '优惠页没有分页常量——202 条一次性塞进 innerHTML，切视图要 268 ms');
  assert(
    dealsSrc.includes('dl-live-top') && dealsSrc.includes('summaryHTML(data, now)') && dealsSrc.includes('setInterval('),
    '优惠页前端没有按当下重算数据年龄 / 剩余天数（缺 dl-live-top / summaryHTML(data, now) / 定时重算）'
  );
  assert(dealsSrc.includes('setTimeout(() => refresh(true), 120)'), '搜索输入没有防抖——每个按键都会重建整张列表');
  assert(dealsSrc.includes('history.replaceState'), '切视图没有写回地址栏（?view= 打不出来）');
  // v3.51：运行时不再去找 #dl-static（它已经在 <noscript> 里，有脚本时根本不存在）。
  // 这条反过来钉住「别再加回那段隐藏逻辑」——加回去，上面那条 noscript 断言就再也测不出退化。
  assert(
    !dealsSrc.includes("getElementById('dl-static')"),
    'deals.js 又在运行时查找 #dl-static——它应该待在 <noscript> 里，查找会把它重新拉进 DOM'
  );
  assert(
    (dealsSrc.match(/state\.view\s*=/g) || []).length === 1,
    'state.view 被赋值的地方不止「切视图」一处——「重置」大概也把视图清了，而要求是只清筛选'
  );

  // 2f) 已核实视图与全部在库的顺序降权（v3.66）。已核实视图是「愿意担保核过」的完整货架：
  //     一条待核实都不许混进来；合并条目照常列出（带「合并」说明），所以条数必须等于
  //     在库已核实总数——页头说 17、货架就真得有 17。「全部在库」把高风险排到非高风险
  //     之后——顺序降权不是隐藏，条数一条不许少。
  const verifiedView = mod.verifiedDeals(data, now);
  const verifiedCount = live.filter((x) => x.verification === 'verified').length;
  assert(
    verifiedView.length === verifiedCount && verifiedView.every((x) => x.verification === 'verified'),
    `已核实视图不干净：${verifiedView.length} 条（应与在库已核实总数 ${verifiedCount} 一致），或混进了待核实`
  );
  const allView = mod.viewDeals(data, 'all', now);
  assert(
    allView.length === live.length,
    `「全部在库」条数变了：${allView.length}（应 ${live.length}）——降权只是排序，不许删条目`
  );
  {
    const lastSafe = allView.map((x, i) => (mod.isRisk(x) ? -1 : i)).reduce((a, b) => Math.max(a, b), -1);
    const firstRisk = allView.findIndex((x) => mod.isRisk(x));
    assert(
      lastSafe < 0 || firstRisk < 0 || firstRisk > lastSafe,
      `「全部在库」没有把高风险条目排到非高风险之后（首个高风险在第 ${firstRisk} 位，最后一条非高风险在第 ${lastSafe} 位）`
    );
  }
  assert(new RegExp(`data-view="verified"`).test(tabsHTML[1]), '视图切换条缺已核实视图（v3.66）');

  // 3) 逐条：状态、条件、风险、来源、时间；高风险类必须把条件提到正文之前。
  //    「不得把待核实写成已核实」在这里是逐条断言，不是整体看一眼——203 条里混一条就够毁掉这一页。
  let risky = 0;
  for (const x of live) {
    const b = byId.get(String(x.id));
    assert(b, `页面缺 id=${x.id}（${x.title}）这一条`);
    const text = strip(b);
    const isV = x.verification === 'verified';
    assert(text.includes(isV ? '已核实' : '待核实'), `${x.title} 的状态没画出来（应为 ${x.verification}）`);
    if (!isV) {
      assert(!text.includes('已核实'), `${x.title} 是待核实，页面上却出现了「已核实」`);
      assert(text.includes('未经人工核对'), `${x.title} 是待核实，却没写「未经人工核对」`);
    }
    assert(text.includes(strip(esc(x.conditions)).slice(0, 8)), `${x.title} 的条件没渲染出来`);
    assert(text.includes(strip(esc(x.riskNote)).slice(0, 6)), `${x.title} 的风险提示没渲染出来`);
    assert(b.includes(`href="${esc(x.source_url)}"`), `${x.title} 的来源链接不是数据里那条`);
    assert(text.includes(mod.fmtDate(x.lastVerifiedAt)), `${x.title} 的最后时间没渲染出来`);
    if (mod.isRisk(x)) {
      risky++;
      assert(text.includes('先看条件与风险'), `${x.title} 属高风险类，没把条件与风险提到正文之前`);
      assert(b.indexOf('dl-alert') < b.indexOf('dl-offer'), `${x.title} 的条件框排到了正文之后`);
      const why = mod.riskReasons(x);
      assert(why.length > 0 && text.includes(why[0].slice(0, 6)), `${x.title} 的条件框没写「为什么要当心」`);
    }
  }
  assert(risky > 0, '一条加密 / 银行 / 入金 / 交易都没有？那这条断言等于没测');

  // 4) 过期过滤自测：把一条改成前天到期，正文必须少一条、计数跟着减。
  //    不依赖数据里真有过期条目——否则数据一干净，这条断言就空转。
  const clone = JSON.parse(JSON.stringify(data));
  const victim = clone.deals.find((x) => x.endAt) || clone.deals[0];
  victim.endAt = new Date(now - 2 * 86400000 + 8 * 3600e3).toISOString().slice(0, 10);
  const after = mod.dealsBody(clone, now);
  assert(!after.includes(`data-id="${victim.id}"`), `过期过滤失效：${victim.title} 已过期却还在页上`);
  assert(after.includes(`<b>${live.length - 1}</b> 条在库`), '过期之后「N 条在库」没有跟着减');

  // 4b) 数据年龄（v3.49）：页面必须自己说出「几天前」，超 30 天点名，超 60 天构建失败。
  //     三条都要测：只看「超期会红」的话，把阈值改成 0 天也能过；只看「没超不红」的话，
  //     把提示写成永远显示也能过。所以正反各一条，外加一条阈值关系。
  const DAY = 86400000;
  // v3.59：数据的 updated_at 不得早于任何一条 lastVerifiedAt，所以「整体变老 d 天」要把核实时间一起往前挪，
  // 否则测的是「只改日期不改核实」这条新闸门，不是年龄线。
  const aged = (d) => {
    const c = JSON.parse(JSON.stringify(data));
    c.updated_at = new Date(now - d * DAY).toISOString();
    const cut = Date.parse(c.updated_at);
    for (const x of c.deals) {
      const t = Date.parse(x.lastVerifiedAt || '');
      // 跟着往前挪，但不能晚于数据日期：v3.59 起 updated_at 不得早于任何 lastVerifiedAt。
      // 核实批次可能发生在当天下午（晚于 now=今天中午），直接平移会让两者倒挂，测到的不再是年龄线。
      if (Number.isFinite(t)) x.lastVerifiedAt = new Date(Math.min(t - d * DAY, cut)).toISOString();
    }
    return c;
  };
  const ageNow = mod.dealAgeDays(data, now);
  assert(ageNow >= 0, `当前数据的年龄算不出来（updated_at=${data.updated_at}）`);
  assert(
    html.includes(`数据更新 ${mod.fmtStamp(data.updated_at)}（${ageNow} 天前）`),
    `页头没写「数据更新 …（${ageNow} 天前）」——读者看不出这份榜单有多旧`
  );
  const h20 = mod.dealsBody(aged(20), now);
  assert(!h20.includes('dl-stale'), '数据才 20 天，页面就挂了「没同步」的提示');
  assert(h20.includes('（20 天前）'), '20 天前的数据，页头没显示「20 天前」');
  const h45 = mod.dealsBody(aged(45), now);
  assert(h45.includes('dl-stale') && h45.includes('45 天'), '45 天没同步，页面没有自曝年龄');
  assert(!mod.dealsValidate(aged(45), { now }).length, '45 天不该让构建失败——WARN 线以内只提示');
  const e75 = mod.dealsValidate(aged(75), { now });
  assert(e75.length > 0, '75 天没同步，闸门没有拦住');
  assert(mod.DEALS_WARN_DAYS < mod.DEALS_FAIL_DAYS, `两档阈值反了（WARN=${mod.DEALS_WARN_DAYS} / FAIL=${mod.DEALS_FAIL_DAYS}）`);
  assert(
    readFileSync(join(root, 'assets', 'style.deals.css'), 'utf8').includes('.dl-stale'),
    'style.deals.css 没有 .dl-stale——提示会渲染成一整块没有样式的裸文本'
  );

  // 5) 接线：路由 / 样式 / 页面函数 / 标题 / 挂载 / 注册表 / sitemap
  const appSrc = readFileSync(join(root, 'assets', 'app.js'), 'utf8');
  const pageList = (appSrc.match(/const page = p\.match\(\/\^\\\/\(([^)]+)\)\$\/\)/) || [])[1] || '';
  assert(pageList.split('|').includes('deals'), `app.js 的路由没接 /deals（当前分支：${pageList || '无'}）`);
  assert(appSrc.includes("deals: '/assets/style.deals.css'"), 'app.js 的 PAGE_CSS 没有 deals——直达时没样式');
  const pagesSrc = readFileSync(join(root, 'assets', 'lib', 'pages.js'), 'utf8');
  assert(pagesSrc.includes('deals: async'), 'pages.js 没有 deals 页面函数');
  assert(pagesSrc.includes('loadDeals()'), 'deals 页面没有走 loadDeals()——SPA 会画一页「没取到」');
  const openSrc = readFileSync(join(root, 'assets', 'open-page.js'), 'utf8');
  assert(openSrc.includes("deals: '优惠库'"), 'open-page.js 的标题表没有 deals');
  assert(openSrc.includes("['deals-app', '/assets/lib/deals.js', 'mountDeals'"), 'open-page 的挂载表没接筛选器');
  const regSrc = readFileSync(join(root, 'scripts', 'lib', 'pages-registry.mjs'), 'utf8');
  assert(regSrc.includes("path: '/deals/'"), '页面注册表没登记 /deals/');
  assert(readFileSync(join(root, 'sitemap.xml'), 'utf8').includes('/deals/'), 'sitemap 里没有 /deals/');

  // 5b) 同步脚本（v3.49）。它不进站点产物，但「数据到期后怎么换」这条运维路径
  //     不能只活在文档里——脚本没了，下次同步就只能手抄。
  const syncPath = join(root, 'scripts', 'sync-deals.mjs');
  assert(existsSync(syncPath), 'scripts/sync-deals.mjs 不见了——数据到期时没有换文件的正规路径');
  const syncSrc = readFileSync(syncPath, 'utf8');
  assert(syncSrc.includes('isMainModule'), '同步脚本没走 is-main.mjs 判断入口（本机联接路径会静默不跑）');
  assert(syncSrc.includes('dealsValidate'), '同步脚本没有复用构建期闸门——那它就是另一套规矩');
  const pkgJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert(pkgJson.scripts && pkgJson.scripts['sync:deals'], 'package.json 没有 sync:deals——没人会记得脚本路径');

  // 6) 离线包：页面与数据都进「完整包」，但 194 KB 的数据不许进 install 的 CORE
  const sw = readFileSync(join(root, 'sw.js'), 'utf8');
  const coreList = JSON.parse(sw.match(/const CORE = (\[[\s\S]*?\]);/)[1]);
  const fullList = JSON.parse(sw.match(/const FULL = (\[[\s\S]*?\]);/)[1]);
  assert(fullList.includes('/deals/'), '优惠库页面没进离线包');
  assert(fullList.includes('/assets/data/deals.json'), '优惠库数据没进离线包——断网打开只会看到「没取到」');
  assert(!coreList.includes('/assets/data/deals.json'), '194 KB 的优惠数据进了首屏预缓存——只开首页的人不该付它');
  assert(sw.includes('assets\\/data\\/deals\\.json'), '优惠数据没走网络优先——第二次打开会看到上一批条目');

  // 7) 首页入口（v3.53）：首页优惠雷达只放已核实精选（最多 5 条），卖点仍是「已核实数」并指向精选视图。
  //    旧的 hero-deal-link / rc--deal 入口卡随首页重构撤下，改钉 #home-deals 模块：
  //    dataset 四个数 + 更新日期都必须由数据推；每行 data-deal 必须落在 featuredDeals 里。
  const home = readFileSync(join(root, 'index.html'), 'utf8');
  const hd = home.match(/<!--hs:home-deals-->([\s\S]*?)<!--\/hs:home-deals-->/);
  assert(hd && hd[1].includes('class="hd"'), '首页没有优惠雷达模块（#home-deals）');
  const hdBody = hd[1];
  // v3.59：两个数分开——data-verified 是在库已核实总数，data-featured 是精选数；旧版把 14（精选）写成了「全部已核实」。
  assert(new RegExp(`data-verified="${nv}"`).test(hdBody), `首页优惠雷达 data-verified 应为已核实总数 ${nv}`);
  assert(new RegExp(`data-featured="${feat.length}"`).test(hdBody), `首页优惠雷达 data-featured 应为精选数 ${feat.length}`);
  assert(new RegExp(`data-live="${live.length}"`).test(hdBody), `首页优惠雷达 data-live 应为 ${live.length}`);
  assert(new RegExp(`data-pending="${np}"`).test(hdBody), `首页优惠雷达 data-pending 应为 ${np}`);
  const riskLive = live.filter((x) => mod.isRisk(x)).length;
  assert(new RegExp(`data-risk="${riskLive}"`).test(hdBody), `首页优惠雷达 data-risk 应为 ${riskLive}`);
  assert(hdBody.includes(`data-updated="${mod.fmtDate(data.updated_at)}"`), '首页优惠雷达 data-updated 没写数据日期');
  assert(hdBody.includes(`全部 ${nv} 条已核实`), `首页优惠入口没写「全部 ${nv} 条已核实」`);
  assert(hdBody.includes(`已核实精选 ${feat.length} 条`), `首页优惠入口没写「已核实精选 ${feat.length} 条」`);
  assert(
    nv === feat.length || !hdBody.includes(`全部 ${feat.length} 条已核实`),
    `首页把精选数 ${feat.length} 当成了已核实总数（实际 ${nv}）——两个数混用了`
  );
  const HOMEJ = read('assets/data/home.json');
  assert(
    HOMEJ.counts.dealsVerified === nv && HOMEJ.counts.dealsFeatured === feat.length,
    `home.json 计数混用：dealsVerified=${HOMEJ.counts.dealsVerified}（应 ${nv}）dealsFeatured=${HOMEJ.counts.dealsFeatured}（应 ${feat.length}）`
  );
  const updDeal = (HOMEJ.updates || []).find((u) => u.href === '/deals/');
  assert(updDeal && updDeal.zh.includes(`已核实 ${nv}`), `首页更新流里的优惠条没写已核实总数 ${nv}（当前 ${updDeal ? updDeal.zh : '缺'}）`);
  // v3.66：入口从「全部 + 已核实筛选」升级成独立「已核实」视图；RSS 指向只收已核实条目的 deals.xml。
  assert(hdBody.includes('href="/deals/?view=verified"'), '首页「全部已核实」入口没指向已核实视图（/deals/?view=verified）');
  assert(hdBody.includes('href="/deals.xml"'), '首页优惠模块没有已核实优惠 RSS（/deals.xml）入口');
  assert(hdBody.includes(`已核实全部 ${nv} 条`), `首页优惠入口没写「已核实全部 ${nv} 条」`);
  assert(hdBody.includes('href="/deals/?view=featured"'), '首页优惠入口没指向精选视图');
  assert(!hdBody.includes(`${live.length} 条优惠`), `首页优惠模块还在用在库总数 ${live.length} 当卖点`);
  const hdRows = [...hdBody.matchAll(/class="hd-row"[^>]*data-deal="(\d+)"[^>]*data-verified-at="([^"]+)"/g)];
  assert(hdRows.length > 0 && hdRows.length <= 5, `首页优惠雷达 ${hdRows.length} 条，应为 1–5 条`);
  const featIdSet = new Set(feat.map((x) => String(x.id)));
  for (const m of hdRows) {
    assert(featIdSet.has(m[1]), `首页优惠雷达里出现不在已核实精选里的 id=${m[1]}`);
    const d = data.deals.find((x) => String(x.id) === m[1]);
    assert(d, `首页优惠雷达里出现数据中没有的 id=${m[1]}`);
    assert(d.verification === 'verified' && !mod.isRisk(d) && !mod.notStarted(d, now), `首页优惠雷达混进了待核实 / 高风险 / 未开始条目 id=${m[1]}`);
    assert(mod.fmtDate(d.lastVerifiedAt) === m[2], `${d.title} 的核实日期与数据不一致`);
  }
  // 8) RSS（v3.50）：最多 5 条精选优惠排在最前，且不许混进待核实 / 高风险 / 还没开始的条目。
  const feed = readFileSync(join(root, 'feed.xml'), 'utf8');
  assert(feed.includes('已核实优惠'), 'feed 的 channel description 没提优惠');
  const feedItems = [...feed.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => m[1]);
  // v3.59：更新日志条目的 description 里也会写 /deals/?view=featured 这个路径，按标题前缀认才算数。
  const dealItems = feedItems.filter((x) => x.includes('/deals/?view=featured') && /<title>已核实优惠 · /.test(x));
  assert(dealItems.length > 0 && dealItems.length <= 5, `feed 里精选优惠 ${dealItems.length} 条，应为 1–5 条`);
  const unesc = (t) => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  // v3.56：feed 改为按日期倒序，不再要求优惠排在精选期号之前；时间线顺序由
  // 「周更页与内容节奏（v3.56）」统一断言（非递增 + 首条为最新更新记录）。
  const firstPickAt = feedItems.findIndex((x) => /第 \d+ 期/.test(x));
  assert(firstPickAt !== -1, 'feed 里没有每周精选期号');
  for (const it of dealItems) {
    const guid = unesc((it.match(/<guid[^>]*>([^<]+)<\/guid>/) || [])[1] || '');
    const m = guid.match(/#d(\d+)-(.+)$/);
    assert(m, `feed 的 GUID 没带「id + 核实时间」：${guid || '（缺）'}`);
    const x = data.deals.find((d) => String(d.id) === m[1]);
    assert(x, `feed 里出现数据中没有的 id=${m[1]}`);
    assert(feat.some((f) => f.id === x.id), `${x.title} 不在精选里，却进了 feed`);
    assert(m[2] === x.lastVerifiedAt, `${x.title} 的 feed GUID 没带最后一次核实时间`);
    assert(x.verification === 'verified', `${x.title} 是待核实，却进了 feed`);
    assert(!mod.isRisk(x), `${x.title} 是高风险类，却进了 feed`);
    assert(!mod.notStarted(x, now), `${x.title} 还没开始，却进了 feed`);
    const desc = unesc((it.match(/<description>([\s\S]*?)<\/description>/) || [])[1] || '');
    assert(desc.includes(x.conditions), `${x.title} 的 feed 描述里没有条件`);
    assert(/<pubDate>[^<]+<\/pubDate>/.test(it), `${x.title} 的 feed 条目缺 pubDate`);
  }

  // 9b) 已核实优惠 RSS（v3.66）：只收 verifiedDeals() 口径、且不推「合并」条目——
  //     同一来源页录两遍时订阅端不该收到两条一样的；GUID 带「id + 核实时间」，
  //     待核实一条不许混进来。这份订阅的全部价值就是「收到的都核过」。
  const dealsFeed = readFileSync(join(root, 'deals.xml'), 'utf8');
  assert(dealsFeed.includes('<title>ToolHub · 已核实优惠</title>'), 'deals.xml 的频道标题不对');
  const dfExpected = verifiedCount - live.filter((x) => x.verification === 'verified' && x.dupOf != null).length;
  const dfItems = [...dealsFeed.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => m[1]);
  assert(
    dfItems.length === dfExpected,
    `deals.xml 条目 ${dfItems.length} 条，应为已核实 ${verifiedCount} 条去掉合并条目 = ${dfExpected} 条`
  );
  for (const it of dfItems) {
    const guid = unesc((it.match(/<guid[^>]*>([^<]+)<\/guid>/) || [])[1] || '');
    const m = guid.match(/#d(\d+)-(.+)$/);
    assert(m, `deals.xml 的 GUID 没带「id + 核实时间」：${guid || '（缺）'}`);
    const x = data.deals.find((d) => String(d.id) === m[1]);
    assert(x, `deals.xml 里出现数据中没有的 id=${m[1]}`);
    assert(x.verification === 'verified' && x.dupOf == null, `deals.xml 混进了待核实 / 合并条目 id=${m[1]}`);
    assert(m[2] === x.lastVerifiedAt, `deals.xml 里 id=${m[1]} 的 GUID 没带最后一次核实时间`);
    assert(it.includes('/deals/?view=verified'), `id=${m[1]} 的条目链接没指向已核实视图`);
    const dfDesc = unesc((it.match(/<description>([\s\S]*?)<\/description>/) || [])[1] || '');
    assert(dfDesc.includes(x.conditions), `deals.xml 里 id=${m[1]} 的描述没有条件`);
    assert(/<pubDate>[^<]+<\/pubDate>/.test(it), `deals.xml 里 id=${m[1]} 缺 pubDate`);
  }
  // 页面要把这份订阅说出来：正文有链接、头部有 alternate（全站模板都带，读首页确认）。
  assert(html.includes('href="/deals.xml"'), '优惠页正文没有 /deals.xml 订阅链接');
  assert(
    readFileSync(join(root, 'index.html'), 'utf8').includes('<link rel="alternate" type="application/rss+xml" title="ToolHub · 已核实优惠" href="/deals.xml" />'),
    '首页头部没有 deals.xml 的 alternate 声明——阅读器发现不了这份订阅'
  );

  return `${live.length} 条在页（已核实 ${nv} / 待核实 ${np}）· 高风险 ${risky} 条 · 数据 ${data.deals.length} 条`;
});

// ---------- v3.50：四重点方向（AI / 教程 / 资源 / 优惠）的入口、导航与 SEO ----------
// v3.57 导航收敛为 4 + 更多：工具 / 资源 / 教程 / 优惠 四根柱子，AI、测评、精选、专题、工作流、对比
// 都收进 /more/ 的台账页。导航顺序就是优先级，改顺序等于改主张。
check('导航 4+更多与四方向入口（v3.53 → v3.57）', () => {
  const home = readFileSync(join(root, 'index.html'), 'utf8');
  // 1) 主导航：工具 / 资源 / 教程 / 优惠 / 更多——不超过 4 + 更多一行。
  const nav = home.match(/<nav class="main-nav"[\s\S]*?<\/nav>/);
  assert(nav, '首页没有主导航');
  const labels = [...nav[0].matchAll(/data-zh="([^"]+)"/g)].map((m) => m[1]);
  assert(
    labels.join('/') === '工具/资源/教程/优惠/更多',
    `主导航是「${labels.join('/')}」，应为 工具/资源/教程/优惠/更多`
  );
  const navHrefs = [...nav[0].matchAll(/<a href="([^"]+)" data-nav="([^"]+)"/g)].map((m) => `${m[2]}:${m[1]}`);
  assert(
    navHrefs.join(',') === 'tools:/tools/,resources:/resources/,guides:/guides/,deals:/deals/,more:/more/',
    `导航指向不对：${navHrefs.join(',')}`
  );
  for (const en of ['Tools', 'Resources', 'Guides', 'Deals', 'More']) {
    assert(nav[0].includes(`data-en="${en}"`), `导航缺英文「${en}」——只翻一半比不翻更糟`);
  }
  for (const gone of ['/ai/', '/evaluations/', '/workflows/', '/compare/', '/topics/', '/picks/']) {
    assert(!nav[0].includes(`href="${gone}"`), `主导航又出现 ${gone}——v3.57 起这些收进「更多」（/more/）`);
  }

  // 2) Hero：定位句 + 信任条 + 四个场景入口（只链现有页面，每个都真有产物）
  assert(home.includes('免费资源与实用教程，先查清再动手'), 'H1 不是 v3.53 定位句');
  assert(home.includes('Free resources and practical guides — check first, then act'), 'H1 缺英文');
  assert(home.includes('能本地跑的，不上传'), '副标题缺「能本地跑的，不上传」');
  assert(home.includes('无需注册 · 本地工具不上传 · 优惠标核实状态与条件'), '信任条缺「本地工具不上传」');
  assert(!home.includes('用好 AI，省下时间和钱'), 'v3.50 的收益导向旧 H1 又回来了');
  const quick = home.match(/<nav class="hero-quick"[\s\S]*?<\/nav>/);
  assert(quick, 'Hero 搜索框下没有场景快捷入口（hero-quick）');
  const qLinks = [...quick[0].matchAll(/<a href="([^"]+)"/g)].map((m) => m[1]);
  assert(qLinks.length === 6, `场景入口 ${qLinks.length} 个，应为 6 个（v3.55 起各自落一个场景 Hub）`);
  for (const href of qLinks) {
    const clean = href.split('#')[0].replace(/\/+$/, '');
    assert(/^\/scenes\/[\w-]+$/.test(clean), `场景入口应指向 /scenes/<slug>/，实际是 ${href}`);
    assert(
      existsSync(join(root, clean.slice(1), 'index.html')),
      `场景入口指向的 ${href} 没有产物——只链现有页面，不为入口造空页`
    );
  }
  for (const kw of ['做图与 PDF', '建站上线', '写作办公', '数据表格', '本地 AI', '省钱']) {
    assert(quick[0].includes(kw), `场景入口缺「${kw}」`);
  }

  // 3) 四个方向各自有入口，链接目标在磁盘上有产物；旧入口卡与「热门工具货架」不许回来。
  //    v3.57 起 AI 不在主导航，但页脚仍有 /ai/、/more/ 台账里是「有更新」卡片，首页更新流也链到 /ai/matrix/。
  const dirs = { AI: '/ai/', 教程: '/guides/', 资源: '/resources/', 优惠: '/deals/' };
  for (const [name, href] of Object.entries(dirs)) {
    assert(new RegExp(`href="${href.replace(/\//g, '\\/')}"`).test(home), `首页没有指向 ${href} 的入口（${name}）`);
    assert(existsSync(join(root, href.slice(1), 'index.html')), `${href} 没有产物`);
  }
  assert(!/id="route-cards"|class="route-card/.test(home), '旧入口卡（#route-cards / .route-card）又回到了首页');
  assert(existsSync(join(root, 'evaluations', 'index.html')), '/evaluations/ 被删了——只许降级，不许删页');
  assert(/href="\/evaluations\/"/.test(home), '首页（含页脚）没有 /evaluations/ 入口——页面变孤岛');

  // 4) 统一搜索入口（v3.54 起旧命令面板并入站内搜索，首页不再有 #palette）
  const app = readFileSync(join(root, 'assets', 'app.js'), 'utf8');
  assert(app.includes("import('/assets/lib/global-search.js')"), '首页没接统一搜索模块');
  assert(!/id="palette"/.test(home), '旧命令面板 #palette 又回了首页——首页应只有一个搜索入口');

  // 5) head 与页脚的 RSS 入口；页脚补齐次级入口（工作流 / 专题 / 测评 / 投稿 / GitHub）
  assert(
    /<link rel="alternate" type="application\/rss\+xml"[^>]*href="\/feed\.xml"/.test(home),
    'head 里没有 feed.xml 的 alternate——浏览器与阅读器发现不了订阅'
  );
  const foot = (home.match(/<footer>[\s\S]*<\/footer>/) || [''])[0];
  assert(foot.includes('href="/feed.xml"'), '页脚没有 RSS 入口');
  for (const href of ['/workflows/', '/topics/', '/evaluations/', '/submit/', '/resources/', '/deals/', '/picks/', '/now/', '/more/', '/ai/']) {
    assert(foot.includes(`href="${href}"`), `页脚缺 ${href} 入口`);
    assert(existsSync(join(root, href.slice(1), 'index.html')), `页脚入口 ${href} 没有产物`);
  }
  // 「对比」已并入工具目录（/more/ 的工具型入口里留档），页脚不再单列
  assert(!foot.includes('href="/compare/"'), '页脚又出现了 /compare/——v3.57 起对比并入工具目录，留档在 /more/');
  assert(/href="https:\/\/github\.com\/guyang1943\/toolhub"/.test(foot), '页脚缺 GitHub 仓库链接');

  // 5b) v3.68 栏目清淤：测评并入教程体系（实测报告分区）+ 专题正式归档。
  //     归档/并入都不是删页：/evaluations/ 与 /topics/ 都保留，但栏目关系必须真实——
  //     教程页真有实测报告区块、专题页真写着已归档、台账里也真没有这两栏。
  {
    const gi = JSON.parse(readFileSync(join(root, 'guides', 'index.json'), 'utf8'));
    const lab = gi.labReports || [];
    assert(
      lab.length === evals.evaluations.length,
      `guides/index.json 的 labReports ${lab.length} 篇，与测评索引 ${evals.evaluations.length} 篇不一致`
    );
    for (const lr of lab) {
      const idx = evals.evaluations.find((x) => x.slug === lr.slug);
      assert(idx && lr.title === idx.title && lr.date === idx.date, `labReports 的 ${lr.slug} 与测评索引不同源`);
      const body = JSON.parse(readFileSync(join(root, 'evaluations', lr.slug + '.json'), 'utf8'));
      assert(body.verdict && lr.verdict === body.verdict, `labReports 的 ${lr.slug} 结论与正文不同源或缺结论`);
    }
    const guidesHtml = readFileSync(join(root, 'guides', 'index.html'), 'utf8');
    assert(guidesHtml.includes('id="gcat-lab"'), '/guides/ 静态页没有实测报告区块');
    for (const ev of evals.evaluations) {
      assert(guidesHtml.includes(`/evaluations/${ev.slug}/`), `/guides/ 实测报告区块缺 ${ev.slug}`);
    }
    const evalPage = readFileSync(join(root, 'evaluations', 'index.html'), 'utf8');
    assert(evalPage.includes('实测报告'), '/evaluations/ 没有改版头——并入教程体系后栏目名要跟着换');
    assert(evalPage.includes('href="/guides/'), '/evaluations/ 缺指向教程页的并入链接——读者要从这里被带到新家');
    const topicsHtml = readFileSync(join(root, 'topics', 'index.html'), 'utf8');
    assert(topicsHtml.includes('已归档'), '/topics/ 没有归档横幅——清淤必须明说，不能悄悄挂着');
    assert(topicsHtml.includes('href="/tools/"'), '/topics/ 归档横幅没写工具去向');
    const topicDetail = readFileSync(join(root, 'topics', 'frontend-debug', 'index.html'), 'utf8');
    assert(topicDetail.includes('已归档'), '专题详情页缺归档提示');
  }

  // 5c) v3.69 触达最小改版：RSS 从页脚提为显式入口。无服务端边界下 RSS 是唯一自动触达，
  //     页脚一条小链接等于没有——首页更新流与教程页都要有看得见的订阅入口。
  {
    const homeSrc = readFileSync(join(root, 'assets', 'lib', 'home-view.js'), 'utf8');
    assert(homeSrc.includes('class="hu-rss"') && homeSrc.includes('href="/feed.xml"'), '首页更新流模块缺 RSS 入口（hu-rss）——订阅仍藏在页脚');
    assert(readFileSync(join(root, 'assets', 'style.css'), 'utf8').includes('.hu-rss'), '.hu-rss 没有样式——加了链接没加样式等于渲染裸文本');
    const guidesHtml = readFileSync(join(root, 'guides', 'index.html'), 'utf8');
    assert(guidesHtml.includes('href="/feed.xml"'), '/guides/ 静态页缺 RSS 入口');
    assert(guidesHtml.includes('href="/deals.xml"'), '/guides/ 缺已核实优惠 RSS 的入口——v3.66 起它就有独立 feed，别让读者只知道一半');
    const spaSrc = readFileSync(join(root, 'assets', 'content-pages.js'), 'utf8');
    assert(spaSrc.includes('href="/feed.xml"') && spaSrc.includes('href="/deals.xml"'), 'SPA 教程视图缺 RSS 入口——静态与 SPA 必须同一批入口');
  }

  return `导航 ${labels.length} 栏（${labels.join('/')}）· 场景入口 ${qLinks.length} 个 · 四方向入口与页脚目标全部有产物`;
});
// ---------- v3.53：首页重构的整页闸门 ----------
// 这一版改了首页的 8 个模块、把工具网格搬去 /tools/、把首屏资产重新分账。这里钉的是改版后
// 最容易悄悄退化的六件事：
//   1. 数据同源：用构建期同一份 loadHomeData 重算，落盘 home.json 与首页每个注入块逐字一致
//      ——改了数据不重建、手改了产物都会红（「首页所有计数与日期可由数据推导」）；
//   2. 模块顺序（v3.67 三段式）：hero-stats → updates → picks → deals → routes → toolbox → res → trust → footer
//      （当下 updates/picks/deals → 干活 routes/toolbox → 沉淀 res）；
//   3. 工具全量网格不在首页产物（筛选/排序/分页能力在 /tools/ 与 tools-page.js 里）；
//   4. 无 JS 可读：精选卡、路线卡、优惠、资源、工具入口都在静态 HTML 里；
//   5. 首页站内链接全部有产物（场景入口 + 模块链接，没有空链）；
//   6. 预算与离线包：首屏上限未抬，home.json 不进启动数据/进离线包，deals.json 不进 CORE。
check('首页模块重构（v3.53）', () => {
  const home = readFileSync(join(root, 'index.html'), 'utf8');
  const app = readFileSync(join(root, 'assets', 'app.js'), 'utf8');
  const today = todayISO();

  // 1) 重算 HOME：落盘 JSON 与 7 个静态注入块必须逐字一致
  const HOME = loadHomeData(root, { today });
  const diskJson = readFileSync(join(root, 'assets', 'data', 'home.json'), 'utf8');
  assert(diskJson === JSON.stringify(HOME, null, 2) + '\n', 'assets/data/home.json 与当前数据重算结果不一致——改数据后没重建');
  const secs = homeSections(HOME);
  for (const id of HOME_ORDER) {
    const m = home.match(new RegExp(`<!--hs:${id}-->([\\s\\S]*?)<!--/hs:${id}-->`));
    assert(m, `首页缺少模块 ${id} 的静态注入块`);
    assert(m[1] === secs[id], `首页模块 ${id} 与 homeSections(HOME) 不一致——手改了产物或数据改了没重建`);
  }
  // 计数/日期由数据推，不是写死的：换一份输入，输出必须跟着变
  const probe = loadHomeData(root, { today });
  probe.counts.tools += 1000;
  probe.counts.dealsLive += 1000;
  probe.dealsUpdated = '2099-01-01';
  const probeSecs = homeSections(probe);
  assert(probeSecs['home-hero-stats'] !== secs['home-hero-stats'] && probeSecs['home-hero-stats'].includes(String(probe.counts.tools)), 'hero 统计行没跟着 counts 变——数字是写死的');
  assert(probeSecs['home-deals'] !== secs['home-deals'] && probeSecs['home-deals'].includes(String(probe.counts.dealsLive)) && probeSecs['home-deals'].includes('2099-01-01'), '优惠雷达没跟着数据变——数字/日期是写死的');

  // 2) 模块顺序（Hero 统计行 → 6 个模块 → 信任区 → 页脚）
  const order = [...HOME_ORDER, 'home-trust'];
  let pos = -1;
  for (const id of order) {
    const p = home.indexOf(`id="${id}"`);
    assert(p > pos, `首页模块顺序不对：${id} 应排在前一块之后（位置 ${p}）`);
    pos = p;
  }
  assert(home.indexOf('<footer>') > pos, '页脚不在首页所有模块之后');
  assert((home.match(/<section id="view-home">/g) || []).length === 1, '首页应恰好有一个 view-home 容器');
  // 工具全量网格 / 筛选 / 分页 / 旧首页模块容器不在首页产物
  assert(
    !/id="grid"|id="chips"|id="filterbar"|id="pager"|id="home-guides"|id="featured-grid"|id="featured-section"|id="route-cards"/.test(home),
    '首页产物里又出现了全量工具网格 / 旧首页模块容器'
  );
  assert(!/class="card" data-id="/.test(home), '首页产物里出现了工具卡片网格（class="card" data-id）');

  // 3) 无 JS 可读：Hero、精选、路线、优惠、资源、工具入口都在静态 HTML 里
  const viewHome = home.slice(home.indexOf('<section id="view-home">'), home.indexOf('<section id="view-tool"'));
  assert(/<h1[^>]*>免费资源与实用教程，先查清再动手<\/h1>/.test(viewHome), '无 JS 时 Hero H1 不可读');
  assert((viewHome.match(/<p class="hero-trust"/g) || []).length === 1, '无 JS 时 Hero 信任条不可读');
  const counts = {
    picks: (viewHome.match(/class="hp-card"/g) || []).length,
    routes: (viewHome.match(/class="hr-card"/g) || []).length,
    deals: (viewHome.match(/class="hd-row"/g) || []).length,
    res: (viewHome.match(/class="hrr-row"/g) || []).length,
    tools: (viewHome.match(/class="ht-tool"/g) || []).length,
  };
  assert(counts.picks >= 3 && counts.picks <= 5, `静态精选卡 ${counts.picks} 张，应为 3–5`);
  assert(counts.routes === 4, `静态路线卡 ${counts.routes} 张，应为 4`);
  assert(counts.deals >= 1 && counts.deals <= 5, `静态优惠行 ${counts.deals} 条，应为 1–5`);
  assert(counts.res === HOME.resources.length, `静态资源行 ${counts.res} 条，应为 ${HOME.resources.length}`);
  assert(counts.tools === 8, `静态工具入口 ${counts.tools} 个，应为 8（全量 144 个不在首页）`);
  assert(/class="hu-list"[\s\S]*?<li>/.test(viewHome), '无 JS 时「最近更新」条不可读');
  assert(!/class="ha-grid"|data-ha=/.test(viewHome), '首页又出现了 AI 决策区（class="ha-grid" / data-ha）——v3.57 起收进「更多」');

  // 4) 首页内所有站内链接（不含 # 锚点与 query 差异）在磁盘都有产物
  const missing = [];
  for (const m of viewHome.matchAll(/href="(\/[^"]*)"/g)) {
    const raw = m[1];
    if (raw.startsWith('//')) continue;
    const clean = raw.split('#')[0].split('?')[0];
    if (!clean || clean === '/') continue;
    const f = clean.endsWith('/') ? join(root, clean.slice(1), 'index.html') : join(root, clean.slice(1));
    if (!existsSync(f)) missing.push(raw);
  }
  assert(!missing.length, `首页有 ${missing.length} 条站内链接没有产物：${[...new Set(missing)].slice(0, 5).join('、')}`);

  // 5) 首页优惠只出现已核实精选（与 deals.json 交叉核对）；精选只允许 verified / tested / picks 三态
  const dealsData = read('assets/data/deals.json');
  const now = Date.parse(today + 'T12:00:00+08:00');
  const feat = featuredDeals(dealsData, now);
  const featIds = new Set(feat.map((x) => String(x.id)));
  const hdBlock = (home.match(/<!--hs:home-deals-->([\s\S]*?)<!--\/hs:home-deals-->/) || [])[1] || '';
  const dealRows = [...hdBlock.matchAll(/data-deal="(\d+)"/g)].map((m) => m[1]);
  assert(dealRows.length >= 1 && dealRows.length <= 5, `首页优惠雷达 ${dealRows.length} 条，应为 1–5`);
  for (const id of dealRows) {
    assert(featIds.has(id), `首页优惠雷达出现不在已核实精选里的 id=${id}`);
    const x = dealsData.deals.find((d) => String(d.id) === id);
    assert(x && x.verification === 'verified' && !isRisk(x) && !notStarted(x, now), `首页优惠雷达混进非已核实 / 高风险 / 未开始条目 id=${id}`);
  }
  const hpBlock = (home.match(/<!--hs:home-picks-->([\s\S]*?)<!--\/hs:home-picks-->/) || [])[1] || '';
  const evs = [...hpBlock.matchAll(/data-ev="([^"]+)"/g)].map((m) => m[1]);
  assert(evs.length === HOME.picks.length, `精选证据态数量 ${evs.length} 与卡片数 ${HOME.picks.length} 不一致`);
  assert(evs.every((e) => ['verified', 'tested', 'picks'].includes(e)), `本期精选出现不允许的证据态：${evs.filter((e) => !['verified', 'tested', 'picks'].includes(e)).join(',')}`);
  assert(!/pending|待核实|高风险/.test(hpBlock), '本期精选出现待核实 / 高风险字样');

  // 6) 预算未抬 + 启动数据与离线包分工
  const perf = read('perf-budget.json');
  assert(perf.budgets.total === 98304, `首屏 total 预算被改了（${perf.budgets.total}）——v3.53 不靠抬预算过关`);
  assert(perf.budgets.styles === 14848 && perf.budgets.scripts === 31744, 'styles / scripts 首屏预算被改了');
  assert(!perf.bootData.some((f) => /home\.json|deals\.json/.test(f)), 'home.json / deals.json 被塞进了启动数据——该按需取');
  const sw = readFileSync(join(root, 'sw.js'), 'utf8');
  const coreList = JSON.parse(sw.match(/const CORE = (\[[\s\S]*?\]);/)[1]);
  const fullList = JSON.parse(sw.match(/const FULL = (\[[\s\S]*?\]);/)[1]);
  assert(coreList.includes('/assets/data/home.json'), '离线包 CORE 缺首页模块数据 home.json——断网首开首页模块会空');
  assert(fullList.includes('/assets/data/home.json'), '离线包 FULL 缺 home.json');
  assert(fullList.includes('/assets/lib/home-view.js') && fullList.includes('/assets/lib/tools-page.js') && fullList.includes('/assets/style.tools.css'), '离线包缺首页渲染模块 / 工具箱承接模块');
  assert(!coreList.includes('/assets/data/deals.json'), 'deals.json 进了 CORE——只开首页的人不该付它');
  assert(!coreList.includes('/assets/lib/tools-page.js'), 'tools-page.js 进了首屏预缓存——首页不用它');

  // 7) 工具箱页承接：静态直开就有全量清单与样式；SPA 筛选/排序/分页/键盘选卡能力在 tools-page.js
  const toolsHtml = readFileSync(join(root, 'tools', 'index.html'), 'utf8');
  assert(toolsHtml.includes('/assets/style.tools.css'), '/tools/ 静态页没引 style.tools.css');
  assert(toolsHtml.includes('id="seo-static"'), '/tools/ 静态页没有静态清单（无 JS 时只剩空壳）');
  const allTools = [...read('tools/tools.json').tools, ...read('tools/directory.json').tools];
  const staticRows = (toolsHtml.match(/class="fl-row" href="\/tools\//g) || []).length;
  assert(staticRows === allTools.length, `/tools/ 静态清单 ${staticRows} 条，应为 ${allTools.length} 条（全量工具网格在工具箱页承接）`);
  const tp = readFileSync(join(root, 'assets', 'lib', 'tools-page.js'), 'utf8');
  for (const fn of ['renderChips(', 'renderFilterbar(', 'renderPager(', 'renderGrid(', 'syncUrlState(', 'kbMove(', 'suggestFix(', 'ensureAliases(', 'PAGE_SIZE = 24']) {
    assert(tp.includes(fn), `tools-page.js 缺 ${fn}——筛选/排序/分页能力没搬全`);
  }
  assert(tp.includes('data-rt') && tp.includes('data-sort'), 'tools-page.js 缺运行方式 / 排序筛选');
  assert(readFileSync(join(root, 'assets', 'content-pages.js'), 'utf8').includes("import('./lib/tools-page.js')"), 'content-pages.js 没按需加载 tools-page.js');
  assert(app.includes("tools: '/assets/style.tools.css'"), 'app.js 的 PAGE_CSS 缺 tools —— SPA 进 /tools/ 没样式');
  for (const old of ['renderGrid(', 'renderChips(', 'renderFilterbar(', 'renderPager(']) {
    assert(!app.includes(old), `app.js 里还留着旧首页网格代码 ${old}——首屏为首页不再用的能力付字节`);
  }
  for (const route of ['/topics/writing-toolkit/', '/topics/image-workflow/', '/guides/#gcat-site', '/ai/']) {
    const clean = route.split('#')[0].replace(/\/+$/, '');
    assert(existsSync(join(root, clean.slice(1), 'index.html')), `hero 场景入口 ${route} 没有产物`);
  }

  // 样式表结构（v3.53）：普通规则块里不能再嵌规则。CSS Nesting 会让漏掉的一个右花括号
  // 把后面整半张表吞成子规则——页面像「样式全丢」，audit 却只报按钮太小这种远症状。
  for (const f of ['assets/style.css', 'assets/style.tools.css']) {
    const css = readFileSync(join(root, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const stack = [];
    for (let i = 0; i < css.length; i++) {
      const ch = css[i];
      if (ch === '{') {
        const head = css.slice(0, i).split(/[;{}]/).pop().trim();
        const top = stack[stack.length - 1] || '';
        assert(!stack.length || top.startsWith('@'), `${f} 有嵌套规则（缺右花括号？）：${head.slice(0, 50)}`);
        stack.push(head);
      } else if (ch === '}') {
        assert(stack.length, `${f} 多了一个右花括号`);
        stack.pop();
      }
    }
    assert(!stack.length, `${f} 有 ${stack.length} 个未闭合的块：${stack.join(' | ').slice(0, 80)}`);
  }
  return `8 模块逐字同源（${HOME.picks.length} 精选 / ${HOME.routes.length} 路线 / ${HOME.deals.length} 优惠 / ${HOME.resources.length} 合集 / ${HOME.toolbox.tools.length} 工具入口）· 静态链接全部有产物 · 预算未抬 · /tools/ 承接 ${staticRows} 条`;
});

check('SEO 基础（v3.50）', () => {
  // v3.51.1：期望域名从 CNAME 读，测试里不写死。
  // 写死造出的是「换环境就红」的假闸门：CI 跑不带域名参数的构建（canonical 指默认域名），
  // 本机跑 build:prod（指 bot.cd），同一条断言一边绿一边红，红的还不是代码问题。
  // 域名只有一个权威来源，就是 CNAME；构建也已改成读它（v3.51.1）。
  const host = readFileSync(join(root, 'CNAME'), 'utf8').trim();
  assert(/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/i.test(host), `CNAME 里不是域名：${host}`);
  const base = `https://${host}`;
  // 每一页恰好一条且指向自己。多一条会互相抵消（搜索引擎视为无 canonical），
  // 指错页等于告诉搜索引擎「这一页的正本是另一页」。v3.50 把首页那条写进模板，
  // 233 个页面各多一条指向 `/` 的 canonical——v3.51 的 CI 红在这一步。
  const bad = [];
  let checked = 0;
  for (const p of HTML_FILES) {
    if (p === join(root, '404.html')) continue; // 404 不进索引，不需要 canonical
    if (p.startsWith(join(root, '_out'))) continue; // 本地草稿目录，git 里没有，不随站发布
    checked++;
    const url = p === join(root, 'index.html') ? '/' : '/' + p.slice(root.length + 1).replace(/\\/g, '/').replace(/index\.html$/, '');
    const found = [...readFileSync(p, 'utf8').matchAll(/<link rel="canonical" href="([^"]+)"/g)].map((m) => m[1]);
    if (found.length !== 1) bad.push(`${url} 有 ${found.length} 条`);
    else if (found[0] !== base + url) bad.push(`${url} 指向 ${found[0]}`);
  }
  assert(!bad.length, `canonical 应为「恰好一条、指向自身 ${base}…」，实际：${bad.slice(0, 4).join(' · ')}`);
  const sm = readFileSync(join(root, 'sitemap.xml'), 'utf8');
  for (const u of ['/', '/ai/', '/guides/', '/resources/', '/deals/']) {
    assert(sm.includes(`<loc>${base}${u}</loc>`), `sitemap 缺 ${base}${u}`);
  }
  const robots = readFileSync(join(root, 'robots.txt'), 'utf8');
  assert(new RegExp(`^Sitemap: ${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/sitemap\\.xml$`, 'm').test(robots), 'robots.txt 没指向 sitemap');
  // feed 良构：标签成对、& 都转义过。不是完整解析器，但「拼串拼坏了」这一类的错它抓得住。
  const feed = readFileSync(join(root, 'feed.xml'), 'utf8');
  assert((feed.match(/<item>/g) || []).length === (feed.match(/<\/item>/g) || []).length, 'feed 的 <item> 没有成对');
  assert(
    (feed.match(/<channel>/g) || []).length === 1 && (feed.match(/<\/channel>/g) || []).length === 1,
    'feed 的 channel 不成对'
  );
  assert(!/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);)/i.test(feed), 'feed 里有没转义的 & ——阅读器会当格式错误');
  return `${checked} 页 canonical 各一条指向自身（${host}）· sitemap ${(sm.match(/<loc>/g) || []).length} 条 · feed 良构`;
});

checkAsync('内容债务清单（v3.50）', async () => {
  const p = join(root, 'scripts', 'content-debt.mjs');
  assert(existsSync(p), 'scripts/content-debt.mjs 不见了——欠账又回到「散在几个人脑子里」');
  const src = readFileSync(p, 'utf8');
  assert(src.includes('isMainModule'), '内容债务脚本没走 is-main.mjs 判断入口');
  assert(!/https?:\/\//.test(src.replace(/\/\/.*$/gm, '')), '内容债务脚本里出现了外部地址——它只该读本地数据');
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert(pkg.scripts && pkg.scripts['content:debt'], 'package.json 没有 content:debt——没人会记得脚本路径');
  const mdPath = join(root, 'docs', 'CONTENT-DEBT.md');
  assert(existsSync(mdPath), 'docs/CONTENT-DEBT.md 没提交');
  const md = readFileSync(mdPath, 'utf8').replace(/\r\n/g, '\n');
  const d = (md.match(/数据口径日期 \*\*(\d{4}-\d{2}-\d{2})\*\*/) || [])[1];
  assert(d, '报告里没有数据口径日期');
  const { buildReport } = await import(pathToFileURL(p).href);
  // 逐字比对：数据改了却没重新生成，报告就会开始说旧数字——那比没有报告更糟。
  assert(buildReport({ today: d }) === md, '报告与当前数据不一致——跑 npm run content:debt -- --write 重新生成');
  return `报告口径 ${d}，与数据逐字一致`;
});

checkAsync('意图解析规则（E4）', async () => {
  const mod = await import(pathToFileURL(join(root, 'assets', 'lib', 'intent.js')).href);
  const cases = [
    ['把这张图压到 200KB', 'image-compress', { quality: 60 }],
    ['帮我算下月薪 20000 的个税', 'tax-calc', { salary: 20000 }],
    ['把 jpg 转成 webp', 'image-convert', {}],
    ['缩到 800px', 'image-resize', { max: '1200' }],
    ['生成一个二维码', 'qrcode', {}],
    ['合并两个 pdf', 'pdf-merge', {}],
  ];
  const ids = new Set(all.map((t) => t.id));
  const bad = [];
  for (const [q, id, params] of cases) {
    const r = mod.parseIntent(q);
    if (!r) { bad.push(`「${q}」无命中`); continue; }
    if (r.id !== id) bad.push(`「${q}」→ ${r.id}，期望 ${id}`);
    if (!ids.has(r.id)) bad.push(`规则指向不存在的工具 ${r.id}`);
    for (const [k, v] of Object.entries(params)) {
      if (r.params[k] !== v) bad.push(`「${q}」参数 ${k}=${r.params[k]}，期望 ${v}`);
    }
  }
  // 参数键必须真实存在于工具的 inputs，否则 applyValues 会静默丢弃——
  // 用户会看到「跳对了工具，但参数一个也没填」。tools.json 是精简注册表、不带 inputs，
  // 所以直接在 run.js 源码里找字段声明（零依赖，不需要解析 JS）。
  for (const [q] of cases) {
    const r = mod.parseIntent(q);
    let src;
    try {
      src = readFileSync(join(root, 'tools', r.id, 'run.js'), 'utf8');
    } catch {
      bad.push(`${r.id} 没有 run.js，不能作为意图目标`);
      continue;
    }
    for (const [k, v] of Object.entries(r.params || {})) {
      const declared = new RegExp(`name:\\s*['"]${k}['"]`).test(src);
      if (!declared) {
        bad.push(`「${q}」参数键 ${k} 不是 ${r.id} 的字段`);
        continue;
      }
      // select 的取值必须在选项中，否则填进去等于没填
      if (typeof v === 'string' && !new RegExp(`value:\\s*['"]${v}['"]`).test(src)) {
        bad.push(`「${q}」参数 ${k}=${v} 不在 ${r.id} 的选项中`);
      }
    }
  }
  // 站内没有汇率工具，这类句子不该硬凑一个答案
  assert(mod.parseIntent('100 美元是多少人民币') === null, '不该为站内不存在的汇率能力给出结果');
  assert(!bad.length, bad.join('; '));
  return `${cases.length} 条用例 + 参数合法性`;
});

// TP7：拼音包是构建产物，数据源在 scripts/vendor/tiny-pinyin/dist。
// 改了字典却忘了重打包，页面上不会报错，只会静默沿用旧字音——这种漂移只有断言抓得住。
checkAsync('拼音包与数据源同步（TP7）', async () => {
  const { buildPinyinBundle } = await import(pathToFileURL(join(root, 'scripts', 'build-pinyin-bundle.mjs')).href);
  const want = buildPinyinBundle();
  const p = join(root, 'assets', 'vendor', 'pinyin.min.js');
  assert(existsSync(p), '缺 assets/vendor/pinyin.min.js，请跑 node scripts/build-pinyin-bundle.mjs');
  const got = readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
  assert(got === want, 'pinyin.min.js 与 dist 数据源不一致，请跑 node scripts/build-pinyin-bundle.mjs');
  return `${(Buffer.byteLength(want) / 1024).toFixed(1)} KB，与数据源逐字一致`;
});

// ---------- v3.22.2：做了的页面必须有入口 ----------
// 这一条是用户直接反馈换来的：「这两版主页上看不出来」。查下去发现 v3.22 做的 /my/
// 在首页零入口，全站只有隐私页链过去——功能存在，但用户到不了，等于没做。
// 判据写死成「首页存在指向它的链接」，而不是「文件存在」：文件存在只证明我写过。
check('我的数据页在首页有入口（v3.22.2）', () => {
  const home = readFileSync(join(root, 'index.html'), 'utf8');
  const m = home.match(/<a[^>]*class="ts-link"[^>]*href="\/my\/"/);
  assert(m, '首页没有指向 /my/ 的入口——做了页面却进不去，等于没做');
  // 入口要挂在「收藏与记录只存在本机」那句话旁边才有意义，所以顺带判它是否仍在信任区里
  const trust = home.slice(home.indexOf('trust-strip'), home.indexOf('</section>', home.indexOf('trust-strip')));
  assert(/href="\/my\/"/.test(trust), '入口不在信任区里——脱离「数据只存在本机」的语境就成了孤立链接');
  // 中英文都得有，否则切到英文版这条承诺就断了
  assert(/data-en="Where it lives, how to delete/.test(home), '入口缺英文文案');
  return '首页信任区 → /my/，中英各一条';
});

// ---------- v3.42：/my/ 的进度是从记录现算的，不是另存一份成就 ----------
// 这一条要防的是三种「看起来做了」的做法：
//   ① 定义了 progressBlock 但没挂进 render——块永远不出现，测试却看不出；
//   ② 拿 recent（打开过）当「用过」——数字虚高，进度变成装饰；
//   ③ 分母写成 144——目录工具是别人的站点，我们不知道跑没跑完。
check('我的数据页的进度从记录现算（v3.42）', () => {
  const myJs = readFileSync(join(root, 'assets/my.js'), 'utf8');
  const css = readFileSync(join(root, 'assets/style.my.css'), 'utf8');
  const page = readFileSync(join(root, 'my/index.html'), 'utf8');

  const renderBody = myJs.slice(myJs.indexOf('function render()'));
  assert(renderBody.includes('progressBlock()'), 'render() 没调用 progressBlock()，进度块永远不出现');

  const fn = myJs.slice(
    myJs.indexOf('function progressBlock'),
    myJs.indexOf('/* ---------- 渲染：各类列表')
  );
  assert(fn.includes("store.get('usage'"), '进度没读 usage——「用过」的判据就是成功跑完过');
  assert(!/store\.get\('recent'/.test(fn), '进度里混进了 recent（打开过）：打开不产生结果，算进去就虚高了');
  assert(fn.includes('const total = LOCAL_TOOLS.length'), '分母不是本地工具数——用注册表全量会写出「0 / 144」，把 70 条外链算成没跑过的工具');
  assert(myJs.includes("filter((t) => t.runtime !== 'link')"), '没把外链（runtime === link）排除在进度之外');
  assert(myJs.includes('known.has(id)'), '没过滤已下架 / 目录工具的 usage 记录，可能出现 12 / 74 却数出 13 个');
  assert(fn.includes('seenCat'), '推荐没按分类分散：工具按分类排序，连续取三名会得到三个同类工具，等于没给选择');

  assert(css.includes('.my-meter'), '缺进度条样式');
  const bootCss = readFileSync(join(root, 'assets/style.css'), 'utf8');
  assert(!bootCss.includes('.my-meter'), '/my/ 的样式跑进首屏样式了，它该留在 style.my.css（页级分片）');

  assert(page.includes('「用过 N 个」是怎么算的'), '静态页缺算法说明：爬虫与禁用 JS 的人看不到这段');
  assert(page.includes('href="/feed.xml"'), '/my/ 没有 RSS 入口——feed.xml 一直在，但以前只有更新日志页链得到');
  return '进度读 usage、分母只算本地、样式在页级分片、RSS 有入口';
});

// ---------- v3.22.1：README 头部数字由数据推导 ----------
// 这一条是被现实咬出来的：e46ae70 加了第 38 个本地工具，站点首页（数字由数据推导）当场变成
// 「38 个在本机跑 · 100 个已收录」，而 README 开头还写着 99 / 37，一直到 v3.22 都没人发现。
// 首页不会漂，因为它从数据渲染；README 会，因为它是手写的。所以给它加一道闸门——
// 手写可以，但写错就红。
check('README 头部数字与数据一致（v3.22.1）', () => {
  const md = readFileSync(join(root, 'README.md'), 'utf8');
  const localN = local.tools.length;
  const totalN = localN + dir.tools.length;
  // 第三条参数是「两个捕获组各是什么」——英文导语写的是「38 of the 100」，
  // 本地在前、总数在后，与另外两处正好相反。第一版没写这个，闸门上来就红在自己身上。
  const pats = [
    [/\*\*(\d+) 个开源工具收录，其中 (\d+) 个在浏览器里跑/, '中文导语', ['total', 'local']],
    [/(\d+) of the (\d+) tools run entirely in your browser/, '英文导语', ['local', 'total']],
    [/当前收录 (\d+) 个工具\*\*：(\d+) 个本地执行/, '规模说明', ['total', 'local']],
  ];
  for (const [re, label, order] of pats) {
    const m = md.match(re);
    assert(m, `README 的${label}那句改了写法，闸门认不出——要么改回来，要么改这条断言`);
    const got = order[0] === 'total' ? [Number(m[1]), Number(m[2])] : [Number(m[2]), Number(m[1])];
    assert(
      got[0] === totalN && got[1] === localN,
      `README 的${label}写的是 ${got[0]} 收录 / ${got[1]} 本地，数据是 ${totalN} / ${localN}`
    );
  }
  return `${totalN} 收录 / ${localN} 本地，三处一致`;
});

// ---------- v3.29.1 → v3.53：合集数由数据推导（文案搬进首页资源清单区） ----------
// v3.53 首页重构后页脚不再写「全部 N 个合集」，完整清单在首页「资源清单」区（#home-res）。
// 口径没有放宽：全站任何页面（changelog 的历史正文除外）只要写出「N 个合集 / N collections」，
// 数字就必须等于资源数据里的合集数；首页必须出现，且 data-count 由数据推。
check('合集数与资源数据一致（v3.29.1 → v3.53）', () => {
  const n = res.collections.length;
  const home = readFileSync(join(root, 'index.html'), 'utf8');
  const hb = home.match(/<!--hs:home-res-->([\s\S]*?)<!--\/hs:home-res-->/);
  assert(hb && hb[1].trim(), '首页没有资源清单区（#home-res）');
  assert(new RegExp(`class="hrr"[^>]*data-count="${n}"`).test(hb[1]), `首页资源清单 data-count 应为 ${n}`);
  assert(hb[1].includes(`${n} 个合集`), `首页资源清单没写「${n} 个合集」`);
  assert(hb[1].includes(`${n} collections`), `首页资源清单缺英文「${n} collections」`);
  const bad = [];
  let pages = 0;
  for (const p of HTML_FILES) {
    if (!existsSync(p)) continue;
    const rel = p.slice(root.length + 1).replace(/\\/g, '/');
    if (rel.startsWith('changelog/') || rel.startsWith('_out/')) continue; // 更新日志是历史正文，数字是当时的事实
    const h = readFileSync(p, 'utf8');
    if (!/\d+ 个合集|\d+ collections/.test(h)) continue;
    pages++;
    for (const m of h.matchAll(/(\d+) 个合集/g)) if (Number(m[1]) !== n) bad.push(`${rel} 写「${m[1]} 个合集」`);
    for (const m of h.matchAll(/(\d+) collections/g)) if (Number(m[1]) !== n) bad.push(`${rel} 写「${m[1]} collections」`);
  }
  assert(!bad.length, `合集数写成死数（数据是 ${n} 个）：${bad.slice(0, 4).join('；')}`);
  assert(pages >= 1, '全站没有任何页面写出合集数——资源清单区文案丢了');
  return `${n} 个合集：首页资源清单 + 其余 ${pages - 1} 页出现处全部一致`;
});
// ---------- v3.24：llms.txt 不能漂 ----------
// llms.txt 是给 AI 抓取的「一页说清」，它和站点数据是两份东西——不做闸门就一定会漂：
// 加了一条工具、忘了重建，链接里少一条，而页面上完全看不出来（AI 拿到的就是缺的）。
// 所以三条一起判：文件在、条数等于两份 manifest、每条 URL 都能在页面注册表里对上。
check('llms.txt 与工具/流程数据一致（v3.24）', () => {
  const p = join(root, 'llms.txt');
  assert(existsSync(p), '根目录没有 llms.txt——构建链末尾没调用 gen-llms-txt');
  const txt = readFileSync(p, 'utf8');

  const flows = read('workflows/workflows.json').flows || [];
  const want = { local: local.tools.length, dir: dir.tools.length, flows: flows.length };

  // 按 H2 切段，只数 `- [` 开头的条目
  const sections = {};
  let cur = null;
  for (const line of txt.split('\n')) {
    if (line.startsWith('## ')) {
      cur = line.slice(3).trim();
      sections[cur] = [];
      continue;
    }
    if (cur && /^-\s+\[/.test(line)) sections[cur].push(line);
  }
  const findSec = (prefix) => Object.keys(sections).find((k) => k.startsWith(prefix));
  const localKey = findSec('本地工具');
  const dirKey = findSec('第三方目录');
  const flowKey = findSec('工作流');
  assert(localKey, 'llms.txt 缺「本地工具」一节');
  assert(dirKey, 'llms.txt 缺「第三方目录」一节');
  assert(flowKey, 'llms.txt 缺「工作流」一节');
  assert(sections[localKey].length === want.local, `本地工具条目 ${sections[localKey].length} ≠ 数据 ${want.local}`);
  assert(sections[dirKey].length === want.dir, `第三方目录条目 ${sections[dirKey].length} ≠ 数据 ${want.dir}`);
  assert(sections[flowKey].length === want.flows, `工作流条目 ${sections[flowKey].length} ≠ 数据 ${want.flows}`);

  // 标题里声明的数字也必须等于实际条目数——正文和标题各说各的，是最常见的漂法
  const hdrN = (k) => {
    const m = /（(\d+) 个/.exec(k);
    return m ? Number(m[1]) : null;
  };
  assert(hdrN(localKey) === want.local, `本地工具标题写 ${hdrN(localKey)} 个，实际 ${want.local}`);
  assert(hdrN(dirKey) === want.dir, `第三方目录标题写 ${hdrN(dirKey)} 个，实际 ${want.dir}`);

  // 每条 URL 的 pathname 必须在页面注册表里能对上（复用注册表，不手抄清单）
  const bad = [];
  let n = 0;
  for (const line of txt.split('\n')) {
    const m = /^-\s+\[[^\]]*\]\(([^)]+)\)/.exec(line);
    if (!m) continue;
    n++;
    let pathname;
    try {
      pathname = new URL(m[1]).pathname;
    } catch {
      bad.push(m[1] + '（不是绝对 URL）');
      continue;
    }
    if (!matchPage(pathname)) bad.push(m[1]);
  }
  assert(!bad.length, 'llms.txt 里的 URL 对不上页面注册表：' + bad.slice(0, 5).join(' / '));
  return `本地 ${want.local} / 目录 ${want.dir} / 流程 ${want.flows}，${n} 条 URL 全部可对上`;
});

// ---------- v3.54：统一站内搜索 ----------
// 这一版最容易悄悄退化的是四件事：
//   1. 索引与数据同源：search-index.json 必须是 loadSearchIndex(今天) 的结果，改数据不重建会红；
//   2. 五类结果真的各有命中，且「本机 / 已核实 / 实测」标记来自数据而不是画上去的；
//   3. 热搜词是人工清单，但每个词都必须真能搜出东西（不然就是死链）；
//   4. 首页只有一个搜索输入，索引不进启动数据，搜索模块 / 索引进离线包。
check('统一站内搜索（v3.54）', () => {
  const today = todayISO();
  const HOME = loadHomeData(root, { today });
  const SEARCH = loadSearchIndex(root, { today });
  const disk = readFileSync(join(root, 'assets', 'data', 'search-index.json'), 'utf8').replace(/\r\n/g, '\n');
  assert(disk === JSON.stringify(SEARCH) + '\n', 'assets/data/search-index.json 与当前数据重算结果不一致——改数据后没重建');

  const home = readFileSync(join(root, 'index.html'), 'utf8');
  // 首页可见搜索输入只剩 hero 大框：没有旧命令面板 / 顶栏切换按钮；#search 仅由 CSS 在 home 收起
  assert(!/id="palette"/.test(home) && !/id="search-open"/.test(home), '首页还有旧命令面板 #palette 或 #search-open');
  assert((home.match(/<input[^>]+role="searchbox"/g) || []).length === 2, '首页应有且只有顶栏 + hero 两个搜索输入（顶栏在 home 收起）');
  assert(/id="search"[^>]*type="text"/.test(home) && /id="hero-search"/.test(home), '缺统一搜索入口 #search / #hero-search');
  assert(/<nav class="hero-hot" id="hero-hot"/.test(home) && home.includes('class="hot-term"'), '首页热搜条缺失或为空');
  assert(home.includes(`<!--hs:hero-hot-->${heroHot(HOME)}<!--/hs:hero-hot-->`), '首页热搜静态块与 heroHot(HOME) 不一致');

  const app = readFileSync(join(root, 'assets', 'app.js'), 'utf8');
  assert(app.includes("import('/assets/lib/global-search.js')"), 'app.js 没按需接统一搜索模块');
  assert(app.includes("for (const id of ['hero-search', 'search'])"), 'app.js 没给两个搜索入口接线');
  assert(!/openPalette|buildPaletteItems|initPalette|PALETTE/.test(app), 'app.js 还留着旧命令面板代码——首屏为已撤入口付字节');

  const gs = readFileSync(join(root, 'assets', 'lib', 'global-search.js'), 'utf8');
  assert(gs.includes("fetch('/assets/data/search-index.json')") && gs.includes("import('/assets/lib/search-core.js')"), 'global-search.js 没有按需取索引 / 检索核心');
  assert(gs.includes('data-group="'), 'global-search.js 缺分组结果渲染');
  for (const mk of ['本机', '在线', '已核实', '待核实', '实测']) assert(gs.includes(mk), `搜索结果标记缺「${mk}」`);
  assert(gs.includes('tools-q'), 'global-search.js 没把 /tools/ 上的回车交给页内 #tools-q');

  const tp = readFileSync(join(root, 'assets', 'lib', 'tools-page.js'), 'utf8');
  assert(tp.includes('id="tools-q"') && !tp.includes("$('#search')"), 'tools-page.js 还没改用页内 #tools-q');
  const dl = readFileSync(join(root, 'assets', 'lib', 'deals.js'), 'utf8');
  assert(dl.includes("qs.get('q')") && dl.includes("qs.get('ver')"), 'deals.js 没读 ?q= / ?ver= 初值');

  // 2) 五类查询各有命中；同分时教程实测在前、优惠已核实在前
  const probes = { tools: '图片压缩', resources: '图标', guides: '简历', deals: 'GitKraken', topics: '前端调试' };
  for (const [key, q] of Object.entries(probes)) {
    const r = searchIndex(SEARCH, q);
    const g = r.groups.find((x) => x.key === key);
    assert(g && g.items.length > 0, `「${q}」没搜出 ${key} 结果`);
  }
  for (const [q, want] of [['fdjsq', '房贷计算器'], ['qmmsc', '强密码生成'], ['excalidraw', 'Excalidraw']]) {
    const items = searchIndex(SEARCH, q).groups.flatMap((g) => g.items);
    assert(items.some((x) => x.title === want), `别名「${q}」没命中「${want}」`);
  }
  // 3) 标记来自数据：本地工具 local=true；已核实优惠带 ver=verified，待核实优惠不带
  const rTools = searchIndex(SEARCH, '图片压缩').groups.find((g) => g.key === 'tools');
  const localHit = rTools.items.find((x) => x.id === 'image-compress');
  assert(localHit && localHit.local === true && localHit.online === false && localHit.href === '/tools/image-compress/', '本地工具结果没带本机标记或工具页链接');
  const dirHit = searchIndex(SEARCH, 'excalidraw').groups.find((g) => g.key === 'tools').items.find((x) => x.id === 'excalidraw');
  assert(dirHit && dirHit.local === false && dirHit.online === true, '目录工具结果没带在线标记');
  const rDeals = searchIndex(SEARCH, 'GitKraken').groups.find((g) => g.key === 'deals');
  assert(rDeals && rDeals.items.length && rDeals.items.every((x) => x.verified === true && x.href.startsWith('/deals/?view=all&ver=verified&q=')), '已核实优惠没带已核实标记或筛选链接');
  const pendingDeal = SEARCH.deals.find((d) => !d.verified);
  assert(pendingDeal, '索引里没有任何待核实优惠——标记无法验');
  const rp = searchIndex(SEARCH, pendingDeal.title).groups.find((g) => g.key === 'deals');
  assert(rp && rp.items.some((x) => x.id === pendingDeal.id && x.pending === true && !x.href.includes('ver=verified')), '待核实优惠被标成已核实或链接带了 ver=verified');

  // 4) 热搜词条条有结果
  assert(SEARCH.hot.length >= 1, '热搜词为空');
  for (const term of SEARCH.hot) {
    assert(searchIndex(SEARCH, term).total > 0, `热搜词「${term}」搜不出任何结果`);
  }

  // 5) 预算与离线包：索引不进启动数据；进 CORE / FULL；旧面板样式不留首屏
  const perf = read('perf-budget.json');
  assert(!perf.bootData.some((f) => /search-index/.test(f)), 'search-index.json 被塞进了首屏启动数据');
  const sw = readFileSync(join(root, 'sw.js'), 'utf8');
  const coreList = JSON.parse(sw.match(/const CORE = (\[[\s\S]*?\]);/)[1]);
  const fullList = JSON.parse(sw.match(/const FULL = (\[[\s\S]*?\]);/)[1]);
  for (const f of ['/assets/data/search-index.json', '/assets/lib/search-core.js', '/assets/lib/global-search.js', '/assets/style.search.css']) {
    assert(existsSync(join(root, f)), `缺产物 ${f}`);
    assert(coreList.includes(f), `离线 CORE 缺 ${f}——断网首次搜索会空`);
    assert(fullList.includes(f), `离线 FULL 缺 ${f}`);
  }
  assert(sw.includes('assets\\/data\\/search-index\\.json'), 'sw.js 的 isDynamic 没把 search-index.json 放进网络优先档');
  const css = readFileSync(join(root, 'assets', 'style.css'), 'utf8');
  assert(!/#palette|\.pal-box|\.pal-item/.test(css) && !/\.hero-intent/.test(css), '旧命令面板 / hero-intent 样式还留在首屏 style.css');
  return `索引 ${SEARCH.tools.length} 工具 / ${SEARCH.resources.length} 资源 / ${SEARCH.guides.length} 教程 / ${SEARCH.deals.length} 优惠 / ${SEARCH.topics.length} 专题 · 热搜 ${SEARCH.hot.length} 词全部有结果 · 五类各有命中`;
});

// ---------- v3.55：场景 Hub ----------
check('场景 Hub（v3.55）', () => {
  const today = todayISO();
  const SC = loadScenes(root, { today, strict: false });
  assert(!SC.errors.length, `场景数据有 ${SC.errors.length} 处不合规：${SC.errors.join('；')}`);
  const disk = readFileSync(join(root, 'assets', 'data', 'scenes.json'), 'utf8').replace(/\r\n/g, '\n');
  assert(disk === JSON.stringify(SC, null, 2) + '\n', 'assets/data/scenes.json 与当前数据重算结果不一致——改数据后没重建');

  const slugs = SC.scenes.map((s) => s.slug);
  assert(slugs.join(',') === SCENE_SLUGS.join(','), `场景名单/顺序是「${slugs.join(',')}」`);
  const home = readFileSync(join(root, 'index.html'), 'utf8');
  let nTools = 0, nRes = 0, nGuides = 0, nDeals = 0;
  for (const s of SC.scenes) {
    for (const k of ['tools', 'resources', 'guides', 'deals']) {
      assert(s[k].length >= 1, `${s.slug} 的 ${k} 栏为空——四栏都要有内容`);
    }
    nTools += s.tools.length; nRes += s.resources.length; nGuides += s.guides.length; nDeals += s.deals.length;
    const file = join(root, 'scenes', s.slug, 'index.html');
    assert(existsSync(file), `/scenes/${s.slug}/ 没有产物`);
    const html = readFileSync(file, 'utf8');
    // 静态页与 SPA 共用同一份 sceneBody()：静态页里必须逐字出现四栏容器
    assert(html.includes(`class="sc-grid" data-scene="${s.slug}"`), `/scenes/${s.slug}/ 缺四栏容器`);
    for (const col of ['tools', 'resources', 'guides', 'deals']) {
      assert(html.includes(`data-col="${col}"`), `/scenes/${s.slug}/ 缺 ${col} 栏`);
    }
    // 四栏的每一条链接在磁盘上都有产物（优惠落到 /deals/ 的筛选态）
    for (const t of s.tools) assert(existsSync(join(root, 'tools', t.id, 'index.html')), `${s.slug} → /tools/${t.id}/ 无产物`);
    for (const r of s.resources) assert(existsSync(join(root, 'resources', r.slug, 'index.html')), `${s.slug} → /resources/${r.slug}/ 无产物`);
    for (const g of s.guides) assert(existsSync(join(root, 'guides', g.slug, 'index.html')), `${s.slug} → /guides/${g.slug}/ 无产物`);
    for (const d of s.deals) {
      assert(d.title && (d.verified ? d.verifiedAt : true), `${s.slug} 优惠 id=${d.id} 缺标题或核实日期`);
      if (d.verified) {
        assert(/^\d{4}-\d{2}-\d{2}$/.test(d.verifiedAt), `${s.slug} 优惠 id=${d.id} 的核实日期不是 YYYY-MM-DD：${d.verifiedAt}（露了原始 ISO 时间戳）`);
      }
      if (d.endAt) assert(/^\d{4}-\d{2}-\d{2}$/.test(d.endAt), `${s.slug} 优惠 id=${d.id} 的截止日期不是 YYYY-MM-DD：${d.endAt}`);
    }
    // v3.59：场景页不许再把原始 ISO 时间戳（2026-12-12T11:29:02.789Z 这种）直接印给读者
    assert(!/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(html), `/scenes/${s.slug}/ 页面里还露着原始 ISO 时间戳`);
    assert(existsSync(join(root, 'deals', 'index.html')), `${s.slug} → /deals/ 无产物`);
    // 首页到每个 Hub 有一条入口
    assert(home.includes(`href="/scenes/${s.slug}/"`), `首页没有指向 /scenes/${s.slug}/ 的入口`);
    // 子页（本地 AI 收编 /ai/ 及其四个子页）
    for (const sub of s.subpages || []) {
      assert(existsSync(join(root, sub.href.replace(/^\/|\/$/g, ''), 'index.html')), `${s.slug} 子页 ${sub.href} 无产物`);
      assert(html.includes(`href="${sub.href}"`), `${s.slug} 缺子页入口 ${sub.href}`);
    }
  }
  const ai = SC.scenes.find((s) => s.slug === 'local-ai');
  assert(ai && (ai.subpages || []).some((x) => x.href === '/ai/'), '本地 AI 场景没有收编 /ai/');
  assert(existsSync(join(root, 'ai', 'index.html')) && existsSync(join(root, 'ai', 'matrix', 'index.html')), '/ai/ 或子页被删了');

  // 不进首屏：scenes.json 不在启动数据，首页不引场景样式 / 模块；进完整离线包
  const perf = read('perf-budget.json');
  assert(!perf.bootData.some((f) => /scenes/.test(f)), 'scenes.json 被塞进了首屏启动数据');
  assert(!/style\.scenes\.css|lib\/scenes\.js|data\/scenes\.json/.test(home), '首页引了场景页的样式 / 脚本 / 数据');
  const sw = readFileSync(join(root, 'sw.js'), 'utf8');
  const coreList = JSON.parse(sw.match(/const CORE = (\[[\s\S]*?\]);/)[1]);
  const fullList = JSON.parse(sw.match(/const FULL = (\[[\s\S]*?\]);/)[1]);
  for (const f of ['/assets/data/scenes.json', '/assets/lib/scenes.js', '/assets/style.scenes.css']) {
    assert(existsSync(join(root, f)), `缺产物 ${f}`);
    assert(fullList.includes(f), `离线 FULL 缺 ${f}`);
  }
  for (const s of SC.scenes) {
    const p = `/scenes/${s.slug}/`;
    assert(fullList.includes(p), `离线 FULL 缺 ${p}`);
    assert(!coreList.includes(p), `${p} 被塞进了首屏 CORE`);
  }
  return `6 个场景 · 共 ${nTools} 条工具 / ${nRes} 条资源 / ${nGuides} 篇教程 / ${nDeals} 条优惠引用，链接全部有产物 · 首页 6 入口 · 不进首屏`;
});

// ---------- v3.56：内容节奏与 /now/ 周更页 ----------
// 这一版把「每周 1 篇教程实测 / 1 次优惠核实巡检 / 1 个资源合集链接复核」写进统一口径，并新增 /now/。
// 最容易悄悄退化的是：数据没重建、页面没入口、RSS 不再按日期倒序、周表有数但没达标、报告与数据脱节。
checkAsync('周更页与内容节奏（v3.56）', async () => {
  const today = todayISO();
  const { loadNowData } = await import(pathToFileURL(join(root, 'scripts', 'lib', 'now-data.mjs')).href);
  const { nowBody } = await import(pathToFileURL(join(root, 'assets', 'lib', 'now.js')).href);
  const NOW = loadNowData(root, { today });
  const disk = readFileSync(join(root, 'assets', 'data', 'now.json'), 'utf8').replace(/\r\n/g, '\n');
  assert(disk === JSON.stringify(NOW, null, 2) + '\n', 'assets/data/now.json 与当前数据重算结果不一致——改数据后没重建');

  // 1) 数据：最近 4 周；本周三件事达标；连续两周更新记录都有新增（v3.56 验收）
  assert(NOW.weeks.length === 4, `周表只有 ${NOW.weeks.length} 周，应为 4`);
  assert(NOW.quota.guides === 1 && NOW.quota.deals === 1 && NOW.quota.resources === 1, '每周配额口径被改了（应为 1 / 1 / 1）');
  assert(
    NOW.week.complete,
    `本周（${NOW.week.label}）三件事没齐：教程实测 ${NOW.week.guides} / 优惠巡检 ${NOW.week.dealSessions} 次 / 资源复核 ${NOW.week.resources} 个`
  );
  assert(
    NOW.weeks[0].changelog > 0 && NOW.weeks[1].changelog > 0,
    `连续两周更新记录没有都新增（本周 ${NOW.weeks[0].changelog} 条 · 上周 ${NOW.weeks[1].changelog} 条）`
  );
  assert(
    NOW.week.guides >= 1 && NOW.week.dealSessions >= 1 && NOW.week.resourceItems >= 1,
    '本周三项动作数据不完整（教程 / 优惠 / 资源）'
  );

  // 2) 静态页：/now/ 有产物、关键块在静态 HTML 里（无 JS 可读）
  const pagePath = join(root, 'now', 'index.html');
  assert(existsSync(pagePath), '/now/ 没有产物——注册表加了页面，但 build-pages 没生成');
  const html = readFileSync(pagePath, 'utf8');
  const body = nowBody(NOW);
  for (const cls of ['nw-grid', 'nw-card', 'nw-weeks', 'nw-week', 'nw-list', 'nw-log']) {
    assert(body.includes(`class="${cls}"`), `nowBody() 缺 ${cls}`);
    assert(html.includes(`class="${cls}"`), `/now/ 静态页缺 ${cls}（无 JS 时不可读）`);
  }
  assert((html.match(/class="nw-card"/g) || []).length === 3, '/now/ 应有 3 张本周配额卡');
  assert((html.match(/class="nw-week"/g) || []).length === 4, '/now/ 应有 4 行周表');
  assert(
    html.includes('data-metric="guides"') && html.includes('data-metric="deals"') && html.includes('data-metric="resources"'),
    '/now/ 三张配额卡缺 data-metric'
  );
  assert(html.includes('href="/feed.xml"') && html.includes('href="/changelog/"'), '/now/ 缺 RSS 或更新日志入口');

  // 3) 接线：路由 / 标题 / 样式 / 页面函数 / 注册表 / sitemap
  const app = readFileSync(join(root, 'assets', 'app.js'), 'utf8');
  const pageList = (app.match(/const page = p\.match\(\/\^\\\/\(([^)]+)\)\$\/\)/) || [])[1] || '';
  assert(pageList.split('|').includes('now'), `app.js 的路由没接 /now（当前分支：${pageList || '无'}）`);
  assert(app.includes("now: '/assets/style.now.css'"), 'app.js 的 PAGE_CSS 没有 now——直达时没样式');
  assert(readFileSync(join(root, 'assets', 'lib', 'pages.js'), 'utf8').includes('now: () => nowPage()'), 'pages.js 没有 now 页面函数');
  const nowSrc = readFileSync(join(root, 'assets', 'lib', 'now.js'), 'utf8');
  assert(nowSrc.includes("fetch('/assets/data/now.json')"), 'now.js 没有按需取 /assets/data/now.json');
  assert(readFileSync(join(root, 'assets', 'open-page.js'), 'utf8').includes("now: '本周更新'"), 'open-page.js 的标题表没有 now');
  assert(readFileSync(join(root, 'scripts', 'lib', 'pages-registry.mjs'), 'utf8').includes("path: '/now/'"), '页面注册表没登记 /now/');
  assert(readFileSync(join(root, 'sitemap.xml'), 'utf8').includes('/now/'), 'sitemap 里没有 /now/');

  // 4) 入口：首页更新流第一条是 /now/，页脚与 /my/ 也有入口
  const home = readFileSync(join(root, 'index.html'), 'utf8');
  const hu = home.match(/<!--hs:home-updates-->([\s\S]*?)<!--\/hs:home-updates-->/);
  assert(hu && hu[1].includes('href="/now/"'), '首页更新流没有指向 /now/ 的入口');
  assert(hu[1].includes('本周更新'), '首页更新流缺「本周更新」这一条');
  assert(home.includes('href="/now/"'), '页脚没有 /now/ 入口');
  assert(readFileSync(join(root, 'my', 'index.html'), 'utf8').includes('href="/now/"'), '/my/ 的关注更新没提到 /now/');

  // 5) 离线包：进 FULL，不进首屏 CORE；now.json 不在启动数据里
  const perf = read('perf-budget.json');
  assert(!perf.bootData.some((f) => /now\.json/.test(f)), 'now.json 被塞进了首屏启动数据');
  const sw = readFileSync(join(root, 'sw.js'), 'utf8');
  const coreList = JSON.parse(sw.match(/const CORE = (\[[\s\S]*?\]);/)[1]);
  const fullList = JSON.parse(sw.match(/const FULL = (\[[\s\S]*?\]);/)[1]);
  for (const f of ['/now/', '/assets/data/now.json', '/assets/lib/now.js', '/assets/style.now.css']) {
    assert(existsSync(join(root, f)), `缺产物 ${f}`);
    assert(fullList.includes(f), `离线 FULL 缺 ${f}`);
    assert(!coreList.includes(f), `${f} 被塞进了首屏 CORE`);
  }

  // 6) RSS：按日期倒序（首条是最新更新记录），PubDate 一律是 +08 日历日对应的 UTC 零点
  const feed = readFileSync(join(root, 'feed.xml'), 'utf8');
  const unesc = (s) =>
    String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  const items = [...feed.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => {
    const b = m[1];
    const title = unesc((b.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '');
    const pub = (b.match(/<pubDate>([^<]+)<\/pubDate>/) || [])[1] || '';
    return { title, ts: Date.parse(pub), pub };
  });
  assert(items.length >= 4, `feed 只有 ${items.length} 条`);
  for (const it of items) assert(/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} 00:00:00 GMT$/.test(it.pub), `feed 条目日期不是日粒度 UTC 零点：${it.title} → ${it.pub}`);
  for (let i = 1; i < items.length; i++) {
    assert(items[i - 1].ts >= items[i].ts, `feed 没按日期倒序：第 ${i} 条「${items[i - 1].title}」早于第 ${i + 1} 条「${items[i].title}」`);
  }
  const latestLog = read('changelog.json').entries[0];
  assert(items[0].title === `更新日志 ${latestLog.version} · ${latestLog.date}`, `feed 首条不是最新更新记录，而是「${items[0].title}」`);
  assert(feed.includes(`/changelog/#${latestLog.version}`), 'feed 首条没有指向更新日志锚点');
  assert(readFileSync(join(root, 'changelog', 'index.html'), 'utf8').includes(`id="${latestLog.version}"`), '/changelog/ 缺最新版本锚点');
  assert(items.some((x) => x.title.startsWith('已核实优惠 · ')), 'feed 里没有已核实优惠条目');
  assert(items.some((x) => x.title.startsWith('实测教程 · ')), 'feed 里没有实测教程条目');
  assert(!/\/tools\/[\w-]+\/<\/link>/.test(feed), 'feed 里又混进了没有真实日期的工具条目');

  // 7) content:debt 写进了节奏与超龄口径，且与 now-core 重算一致
  const debt = readFileSync(join(root, 'docs', 'CONTENT-DEBT.md'), 'utf8');
  assert(debt.includes('## 6. 每周节奏') && debt.includes('## 7. 超龄未核实条目'), 'docs/CONTENT-DEBT.md 缺每周节奏或超龄未核实清单');
  assert(debt.includes(`本周（${NOW.week.label}）`), '债务清单里的本周区间与 now-core 重算不一致');
  return `本周 ${NOW.week.label}：教程 ${NOW.week.guides} / 优惠 ${NOW.week.dealSessions} 次 / 资源 ${NOW.week.resources} 个 · feed 首条 ${latestLog.version} · /now/ 进 FULL 不进 CORE`;
});

// ---------- v3.57：首页只留有真实更新的区块 ----------
// 验收原文：「首页每一块都能点到近期内容」。首页的内容区块各自带数据日期：
//   · 最近更新 data-updated、精选卡 data-date、教程路线 .hr-grid data-updated、优惠雷达 data-updated、
//     资源清单 data-updated；每个日期都必须 ≤ freshDays（30 天，与 content/columns.json 同口径）。
//   · 门控用同一份 buildHomeData 做故障注入：把 today 拨到 60 天后，超窗的更新条目 / 精选卡 /
//     整块教程路线必须自己消失（而不是停在首页等人发现）。
check('首页只留有真实更新的区块（v3.57）', () => {
  const home = readFileSync(join(root, 'index.html'), 'utf8');
  const today = todayISO();
  const HOME = loadHomeData(root, { today });
  const freshDays = HOME.freshDays;
  assert(freshDays === 30, `首页 freshDays 为 ${freshDays}，应与栏目台账同为 30`);
  const age = (d) => Math.round((Date.parse(today + 'T00:00:00Z') - Date.parse(d + 'T00:00:00Z')) / 86400000);
  const blockOf = (id) => (home.match(new RegExp(`<!--hs:${id}-->([\\s\\S]*?)<!--/hs:${id}-->`)) || [])[1] || '';
  const dates = {};
  dates['home-updates'] = [(blockOf('home-updates').match(/data-updated="([^"]*)"/) || [])[1] || '', HOME.updated];
  const pickBlock = blockOf('home-picks');
  dates['home-picks'] = [...pickBlock.matchAll(/class="hp-card"[^>]*data-date="([^"]+)"/g)].map((m) => m[1]);
  dates['home-routes'] = [(blockOf('home-routes').match(/class="hr-grid" data-updated="([^"]*)"/) || [])[1] || '', HOME.routesUpdated];
  dates['home-deals'] = [(blockOf('home-deals').match(/data-updated="([^"]*)"/) || [])[1] || '', HOME.dealsUpdated];
  dates['home-res'] = [(blockOf('home-res').match(/data-updated="([^"]*)"/) || [])[1] || '', HOME.resourcesChecked];
  for (const [id, list] of Object.entries(dates)) {
    const filled = list.filter(Boolean);
    assert(filled.length > 0, `${id} 没有带数据日期——首页区块必须写得出「最近一次更新是哪天」`);
    for (const d of filled) {
      assert(/^\d{4}-\d{2}-\d{2}$/.test(d), `${id} 的日期不合法：${d}`);
      assert(age(d) <= freshDays, `${id} 的数据日期 ${d} 距今 ${age(d)} 天，超过 ${freshDays} 天——超窗的区块不该留在首页`);
    }
  }
  // 资源清单的日期口径：取条目 checkedAt 的最大值（不是 resources.json 的 updated 字段）
  const resData = read('resources.json');
  const checked =
    (resData.collections || [])
      .flatMap((c) => (c.items || []).map((i) => i.checkedAt || i.lastChecked))
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d || ''))
      .sort()
      .pop() || '';
  assert(HOME.resourcesChecked === checked && checked, `首页资源清单日期 ${HOME.resourcesChecked} 不是条目最近复核日期 ${checked}`);
  assert(blockOf('home-res').includes(`data-updated="${checked}"`), '首页资源清单 data-updated 没跟上条目复核日期');
  // 每张教程路线卡都要带最近实测日期：有实测的（data-tested>0）必须落在窗口内；
  // 一条都没实测的（data-tested="0"）date 留空——照实写「实测 0/N」，不编日期（v3.47 的口径）。
  const routeCards = [...blockOf('home-routes').matchAll(/class="hr-card"[^>]*data-tested="(\d+)"[^>]*data-tested-at="([^"]*)"/g)].map((m) => ({ tested: Number(m[1]), d: m[2] }));
  assert(routeCards.length === 4, `首页教程路线卡 ${routeCards.length} 张，应为 4`);
  assert(routeCards.some((c) => c.d), '四条教程路线没有一张带实测日期——整块路线的日期从哪来？');
  for (const c of routeCards) {
    if (c.tested > 0) {
      assert(/^\d{4}-\d{2}-\d{2}$/.test(c.d), `有实测的路线卡缺 data-tested-at（data-tested=${c.tested}）`);
      assert(age(c.d) <= freshDays, `教程路线卡最近实测 ${c.d} 距今 ${age(c.d)} 天，超过 ${freshDays} 天`);
    } else {
      assert(c.d === '', `没有实测的路线卡（data-tested="0"）不该编出实测日期：${c.d}`);
    }
  }
  // 门控故障注入：today 拨到 60 天后，更新条目 / 精选卡 / 教程路线整块自己撤下
  const future = new Date(Date.parse(today + 'T00:00:00Z') + 60 * 86400000).toISOString().slice(0, 10);
  const FUTURE = loadHomeData(root, { today: future });
  assert(FUTURE.updates.length === 0, `门控失效：today=${future} 时最近更新还剩 ${FUTURE.updates.length} 条`);
  assert(FUTURE.picks.length === 0, `门控失效：today=${future} 时本期精选还剩 ${FUTURE.picks.length} 张`);
  assert(FUTURE.routes.length === 0, `门控失效：today=${future} 时教程路线仍有 ${FUTURE.routes.length} 条`);
  // 保留的区块：工具箱是工具型入口（不按日期判）
  assert(blockOf('home-toolbox').includes('class="ht-tools"'), '首页工具箱区块不见了');
  const summary = Object.entries(dates)
    .map(([k, v]) => `${k.replace('home-', '')} ${v.filter(Boolean).sort().pop()}`)
    .join(' · ');
  return `5 个内容区块日期均 ≤ ${freshDays} 天（${summary}）· 拨到 60 天后更新/精选/路线自动撤下`;
});

// ---------- v3.57：收敛——留下有更新的栏目 ----------
// 提案 07 的顺序：栏目按「最近更新」评估 → 长期空转的撤入口、留档 → 首页只留有真实更新的区块。
// 站内统计关着（analytics.json 的 provider=none），所以判新只看数据日期，不猜访问量：
//   · scripts/lib/columns.mjs 从各栏目的数据字段推「最近更新」，≤ freshDays（30）进「更多」的卡片，
//     超窗或没有日期 → 停更留档（撤出入口、页面可查），kind=tool 的工具型页面不按日期判；
//   · 这份台账落盘 assets/data/columns.json，/more/ 静态页与 SPA 共用 columnsBody()。
checkAsync('更多栏目页与栏目台账（v3.57）', async () => {
  const today = todayISO();
  const { loadColumns } = await import(pathToFileURL(join(root, 'scripts', 'lib', 'columns-data.mjs')).href);
  const { columnsBody } = await import(pathToFileURL(join(root, 'assets', 'lib', 'columns.js')).href);
  const COL = loadColumns(root, { today });
  const disk = readFileSync(join(root, 'assets', 'data', 'columns.json'), 'utf8').replace(/\r\n/g, '\n');
  assert(disk === JSON.stringify(COL, null, 2) + '\n', 'assets/data/columns.json 与当前数据重算结果不一致——改数据后没重建');

  // 1) 台账口径：有更新 / 停更 / 工具型 三态互斥，判定可复算
  assert(COL.freshDays === 30, `freshDays 被改成了 ${COL.freshDays}（与首页同口径 30 天）`);
  // v3.68 清淤：topics 归档、evaluations 并入教程后，台账是 6 个活栏目 + 2 个已归档
  assert(COL.columns.length === 8, `栏目台账 ${COL.columns.length} 条，应为 8（6 活 + 2 已归档）`);
  for (const c of COL.columns) {
    assert(c.latest === '' || /^\d{4}-\d{2}-\d{2}$/.test(c.latest), `栏目 ${c.id} 的最近更新日期不合法：${c.latest}`);
    if (c.status === 'fresh') {
      assert(c.ageDays != null && c.ageDays >= 0 && c.ageDays <= COL.freshDays, `栏目 ${c.id} 标了「有更新」但距今 ${c.ageDays} 天`);
    } else if (c.status === 'stale' || c.status === 'undated') {
      assert(c.ageDays == null || c.ageDays > COL.freshDays, `栏目 ${c.id} 标了停更但距今只有 ${c.ageDays} 天`);
    } else if (c.status === 'archived') {
      // v3.68：归档是正式决策——kind 必须是 archived、必须有归档日期与说明，「更多」不列它
      assert(c.kind === 'archived' && c.archivedAt && c.archivedNote, `栏目 ${c.id} 缺归档字段（archivedAt / archivedNote）`);
      assert(['topics', 'evaluations'].includes(c.id), `${c.id} 不是 v3.68 归档决策里的栏目——归档只许来自明确决策`);
    } else {
      assert(c.status === 'tool' && c.kind === 'tool', `栏目 ${c.id} 状态未知：${c.status}`);
    }
  }
  const byStatus = (st) => COL.columns.filter((c) => c.status === st).map((c) => c.id);
  assert(COL.lists.fresh.join(',') === byStatus('fresh').join(','), 'lists.fresh 与 columns 状态不一致');
  assert(COL.lists.tool.join(',') === byStatus('tool').join(','), 'lists.tool 与 columns 状态不一致');
  assert(
    [...COL.lists.archived].sort().join(',') === 'evaluations,topics',
    `lists.archived 与归档决策不一致：[${COL.lists.archived.join(',')}]`
  );
  assert(COL.lists.stale.join(',') === [...byStatus('stale'), ...byStatus('undated')].join(','), 'lists.stale 与 columns 状态不一致');
  for (const id of ['workflows']) {
    const c = COL.columns.find((x) => x.id === id);
    assert(c && c.latest, `栏目 ${id} 缺 updated 字段——没有日期就无法判新`);
  }
  // v3.68：topics 已归档、evaluations 已并入教程——两者必须以 archived 态留在台账（正式决策不许悄悄消失）
  {
    const arc = COL.columns.filter((c) => c.status === 'archived').map((c) => c.id).sort();
    assert(arc.join(',') === 'evaluations,topics', `台账已归档栏目是 [${arc}]，应为 evaluations,topics`);
  }
  // 2) /more/ 静态页：正文与 columnsBody(COL) 逐字一致，三块齐全（有更新的卡 / 停更表 / 工具型）
  const pagePath = join(root, 'more', 'index.html');
  assert(existsSync(pagePath), '/more/ 没有产物——注册表加了页面，但 build-pages 没生成');
  const html = readFileSync(pagePath, 'utf8');
  assert(html.includes(columnsBody(COL)), '/more/ 静态页正文与 columnsBody(COL) 不一致——手改了产物或数据改了没重建');
  const freshCards = (html.match(/class="cl-card"/g) || []).length;
  const staleRows = (html.match(/class="cl-row"/g) || []).length;
  const toolRows = (html.match(/class="cl-tool"/g) || []).length;
  assert(freshCards === COL.lists.fresh.length, `/more/ 有更新卡片 ${freshCards} 张，台账里是 ${COL.lists.fresh.length} 条`);
  // v3.68：停更表行 = 停更 + 已归档（归档行复用 cl-row，data-status=archived）
  assert(
    staleRows === COL.lists.stale.length + COL.lists.archived.length,
    `/more/ 停更+归档表 ${staleRows} 行，台账里是 ${COL.lists.stale.length} + ${COL.lists.archived.length} 条`
  );
  assert(html.includes('已归档（正式决策）') && html.includes('data-status="archived"'), '/more/ 缺已归档一节——清淤决策必须显式可见');
  assert(toolRows === COL.lists.tool.length, `/more/ 工具型入口 ${toolRows} 个，台账里是 ${COL.lists.tool.length} 条`);
  assert(html.includes('class="cl-table"') && html.includes('class="cl-rule"') && html.includes('栏目准入标准'), '/more/ 缺停更表或栏目准入标准');
  assert(!/class="cl-card"[^>]*data-status="(stale|tool)"/.test(html), '/more/ 把停更或工具型栏目放进了「有更新」卡片区');
  for (const c of COL.columns) {
    assert(html.includes(`data-column="${c.id}"`), `/more/ 台账缺栏目 ${c.id}`);
    assert(existsSync(join(root, c.href.slice(1), 'index.html')), `栏目 ${c.id} 的落点 ${c.href} 没有产物`);
  }
  for (const c of COL.columns.filter((x) => x.status === 'fresh')) {
    assert(html.includes(`data-latest="${c.latest}" data-days="${c.ageDays}"`), `有更新卡片 ${c.id} 缺日期或天数`);
  }

  // 3) 接线：注册表 / 路由 / 标题 / 样式 / 页面函数 / sitemap / 导航高亮
  const app = readFileSync(join(root, 'assets', 'app.js'), 'utf8');
  const pageList = (app.match(/const page = p\.match\(\/\^\\\/\(([^)]+)\)\$\/\)/) || [])[1] || '';
  assert(pageList.split('|').includes('more'), `app.js 的路由没接 /more（当前分支：${pageList || '无'}）`);
  assert(app.includes("more: '/assets/style.more.css'"), 'app.js 的 PAGE_CSS 没有 more——直达时没样式');
  const pagesSrc = readFileSync(join(root, 'assets', 'lib', 'pages.js'), 'utf8');
  assert(pagesSrc.includes('more: () => morePage()'), 'pages.js 没有 more 页面函数');
  assert(pagesSrc.includes("from './columns.js'"), 'pages.js 没有引入 columns.js');
  const moreSrc = readFileSync(join(root, 'assets', 'lib', 'columns.js'), 'utf8');
  assert(moreSrc.includes("fetch('/assets/data/columns.json')"), 'columns.js 没有按需取 /assets/data/columns.json');
  assert(readFileSync(join(root, 'assets', 'open-page.js'), 'utf8').includes("more: '更多栏目'"), 'open-page.js 的标题表没有 more');
  assert(readFileSync(join(root, 'scripts', 'lib', 'pages-registry.mjs'), 'utf8').includes("path: '/more/'"), '页面注册表没登记 /more/');
  assert(readFileSync(join(root, 'sitemap.xml'), 'utf8').includes('/more/'), 'sitemap 里没有 /more/');
  for (const p of ["'/ai'", "'/evaluations'", "'/picks'", "'/more'", "'/now'", "'/compare'", "'/workflows'"]) {
    assert(new RegExp(`${p.replace(/\//g, '\\/')}:\\s*'more'`).test(app), `renderNavActive 没把 ${p} 映射到「更多」`);
  }

  // 4) 准入标准写进文档（项目约定），README 引用同一份口径
  const policyPath = join(root, 'docs', 'COLUMN-POLICY.md');
  assert(existsSync(policyPath), 'docs/COLUMN-POLICY.md 不存在——栏目准入标准要落成项目约定');
  const policy = readFileSync(policyPath, 'utf8');
  for (const kw of ['先有稳定内容来源', '再给首页入口', '30 天', '四根柱子']) {
    assert(policy.includes(kw), `docs/COLUMN-POLICY.md 缺「${kw}」`);
  }
  assert(readFileSync(join(root, 'README.md'), 'utf8').includes('COLUMN-POLICY.md'), 'README 没引用 docs/COLUMN-POLICY.md');

  // 5) 离线包：进 FULL，不进首屏 CORE；columns.json 不在启动数据里
  const perf = read('perf-budget.json');
  assert(!perf.bootData.some((f) => /columns\.json/.test(f)), 'columns.json 被塞进了首屏启动数据');
  const sw = readFileSync(join(root, 'sw.js'), 'utf8');
  const coreList = JSON.parse(sw.match(/const CORE = (\[[\s\S]*?\]);/)[1]);
  const fullList = JSON.parse(sw.match(/const FULL = (\[[\s\S]*?\]);/)[1]);
  for (const f of ['/more/', '/assets/data/columns.json', '/assets/lib/columns.js', '/assets/style.more.css']) {
    assert(existsSync(join(root, f)), `缺产物 ${f}`);
    assert(fullList.includes(f), `离线 FULL 缺 ${f}`);
    assert(!coreList.includes(f), `${f} 被塞进了首屏 CORE`);
  }
  return `栏目 ${COL.columns.length} 条：有更新 ${COL.lists.fresh.join('/')} · 停更 ${COL.lists.stale.join('/')} · 工具型 ${COL.lists.tool.join('/')}（${today} 口径）`;
});

// ---------- v3.58：内容补账基线 ----------
// 这一版补的是数据欠账（优惠复核 / 资源 checkedAt / 矩阵 multiAgent / 两篇 high 教程实测），
// 但只补一次数字没有意义——顺手把两条最容易被悄悄丢掉的欠账钉成闸门：
//   · 资源条目的核查日期不许再缺：新加一条资源不写 checkedAt，构建就红；
//   · 标了 risk: high 的教程必须有 testedBy：最该有人真跑的那几篇不许再空着。
// 两条现在都是绿的（资源 64/64 有日期、high 2/2 有实测），闸门防的是下一次。
check('内容补账基线（v3.58）', () => {
  const res = read('resources.json');
  const noStamp = [];
  let items = 0;
  for (const c of res.collections || []) {
    for (const it of c.items || []) {
      items++;
      const d = it.checkedAt || it.lastChecked || '';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) noStamp.push(`${c.slug}/${it.name}`);
      else if (Date.parse(d) > Date.parse(todayISO())) noStamp.push(`${c.slug}/${it.name}（未来日期 ${d}）`);
    }
  }
  assert(!noStamp.length, `有 ${noStamp.length} 条资源缺合法核查日期（checkedAt）：${noStamp.slice(0, 4).join('、')}`);
  const gf = read('content/guides.json').guides || [];
  const high = gf.filter((g) => g.risk === 'high');
  const highUntested = high.filter((g) => !g.testedBy);
  assert(high.length > 0, '没有一篇 risk: high 的教程——风险等级字段被清掉了？');
  assert(!highUntested.length, `risk: high 的教程还没实测：${highUntested.map((g) => g.slug).join('、')}`);
  const tested = gf.filter((g) => g.testedBy).length;
  return `资源 ${items} 条全带核查日期 · high 教程 ${high.length} 篇全有实测 · 实测教程 ${tested}/${gf.length}`;
});

// ---------- v3.59：定位文案与标题同步 ----------
// 这一版把审核指出的五处修成闸门：
// 1) 首页已核实 35 / 精选 12 两个数分开（在优惠 check 断）；2) 重复来源用 dupOf 合并（同上）；
// 3) 剩余天数与数据年龄按当下算、updated_at 跟上核实（同上）；4) 标题/页脚/RSS 标题同步新定位（这里断）；
// 5) 场景页核实日期只显示日期（在场景 check 断）。这里钉住第 4 条，防止下次又漂回旧定位。
check('定位文案与标题同步（v3.59）', () => {
  const home = readFileSync(join(root, 'index.html'), 'utf8');
  const TITLE = 'ToolHub · 免费资源与实用教程';
  assert(home.includes(`<title>${TITLE}</title>`), `首页标题不是「${TITLE}」`);
  assert(home.includes(`<meta property="og:title" content="${TITLE}" />`), 'og:title 没跟首页标题同步');
  assert(home.includes(`<meta name="twitter:title" content="${TITLE}" />`), 'twitter:title 没跟首页标题同步');
  assert(!home.includes('本地执行的开源在线工具'), '首页还留着旧标题「本地执行的开源在线工具」');
  assert(home.includes('免费资源与实用教程聚合'), '页脚定位文案没同步（缺「免费资源与实用教程聚合」）');
  assert(!home.includes('开源项目工具化平台'), '首页还留着旧页脚文案「开源项目工具化平台」');
  const feed = readFileSync(join(root, 'feed.xml'), 'utf8');
  assert(feed.includes(`<title>${TITLE}</title>`), `RSS 标题不是「${TITLE}」`);
  const app = readFileSync(join(root, 'assets', 'app.js'), 'utf8');
  assert(app.includes(`const SITE = '${TITLE}';`), 'app.js 的 SITE 常量没跟首页标题同步');
  const about = readFileSync(join(root, 'about', 'index.html'), 'utf8');
  assert(about.includes('免费资源与实用教程聚合') && !about.includes('开源项目工具化平台'), '生成页页脚没同步新定位（about/index.html）');
  assert(!about.includes('本地执行的开源在线工具'), '生成页还留着旧站名（about/index.html 的 og/twitter 标题）');
  return `标题 / 页脚 / RSS 标题统一为「${TITLE}」`;
});

// ---------- 异步检查 ----------
// 必须在所有 checkAsync() 注册完之后再跑：v3.56 把新异步检查加在了文件末尾，
// 之前这个循环夹在中间，后面的异步检查会被静默跳过（结果总数少一项还看不出来）。
for (const p of pending) {
  try {
    const detail = await p.fn();
    results.push({ ok: true, name: p.name, detail });
  } catch (e) {
    failed++;
    results.push({ ok: false, name: p.name, detail: e.message });
  }
}

// ---------- 输出 ----------
console.log('\n🔍 ToolHub 全量校验\n');
for (const r of results) {
  console.log(`  ${r.ok ? '✅' : '❌'} ${r.name.padEnd(26)} ${r.ok ? r.detail : '→ ' + r.detail}`);
}
console.log(`\n${failed ? '❌ 失败 ' + failed + ' 项' : '✅ 全部通过'}（${results.length} 项检查）\n`);
process.exit(failed ? 1 : 0);
