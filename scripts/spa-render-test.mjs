#!/usr/bin/env node
// SPA 渲染测试：用最小 DOM 桩加载 app.js，驱动路由并检查关键输出
// 用法：node scripts/spa-render-test.mjs [BASE_URL]
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const BASE = (process.argv[2] || 'http://127.0.0.1:8899').replace(/\/$/, '');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// 把 app.js 里的动态 import('/tools/xxx/run.js')（根相对路径或 http URL）映射到本地文件
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith(BASE + '/')) {
      const rel = specifier.slice(BASE.length + 1);
      return next('file://' + join(root, rel).replace(/\\/g, '/'), context);
    }
    if (specifier.startsWith('/') && !specifier.startsWith('//')) {
      return next('file://' + join(root, specifier.slice(1)).replace(/\\/g, '/'), context);
    }
    return next(specifier, context);
  },
});

const elements = new Map();
function makeEl(id) {
  const el = {
    id,
    innerHTML: '',
    textContent: '',
    value: '',
    placeholder: '',
    style: {},
    dataset: {},
    children: [],
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener(type, fn) {
      (this._h = this._h || {})[type] = (this._h[type] || []).concat(fn);
    },
    removeEventListener() {},
    setAttribute() {},
    getAttribute: () => null,
    hasAttribute: () => false,
    offsetWidth: 0,
    isContentEditable: false,
    querySelector: (sel) => (typeof sel === 'string' && sel.startsWith('#') ? document.getElementById(sel.slice(1)) : null),
    querySelectorAll: () => [],
    scrollIntoView() {},
    focus() {},
    closest: () => null,
    // 桩不排版，也不认 position；把追加的 HTML 接到 innerHTML 后面即可——
    // 分页的「显示更多」按钮就是走这条路径追加的，空实现会让它永远测不到。
    insertAdjacentHTML(_pos, html) {
      this.innerHTML += html || '';
    },
    appendChild(child) {
      this.children.push(child);
      this.innerHTML += (child && child.innerHTML) || '';
      return child;
    },
    remove() {},
    onclick: null,
  };
  return el;
}
const document = {
  documentElement: { dataset: {}, lang: '' },
  body: makeEl('body'),
  head: makeEl('head'),
  title: '',
  getElementById: (id) => {
    if (!elements.has(id)) elements.set(id, makeEl(id));
    return elements.get(id);
  },
  querySelector: (sel) => (typeof sel === 'string' && sel.startsWith('#') ? document.getElementById(sel.slice(1)) : null),
  querySelectorAll: () => [],
  addEventListener() {},
  // v3.5：工具页样式改成按需 <link> 加载，openTool 会 await 它的 onload。
  // 桩里没人会发网络请求，所以挂上去就立刻「加载完成」——否则那个 await 永远悬着。
  createElement: (tag) => {
    const el = makeEl(tag || 'div');
    if (tag === 'link') setTimeout(() => el.onload && el.onload(), 0);
    return el;
  },
};
const listeners = {};
// href 必须是会跟着 pathname/search 变的 getter：syncUrlState 用 new URL(location.href)
// 读写查询参数，桩里给它一个定值会让「翻页写进 URL」永远测不出来
const location = {
  pathname: '/',
  hash: '',
  search: '',
  origin: 'http://localhost',
  get href() {
    return this.origin + this.pathname + this.search + this.hash;
  },
};
const window = {
  location,
  addEventListener: (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); },
  matchMedia: () => ({ matches: false }),
  scrollTo() {},
};
const localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const navigator = { language: 'zh-CN', serviceWorker: { register: () => Promise.resolve() } };

// v3.3：app.js 把工具页拆到独立模块，动态 import 的模块访问的是 globalThis，
// 不再是 new Function 的形参。把同一批桩挂到全局，二者共享同一份 DOM 桩。
// 用 defineProperty 而不是直接赋值：Node 里 navigator / localStorage 可能是只读 getter。
for (const [k, v] of Object.entries({ document, window, location, localStorage, navigator })) {
  try {
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  } catch {}
}
try {
  Object.defineProperty(globalThis, 'history', { value: { pushState() {}, replaceState() {} }, configurable: true, writable: true });
} catch {}

