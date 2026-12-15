// ToolHub 主逻辑 v0.6：注册表 → 渲染 → hash 路由（Manifest 驱动表单）
// 新增：深色模式 / 收藏 / URL 分类状态 / 关于与提交页 / 快捷键 / 回顶
import { setProgressHandler } from '/assets/pyodide-runtime.js';
import { CHAINS, setHandoff, takeHandoff } from '/assets/pipeline.js';
import * as store from '/assets/lib/store.js';
let REGISTRY = null;
let I18N = null;
let D18N = null; // 工具详情页英文内容
// v3.22：存储统一走 store；迁移必须在任何读取之前跑完，否则裸字符串会被判成脏数据。
store.migrate();
let LANG = store.get('lang', 'zh');
// v3.53：工具目录的状态（分类/运行方式/排序/页码/别名）搬去 assets/lib/tools-page.js，
// 只在 /tools/ 页按需加载；首屏只剩这一句运行时判断。
const isLocalTool = (tool) => tool.runtime !== 'link';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const SITE = 'ToolHub · 本地执行的开源在线工具';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* ---------- 统一状态块（v3.3）----------
   空态 / 加载态 / 错误态以前各写各的（div.empty、div.msg-err 混用），
   留白、字重、语义都不一致。这里收敛成一个函数，工具页、页面不存在、
   模块加载失败都调用它，视觉与语义由 .state 一套 CSS 决定。 */
function stateHTML(kind, { title = '', detail = '', icon = '', inline = false } = {}) {
  const ic = icon || '';
  const head =
    kind === 'loading'
      ? '<span class="state-spinner" aria-hidden="true"></span>'
      : `<span class="state-icon" aria-hidden="true">${ic}</span>`;
  const t = title ? `<div class="state-title">${esc(title)}</div>` : '';
  const d = detail ? `<div class="state-detail">${esc(detail)}</div>` : '';
  const cls = 'state' + (kind === 'error' ? ' state--error' : '') + (inline ? ' state--inline' : '');
  return `<div class="${cls}" role="${kind === 'error' ? 'alert' : 'status'}">${head}${t}${d}</div>`;
}

/* ---------- i18n ---------- */
async function loadI18n() {
  if (LANG !== 'en') return;
  if (!I18N) {
    try {
      I18N = (await (await fetch('/i18n.json')).json()).en;
    } catch {
      I18N = { ui: {}, cats: {}, tasks: [], tools: {} };
    }
  }
  if (!D18N) {
    try {
      D18N = (await (await fetch('/i18n-detail.json')).json()).en;
    } catch {
      D18N = {};
    }
  }
  // 头部导航、页脚、logo 副标这些每页都有的静态文案走 data-zh / data-en 双写。
  // 英文导航统一在这里刷，任何页面进到 loadI18n 都拿得到。
  applyBilingual();
}
// UI 文案：传中文原文，英文模式取翻译
function t(zh, key) {
  if (LANG !== 'en' || !I18N) return zh;
  return (I18N.ui && I18N.ui[key]) || zh;
}
function catName(c) {
  if (LANG !== 'en' || !I18N) return c;
  return (I18N.cats && I18N.cats[c]) || c;
}
function toolMeta(tool) {
  if (LANG !== 'en' || !I18N) return { name: tool.name, desc: tool.desc };
  const ov = I18N.tools && I18N.tools[tool.id];
  return { name: (ov && ov.name) || tool.name, desc: (ov && ov.desc) || tool.desc };
}
function taskList() {
  if (LANG !== 'en' || !I18N || !I18N.tasks.length) {
    return [
      { label: '图片处理', kw: '图片' }, { label: 'PDF 与文档', kw: 'pdf' },
      { label: '编解码与加密', kw: '编码' }, { label: '调试接口', kw: 'jwt' },
      { label: '数据转换', kw: 'json' }, { label: '写文档', kw: 'markdown' },
      { label: '画图设计', kw: '颜色' }, { label: '跑代码', kw: 'python' },
    ];
  }
  return I18N.tasks;
}
async function switchLang() {
  LANG = LANG === 'en' ? 'zh' : 'en';
  store.set('lang', LANG);
  document.documentElement.lang = LANG === 'en' ? 'en' : 'zh-CN';  $('#lang-btn').textContent = LANG === 'en' ? '中文' : 'EN';
  document.title = LANG === 'en' ? 'ToolHub · Open-source tools, ready to use' : SITE;
  await loadI18n();
  applyStaticText();
  route();
}
function applyStaticText() {
  const ph = t('搜索工具…', 'searchPlaceholder');
  // 窄屏放不下括号提示，截断会在半个括号处断开，直接去掉
  const cut = Math.min(...[ph.indexOf('（'), ph.indexOf('(')].filter((i) => i > 0));
  const short = Number.isFinite(cut) ? ph.slice(0, cut).trim() : ph;
  $('#search').placeholder = window.innerWidth < 600 ? short : ph;
  $('#foot-note').innerHTML = t(
    '本地工具的数据只在你的浏览器里处理，不会上传。目录工具均为第三方开源项目，版权归各作者，来源仓库见工具卡片',
    'footerNote'
  );
  applyBilingual();
}

// 纯静态区块（快捷键帮助等）走 data-zh / data-en 双写，切语言时批量替换
function applyBilingual() {
  const en = LANG === 'en';
  document.querySelectorAll('[data-zh]').forEach((el) => {
    const v = en ? el.dataset.en : el.dataset.zh;
    if (v) el.textContent = v;
  });
  document.querySelectorAll('[data-zh-aria]').forEach((el) => {
    const v = en ? el.dataset.enAria : el.dataset.zhAria;
    if (v) el.setAttribute('aria-label', v);
  });
}
$('#lang-btn') && $('#lang-btn').addEventListener('click', switchLang);
if (LANG === 'en') {
  document.documentElement.lang = 'en';
  $('#lang-btn').textContent = '中';
  document.title = 'ToolHub · Open-source tools, ready to use';
}

/* ---------- 主题 ---------- */
/* ---------- 访问统计（v2.9 D3：多后端 + 可退出） ---------- */
// 默认 provider=none：零第三方请求；开启后也只加载一个脚本，无 cookie。
function analyticsOptedOut() {
  return store.get('no-analytics', false) === true;
}

async function initAnalytics() {
  // 断网 / 用户主动退出 / DNT：三种情况都直接返回，连配置都不读了
  if (navigator.onLine === false || analyticsOptedOut()) return;
  let cfg;
  try {
    cfg = await (await fetch('/analytics.json', { cache: 'no-store' })).json();
  } catch {
    return; // 配置缺失时静默跳过，不影响站点功能
  }
  const provider = cfg && cfg.provider;
  if (!provider || provider === 'none') return;
  if (cfg.honorDNT !== false && (navigator.doNotTrack === '1' || window.doNotTrack === '1' || navigator.msDoNotTrack === '1')) return;

  const add = (src, attrs = {}) => {
    const s = document.createElement('script');
    s.defer = true;
    s.src = src;
    s.setAttribute('data-toolhub-analytics', provider);
    for (const [k, v] of Object.entries(attrs)) s.setAttribute(k, v);
    document.head.appendChild(s);
  };

  try {
    if (provider === 'cloudflare' && cfg.token) {
      add('https://static.cloudflareinsights.com/beacon.min.js', {
        'data-cf-beacon': JSON.stringify({ token: cfg.token }),
      });
    } else if (provider === 'plausible' && cfg.domain) {
      add(cfg.scriptUrl || 'https://plausible.io/js/script.js', { 'data-domain': cfg.domain });
    } else if (provider === 'umami' && cfg.scriptUrl && cfg.token) {
      add(cfg.scriptUrl, { 'data-website-id': cfg.token });
    } else {
      return; // 配置不完整：宁可不统计，也不要发出半残请求
    }
    window.__TOOLHUB_ANALYTICS__ = provider;
  } catch {
    /* 统计失败绝不能影响工具本身 */
  }
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#14120f' : '#f4f1eb');
  const btn = $('#theme-btn');
  if (btn) btn.textContent = theme === 'dark' ? '浅色' : '深色';
}

function initTheme() {
  const saved = store.get('theme');
  const sysDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  applyTheme(saved || (sysDark ? 'dark' : 'light'));
}
$('#theme-btn') && $('#theme-btn').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  store.set('theme', next);
});
function toggleTheme() {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  store.set('theme', next);
}
initTheme();
initAnalytics();

/* ---------- 收藏 ---------- */
const favs = () => store.get('favs', []);
function toggleFav(id, btn) {
  const list = favs();
  const i = list.indexOf(id);
  if (i >= 0) list.splice(i, 1);
  else list.push(id);
  store.set('favs', list);
  btn.classList.toggle('on', i < 0);
  btn.textContent = i < 0 ? '★' : '☆';
  document.dispatchEvent(new CustomEvent('th:fav'));
}

/* ---------- 注册表 ---------- */
// 爬虫正文只留「它解决什么问题…常见问题」一段给 SPA 复用，其余交给 SPA 渲染。
let SEO_BODY = '';
const seoStatic = document.getElementById('seo-static');
if (seoStatic) {
  const html = seoStatic.innerHTML;
  const from = html.indexOf('<h2>它解决什么问题</h2>');
  const to = html.indexOf('<h2>相关阅读</h2>');
  if (from >= 0) SEO_BODY = html.slice(from, to > from ? to : undefined);
  seoStatic.remove();
}

async function loadRegistry() {
  if (REGISTRY) return REGISTRY;
  const local = await (await fetch('/tools/tools.json')).json();
  let dir = { tools: [] };
  try {
    // v3.32：取启动副本（证据字段只有构建期读，见 scripts/lib/directory-boot.mjs）。
    dir = await (await fetch('/tools/directory-boot.json')).json();
  } catch (e) {
    /* 目录可选，缺失不阻塞 */
  }
  REGISTRY = {
    ...local,
    categories: [...new Set([...local.categories, ...dir.tools.map((t) => t.category)])],
    // 目录工具保留真实运行位置（runsOn）：Ollama 要装客户端、Dify 要自部署，
    // 卡片一律写「在线直达」就是口径错误。
    tools: [...local.tools, ...dir.tools.map((t) => ({ ...t, runsOn: t.runtime, runtime: 'link' }))],
    counts: { local: local.tools.length, dir: dir.tools.length },
  };
  return REGISTRY;
}

/* ---------- 搜索别名：按需加载（v3.30，还 v3.27 欠下的那 2.1 KB） ----------
   别名（拼音全拼 / 首字母 / 英文词）不再压首屏，搬进 /tools/aliases.json；第一次「要搜」时才取，
   取完补触发一次筛选——不补的话，第一次搜拼音会先看到空结果，用户以为搜不到。 */
let ALIAS_PROMISE = null;
let ALIAS_READY = false; // 到货（含失败）就置真：空态据此区分「还没有」和「没有」
function loadAliases() {
  if (!ALIAS_PROMISE) {
    ALIAS_PROMISE = fetch('/tools/aliases.json')
      .then((r) => (r.ok ? r.json() : {}))
      .then((map) => {
        // haystack() 把结果缓存在 __hay 上，换别名必须一起清掉
        for (const t of REGISTRY ? REGISTRY.tools : []) if (map[t.id]) (t.aliases = map[t.id]), (t.__hay = null);
        ALIAS_READY = true;
        return true;
      })
      .catch(() => ((ALIAS_READY = true), false)); // 失败也置真：空态不再显示「加载中」，也别每次按键都打一轮请求
  }
  return ALIAS_PROMISE;
}
function ensureAliases() {
  if (ALIAS_PROMISE) return;
  loadAliases().then((ok) => {
    if (!ok || !REGISTRY || !RES) return;
    PALETTE.items = buildPaletteItems(REGISTRY, RES, EVALDATA);
    // 面板已经打开、并且用户抢在别名到货前敲了字：用带别名的条目重画一次，否则第一次搜拼音会显示「没有匹配」
    const el = document.getElementById('palette');
    const inp = document.getElementById('palette-input');
    if (el && el.classList.contains('show') && inp && inp.value) renderPaletteResults(inp.value);
  });
}

// v3.35：分类图标退场（分类名已在卡片元信息里）；空表保留只为 tool-page.js 入参不破。
const CAT_ICONS = {};

// 目录工具的数据边界（键名对齐 PRIVACY_KINDS）；p2p 是「东西真出了这台机器」。
const PV = { local: ['本机处理', 'privacyLocal'], p2p: ['点对点', 'privacyP2P'], upload: ['会上传', 'privacyUpload'], optional: ['看用法', 'privacyOptional'], unknown: ['未核实', 'privacyUnknown'] };
const privBadge = (x) => { const p = PV[x.privacy] || PV.unknown; return t(p[0], p[1]); };

// 目录工具的位置徽标（v3.25）：用文字与形状区分，不靠颜色；键名对齐 RUNTIME_KINDS。
const RUNS = {
  web: ['在线直达', 'badgeLink'],
  desktop: ['需安装客户端', 'badgeClient'],
  selfhost: ['需自行部署', 'badgeSelfhost'],
  cli: ['需安装命令行', 'badgeCli'],
  extension: ['编辑器扩展', 'badgeExt'],
  mobile: ['需安装 App', 'badgeMobile'],
};
// 「需 API Key」是第二个维度：Cline 装在编辑器里，但仍要你自备模型凭据。
// 压成一个徽标就会丢掉「程序在本地」这个事实。
const accessText = (x) => {
  const r = RUNS[x.runsOn] || RUNS.web;
  return t(r[0], r[1]) + (x.keyRequired ? ' · ' + t('需 API Key', 'badgeKey') : '');
};

// 让 div 之类的非交互元素变成键盘可达的「链接」（Enter / Space 触发）
function kbLink(el, handler) {
  el.onclick = handler;
  if (!el.hasAttribute('tabindex')) {
    el.tabIndex = 0;
    el.setAttribute('role', 'link');
  }
  el.addEventListener('keydown', (ev) => {
    if (ev.target !== el) return;
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      handler();
    }
  });
  return el;
}

// 只接管标了 data-spa 的站内链接。不做全站 a 拦截：外部链接、下载链接、
// target=_blank 都在同一个文档里，一个粗暴的委托很容易把不该拦的也拦掉。
function bindSpaLinks(scope) {
  $$(scope + ' a[data-spa]').forEach((el) => {
    el.onclick = (e) => {
      e.preventDefault();
      navigate(el.getAttribute('href'));
    };
  });
}

/* ---------- 命令面板（⌘K / Ctrl+K） ---------- */
let PALETTE = { items: [], idx: 0, open: false };