// 注入全局并加载 app.js
const rawSrc = await (await import('node:fs')).readFileSync(new URL('../assets/app.js', import.meta.url), 'utf8');
// 静态 import 在 new Function 体里不合法：剥离 import 行，用空实现桩替代（仅测试环境）
// v3.22：app.js 多了一种导入写法 `import * as store from '...'`，上面的正则只认命名导入，
// 于是整行原样留在了 new Function 里，直接 SyntaxError。两种都要剥。
const importRe = /^import\s+(?:\{([^}]+)\}|(\*\s+as\s+\w+))\s+from\s+['"][^'"]+['"];?\s*$/gm;
const stubLines = [];
// store 的桩：get 一律返回调用方给的默认值，写操作返回 true 且不落盘。
// 这是「渲染逻辑测试不该有状态」的直接体现——测试要验的是页面长什么样，
// 不是存储对不对（那个由 browser-test 在真浏览器里验）。
// 注意这里的键名是 assets/lib/store.js 导出面的镜像，那边加方法，这里要跟着加，
// 否则新方法在测试里是 undefined，报的错会像是渲染坏了。
const STORE_STUB = '{ migrate: () => 0, get: (k, d) => d, set: () => true, del: () => {}, has: () => false, allKeys: () => [], size: () => 0 }';
const src = rawSrc.replace(importRe, (_m, named, ns) => {
  if (ns) {
    stubLines.push(`const ${ns.replace(/^\*\s+as\s+/, '').trim()} = ${STORE_STUB};`);
    return '';
  }
  named
    .split(',')
    .map((n) => n.trim())
    .filter(Boolean)
    .forEach((n) => stubLines.push(`const ${n} = () => {};`));
  return '';
});
const srcWithStubs = stubLines.join('\n') + src;
// fetch 桩：直接从本地文件系统读取（根相对路径 → root/ 下同名文件），无需起静态服务器
const relFetch = (url) => {
  const rel = url.startsWith(BASE + '/') ? url.slice(BASE.length + 1) : url.startsWith('/') ? url.slice(1) : null;
  if (!rel) return Promise.reject(new Error('test fetch: 不支持的 URL ' + url));
  try {
    const body = readFileSync(join(root, rel), 'utf8');
    return Promise.resolve({ ok: true, status: 200, json: async () => JSON.parse(body), text: async () => body });
  } catch {
    return Promise.reject(new Error('test fetch 404: ' + url));
  }
};
// content-pages.js / tool-page.js 这些子模块是真的 ESM，拿不到上面注入的 fetch 参数，
// 只能改全局这份；否则它们会去请求真实的 /evaluations/x.json 然后 404。
globalThis.fetch = relFetch;
const fn = new Function('document', 'window', 'location', 'localStorage', 'navigator', 'fetch', 'URLSearchParams', 'history', 'AbortSignal', 'setTimeout', srcWithStubs);
await fn(document, window, location, localStorage, navigator, relFetch, URLSearchParams, { pushState() {}, replaceState() {} }, AbortSignal, setTimeout);

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function fire(el, type, ev = {}) {
  ((el && el._h && el._h[type]) || []).forEach((fn) => fn(ev));
}
async function waitFor(cond, tries = 40) {
  for (let i = 0; i < tries; i++) {
    await sleep(50);
    if (cond()) return true;
  }
  return false;
}
const routeFn = listeners['popstate']?.[0];
async function go(path) {
  location.pathname = path;
  location.hash = '';
  location.search = '';
  // 先清掉上一页的 DOM：子模块是异步 import + fetch，不清的话「上一页还有内容」
  // 会让下面的等待循环立刻退出，断言读到的是前一页
  const pb = document.getElementById('page-body');
  if (pb) pb.innerHTML = '';
  routeFn && routeFn();
  // 等渲染稳定：连续两次读到相同内容才算完成。只判「非空」不够——内容页要动态
  // import 子模块，上一页的异步渲染可能比这一页晚落地，读到的是别人的内容。
  let last = '';
  for (let i = 0; i < 80; i++) {
    await sleep(50);
    const el = document.getElementById('page-body');
    const h = (el && el.innerHTML) || '';
    if (h.length > 200 && h === last) break;
    last = h;
  }
  await sleep(50);
}
// 1) 实测报告列表页（v3.13 起是列表行；v3.68 并入教程体系，栏目名改「实测报告」）
await go('/evaluations');
const listHtml = document.getElementById('page-body').innerHTML;
check('实测报告列表页渲染', listHtml.includes('实测报告') && listHtml.includes('list-row'), `#page-body ${listHtml.length} 字符`);
check('实测报告页有并入教程的链接', listHtml.includes('href="/guides/"'), '并入链接缺失');
// v3.16：对比从顶级导航撤下，测评页第一屏必须给出它的入口，而且要排在那 8 篇之前
check(
  '测评页第一屏有对比入口',
  listHtml.indexOf('cmp-cta') > -1 && listHtml.indexOf('cmp-cta') < listHtml.indexOf('list-row') && listHtml.includes('href="/compare/"'),
  '对比入口排在列表之前'
);
// 数量跟索引比，不写死。写死的话每加一篇评测都要改测试，改的人图省事就会顺手放宽成 ≥N，
// 断言也就废了。
const evIndexCount = JSON.parse(readFileSync(join(root, 'evaluations.json'), 'utf8')).evaluations.length;
const evCards = (listHtml.match(/class="list-row"/g) || []).length;
check('评测列表行数与索引一致', evCards === evIndexCount, `${evCards} 行 / 索引 ${evIndexCount} 篇`);
check('列表含日期', listHtml.includes('2026-10-24'));