function buildPaletteItems(reg, res, evals) {
  const items = [];
  // 页面
  items.push({ type: '页面', name: '资源库', desc: '图标 / 字体 / 配色 / 学习资源', url: '/resources/' });
  items.push({ type: '页面', name: '工具对比', desc: '同类工具并排比较', url: '/compare/' });
  items.push({ type: '页面', name: '更新日志', desc: '看看最近改了什么', url: '/changelog/' });
  items.push({ type: '页面', name: '专题合集', desc: '按场景打包好的工具组合', url: '/topics/' });
  items.push({ type: '页面', name: '工具评测', desc: '同类工具横向实测', url: '/evaluations/' });
  // v3.50：四个顶级栏目的入口。命令面板一直是「不进导航也能到」的那条路，
  // 之前缺了 AI 中心、教程与优惠——搜「优惠」只能搜到工具，搜不到那一页。
  items.push({ type: '页面', name: 'AI 中心', desc: '能不能用、免费吗、要不要自建', url: '/ai/' });
  items.push({ type: '页面', name: '教程', desc: '按想达成的事分组，带前置与回退', url: '/guides/' });
  items.push({ type: '页面', name: '优惠雷达', desc: '先看已核实的免费额度与试用', url: '/deals/?view=featured' });
  items.push({ type: '页面', name: 'RSS 订阅', desc: '精选优惠、每周精选与新工具', url: '/feed.xml' });
  // 评测文章
  for (const ev of evals?.evaluations || []) {
    items.push({ type: '评测', name: ev.title, desc: ev.summary, url: '/evaluations/' + ev.slug + '/' });
  }
  // 工具
  for (const tool of reg.tools) {
    const m = toolMeta(tool);
    items.push({
      type: tool.runtime === 'link' ? '在线工具' : '本地工具',
      name: m.name,
      desc: m.desc,
      url: '/tools/' + tool.id + '/',
      external: false,
      keywords: (tool.tags || []).join(' ') + ' ' + tool.name + ' ' + (tool.aliases || []).join(' '),
    });
  }
  // 资源合集
  for (const c of res.collections || []) {
    items.push({ type: '资源', name: c.title, desc: c.desc, url: '/resources/' + c.slug + '/' });
  }
  return items;
}

/* ---------- 浮层兜底 ----------
   /tools/<id>/ 这类静态页是构建产物，构建滞后时会缺刚加的弹层（命令面板、快捷键帮助）。
   这里按需补齐，避免「首页有、工具页没有」这种半残状态。 */
const OVERLAY_HTML = {
  palette: `<div id="palette" role="dialog" aria-modal="true" aria-label="命令面板" aria-hidden="true">
    <div class="pal-box">
      <input id="palette-input" type="text" placeholder="搜索工具、资源、页面…" autocomplete="off" aria-label="搜索工具、资源、页面" />
      <div id="palette-results"></div>
      <div class="pal-foot">↑↓ 选择 · Enter 打开 · Esc 关闭</div>
    </div>
  </div>`,
  kbd: `<div id="kbd-help" role="dialog" aria-modal="true" aria-label="键盘快捷键" aria-hidden="true">
    <div class="kbd-box">
      <div class="kbd-head">
        <b data-zh="键盘快捷键" data-en="Keyboard shortcuts">键盘快捷键</b>
        <button type="button" class="kbd-close" id="kbd-close" aria-label="关闭快捷键帮助" data-zh-aria="关闭快捷键帮助" data-en-aria="Close shortcuts help">✕</button>
      </div>
      <table class="kbd-table"><tbody>
        <tr><td><kbd>/</kbd></td><td data-zh="聚焦搜索框" data-en="Focus the search box">聚焦搜索框</td></tr>
        <tr><td><kbd>⌘</kbd> / <kbd>Ctrl</kbd> + <kbd>K</kbd></td><td data-zh="打开命令面板（搜索工具、资源、页面）" data-en="Open the command palette (tools, resources, pages)">打开命令面板（搜索工具、资源、页面）</td></tr>
        <tr><td><kbd>j</kbd> / <kbd>k</kbd></td><td data-zh="在工具箱工具列表中向下 / 向上移动选中项" data-en="Move the selection down / up in the tool grid">在工具箱工具列表中向下 / 向上移动选中项</td></tr>
        <tr><td><kbd>Enter</kbd></td><td data-zh="打开当前选中的工具" data-en="Open the selected tool">打开当前选中的工具</td></tr>
        <tr><td><kbd>g</kbd> <kbd>h</kbd></td><td data-zh="回到首页" data-en="Go back home">回到首页</td></tr>
        <tr><td><kbd>⌘</kbd> / <kbd>Ctrl</kbd> + <kbd>Enter</kbd></td><td data-zh="在工具表单里运行（多行输入框内）" data-en="Run from inside a multi-line field">在工具表单里运行（多行输入框内）</td></tr>
        <tr><td><kbd>t</kbd></td><td data-zh="切换浅色 / 深色主题" data-en="Toggle light / dark theme">切换浅色 / 深色主题</td></tr>
        <tr><td><kbd>Esc</kbd></td><td data-zh="关闭弹层、清空搜索、取消选中" data-en="Close overlays, clear search, drop selection">关闭弹层、清空搜索、取消选中</td></tr>
        <tr><td><kbd>?</kbd></td><td data-zh="打开这个帮助面板" data-en="Open this help panel">打开这个帮助面板</td></tr>
      </tbody></table>
      <p class="kbd-note" data-zh="全部功能都能用键盘完成：搜索 → 进入工具 → 填参数 → 运行 → 复制结果。" data-en="Everything works from the keyboard: search → open a tool → fill in the form → run → copy the result.">全部功能都能用键盘完成：搜索 → 进入工具 → 填参数 → 运行 → 复制结果。</p>
    </div>
  </div>`,
};
function ensureOverlays() {
  const add = (id, html) => {
    if (document.getElementById(id)) return;
    const wrap = document.createElement('div');
    wrap.innerHTML = html;
    document.body.appendChild(wrap.firstElementChild);
  };
  add('palette', OVERLAY_HTML.palette);
  add('kbd-help', OVERLAY_HTML.kbd);
}

/* 意图解析模块按需加载：只有真的打开命令面板 / 在搜索框回车时才拉 6KB 规则表 */
let INTENT_MOD = null;
let INTENT_PROMISE = null;
let INTENT_RETRY_DONE = false;
function ensureIntent() {
  if (!INTENT_PROMISE)
    INTENT_PROMISE = import('/assets/lib/intent.js')
      .then((m) => (INTENT_MOD = m))
      .catch(() => null);
  return INTENT_PROMISE;
}

function openPalette() {
  const el = document.getElementById('palette');
  if (!el) return;
  ensureAliases(); // 面板搜的是全站条目，同样吃别名
  el.classList.add('show');
  el.setAttribute('aria-hidden', 'false'); // 面板可见后必须对辅助技术开放
  PALETTE.open = true;
  const input = el.querySelector('#palette-input');
  input.value = '';
  PALETTE.idx = 0;
  renderPaletteResults('');
  ensureIntent().then(() => renderPaletteResults(input.value)); // 规则表就绪后补一次
  ensureGuides().then(() => renderPaletteResults(input.value)); // 教程索引同理
  setTimeout(() => input.focus(), 30);
}

function closePalette() {
  const el = document.getElementById('palette');
  if (!el) return;
  el.classList.remove('show');
  el.setAttribute('aria-hidden', 'true');
  PALETTE.open = false;
}

/* 教程条目（v3.34）：面板此前只收工具/资源/页面/评测，16 篇教程一条都搜不到——
   导航里有「教程」，搜索里却没有，读者只能猜。
   按需取：不打开面板就不下载；到货后补一次渲染（与规则表同一套做法）。 */
let GUIDE_PALETTE = null;
let GUIDE_PROMISE = null;
function ensureGuides() {
  if (GUIDE_PALETTE) return Promise.resolve(GUIDE_PALETTE);
  if (!GUIDE_PROMISE) {
    GUIDE_PROMISE = fetch('/guides/index.json')
      .then((r) => (r.ok ? r.json() : { guides: [] }))
      .then(
        (j) =>
          (GUIDE_PALETTE = (j.guides || []).map((g) => ({
            type: '教程',
            name: g.title,
            desc: g.tagline,
            keywords: g.title + ' ' + g.tagline + ' ' + (g.category || ''),
            url: '/guides/' + g.slug + '/',
          })))
      )
      .catch(() => (GUIDE_PALETTE = []));
  }
  return GUIDE_PROMISE;
}

function paletteScore(x, kw) {
  const name = (x.name || '').toLowerCase();
  let s = 0;
  if (name.includes(kw)) s += name.startsWith(kw) ? 100 : 60;
  if ((x.keywords || '').toLowerCase().includes(kw)) s += 40;
  if ((x.desc || '').toLowerCase().includes(kw)) s += 10;
  return s;
}

function renderPaletteResults(q) {
  const kw = (q || '').trim().toLowerCase();
  const pool = GUIDE_PALETTE ? PALETTE.items.concat(GUIDE_PALETTE) : PALETTE.items;
  const list = pool
    .map((x) => [x, kw ? paletteScore(x, kw) : 1])
    .filter(([, s]) => s > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([x]) => x);

  // 自然语言意图（v3.0 E4）：像句子的输入优先给一条「也许你要」
  let intentItem = null;
  const sentence = kw.length >= 4 && /[\u4e00-\u9fa5]/.test(kw);
  if (!INTENT_MOD && sentence && !INTENT_RETRY_DONE) {
    // 规则表还在路上：先给普通结果，到货后自动补一条「也许你要」。
    // 用一次性开关避免加载失败时反复自我触发。
    INTENT_RETRY_DONE = true;
    ensureIntent().then(() => renderPaletteResults(q));
  }
  if (INTENT_MOD && sentence) {
    const hit = INTENT_MOD.parseIntent(kw);
    if (hit) {
      const reg = REGISTRY && REGISTRY.tools.find((x) => x.id === hit.id);
      // 只推荐确实存在的本地工具，避免规则表与工具列表脱节
      if (reg && reg.runtime !== 'link') {
        const p = Object.entries(hit.params || {})
          .map(([k, v]) => `${k}=${v}`)
          .join(' · ');
        intentItem = {
          type: '也许你要',
          name: toolMeta(reg).name,
          desc: (p ? p + ' · ' : '') + '识别自「' + hit.matched.slice(0, 18) + '」',
          url: INTENT_MOD.intentUrl(hit),
        };
      }
    }
  }
  if (intentItem) list.unshift(intentItem);

  PALETTE.filtered = list;
  PALETTE.idx = Math.min(PALETTE.idx, Math.max(0, list.length - 1));
  const box = document.getElementById('palette-results');
  box.innerHTML = list.length
    ? list
        .map(
          (x, i) => `<div class="pal-item ${i === PALETTE.idx ? 'active' : ''}" data-i="${i}">
            <span class="pal-type">${x.type}</span>
            <span class="pal-name">${x.name}</span>
            <span class="pal-desc">${x.desc || ''}</span>
          </div>`
        )
        .join('')
    : '<div class="pal-empty">没有匹配项</div>';
  box.querySelectorAll('.pal-item').forEach((el) => {
    el.onmouseenter = () => {
      PALETTE.idx = Number(el.dataset.i);
      box.querySelectorAll('.pal-item').forEach((p) => p.classList.toggle('active', p === el));
    };
    el.onclick = () => goPalette(Number(el.dataset.i));
  });
}

function goPalette(i) {
  const target = (PALETTE.filtered || [])[i];
  if (!target) return;
  closePalette();
  // v3.50：RSS 这类非页面地址不能走 SPA 路由——pushState 之后 route() 认不出它，
  // 会把读者送回首页。交给浏览器直接取。
  if (/\.(xml|json|txt)$/.test(target.url)) {
    location.href = target.url;
    return;
  }
  navigate(target.url);
}

function initPalette() {
  const el = document.getElementById('palette');
  if (!el) return;
  const input = el.querySelector('#palette-input');
  input.addEventListener('input', () => renderPaletteResults(input.value));
  input.addEventListener('keydown', (e) => {
    const list = PALETTE.filtered || [];
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      PALETTE.idx = Math.min(list.length - 1, PALETTE.idx + 1);
      renderPaletteResults(input.value);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      PALETTE.idx = Math.max(0, PALETTE.idx - 1);
      renderPaletteResults(input.value);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      goPalette(PALETTE.idx);
    } else if (e.key === 'Escape') {
      closePalette();
    }
  });
  el.addEventListener('click', (e) => {
    if (e.target === el) closePalette();
  });
}

/* ---------- 快捷键帮助面板 ---------- */
let KBD_OPEN = false;
let kbdReturnFocus = null;
function openKbdHelp() {
  const el = $('#kbd-help');
  if (!el) return;
  kbdReturnFocus = document.activeElement;
  el.classList.add('show');
  el.setAttribute('aria-hidden', 'false');
  KBD_OPEN = true;
  const close = el.querySelector('#kbd-close');
  if (close) close.focus();
}
function closeKbdHelp() {
  const el = $('#kbd-help');
  if (!el) return;
  el.classList.remove('show');
  el.setAttribute('aria-hidden', 'true');
  KBD_OPEN = false;
  if (kbdReturnFocus && kbdReturnFocus.focus) kbdReturnFocus.focus();
  kbdReturnFocus = null;
}
function initKbdHelp() {
  const el = $('#kbd-help');
  if (!el) return;
  const closeBtn = el.querySelector('#kbd-close');
  if (closeBtn) closeBtn.onclick = closeKbdHelp;
  el.onclick = (e) => {
    if (e.target === el) closeKbdHelp();
  };
  const btn = $('#kbd-btn');
  if (btn) btn.onclick = openKbdHelp;
}

/* ---------- 全局快捷键：j/k 选卡、Enter 打开、t 主题、g h 回首页、? 帮助 ---------- */
// 输入状态下一律不拦截，避免抢走打字；弹层打开时只放行 Esc。
function isTyping(el) {
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable === true;
}
let gPending = 0;
document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;

  if (KBD_OPEN) {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeKbdHelp();
    }
    return;
  }
  if (PALETTE.open || isTyping(e.target)) return;

  if (e.key === '?') {
    e.preventDefault();
    openKbdHelp();
    return;
  }
  if (e.key === 't') {
    e.preventDefault();
    toggleTheme();
    return;
  }
  if (e.key === 'g') {
    gPending = Date.now();
    return;
  }
  if (e.key === 'h' && gPending && Date.now() - gPending < 1200) {
    gPending = 0;
    e.preventDefault();
    if (location.pathname !== '/') navigate('/');
    else window.scrollTo({ top: 0, behavior: 'smooth' });
  }
});

let EVALDATA = null;
async function loadEvaluations() {
  if (EVALDATA) return EVALDATA;
  try {
    EVALDATA = await (await fetch('/evaluations.json')).json();
  } catch {
    EVALDATA = { evaluations: [] };
  }
  return EVALDATA;
}
// 资源库数据：入口卡与命令面板都要用，留在主模块（渲染在 content-pages.js）。
let RES = null;
async function loadResources() {
  if (RES) return RES;
  try {
    RES = await (await fetch('/resources.json')).json();
  } catch {
    RES = { collections: [], groups: [], policy: '' };
  }
  return RES;
}

/* 内容页渲染已搬到 assets/content-pages.js（v3.13 按需加载）：
   专题、评测、资源库、分类、更新日志。这里只留一个统一入口 openContent。
   搬走的理由是体积：这五类页面占了近 400 行，首页一个都不渲染，
   但每个访客都要下载并解析它们——首屏脚本因此从 31.2 降到约 27 KB。 */