// 1.5) 工具分类页（v3.13 新增：分类从首页筛选参数升级成独立页面）
const catCopy = JSON.parse(readFileSync(join(root, 'content/categories.json'), 'utf8')).categories;
const allTools = [
  ...JSON.parse(readFileSync(join(root, 'tools/tools.json'), 'utf8')).tools,
  ...JSON.parse(readFileSync(join(root, 'tools/directory.json'), 'utf8')).tools,
];
await go('/categories');
const catIndexHtml = document.getElementById('page-body').innerHTML;
check('分类总览渲染', catIndexHtml.includes('工具分类') && catIndexHtml.includes('image'), `#page-body ${catIndexHtml.length} 字符`);
check('分类总览一行一类', (catIndexHtml.match(/class="fl-row"/g) || []).length === catCopy.length, `${catCopy.length} 个分类`);
await go('/categories/image');
const catHtml = document.getElementById('page-body').innerHTML;
const imgCount = allTools.filter((t) => t.category === '图片').length;
check('分类页渲染标题与导语', catHtml.includes('图片工具') && catHtml.includes('适合这些场景'));
check('分类页列出全部同类工具', (catHtml.match(/class="fl-row"/g) || []).length === imgCount, `${imgCount} 个`);
check('分类页含挑选建议与常见问题', catHtml.includes('怎么挑') && catHtml.includes('res-item-note'));
check('分类页互链其余分类', (catHtml.match(/\/categories\//g) || []).length >= catCopy.length);

// 1b) 全部工具页 /tools/（v3.53）：全量筛选网格从首页搬到这里承接
await go('/tools');
const allHtml = document.getElementById('page-body').innerHTML;
check(
  '全部工具页渲染筛选壳（chips / filterbar / grid / pager）',
  allHtml.includes('id="chips"') && allHtml.includes('id="filterbar"') && allHtml.includes('id="grid"') && allHtml.includes('id="pager"'),
  `#page-body ${allHtml.length} 字符`
);
const toolGrid = document.getElementById('grid');
const firstPage = (toolGrid.innerHTML.match(/class="card" data-id="/g) || []).length;
check('全部工具页首屏 24 张卡', firstPage === 24, `${firstPage} 张`);
check('全部工具页 total 等于工具总数', toolGrid.dataset.total === String(allTools.length), `${toolGrid.dataset.total} / ${allTools.length}`);
const barHtml = document.getElementById('filterbar').innerHTML;
check('工具页含运行方式筛选', barHtml.includes('data-rt="local"') && barHtml.includes('data-rt="offline"'));
check('工具页含排序', barHtml.includes('data-sort="used"') && barHtml.includes('data-sort="new"'));
check('工具页分类 chips 可用', /data-cat=|href="\/categories\/image\/"/.test(document.getElementById('chips').innerHTML));

// 1c) 折腾指南（v3.15）：第三层内容。它和工具页的区别必须在页面上看得出来，
// 否则用户点进来会以为「又是一个工具清单」。
const guideData = JSON.parse(readFileSync(join(root, 'content/guides.json'), 'utf8')).guides;
await go('/guides');
const gIdxHtml = document.getElementById('page-body').innerHTML;
check('指南总览列出全部篇目', (gIdxHtml.match(/class="fl-row"/g) || []).length === guideData.length, `${guideData.length} 篇`);
check('指南总览讲清与工具页的区别', gIdxHtml.includes('门槛完全不同'));

const g0 = guideData[0];
await go('/guides/' + g0.slug);
const gHtml = document.getElementById('page-body').innerHTML;
check('指南页渲染全部步骤', (gHtml.match(/<li><b>/g) || []).length === g0.steps.length, `${g0.steps.length} 步`);
check('指南页含元信息条', gHtml.includes('guide-meta') && gHtml.includes('最后核对'));
check('高风险指南有风险提示块', g0.risk !== 'high' || gHtml.includes('guide-risk'));
check('指南页含回退章节', gHtml.includes('翻车了怎么办'));
check('指南页互链站内工具', (g0.tools || []).every((id) => gHtml.includes('/tools/' + id + '/')));

// 围栏代码块：静态页与 SPA 共用 assets/lib/guide-text.js，两边都必须出 <pre><code>。
// 只测静态页会漏掉 SPA——而用户看到的恰恰是 SPA 那一版。
const gFence = guideData.find((x) => x.steps.some((s) => /^\s*```/m.test(s.body)));
if (gFence) {
  await go('/guides/' + gFence.slug);
  const fHtml = document.getElementById('page-body').innerHTML;
  check('指南里的围栏代码块渲染成 pre/code', fHtml.includes('<pre><code>') && !fHtml.includes('```'), gFence.slug);
}
// v3.39：这条原来跟在上面那篇后面，等于假设「第一个含围栏的篇目里正好有 HTML 示例」。
// 新增教程插到数组前面之后假设就破了——测的不是转义能力，而是数据顺序。
// 改成按内容找一篇真正带 HTML 示例的，加多少教程都不受影响。
const gEscape = guideData.find((x) => x.steps.some((s) => String(s.body).includes('<!DOCTYPE html>')));
if (gEscape) {
  await go('/guides/' + gEscape.slug);
  const eHtml = document.getElementById('page-body').innerHTML;
  check('代码示例里的标签被转义成文本', eHtml.includes('&lt;!DOCTYPE html&gt;'), gEscape.slug);
}

// v3.47：教程实测块。SPA 的数据源是 /guides/<slug>.json（构建期把 lab 并了进去），
// 和静态页不是同一份渲染——所以这里必须单独验一次，不能靠静态页的断言代劳。
{
  const tested = guideData.filter((x) => x.testedBy);
  const untested = guideData.filter((x) => !x.testedBy);
  check('有实测的篇目在数据里存在', tested.length > 0, `${tested.length} 篇`);

  if (tested.length) {
    const t0g = tested[0];
    await go('/guides/' + t0g.slug);
    const h = document.getElementById('page-body').innerHTML;
    check('SPA 渲染出实测块', h.includes('class="guide-lab"') && h.includes('验的是这一句'), t0g.slug);
    check('SPA 实测块带机器信息', h.includes('线程') || h.includes('线上'), t0g.slug);
    check('SPA 实测块能展开看方法', h.includes('<details class="gl-more">') && h.includes('怎么测的'));
  }
  if (untested.length) {
    await go('/guides/' + untested[0].slug);
    const h = document.getElementById('page-body').innerHTML;
    check('没实测的篇目在 SPA 里也明说', h.includes('guide-untested') && h.includes('没有实测'), untested[0].slug);
    check('没实测的篇目不显示实测块', !h.includes('class="guide-lab"'), untested[0].slug);
  }
}

// 2) 评测详情页
await go('/evaluations/pdf-tools');
const detailHtml = document.getElementById('page-body').innerHTML;
check('详情页渲染标题', detailHtml.includes('PDF 工具横评'), `#page-body ${detailHtml.length} 字符`);
check('详情页含结论框', detailHtml.includes('eval-verdict'));
check('详情页含隐私徽章', detailHtml.includes('pv-badge') && detailHtml.includes('pv-warn'));
check('详情页含优势/短板', detailHtml.includes('eval-pros') && detailHtml.includes('eval-cons'));
check('详情页含相关工具', detailHtml.includes('related-chip'));
check('详情页外链 target=_blank', detailHtml.includes('target="_blank"'));

// 2b) 单款深度测评（v3.12）：正文按篇取 + 使用说明与测试方式都要真的渲染出来
await go('/evaluations/filee-review');
const revHtml = document.getElementById('page-body').innerHTML;
check('单款测评页取到按篇正文', revHtml.includes('Filee 测评') && revHtml.includes('拖拽转换器'), `#page-body ${revHtml.length} 字符`);
check('单款测评标注测试方式', revHtml.includes('怎么测的'));
check('单款测评渲染使用说明', revHtml.includes('怎么用') && (revHtml.match(/<ol/g) || []).length >= 3, `${(revHtml.match(/<ol/g) || []).length} 个步骤组`);

// 3) 新专题页（含目录工具混合引用）
await go('/topics/open-source-alternatives');
const topicHtml = document.getElementById('page-body').innerHTML;
check('开源替代专题渲染', topicHtml.includes('开源替代品清单'), `#page-body ${topicHtml.length} 字符`);
check('专题含 8 个步骤', (topicHtml.match(/class="topic-step"/g) || []).length === 8, `${(topicHtml.match(/class="topic-step"/g) || []).length} 步`);
check('专题目录工具显示「官网」徽章', topicHtml.includes('>官网<'));

// 4) 专题列表页
await go('/topics');
const topicsHtml = document.getElementById('page-body').innerHTML;
check('专题列表渲染 10 个', (topicsHtml.match(/topic-card/g) || []).length === 10, `${(topicsHtml.match(/topic-card/g) || []).length} 个`);

// 5) 首页（v3.53）：7 个模块同源渲染，不再有全量工具网格 / 旧入口卡（v3.57 起 AI 决策区撤出首页）
await go('/');
await waitFor(() => (document.getElementById('home-picks').innerHTML || '').includes('hp-card'), 80);
const picksHtml = document.getElementById('home-picks').innerHTML;
const pickN = (picksHtml.match(/class="hp-card"/g) || []).length;
check('首页渲染本期精选 3–5 张', pickN >= 3 && pickN <= 5, `${pickN} 张`);
check('首页精选卡带证据态与日期', /data-ev="(verified|tested|picks)"/.test(picksHtml) && /data-date="\d{4}-\d{2}-\d{2}"/.test(picksHtml));
check('首页精选卡不出现待核实 / 高风险', !/pending|待核实|高风险/.test(picksHtml));
check(
  '首页渲染优惠雷达（只用已核实精选）',
  (document.getElementById('home-deals').innerHTML.match(/class="hd-row"/g) || []).length >= 1 && document.getElementById('home-deals').innerHTML.includes('data-verified=')
);
check('首页不再渲染 AI 决策区（v3.57）', (document.getElementById('home-ai').innerHTML || '') === '', `${(document.getElementById('home-ai').innerHTML || '').length} 字符`);
check('首页渲染四条教程路线', (document.getElementById('home-routes').innerHTML.match(/class="hr-card"/g) || []).length === 4);
check('首页渲染 8 个资源合集', (document.getElementById('home-res').innerHTML.match(/class="hrr-row"/g) || []).length === 8);
check('首页工具箱只放 8 个高频入口', (document.getElementById('home-toolbox').innerHTML.match(/class="ht-tool"/g) || []).length === 8);
check('首页没有全量工具网格与旧入口卡', !picksHtml.includes('id="grid"') && !/route-card|rc--ai/.test(picksHtml));

// 从内页 SPA 回首页：容器清空后必须由 home.json + home-view.js 重画，且与静态页同构
for (const id of ['home-hero-stats', 'home-picks', 'home-deals', 'home-res', 'home-toolbox']) document.getElementById(id).innerHTML = '';
await go('/');
const redrawn = await waitFor(
  () => (document.getElementById('home-picks').innerHTML || '').includes('hp-card') && (document.getElementById('home-toolbox').innerHTML || '').includes('ht-tool'),
  80
);
check('SPA 从内页回首页重画模块（home.json + homeSections）', redrawn);
check(
  'SPA 重画的精选与静态同构',
  (document.getElementById('home-picks').innerHTML.match(/class="hp-card"/g) || []).length === pickN,
  `${(document.getElementById('home-picks').innerHTML.match(/class="hp-card"/g) || []).length} / ${pickN}`
);

// 6) 本地工具页教程板块
await go('/tools/json-format/');
await sleep(400); // 等 run.js 动态 import
// 交互区（#tool-form）在前，教程正文（#tool-docs）在后：先能用，再解释
const formHtml = document.getElementById('tool-form') ? document.getElementById('tool-form').innerHTML : '';
const docsHtml = document.getElementById('tool-docs') ? document.getElementById('tool-docs').innerHTML : '';
check('工具页含使用步骤', docsHtml.includes('使用步骤') && docsHtml.includes('tut-steps'), `#tool-docs ${docsHtml.length} 字符`);
check('工具页含常见错误', docsHtml.includes('常见错误') && docsHtml.includes('pitfall-item'));
check('教程正文排在输入区之后', formHtml.indexOf('run-btn') > -1 && !formHtml.includes('tut-steps'));

// 7) 站内搜索（v3.54 统一入口）：工具箱页内筛选框 #tools-q + 五类统一结果面板 #gsearch
// 顶栏 #search 现在是站内统一搜索（与首页 hero 大框同一套面板）；工具箱自己的筛选独立成 #tools-q。
const toolsQ = document.getElementById('tools-q');
async function searchTools(q) {
  await go('/tools');
  toolsQ.value = q;
  fire(toolsQ, 'input');
  await sleep(80);
}
await searchTools('qmmsc');
await waitFor(() => document.getElementById('grid').innerHTML.includes('强密码生成'));
let gridHtml = document.getElementById('grid').innerHTML;
check('拼音首字母 qmmsc 搜到强密码生成', gridHtml.includes('强密码生成'));
check('首字母不误中无关工具', !gridHtml.includes('JSON 格式化'));

await searchTools('ewmsc');
await waitFor(() => document.getElementById('grid').innerHTML.includes('二维码生成'));
check('拼音首字母 ewmsc 搜到二维码生成', document.getElementById('grid').innerHTML.includes('二维码生成'));

await searchTools('compress');
await waitFor(() => document.getElementById('grid').innerHTML.includes('图片压缩'));
check('英文别名 compress 搜到图片压缩', document.getElementById('grid').innerHTML.includes('图片压缩'));

await searchTools('json');
await waitFor(() => document.getElementById('grid').innerHTML.includes('CSV ↔ JSON'));
gridHtml = document.getElementById('grid').innerHTML;
const iJson = gridHtml.indexOf('JSON 格式化');
const iCsv = gridHtml.indexOf('CSV ↔ JSON');
check('名称匹配权重最高（搜 json 时 JSON 格式化排最前）', iJson >= 0 && (iCsv < 0 || iJson < iCsv), `格式化@${iJson} CSV@${iCsv}`);
toolsQ.value = '';

// 统一搜索面板：首页 hero 大框输入 → #gsearch 按五类分组，且带「本机 / 已核实」等数据标记
const heroInput = document.getElementById('hero-search');
const gsHtml = () => document.getElementById('gsearch').innerHTML || '';
async function typeHero(q) {
  heroInput.value = q;
  fire(heroInput, 'input');
  await sleep(150);
}
await go('/');
await sleep(200);
await typeHero('');
await waitFor(() => gsHtml().includes('gs-hot-btn'), 40);
check('空查询时面板给出热搜词与可搜范围', gsHtml().includes('data-q="图片压缩"') && gsHtml().includes('可搜'), gsHtml().slice(0, 80));
await typeHero('hxjs');
await waitFor(() => gsHtml().includes('哈希计算'), 120);
check('统一搜索支持拼音首字母（hxjs → 哈希计算）', gsHtml().includes('哈希计算'), `${gsHtml().length} 字符`);
check('工具结果带「本机」标记', gsHtml().includes('data-group="tools"') && gsHtml().includes('本机'));
const groupsHit = {};
for (const [q, key] of [['图标', 'resources'], ['简历', 'guides'], ['GitKraken', 'deals'], ['前端调试', 'topics']]) {
  await typeHero(q);
  const ok = await waitFor(() => gsHtml().includes(`data-group="${key}"`), 120);
  groupsHit[key] = ok;
  if (key === 'deals') check('已核实优惠带「已核实」标记与筛选链接', ok && gsHtml().includes('已核实') && gsHtml().includes('ver=verified'));
}
check(
  '统一搜索五类分组都能搜出结果',
  groupsHit.resources && groupsHit.guides && groupsHit.deals && groupsHit.topics,
  JSON.stringify(groupsHit)
);
await typeHero('没有这个词zzz');
await sleep(150);
check('无结果时给出出口（去工具页筛选）', gsHtml().includes('gs-all') && gsHtml().includes('data-all'), gsHtml().slice(0, 60));
await typeHero('');

// 8) 新工具：页面渲染 + onForm 联动 + 多文件输入 + 端到端运行链路
// 8a. 个税计算器页渲染（10 个输入）
await go('/tools/tax-calc/');
await sleep(400);
let taxForm = document.getElementById('tool-form') ? document.getElementById('tool-form').innerHTML : '';
check('个税计算器页渲染', taxForm.includes('税前月薪') && taxForm.includes('累计预扣'), `#tool-form ${taxForm.length} 字符`);
check('个税页含专项附加扣除选项', taxForm.includes('子女教育') && taxForm.includes('赡养老人'));

// 8b. 单位换算 onForm 钩子：类型 → 单位下拉联动
const unitMod = await import('/tools/unit-convert/run.js');
{
  const mk = () => {
    const el = makeEl('x');
    el.closest = () => ({ style: {} });
    return el;
  };
  const catEl = mk();
  const fromEl = mk();
  const toEl = mk();
  catEl.value = 'length';
  const form = { querySelector: (sel) => ({ '#f-cat': catEl, '#f-from': fromEl, '#f-to': toEl })[sel] || null };
  unitMod.onForm(form);
  check('onForm 填充长度单位下拉', fromEl.innerHTML.includes('米 m') && fromEl.innerHTML.includes('英尺 ft'), `${fromEl.innerHTML.length} 字符`);
  check('onForm 默认选中米/英尺', fromEl.value === 'm' && toEl.value === 'ft');
  catEl.value = 'temperature';
  fire(catEl, 'change');
  check('切换类型后联动温度单位', toEl.innerHTML.includes('摄氏度') && toEl.innerHTML.includes('开尔文'));

  // 8c. 单位换算端到端：填值 → 点运行 → 结果
  await go('/tools/unit-convert/');
  await sleep(400);
  document.getElementById('f-cat').value = 'length';
  document.getElementById('f-value').value = '1';
  document.getElementById('f-from').value = 'm';
  document.getElementById('f-to').value = 'ft';
  await document.getElementById('run-btn').onclick();
  await waitFor(() => (document.getElementById('tool-result').innerHTML || '').includes('3.2808399'));
  check('单位换算端到端出结果', document.getElementById('tool-result').innerHTML.includes('3.2808399'));
}

// 8d. PDF 工具 onForm：按模式显隐字段
const pdfMod = await import('/tools/pdf-merge/run.js');
{
  const mk = () => {
    const el = makeEl('x');
    el._field = { style: {} };
    el.closest = () => el._field;
    return el;
  };
  const modeEl = mk();
  const pagesEl = mk();
  const everyEl = mk();
  modeEl.value = 'merge';
  const form = { querySelector: (sel) => ({ '#f-mode': modeEl, '#f-pages': pagesEl, '#f-every': everyEl })[sel] || null };
  pdfMod.onForm(form);
  check('PDF 合并模式隐藏页码/每份页数', pagesEl._field.style.display === 'none' && everyEl._field.style.display === 'none');
  modeEl.value = 'extract';
  fire(modeEl, 'change');
  check('提取模式显示页码范围', pagesEl._field.style.display === '' && everyEl._field.style.display === 'none');
  modeEl.value = 'split';
  fire(modeEl, 'change');
  check('拆分模式显示每份页数', everyEl._field.style.display === '');
  check('PDF 页含多选文件输入', (await import('node:fs')).readFileSync(new URL('../tools/pdf-merge/run.js', import.meta.url), 'utf8').includes('multiple: true'));
}

// 8e. 个税端到端：填值 → 点运行 → 结果含计算明细
await go('/tools/tax-calc/');
await sleep(400);
document.getElementById('f-salary').value = '15000';
document.getElementById('f-month').value = '10';
document.getElementById('f-social').value = '2500';
document.getElementById('f-kids').value = '2000';
document.getElementById('f-toddlers').value = '0';
document.getElementById('f-elder').value = '0';
document.getElementById('f-housing').value = '1500';
document.getElementById('f-edu').value = '0';
document.getElementById('f-other').value = '0';
await document.getElementById('run-btn').onclick();
await waitFor(() => (document.getElementById('tool-result').innerHTML || '').includes('累计计算明细'));
check('个税端到端出结果', document.getElementById('tool-result').innerHTML.includes('¥400.00'), '本月个税 400');

// 8f. 房贷端到端 + 时区端到端
await go('/tools/mortgage-calc/');
await sleep(400);
document.getElementById('f-amount').value = '100';
document.getElementById('f-rate').value = '3.5';
document.getElementById('f-years').value = '30';
document.getElementById('f-mode').value = 'equal-payment';
await document.getElementById('run-btn').onclick();
await waitFor(() => (document.getElementById('tool-result').innerHTML || '').includes('每月还款额'));
check('房贷端到端出月供', document.getElementById('tool-result').innerHTML.includes('¥4,490.45'), '100 万 / 3.5% / 30 年');

await go('/tools/timezone-convert/');
await sleep(400);
document.getElementById('f-datetime').value = '2026-10-25 20:00';
document.getElementById('f-zone').value = 'Asia/Shanghai';
await document.getElementById('run-btn').onclick();
await waitFor(() => (document.getElementById('tool-result').innerHTML || '').includes('当地时间'));
check('时区端到端出对照表', document.getElementById('tool-result').innerHTML.includes('2026-10-25 08:00'), '纽约 08:00');

// 8g. 新工具的搜索别名（/tools/ 网格）
const search2 = document.getElementById('search');
await go('/tools');
search2.value = 'fdjsq';
fire(search2, 'input');
await waitFor(() => document.getElementById('grid').innerHTML.includes('房贷计算器'));
check('搜索 fdjsq 命中房贷计算器', document.getElementById('grid').innerHTML.includes('房贷计算器'));
search2.value = 'shiqu';
fire(search2, 'input');
await waitFor(() => document.getElementById('grid').innerHTML.includes('时区转换'));
check('搜索 shiqu 命中时区转换', document.getElementById('grid').innerHTML.includes('时区转换'));
search2.value = '';

// 9) v3.0：两个新说明页 + 自然语言入口
// 9a. /offline/ 页：说明文字必须把「安装」与「离线」的区别讲清楚，别让用户以为装了应用就能断网
await go('/offline/');
await sleep(300);
{
  const offHtml = document.getElementById('page-body').innerHTML;
  check('/offline/ 页渲染', offHtml.includes('离线包与安装') && offHtml.includes('包含与不包含'), `#page-body ${offHtml.length} 字符`);
  check('/offline/ 页区分安装与离线', offHtml.includes('两个概念别混淆') && offHtml.includes('缓存优先'));
  check('/offline/ 页声明不含 Python 运行时', offHtml.includes('Python 运行时') && /不包含<\/b>：Python/.test(offHtml));
  check('/offline/ 页有挂载点', offHtml.includes('id="offline-app"'));
}

// 9b. /batch/ 页
await go('/batch/');
await sleep(300);
{
  const batchHtml = document.getElementById('page-body').innerHTML;
  check('/batch/ 页渲染', batchHtml.includes('批量处理图片') && batchHtml.includes('batch-app'), `#page-body ${batchHtml.length} 字符`);
  check('/batch/ 页链接到单图工具', batchHtml.includes('/tools/image-compress/') && batchHtml.includes('/tools/image-resize/'));
}

// 9b2. v3.44：/ai/ 的两个新子页。这里验的是「站内点进去能画出来」——
// 静态产物是构建期就有的，SPA 走的是 pages.js 里那两个 async 函数，
// 少一处 import 或拼错页面名，只有这条能发现（页面名拼错会变成「页面不存在」）。
await go('/ai/where/');
await sleep(300);
{
  const h = document.getElementById('page-body').innerHTML;
  check('/ai/where/ 页渲染', h.includes('这件事该在哪跑') && h.includes('w-table'), `#page-body ${h.length} 字符`);
  check('决策表三档敏感度都在', ['高', '中', '低'].every((k) => h.includes(`data-lv="${k}"`)));
  check('决策表每行都有「去哪」入口', (h.match(/class="w-go"/g) || []).length >= 6, `${(h.match(/class="w-go"/g) || []).length} 行`);
}
await go('/ai/cost/');
await sleep(300);
{
  const h = document.getElementById('page-body').innerHTML;
  check('/ai/cost/ 页渲染', h.includes('AI 要花多少钱') && h.includes('cost-app'), `#page-body ${h.length} 字符`);
  const ids = ['c-in-tok', 'c-out-tok', 'c-reqs', 'c-in-price', 'c-out-price', 'c-hit-rate', 'c-hit-price'];
  check('成本页七个输入框齐全', ids.every((id) => h.includes(`id="${id}"`)), ids.filter((id) => !h.includes(`id="${id}"`)).join(',') || '全部就位');
  // 结果区在构建期就渲染好，SPA 重画时也必须立刻有数——不能先空着等用户输入
  check('成本页初始结果已算出', h.includes('$0.00060') && h.includes('$6.00'));
  check('成本页有「恢复默认」出口', h.includes('id="c-reset"'));
}

// 9b3. v3.45：/ai/how/ 教程索引。这一页和 /ai/where/ 不同——它的正文不在 pages.js 里，
// 而是「取 /guides/index.json → 按 HOW_GROUPS 重排」，所以异步链更长一步。
// 篇目数不写死：直接问 ai-how.js 要，教程增减时这条断言跟着变，而不是红一次改一次。
await go('/ai/how/');
await waitFor(() => (document.getElementById('page-body').innerHTML || '').includes('how-rows'));
{
  const h = document.getElementById('page-body').innerHTML;
  const mod = await import('/assets/lib/ai-how.js');
  const slugs = mod.howSlugs();
  check('/ai/how/ 页渲染', h.includes('AI 教程：按任务找') && h.includes('how-rows'), `#page-body ${h.length} 字符`);
  check('索引行数等于篇目数', (h.match(/class="fl-row"/g) || []).length === slugs.length, `${(h.match(/class="fl-row"/g) || []).length} 行 / ${slugs.length} 篇`);
  check('每篇都渲染成链接', slugs.every((s) => h.includes(`href="/guides/${s}/"`)), slugs.filter((s) => !h.includes(`href="/guides/${s}/"`)).join(',') || '全部就位');
  check('分组标题都在', mod.HOW_GROUPS.every((g) => h.includes(g.title)), mod.HOW_GROUPS.filter((g) => !h.includes(g.title)).map((g) => g.title).join(',') || '全部就位');
}

// 9b4. v3.46：/picks/。它的正文全靠 /picks.json——fetch 一旦没接上，SPA 会画一页
// 「这次没取到」，静态页却是好的，所以只有这条能发现。
await go('/picks/');
await waitFor(() => (document.getElementById('page-body').innerHTML || '').includes('pk-row'));
{
  const h = document.getElementById('page-body').innerHTML;
  const picksMod = await import('/assets/lib/picks.js');
  const picksData = JSON.parse(readFileSync(new URL('../picks.json', import.meta.url), 'utf8'));
  const n = picksData.issues.reduce((a, i) => a + i.items.length, 0);
  check('/picks/ 页渲染', h.includes('每周精选') && h.includes('pk-rows'), `#page-body ${h.length} 字符`);
  check('精选条数等于数据', (h.match(/class="pk-row"/g) || []).length === n, `${(h.match(/class="pk-row"/g) || []).length} 行 / ${n} 条`);
  check('每条都有「不适合谁」', h.includes('不适合'), picksData.issues[0].items[0].notFor.slice(0, 12));
  check('页内有投稿出口', h.includes('href="/submit/"'));
}

// 9b5. v3.48：/deals/。数据 194 KB 走 loadDeals() 按需取，fetch 没接上就会画一页「没取到」，
// 而静态页是好的——只有这条能发现。顺带核「待核实」没有被画成「已核实」。
await go('/deals/');
await waitFor(() => (document.getElementById('page-body').innerHTML || '').includes('dl-row'));
{
  const h = document.getElementById('page-body').innerHTML;
  const dealsMod = await import('/assets/lib/deals.js');
  const data = JSON.parse(readFileSync(new URL('../assets/data/deals.json', import.meta.url), 'utf8'));
  // v3.50：页面里有两份列表——结果区是精选，#dl-static 里是完整在库。分开数。
  const [featPart, fullPart] = h.split('id="dl-static"');
  const rows = (fullPart.match(/<article class="dl-row/g) || []).length;
  const frows = (featPart.match(/<article class="dl-row/g) || []).length;
  const liveN = dealsMod.liveDeals(data, Date.now()).length;
  const featN = dealsMod.featuredDeals(data, Date.now()).length;
  check('/deals/ 页渲染', h.includes('优惠库') && rows > 0, `#page-body ${h.length} 字符 / ${rows} 条`);
  check('静态完整列表条数等于数据', rows === liveN, `${rows} 行 / ${data.counts.live} 条在库`);
  check('结果区是精选', frows === featN, `${frows} 行 / 精选 ${featN} 条`);
  check('待核实不写成已核实', /待核实/.test(h) && /未经人工核对/.test(h));
  check('每屏都有来源链接', (h.match(/class="dl-src-link"/g) || []).length === rows + frows, '来源行数与条目数不一致');
  check('筛选器容器就位', h.includes('id="deals-app"') && h.includes('id="dl-results"'));
  // 挂载成功后：切换条出现、静态全量根本不在 DOM 里——两条都只在真有脚本时才该成立。
  // v3.51：全量列表挪进了 <noscript>，有脚本时浏览器不解析它，所以是「查不到」而不是「藏起来」。
  // 桩的 getElementById 会凭空造元素，所以这里查的是「有没有被创建过」。
  const mounted = await waitFor(() => {
    const t = document.getElementById('dl-views');
    return !!t && t.hidden === false && !elements.has('dl-static');
  });
  check('挂载后出现视图切换、全量列表不在 DOM 里', mounted);
  const resRows = () => (document.getElementById('dl-results').innerHTML.match(/<article class="dl-row/g) || []).length;
  const PAGE = dealsMod.DEALS_PAGE_SIZE;
  check('默认视图是精选', resRows() === featN, `${resRows()} 行 / 精选 ${featN}`);
  // 直达 ?view=all / ?view=risk：视图必须跟着地址走，不能永远停在精选
  location.search = '?view=all';
  routeFn && routeFn();
  await sleep(900);
  check('?view=all 直达全部在库（首屏一页）', resRows() === Math.min(PAGE, liveN), `${resRows()} 行 / 在库 ${liveN} / 每页 ${PAGE}`);
  check('?view=all 计数行写明总数', (document.getElementById('dl-countline').innerHTML || '').includes(String(liveN)), '计数行没有总数');
  // 「显示更多」：桩里没有真 DOM（querySelector 只认 #id），所以这里验的是「按钮和剩余条数有没有画进 HTML」；
  // 点了会不会真的接上，交给 scripts/deals-perf.mjs（真浏览器里点一次）与真浏览器套件。
  const allHTML = document.getElementById('dl-results').innerHTML;
  check(
    '全部视图给出「显示更多」和剩余条数',
    liveN > PAGE && allHTML.includes('data-more') && allHTML.includes(`还有 ${liveN - PAGE} 条`),
    `在库 ${liveN} / 每页 ${PAGE}`
  );
  location.search = '?view=risk';
  routeFn && routeFn();
  await sleep(900);
  const riskN = dealsMod.liveDeals(data, Date.now()).filter(dealsMod.isRisk).length;
  check('?view=risk 直达高风险', resRows() === Math.min(PAGE, riskN), `${resRows()} 行 / 高风险 ${riskN}`);
  // v3.66：已核实视图直达——「愿意担保核过」的完整货架，条数 = verified && !dupOf。
  const verN = dealsMod.verifiedDeals(data, Date.now()).length;
  location.search = '?view=verified';
  routeFn && routeFn();
  await sleep(900);
  check('?view=verified 直达已核实', resRows() === Math.min(PAGE, verN), `${resRows()} 行 / 已核实 ${verN}`);
  check('?view=verified 计数行写明视图名', (document.getElementById('dl-countline').innerHTML || '').includes('已核实'), '计数行没写视图名');
  location.search = '?view=bogus';
  routeFn && routeFn();
  await sleep(900);
  check('非法 ?view= 回退精选', resRows() === featN, `${resRows()} 行 / 精选 ${featN}`);
  location.search = '';
}

// 9b6. v3.55：场景 Hub。数据按需取 /assets/data/scenes.json；取不到会画「没取到」而静态页是好的。
{
  const SC = JSON.parse(readFileSync(new URL('../assets/data/scenes.json', import.meta.url), 'utf8'));
  for (const slug of ['image-pdf', 'local-ai', 'save-money']) {
    await go('/scenes/' + slug + '/');
    await waitFor(() => (document.getElementById('page-body').innerHTML || '').includes('sc-grid'));
    const h = document.getElementById('page-body').innerHTML;
    const sc = SC.scenes.find((x) => x.slug === slug);
    const n = sc.tools.length + sc.resources.length + sc.guides.length + sc.deals.length;
    check(`/scenes/${slug}/ 页渲染`, h.includes('sc-grid') && h.includes(sc.zh) && h.includes('class="lead"'), `#page-body ${h.length} 字符`);
    check(`${slug} 四栏齐全`, ['tools', 'resources', 'guides', 'deals'].every((c) => h.includes(`data-col="${c}"`)), '缺栏');
    check(`${slug} 条目数与数据一致`, (h.match(/class="sc-row"/g) || []).length === n, `${(h.match(/class="sc-row"/g) || []).length} 行 / ${n} 条`);
    check(
      `${slug} 四栏链接落点就位`,
      sc.tools.every((t) => h.includes(`href="/tools/${t.id}/"`)) &&
        sc.resources.every((r) => h.includes(`href="/resources/${r.slug}/"`)) &&
        sc.guides.every((g) => h.includes(`href="/guides/${g.slug}/"`)) &&
        h.includes('href="/deals/?view=featured"'),
      '有链接没渲染出来'
    );
  }
}

// 9b7. v3.56：/now/ 周更页。数据按需取 /assets/data/now.json；三张配额卡、四周周表与最近动作都要画出来。
{
  const NOW = JSON.parse(readFileSync(new URL('../assets/data/now.json', import.meta.url), 'utf8'));
  await go('/now/');
  await waitFor(() => (document.getElementById('page-body').innerHTML || '').includes('nw-grid'));
  const h = document.getElementById('page-body').innerHTML;
  check('/now/ 页渲染', h.includes('nw-grid') && h.includes('本周更新') && h.includes('nw-weeks'), `#page-body ${h.length} 字符`);
  check('/now/ 三张配额卡', (h.match(/class="nw-card"/g) || []).length === 3, `${(h.match(/class="nw-card"/g) || []).length} 张`);
  check('/now/ 周表四行', (h.match(/class="nw-week"/g) || []).length === NOW.weeks.length && NOW.weeks.length === 4, `${(h.match(/class="nw-week"/g) || []).length} 行`);
  check(
    '/now/ 三条更新流链接齐全',
    ['/guides/', '/deals/?view=featured', '/resources/'].every((x) => h.includes('href="' + x + '"')),
    '缺链接'
  );
  check(
    '/now/ 配额卡按数据渲染',
    h.includes(`data-metric="guides" data-done="${NOW.week.done.guides ? 1 : 0}"`) &&
      h.includes(`data-metric="deals" data-done="${NOW.week.done.deals ? 1 : 0}"`),
    '配额卡没按数据渲染'
  );
}

// 9b8. v3.57：/more/ 更多栏目。数据按需取 /assets/data/columns.json；有更新卡片 / 停更表 / 工具型三块都要画出来。
{
  const COL = JSON.parse(readFileSync(new URL('../assets/data/columns.json', import.meta.url), 'utf8'));
  await go('/more/');
  await waitFor(() => (document.getElementById('page-body').innerHTML || '').includes('cl-grid'));
  const h = document.getElementById('page-body').innerHTML;
  check('/more/ 页渲染', h.includes('cl-grid') && h.includes('更多栏目') && h.includes('cl-table'), `#page-body ${h.length} 字符`);
  check(
    '/more/ 有更新卡片数与台账一致',
    (h.match(/class="cl-card"/g) || []).length === COL.lists.fresh.length,
    `${(h.match(/class="cl-card"/g) || []).length} / ${COL.lists.fresh.length}`
  );
  check(
    '/more/ 停更表行数与台账一致（停更 + 已归档，v3.68）',
    (h.match(/class="cl-row"/g) || []).length === COL.lists.stale.length + (COL.lists.archived || []).length,
    `${(h.match(/class="cl-row"/g) || []).length} / ${COL.lists.stale.length} + ${(COL.lists.archived || []).length}`
  );
  check(
    '/more/ 工具型入口齐全',
    (h.match(/class="cl-tool"/g) || []).length === COL.lists.tool.length && COL.lists.tool.every((id) => h.includes(`data-column="${id}"`)),
    COL.lists.tool.join(',')
  );
  check('/more/ 写清栏目准入标准', h.includes('栏目准入标准') && h.includes('先有稳定内容来源'), '缺准入标准');
  const cardIds = [...h.matchAll(/class="cl-card"[^>]*data-column="([^"]+)"/g)].map((m) => m[1]);
  check('/more/ 卡片只放有更新的栏目', cardIds.join(',') === COL.lists.fresh.join(','), cardIds.join(','));
  check('/more/ 有更新卡片带日期与天数', /data-latest="\d{4}-\d{2}-\d{2}" data-days="\d+"/.test(h), '缺日期');
}

// 9c. 统一搜索：一句中文 → 「也许你要」排在最前 + 预填参数（v3.54 并入 #gsearch 面板）
await go('/');
await sleep(200);
const heroIn = document.getElementById('hero-search');
const gsHtml2 = () => document.getElementById('gsearch').innerHTML || '';
heroIn.value = '把这张图压到 200KB';
fire(heroIn, 'input');
await waitFor(() => gsHtml2().includes('也许你要'), 160);
{
  const ip = gsHtml2();
  check('统一搜索给出「也许你要」', ip.includes('也许你要') && ip.includes('图片压缩'), `${ip.length} 字符`);
  check('意图项带出预填参数', ip.includes('quality=60'), '压到 200KB → 质量 60');
  // 第一行必须是意图项，而不是被普通搜索结果淹没
  check('意图项排在最前', ip.indexOf('也许你要') >= 0 && (ip.indexOf('data-group=') < 0 || ip.indexOf('也许你要') < ip.indexOf('data-group=')), `意图@${ip.indexOf('也许你要')} 工具组@${ip.indexOf('data-group="tools"')}`);
}

// 9d. 不像句子的输入不该硬套意图（避免每次搜索都多出一行噪音）
heroIn.value = 'json';
fire(heroIn, 'input');
await sleep(300);
check('短关键词不触发意图', !gsHtml2().includes('也许你要'));
heroIn.value = '';
await go('/');

// 9e. 投稿页（v3.18）：一个入口，四类体例
// 这里只验静态渲染部分——表单与生成器在浏览器里才 import 得到（Node 解不了 /assets/ 绝对路径），
// 真实挂载由 browser-test 负责。分开验的好处是：模板链接挂了在这一层就能发现，
// 不用等到跑真浏览器那一步才知道。
await go('/submit');
const subHtml = document.getElementById('page-body').innerHTML;
check(
  '投稿页给出四类入口',
  ['su-resource', 'su-tool', 'su-guide', 'su-review'].every((k) => subHtml.includes(`id="${k}"`)) &&
    (subHtml.match(/class="su-nav"/g) || []).length === 1,
  '资源 / 工具 / 教程 / 测评'
);
// 投稿页以前标题是「推荐一个工具」，只覆盖工具一类。改了覆盖范围却留着旧标题，
// 读者点进来会以为走错了地方。
check('投稿页标题不再是「推荐一个工具」', !subHtml.includes('推荐一个工具') && subHtml.includes('<h1>投稿</h1>'));
// 三个 Issue 模板链接必须真的指向仓库，且不是占位符
const tplLinks = [...subHtml.matchAll(/github\.com\/[\w-]+\/[\w-]+\/issues\/new\?template=(\w+)\.yml/g)].map((m) => m[1]);
check('投稿页链到教程与测评模板', tplLinks.includes('guide') && tplLinks.includes('review'), tplLinks.join(' / '));
// 测评那一格必须写清「不收正文」，否则读者会以为点进去能投测评
check('测评明确声明不收正文', subHtml.includes('不收正文'));
// 资源表单的容器必须在（挂载失败时它会拿到错误态，但容器本身不能缺）
check('资源表单容器就位', subHtml.includes('id="resource-submit"'));
// v3.23：一进页面不该把所有类别要填的东西摊开。四个面板都默认 hidden，
// 且有四个「选类别」按钮——少了任何一半，要么全摊开、要么点了没反应。
check(
  '投稿页默认不展开任何一类',
  (subHtml.match(/data-panel="[a-z]+" hidden/g) || []).length === 4,
  (subHtml.match(/data-panel="[a-z]+" hidden/g) || []).length + ' 个面板默认收起'
);
check('四类各有一个可点的类别按钮', (subHtml.match(/class="su-pick"/g) || []).length === 4);

// 汇总
let pass = 0;
for (const r of results) {
  console.log(`  ${r.ok ? '✅' : '❌'} ${r.name}${r.detail ? '  (' + r.detail + ')' : ''}`);
  if (r.ok) pass++;
}
console.log(`\n${pass === results.length ? '✅' : '❌'} SPA 渲染测试 ${pass}/${results.length}`);
process.exit(pass === results.length ? 0 : 1);