let CONTENT_PAGES = null;
async function openContent(kind, arg) {
  if (!CONTENT_PAGES) {
    try {
      CONTENT_PAGES = (await import('/assets/content-pages.js')).bindContentPages({
        $, $, esc, t, catName, toolMeta, CAT_ICONS, isLocalTool, stateHTML, kbLink, navigate,
        bindSpaLinks, setView, renderNavActive, loadI18n, loadRegistry, loadResources,
        loadEvaluations, SITE, ensureCss, store, toggleFav, favs, usageMap, recentIds, taskList,
      });
    } catch (e) {
      // 模块取不到（老版本缓存 / 网络断）时给出明确提示，不要留白屏
      $('#page-body').innerHTML = stateHTML('error', { title: '内容模块加载失败', detail: e.message });
      return;
    }
  }
  const fn = CONTENT_PAGES[kind];
  if (fn) return fn(arg);
}

/* ---------- 工具教程（长尾正文：步骤 + 常见错误） ---------- */
let ARTICLES = null;
async function loadArticles() {
  if (ARTICLES) return ARTICLES;
  try {
    ARTICLES = await (await fetch('/articles.json')).json();
  } catch {
    ARTICLES = {};
  }
  return ARTICLES;
}
// 教程正文按 id 拆成单篇按需取（整份 44 KB，单篇平均 1.2 KB）；
// 取不到（老部署 / 新工具还没文章）就退回整份。
const ARTICLE_CACHE = new Map();
async function loadArticle(id) {
  if (!id) return null;
  if (ARTICLE_CACHE.has(id)) return ARTICLE_CACHE.get(id);
  let art = null;
  try {
    const r = await fetch('/articles/' + id + '.json');
    if (r.ok) art = await r.json();
  } catch {
    art = null;
  }
  if (!art) art = (await loadArticles())[id] || null;
  ARTICLE_CACHE.set(id, art);
  return art;
}

/* ---------- 工具对比 ---------- */
const cmpList = () => store.get('compare', []);
const cmpSet = (ids) => store.set('compare', ids.slice(0, 4));

function toggleCompare(id) {
  const list = cmpList();
  const i = list.indexOf(id);
  if (i >= 0) list.splice(i, 1);
  else {
    if (list.length >= 4) {
      alert(t('最多同时对比 4 个工具', 'cmpMax'));
      return;
    }
    list.push(id);
  }
  cmpSet(list);
  renderCompareBar();
  // 同步按钮状态
  const btn = document.getElementById('cmp-btn');
  if (btn) {
    const on = list.includes(id);
    btn.textContent = on ? '已加入对比' : '加入对比';
    btn.classList.toggle('on', on);
  }
}

function renderCompareBar() {
  const bar = document.getElementById('cmp-bar');
  if (!bar) return;
  const list = cmpList();
  const tools = REGISTRY ? REGISTRY.tools.filter((x) => list.includes(x.id)) : [];
  if (!tools.length) {
    bar.classList.remove('show');
    return;
  }
  bar.classList.add('show');
  bar.innerHTML = `
    <div class="cmp-bar-inner">
      <span class="cmp-bar-label">⇄ ${t('已选', 'cmpSelected')} ${tools.length} ${t('个工具', 'cmpUnit')}</span>
      <span class="cmp-bar-names">${tools.map((x) => toolMeta(x).name).join(' · ')}</span>
      <button class="btn" id="cmp-go">${t('开始对比', 'cmpGo')}</button>
      <button class="btn ghost" id="cmp-clear">${t('清空', 'cmpClear')}</button>
    </div>`;
  bar.querySelector('#cmp-go').onclick = () => navigate('/compare/');
  bar.querySelector('#cmp-clear').onclick = () => {
    cmpSet([]);
    renderCompareBar();
  };
}

// 读取本地工具的输入定义（用于对比表）
const manifestCache = new Map();
async function getManifest(id) {
  if (manifestCache.has(id)) return manifestCache.get(id);
  try {
    const mod = await import(`/tools/${id}/run.js`);
    manifestCache.set(id, mod.manifest);
    return mod.manifest;
  } catch {
    manifestCache.set(id, null);
    return null;
  }
}

const INPUT_LABEL = { text: '单行文本', textarea: '多行文本', number: '数字', select: '选项', range: '滑杆', file: '文件上传' };

async function openCompare(queryIds) {
  const reg = await loadRegistry();
  await loadI18n();
  let ids = queryIds && queryIds.length ? queryIds : cmpList();
  ids = ids.filter((id) => reg.tools.some((x) => x.id === id)).slice(0, 4);
  // 没选够就默认给 3 个同类可比工具（图片类）
  if (!ids.length) {
    ids = ['image-compress', 'squoosh', 'image-resize'];
  }
  const picked = ids.map((id) => reg.tools.find((x) => x.id === id));

  setView('page');
  document.title = `${t('工具对比', 'cmpTitle')} · ${SITE}`;
  renderNavActive('/compare');
  ensureCss(PAGE_CSS.compare); // 对比页样式自 v3.16 起按需加载，不等它也能画，但别漏

  const manifests = await Promise.all(picked.map((x) => (x.runtime === 'link' ? null : getManifest(x.id))));

  const row = (label, fn) =>
    `<tr><th>${label}</th>${picked
      .map((x, i) => {
        const m = manifests[i];
        const v = fn(x, m, i);
        return `<td class="${v && v.cls ? v.cls : ''}">${v && v.text !== undefined ? v.text : v}</td>`;
      })
      .join('')}</tr>`;

  const table = `
    <table class="cmp-table cmp-page-table">
      <thead><tr><th></th>${picked
        .map((x) => `<th><div class="cmp-head">${CAT_ICONS[x.category] || ''} ${toolMeta(x).name}</div></th>`)
        .join('')}</tr></thead>
      <tbody>
        ${row(t('运行方式', 'cmpRuntime'), (x) =>
          x.runtime === 'link'
            ? { text: t('第三方官网', 'cmpThirdParty'), cls: 'no' }
            : { text: x.runtime === 'pyodide' ? 'Python (WASM)' : t('浏览器内执行', 'cmpInBrowser'), cls: 'yes' }
        )}
        ${row(t('数据流向', 'cmpData'), (x) =>
          x.runtime === 'link'
            ? { text: t('由第三方处理', 'cmpDataThird'), cls: 'no' }
            : { text: t('不上传，留在本机', 'cmpDataLocal'), cls: 'yes' }
        )}
        ${row(t('离线可用', 'cmpOffline'), (x) => (x.runtime === 'link' ? { text: t('否', 'cmpNo'), cls: 'no' } : { text: t('是', 'cmpYes'), cls: 'yes' }))}
        ${row(t('是否需要注册', 'cmpSignup'), (x) =>
          x.runtime === 'link' ? t('以官网为准', 'cmpDepends') : { text: t('不需要', 'cmpNoSignup'), cls: 'yes' }
        )}
        ${row(t('输入形式', 'cmpInput'), (x, m) => (m && m.inputs ? [...new Set(m.inputs.map((i) => INPUT_LABEL[i.type] || i.type))].join('、') : '—'))}
        ${row(t('主要输出', 'cmpOutput'), (x, m) => (m ? (m.outputHint || t('处理结果 / 可下载文件', 'cmpOutputDefault')) : '—'))}
        ${row(t('开源协议', 'cmpLicense'), (x) => x.license || '—')}
        ${row(t('来源', 'cmpSource'), (x) => (x.runtime === 'link' ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.source)} ↗</a>` : esc(x.source)))}
        ${row(t('分类', 'cmpCategory'), (x) => catName(x.category))}
        ${row(t('打开', 'cmpOpen'), (x) =>
          x.runtime === 'link'
            ? `<a class="cmp-link" href="${esc(x.url)}" target="_blank" rel="noopener">${t('访问官网', 'cmpVisit')} ↗</a>`
            : `<a class="cmp-link" href="/tools/${x.id}/">${t('打开工具', 'cmpOpenTool')} →</a>`
        )}
      </tbody>
    </table>`;

  const options = reg.tools
    .map((x) => `<option value="${x.id}">${catName(x.category)} · ${toolMeta(x).name}</option>`)
    .join('');
  const pickers = [0, 1, 2, 3]
    .map(
      (i) => `<select class="cmp-pick" data-i="${i}">
        <option value="">${i < 2 ? t('选择工具…', 'cmpPick') : t('（可选）', 'cmpOptional')}</option>
        ${options}
      </select>`
    )
    .join('');

  $('#page-body').innerHTML = `
    <div class="page" style="max-width:1000px">
      <h1>⇄ ${t('工具对比', 'cmpTitle')}</h1>
      <p class="lead">${t('把同类工具放在一起看：数据是否上传、能否离线、是否需要注册、协议与来源。最多同时对比 4 个。', 'cmpLead')}</p>
      <div class="cmp-pickers">${pickers}</div>
      <div id="cmp-table-wrap">${table}</div>
      <p class="cmp-tip">${t('提示：目录工具的运行与数据处理发生在第三方官网，本站只做整理与推荐。', 'cmpTip')}</p>
    </div>`;

  // 初始化选择器
  $$('.cmp-pick').forEach((sel, i) => {
    sel.value = ids[i] || '';
    sel.onchange = () => {
      const next = $$('.cmp-pick').map((s) => s.value).filter(Boolean);
      const uniq = [...new Set(next)];
      navigate('/compare/?ids=' + uniq.join(','), true);
    };
  });
}

/* ---------- 最近使用 / 本地使用统计 ---------- */
function recentIds() {
  return store.get('recent', []);
}
function pushRecent(id) {
  const list = recentIds().filter((x) => x !== id);
  list.unshift(id);
  store.set('recent', list.slice(0, 8));
}
// 使用计数：仅存本机 localStorage，不上报任何服务器
function usageMap() {
  return store.get('usage', {});
}
function pushUsage(id) {
  const m = usageMap();
  m[id] = (m[id] || 0) + 1;
  store.set('usage', m);
}
let HOMEVIEW = null;
// 首页（v3.53）：8 个模块的 HTML 由构建期写进 index.html；从别的页面 SPA 回首页时容器是空的，
// 这里取 /assets/data/home.json 再调同一个 homeSections() 重画——输出与静态页逐字相同。
async function renderHome() {
  const reg = await loadRegistry();
  await loadI18n();
  applyStaticText();
  setView('home');
  document.title = LANG === 'en' ? 'ToolHub · Local-first open-source tools' : SITE;
  $('#foot-count').textContent =
    LANG === 'en'
      ? `${reg.counts.local + reg.counts.dir} ${t('tools curated', 'footerCount')}`
      : `已收录 ${reg.counts.local + reg.counts.dir} 个工具`;
  renderNavActive('/');
  const res = await loadResources();
  const evals = await loadEvaluations();
  PALETTE.items = buildPaletteItems(reg, res, evals);
  const stat = document.getElementById('home-hero-stats');
  if (stat && !stat.firstElementChild) {
    try {
      const [d, m] = await Promise.all([
        fetch('/assets/data/home.json').then((r) => r.json()),
        HOMEVIEW || (HOMEVIEW = import('/assets/lib/home-view.js')),
      ]);
      const sec = m.homeSections(d);
      Object.keys(sec).forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.innerHTML = sec[id];
      });
    } catch (e) {
      /* 数据或模块没取到：保留空容器，不阻塞首页其余交互 */
    }
  }
  bindSpaLinks('#view-home');
  applyBilingual();
  renderCompareBar();
}

// 视图切换：三块显示一块，并写 body[data-view]（首页靠它收起头部搜索框）。
function setView(name) {
  document.body.dataset.view = name;
  ['home', 'tool', 'page'].forEach((v) => {
    const el = document.getElementById('view-' + v);
    if (el) el.style.display = v === name ? '' : 'none';
  });
}

// 导航高亮（按路径）。v3.50 导航是「AI / 教程 / 资源 / 优惠 / 工具箱 / 测评」；
// /workflows、/compare、/categories 仍能访问，归到最接近的一栏，别让读者进去看到导航空白。
function renderNavActive(path) {
  const map = {
    '/': 'tools',
    '/tools': 'tools',
    '/categories': 'tools',
    '/resources': 'resources',
    '/guides': 'guides',
    '/deals': 'deals',
    '/ai': 'ai',
    '/ai/matrix': 'ai',
    '/ai/where': 'ai',
    '/ai/cost': 'ai',
    '/ai/how': 'ai',
    '/evaluations': 'evaluations',
    '/compare': 'evaluations',
    '/picks': 'deals',
    '/workflows': 'tools',
  };
  const key = map[path] || '';
  $$('#main-nav a').forEach((a) => a.classList.toggle('active', a.dataset.nav === key));
}

/* ---------- 工具页（v3.3 拆为独立模块，按需加载） ----------
   工具页含表单渲染、结果区、分享/草稿/加密分享，只有 /tools/* 用到。
   拆出去后首页不为它付字节；依赖由这里注入，避免主模块与子模块循环引用。 */
async function openTool(id) {
  // v3.36：埋点按需加载，模块已在缓存里时就是一个微任务；失败静默，不影响打开工具。
  import('/assets/lib/beacon.js').then((m) => m.track('tool_open')).catch(() => {});
  let m;
  try {
    m = await import('/assets/tool-page.js');
  } catch (e) {
    $('#tool-body').innerHTML = stateHTML('error', { title: '工具模块加载失败', detail: e.message });
    return;
  }
  m.bindToolPage({
    $, $$, esc, t, toolMeta, catName, navigate, loadRegistry, loadI18n, loadArticles, loadArticle,
    kbLink, pushRecent, usageMap, pushUsage, cmpList, toggleCompare, CAT_ICONS, SITE, renderNavActive,
    getRegistry: () => REGISTRY,
    getLang: () => LANG,
    getD18N: () => D18N,
    getSeoBody: () => SEO_BODY,
    stateHTML,
    CHAINS, setHandoff, takeHandoff, setProgressHandler,
    ensureCss,
    // v3.25：外链详情页也复用首页那两枚徽标，说清「跑在哪 / 提示词去哪」，
    // 否则静态页与 SPA 视图会各写一套，迟早分叉
    privBadge, accessText,
  });
  return m.openTool(id);
}

/* ---------- 按需样式表（v3.3 起，v3.5 扩到工具页） ----------
   批量 / 离线 / 提交三页 + 工具页的样式都已从 style.css 拆出。静态页自带 <link>；
   SPA 内跳转时由这里补一份，避免「路由过来了但样式没加载」。
   返回 Promise：内容页的样式少几处不影响用，调用方 fire-and-forget；
   工具页要等它到位再画，否则会闪一下没有样式的裸结构。 */
const LOADED_CSS = new Map();
function ensureCss(href) {
  const hit = LOADED_CSS.get(href);
  if (hit) return hit;
  if (document.querySelector(`link[rel="stylesheet"][href="${href}"]`)) {
    const done = Promise.resolve();
    LOADED_CSS.set(href, done);
    return done;
  }
  const pending = new Promise((resolve) => {
    const l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = href;
    // 加载失败也要放行：少几处样式，总比整页卡住打不开强
    l.onload = resolve;
    l.onerror = resolve;
    document.head.appendChild(l);
  });
  LOADED_CSS.set(href, pending);
  return pending;
}
const PAGE_CSS = {
  tools: '/assets/style.tools.css',
  ai: '/assets/style.ai.css',
  // v3.44：四个 AI 子页共用一片 CSS；键要逐个写，否则直达没样式。
  'ai-matrix': '/assets/style.ai.css',
  'ai-where': '/assets/style.ai.css',
  'ai-cost': '/assets/style.ai.css',
  'ai-how': '/assets/style.ai.css',
  picks: '/assets/style.picks.css',
  // v3.48：免费额度地图。行式列表与精选同形，但「四项代价」标签行只在这一页用。
  deals: '/assets/style.deals.css',
  batch: '/assets/style.batch.css',
  my: '/assets/style.my.css',
  offline: '/assets/style.offline.css',
  submit: '/assets/style.submit.css',
  compare: '/assets/style.compare.css',
  workflows: '/assets/style.workflows.css',
};

// v3.32：页面型路由搬到 open-page.js，首屏只留薄壳。
function openPage(name) {
  // v3.50：页面型路由自己不打高亮，导航就会在 /deals/、/ai/ 上「一片空白」——
  // 按真实路径补一次高亮，与 content-pages 那边一致。
  renderNavActive(location.pathname.replace(/\/+$/, '') || '/');
  return import('/assets/open-page.js')
    .then((m) =>
      m.openPage(name, { loadRegistry, loadI18n, store, SITE, $, setView, stateHTML, loadResources, analyticsOptedOut, ensureCss, PAGE_CSS })
    )
    .catch((e) => {
      setView('page');
      $('#page-body').innerHTML = stateHTML('error', { title: '页面加载失败', detail: e.message });
    });
}

/* ---------- 路由（History API，SEO 友好；兼容旧 #/ 链接）---------- */
function navigate(path, replace = false) {
  if (replace) history.replaceState({}, '', path);
  else history.pushState({}, '', path);
  window.scrollTo({ top: 0, behavior: 'instant' });
  route();
}

function route() {
  // v3.34：教程分类锚点（#gcat-*）交给浏览器滚动，不重渲染。
  // 不加这一句，点一下分类就触发 hashchange → route() → 整页重画，人正好被送回页首。
  if (location.hash.startsWith('#gcat-')) return;
  // 旧 hash 链接自动跳转到新路径
  if (location.hash.startsWith('#/')) {
    const oldTool = location.hash.match(/^#\/tool\/([\w-]+)/);
    const oldPage = location.hash.match(/^#\/(about|submit|feedback)/);
    if (oldTool) return navigate('/tools/' + oldTool[1] + '/', true);
    if (oldPage) return navigate('/' + oldPage[1] + '/', true);
    return navigate('/', true);
  }
  const p = location.pathname.replace(/\/+$/, '') || '/';
  if (p === '/') {
    // v3.53：/?q= 是首页 SearchAction 的落点；首页不再有工具网格，转给工具箱页真筛（q 参数保留）。
    const q = (new URLSearchParams(location.search).get('q') || '').trim();
    if (q) return navigate('/tools/?q=' + encodeURIComponent(q), true);
    return renderHome();
  }
  const tool = p.match(/^\/tools\/([\w-]+)$/);
  if (tool) return openTool(tool[1]);
  // /tools 是全部工具清单页（v3.14）。它是导航「工具」与首页入口卡的落地页，
  // 跟上面那条详情页正则不冲突：详情页必须带 id。
  if (p === '/tools') return openContent('tools');
  if (p === '/categories') return openContent('categories');
  const catSlug = p.match(/^\/categories\/([\w-]+)$/);
  if (catSlug) return openContent('category', catSlug[1]);
  // 折腾指南（v3.15）：第三层内容，和「点开即用」的工具清单分开
  if (p === '/guides') return openContent('guides');
  const guideSlug = p.match(/^\/guides\/([\w-]+)$/);
  if (guideSlug) return openContent('guide', guideSlug[1]);
  if (p === '/changelog') return openContent('changelog');
  if (p === '/evaluations') return openContent('evaluations');
  const evalSlug = p.match(/^\/evaluations\/([\w-]+)$/);
  if (evalSlug) return openContent('evaluation', evalSlug[1]);
  if (p === '/topics') return openContent('topics');
  const topicSlug = p.match(/^\/topics\/([\w-]+)$/);
  if (topicSlug) return openContent('topic', topicSlug[1]);
  if (p === '/resources') return openContent('resources');
  const resSlug = p.match(/^\/resources\/([\w-]+)$/);
  if (resSlug) return openContent('resource', resSlug[1]);
  if (p === '/compare') {
    const ids = new URLSearchParams(location.search).get('ids');
    return openCompare(ids ? ids.split(',').filter(Boolean) : null);
  }
  // v3.43–44：/ai/ 的子页先于下面那条单段路由判断（否则会被兜底成首页）
  const aiSub = p.match(/^\/ai\/(matrix|where|cost|how)$/);
  if (aiSub) return openPage('ai-' + aiSub[1]);
  const page = p.match(/^\/(about|submit|feedback|privacy|batch|offline|my|workflows|ai|picks|deals)$/);
  if (page) return openPage(page[1]);
  return renderHome();
}

// /tools/ 之外的页面没有工具网格：顶栏搜索回车直接去工具箱筛；/tools/ 上的输入由 tools-page.js 接管。
$('#search').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && REGISTRY && !document.getElementById('grid')) {
    const q = $('#search').value.trim();
    navigate('/tools/' + (q ? '?q=' + encodeURIComponent(q) : ''));
  }
});
// 头部输入框收起后，这里换成「打开命令面板」——它搜全站。
$('#search-open').onclick = () => openPalette();
$('#home-btn').onclick = () => navigate('/');
// role="link" 的 div 需要手动响应键盘激活
$('#home-btn').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    navigate('/');
  }
});
$('#crumb').onclick = () => navigate('/');
$('#page-crumb').onclick = () => navigate('/');
window.addEventListener('popstate', route);
window.addEventListener('hashchange', route);

// 快捷键：/ 聚焦搜索，Esc 清空
document.addEventListener('keydown', (e) => {
  if (e.key === '/' && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'TEXTAREA') {
    e.preventDefault();
    // 首页头部输入框是隐藏的，聚焦它等于丢进虚空——要落到 hero 框上。
    const target = document.body.dataset.view === 'home' ? $('#hero-search') : $('#search');
    if (target && target.offsetParent !== null) target.focus();
    else openPalette();
  }
  if (e.key === 'Escape' && (document.activeElement === $('#search') || document.activeElement === $('#hero-search'))) {
    // 首页大框会镜像进 #search；清空后发一次 input，让当前所在页的监听方（home 的直达条 / 工具箱网格）自己复位
    const heroActive = document.activeElement === $('#hero-search');
    ['#search', '#hero-search'].forEach((q) => { const el = $(q); if (el) el.value = ''; });
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    const src = heroActive ? $('#hero-search') : $('#search');
    if (src && REGISTRY) src.dispatchEvent(new Event('input'));
  }
});

// 回到顶部
const toTop = $('#to-top');
window.addEventListener('scroll', () => {
  toTop.classList.toggle('show', window.scrollY > 480);
});
toTop.onclick = () => window.scrollTo({ top: 0, behavior: 'smooth' });

// 嵌入模式（?embed=1）：只保留工具本体
if (new URLSearchParams(location.search).get('embed') === '1') {
  document.body.classList.add('embed-mode');
}

// 命令面板与 hero 搜索
ensureOverlays();
initPalette();
initKbdHelp();

/* ---------- 拖进来就能用（v3.1） ----------
   模块按需加载：首屏不该为一个「可能用不到」的拖放浮层付字节。
   空闲时预热一次；如果用户拖拽时还没到货，import 完成后仍然能接住这次拖拽
   （drop.js 的 dragover 会在模块就绪后补显浮层）。 */
let DROP_PROMISE = null;
function ensureDrop() {
  if (!DROP_PROMISE) {
    DROP_PROMISE = import('/assets/drop.js')
      .then((m) => {
        m.initDropRoute({
          getTools: async () => (await loadRegistry()).tools,
          onPick: (id, files) => {
            // 同一个 File 对象在 SPA 内直接接力，不读盘、不上传、不转存
            setHandoff({ from: 'drop', files: files.map((f) => ({ name: f.name, blob: f })), text: '' });
            navigate('/tools/' + id + '/');
          },
        });
        return m;
      })
      .catch(() => null);
  }
  return DROP_PROMISE;
}
window.addEventListener(
  'dragenter',
  (e) => {
    const types = e.dataTransfer && e.dataTransfer.types ? Array.from(e.dataTransfer.types) : [];
    if (types.includes('Files')) ensureDrop();
  },
  true
);
if ('requestIdleCallback' in window) requestIdleCallback(() => ensureDrop(), { timeout: 4000 });
else setTimeout(() => ensureDrop(), 2500);

/* ---------- 粘贴即问（v3.1） ----------
   往搜索框里粘一段 JSON / JWT / CSV，不要把它塞进搜索框当关键词，
   而是直接给一条「这看起来是什么，去哪个工具」。 */
let ROUTE_MOD = null;
function ensureRoute() {
  if (!ROUTE_MOD) {
    ROUTE_MOD = import('/assets/lib/drop-route.js').catch(() => null);
  }
  return ROUTE_MOD;
}

function bindPasteRoute(input, host) {
  if (!input || !host) return;
  input.addEventListener('paste', async (e) => {
    const text = (e.clipboardData && e.clipboardData.getData('text')) || '';
    if (text.trim().length < 8) return;
    const mod = await ensureRoute();
    const hit = mod && mod.routePaste(text);
    if (!hit) return; // 认不出来就按普通粘贴处理，绝不拦截
    e.preventDefault(); // 4000 字的 JSON 塞进搜索框既看不清也搜不到
    let box = host.querySelector('.paste-hint');
    if (!box) {
      box = document.createElement('div');
      box.className = 'paste-hint';
      input.insertAdjacentElement('afterend', box);
    }
    box.style.display = '';
    box.innerHTML = `<span>检测到${esc(hit.kind)}</span><button type="button" class="ph-go">${esc(
      hit.label
    )}</button><button type="button" class="ph-x" aria-label="关闭">×</button>`;
    const go = box.querySelector('.ph-go');
    go.onclick = () => navigate(mod.routeUrl(hit));
    box.querySelector('.ph-x').onclick = () => {
      box.style.display = 'none';
    };
    go.focus();
  });
  // 用户重新开始输入就收起来，避免提示一直挂在那儿
  input.addEventListener('input', () => {
    const box = host.querySelector('.paste-hint');
    if (box) box.style.display = 'none';
  });
}
bindPasteRoute(document.getElementById('hero-search'), document.querySelector('.hero-search-wrap'));
bindPasteRoute(document.getElementById('palette-input'), document.querySelector('#palette .pal-box'));

// 占位文案按视口宽度取舍：窄屏放不下长提示，会被截成半个括号
// 顶部搜索框的文案由 applyStaticText() 负责（要跟语言切换联动），这里只处理首页大搜索框
(function adaptPlaceholders() {
  const hero = document.getElementById('hero-search');
  if (!hero) return;
  // 快捷键提示已经做成输入框右侧的键帽，文案里不再重复一遍
  hero.placeholder = document.documentElement.lang === 'en' ? 'Search tools, resources, guides or deals' : '搜索工具、资源、教程或优惠';
})();
document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    PALETTE.open ? closePalette() : openPalette();
  }
});
/* ---------- 首页搜索框的「也许你要」直达条（v3.11） ---------- */
// 首页大框改成边打边认（规则表按需加载）。
let heroIntentBox = null;
let heroIntentTimer = 0;

function hideHeroIntent() {
  if (heroIntentBox) heroIntentBox.hidden = true;
}

function ensureHeroIntentBox() {
  if (heroIntentBox) return heroIntentBox;
  const field = document.querySelector('.hs-field');
  if (!field) return null;
  heroIntentBox = document.createElement('div');
  heroIntentBox.className = 'hero-intent';
  heroIntentBox.id = 'hero-intent';
  heroIntentBox.hidden = true;
  field.after(heroIntentBox);
  return heroIntentBox;
}

async function showHeroIntent(q) {
  const box = ensureHeroIntentBox();
  if (!box) return;
  const mod = await ensureIntent();
  const ctx = await mod.loadContext();
  // 等待期间用户可能已经改了输入或换了页面，回来先确认还是同一句话
  const live = document.getElementById('hero-search');
  if (!mod || !live || live.value.trim() !== q) return;
  // 命中工具是某条流程的后半段时推整条流程（理由见 intent.js 的 recommend）
  const nameOf = (id) => {
    const x = REGISTRY && REGISTRY.tools.find((r) => r.id === id);
    return x && isLocalTool(x) ? toolMeta(x).name : null;
  };
  const sug = mod.recommend(q, { ...ctx, nameOf, t });
  if (!sug) return hideHeroIntent();
  box.innerHTML = `<span class="hi-tag">${esc(sug.tag)}</span>
    <b>${esc(sug.name)}</b>
    ${sug.desc ? `<span class="hi-params">${esc(sug.desc)}</span>` : ''}
    <span class="hi-go">${esc(sug.go)}</span>`;
  box.hidden = false;
  box.onclick = () => navigate(sug.url);
}

// 只有「像句子」的输入才值得拉规则表：太短（≤3 字）或纯英文/拼音的，交给普通搜索
function scheduleHeroIntent(raw) {
  clearTimeout(heroIntentTimer);
  const q = (raw || '').trim();
  if (q.length < 4 || !/[\u4e00-\u9fa5]/.test(q)) return hideHeroIntent();
  heroIntentTimer = setTimeout(() => showHeroIntent(q), 180);
}

(function bindHeroSearch() {
  const heroInput = document.getElementById('hero-search');
  if (!heroInput) return;
  // 首页不再有工具网格：输入时只做「也许你要」直达条；回车去 /tools/?q= 交给工具箱页筛。
  heroInput.addEventListener('input', () => {
    const v = heroInput.value;
    const s = $('#search');
    if (s) s.value = v;
    scheduleHeroIntent(v);
  });
  heroInput.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter') return;
    const q = heroInput.value.trim();
    if (q.length >= 4) {
      const mod = await ensureIntent();
      const hit = mod && mod.parseIntent(q);
      if (hit) {
        hideHeroIntent();
        navigate(mod.intentUrl(hit));
        return;
      }
    }
    navigate('/tools/' + (q ? '?q=' + encodeURIComponent(q) : ''));
  });
})();

// SW + PWA：beforeinstallprompt 要极早捕获（否则被丢弃），存全局给 /offline/。
window.__INSTALL_PROMPT__ = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  window.__INSTALL_PROMPT__ = e;
});
window.addEventListener('appinstalled', () => {
  window.__INSTALL_PROMPT__ = null;
});

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      /* 离线能力可选，注册失败不影响正常使用 */
    });
  });
}

// 访问统计（v3.36）：动态加载，不进首屏包。
// 埋点内容与关闭方式见 assets/lib/beacon.js 与 /privacy/；失败静默，绝不阻塞首屏。
import('/assets/lib/beacon.js')
  .then((m) => m.init())
  .catch(() => {});

route();

