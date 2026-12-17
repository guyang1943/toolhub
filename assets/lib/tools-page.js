/**
 * 工具箱页 /tools/ 的筛选网格（v3.53：从首页搬来）
 *
 * 首页从「工具目录 + 教程栏」改成资源/教程聚合后，分类 chips、运行方式筛选、排序、
 * 任务入口、最近使用、分页、键盘选卡（j/k）与搜索评分整套能力都必须还在——
 * 它们现在只在这个页面上出现，所以代码也按需搬到这里（首页不为它付字节）。
 *
 * 数据与渲染和旧首页逐条一致：同一份 REGISTRY.tools、同一套评分权重、同一个 PAGE_SIZE=24、
 * 同一组 URL 参数（cat / runtime / sort / page，另把搜索词记进 q）。
 * 依赖由 content-pages.js 注入（与 tool-page.js 同一套做法）。
 */

let D = null;
let booted = false;

const PAGE_SIZE = 24;
const NEEDS_FIRST_FETCH = new Set(['pdf-merge', 'img-to-pdf', 'qr-decode', 'python-run', 'py-stats', 'pandas-csv']);
const isOfflineTool = (tool) => tool.runtime === 'browser' && !NEEDS_FIRST_FETCH.has(tool.id);

// 目录工具的位置徽标（口径与 app.js 的 RUNS / PV 一致；只在这一页用）
const RUNS = {
  web: ['在线直达', 'badgeLink'],
  desktop: ['需安装客户端', 'badgeClient'],
  selfhost: ['需自行部署', 'badgeSelfhost'],
  cli: ['需安装命令行', 'badgeCli'],
  extension: ['编辑器扩展', 'badgeExt'],
  mobile: ['需安装 App', 'badgeMobile'],
};
const PV = { local: ['本机处理', 'privacyLocal'], p2p: ['点对点', 'privacyP2P'], upload: ['会上传', 'privacyUpload'], optional: ['看用法', 'privacyOptional'], unknown: ['未核实', 'privacyUnknown'] };

let activeCategory = '全部';
let activeRuntime = 'all';
let activeSort = 'default';
let curPage = 1;
let ALIAS_PROMISE = null;
let ALIAS_READY = false;
const KB = { idx: -1 };

const reg = () => D.getRegistry();
const lang = () => D.getLang();
const tr = (zh, key) => D.t(zh, key);
const favs = () => D.store.get('favs', []);
const usageMap = () => D.store.get('usage', {});

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

function catUrl(c) {
  const slug = reg() && reg().categorySlugs && reg().categorySlugs[c];
  return slug ? '/categories/' + slug + '/' : '/?cat=' + encodeURIComponent(c);
}

/* ---------- 别名：按需取 /tools/aliases.json ---------- */
function loadAliases() {
  if (!ALIAS_PROMISE) {
    ALIAS_PROMISE = fetch('/tools/aliases.json')
      .then((r) => (r.ok ? r.json() : {}))
      .then((map) => {
        for (const t of reg() ? reg().tools : []) if (map[t.id]) (t.aliases = map[t.id]), (t.__hay = null);
        ALIAS_READY = true;
        return true;
      })
      .catch(() => ((ALIAS_READY = true), false));
  }
  return ALIAS_PROMISE;
}
function ensureAliases() {
  if (ALIAS_PROMISE) return;
  loadAliases().then((ok) => {
    if (!ok || !reg()) return;
    const q = ($('#tools-q') ? $('#tools-q').value : '').trim();
    if (q && $('#grid')) renderGrid(reg().tools, q);
  });
}

/* ---------- 搜索评分（与旧首页同权重：名称 > 标签 > 别名 > 描述；多词 AND） ---------- */
function haystack(tool) {
  const c = tool.__hay;
  if (c && c.lang === lang()) return c;
  const m = D.toolMeta(tool);
  const h = {
    lang: lang(),
    name: (tool.name + ' ' + m.name).toLowerCase(),
    tags: ((tool.tags || []).join(' ') + ' ' + tool.name).toLowerCase(),
    alias: (tool.aliases || []).join(' ').toLowerCase(),
    desc: (tool.desc + ' ' + m.desc).toLowerCase(),
  };
  tool.__hay = h;
  return h;
}
function scoreOne(tool, kw) {
  const h = haystack(tool);
  let s = 0;
  if (h.name.includes(kw)) s += h.name.startsWith(kw) ? 100 : 60;
  if (h.tags.includes(kw)) s += 40;
  if (h.alias.includes(kw)) s += 30;
  if (h.desc.includes(kw)) s += 10;
  return s;
}
function toolScore(tool, kw) {
  if (!kw) return 1;
  const toks = kw.split(/\s+/).filter(Boolean);
  if (toks.length === 1) return scoreOne(tool, toks[0]);
  let sum = 0;
  for (const tk of toks) {
    const s = scoreOne(tool, tk);
    if (!s) return 0;
    sum += s;
  }
  return sum;
}
function lev(a, b) {
  let prev = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++)
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
function suggestFix(kw) {
  if (kw.length < 3) return null;
  const limit = kw.length <= 5 ? 1 : 2;
  let best = null;
  let bestD = limit + 1;
  for (const tool of reg().tools) {
    for (const c of [tool.name.toLowerCase()].concat(tool.name.toLowerCase().split(/[\s/·]+/))) {
      if (!c || Math.abs(c.length - kw.length) > limit) continue;
      const d = lev(kw, c);
      if (d && d < bestD) {
        bestD = d;
        best = D.toolMeta(tool).name;
      }
    }
  }
  return best;
}

/* ---------- 卡片与绑定 ---------- */
function accessText(x) {
  const r = RUNS[x.runsOn] || RUNS.web;
  return tr(r[0], r[1]) + (x.keyRequired ? ' · ' + tr('需 API Key', 'badgeKey') : '');
}
function cardHTML(tool) {
  const isLocal = tool.runtime !== 'link';
  const badge = isLocal
    ? `<span class="badge local">${tr('本地运行', 'badgeLocal')}</span>`
    : `<span class="badge link">${accessText(tool)} · ${tr((PV[tool.privacy] || PV.unknown)[0], (PV[tool.privacy] || PV.unknown)[1])}</span>`;
  const isFav = favs().includes(tool.id);
  const used = usageMap()[tool.id] || 0;
  const usedTag = used ? `<span class="used-tag">${tr('用过', 'used')} ${used} ${tr('次', 'times')}</span>` : '';
  const m = D.toolMeta(tool);
  const star = isLocal
    ? `<button class="star ${isFav ? 'on' : ''}" data-fav="${tool.id}" title="收藏">${isFav ? '★' : '☆'}</button>`
    : '';
  const go = isLocal ? '' : `<a class="go-btn" href="${D.esc(tool.url)}" target="_blank" rel="noopener" title="直接打开官网">↗</a>`;
  return `
  <div class="card" data-id="${tool.id}">
    ${star}${go}
    <span class="card-name">${m.name}</span>
    <div class="desc">${m.desc}</div>
    <div class="meta"><span>${D.catName(tool.category)}</span>${badge}${usedTag}</div>
  </div>`;
}

function bindCards(container) {
  container.querySelectorAll('[data-id]').forEach((el) => {
    const open = () => D.navigate('/tools/' + el.dataset.id + '/');
    el.onclick = (ev) => {
      if (ev.target.dataset.fav || ev.target.classList.contains('go-btn')) return;
      open();
    };
    if (!el.hasAttribute('tabindex')) {
      el.tabIndex = 0;
      el.setAttribute('role', 'link');
    }
    el.addEventListener('keydown', (ev) => {
      if (ev.target !== el) return;
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        open();
      }
    });
  });
  container.querySelectorAll('[data-fav]').forEach((btn) => {
    btn.onclick = (ev) => {
      ev.stopPropagation();
      D.toggleFav(btn.dataset.fav, btn);
    };
  });
  if (container.id === 'grid') KB.idx = -1;
}

/* ---------- 键盘选卡（j / k + Enter） ---------- */
function kbCards() {
  return Array.from(document.querySelectorAll('#grid > [data-id]'));
}
function kbMove(delta) {
  const cards = kbCards();
  if (!cards.length) return false;
  let next = KB.idx + delta;
  if (KB.idx < 0) next = delta > 0 ? 0 : cards.length - 1;
  next = Math.max(0, Math.min(cards.length - 1, next));
  cards.forEach((c) => c.classList.remove('kb-focus'));
  const el = cards[next];
  KB.idx = next;
  el.classList.add('kb-focus');
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  return true;
}
function kbClear() {
  KB.idx = -1;
  document.querySelectorAll('#grid > .kb-focus').forEach((c) => c.classList.remove('kb-focus'));
}
function kbOpen() {
  const cards = kbCards();
  const el = cards[KB.idx];
  if (el && el.dataset.id) D.navigate('/tools/' + el.dataset.id + '/');
}

/* ---------- 筛选状态写入 URL（不改历史；刷新/分享后保持） ---------- */
function syncUrlState() {
  const url = new URL(location.href);
  if (activeRuntime === 'all') url.searchParams.delete('runtime');
  else url.searchParams.set('runtime', activeRuntime);
  if (activeSort === 'default') url.searchParams.delete('sort');
  else url.searchParams.set('sort', activeSort);
  if (activeCategory === '全部') url.searchParams.delete('cat');
  else url.searchParams.set('cat', activeCategory);
  if (curPage <= 1) url.searchParams.delete('page');
  else url.searchParams.set('page', String(curPage));
  const q = ($('#tools-q') ? $('#tools-q').value : '').trim();
  if (q) url.searchParams.set('q', q);
  else url.searchParams.delete('q');
  history.replaceState(null, '', url);
}

/* ---------- 各个条 ---------- */
function renderChips(categories) {
  const box = $('#chips');
  if (!box) return;
  const hasFav = favs().length > 0;
  const hasUsage = Object.keys(usageMap()).length > 0;
  const filters = [
    { key: '全部', label: tr('全部', 'all') },
    ...(hasUsage ? [{ key: '🔥 最常用', label: tr('最常用', 'mostUsed') }] : []),
    ...(hasFav ? [{ key: '⭐ 收藏', label: tr('收藏', 'favorites') }] : []),
  ];
  box.innerHTML =
    filters
      .map((c) => `<button class="chip ${c.key === activeCategory ? 'active' : ''}" data-cat="${c.key}">${c.label}</button>`)
      .join('') +
    categories
      .map((c) => `<a class="chip ${c === activeCategory ? 'active' : ''}" data-spa href="${catUrl(c)}">${D.catName(c)}</a>`)
      .join('') +
    `<a class="chip" data-spa href="/categories/">${tr('分类总览 →', 'catAll')}</a>`;
  $$('#chips .chip[data-cat]').forEach((el) => {
    el.onclick = () => {
      activeCategory = el.dataset.cat;
      curPage = 1;
      syncUrlState();
      renderGrid(reg().tools, $('#tools-q').value);
      renderChips(reg().categories);
    };
  });
  D.bindSpaLinks('#chips');
}

function renderFilterbar() {
  const bar = $('#filterbar');
  if (!bar) return;
  const rts = [
    { key: 'all', label: tr('全部', 'filterAll') },
    { key: 'local', label: tr('仅本机执行', 'filterLocal') },
    { key: 'offline', label: tr('断网也能用', 'filterOffline') },
  ];
  const sorts = [
    { key: 'default', label: tr('默认', 'sortDefault') },
    { key: 'used', label: tr('最常用', 'sortUsed') },
    { key: 'new', label: tr('最近收录', 'sortUpdated') },
  ];
  bar.innerHTML =
    `<span class="fb-label">${tr('运行方式', 'filterRuntime')}</span>` +
    rts.map((x) => `<button type="button" class="chip ${activeRuntime === x.key ? 'active' : ''}" data-rt="${x.key}">${x.label}</button>`).join('') +
    `<span class="fb-sep"></span><span class="fb-label">${tr('排序', 'sortBy')}</span>` +
    sorts.map((x) => `<button type="button" class="chip ${activeSort === x.key ? 'active' : ''}" data-sort="${x.key}">${x.label}</button>`).join('') +
    `<span class="fb-count" id="fb-count"></span>`;
  bar.querySelectorAll('[data-rt]').forEach((el) => {
    el.onclick = () => {
      activeRuntime = el.dataset.rt;
      curPage = 1;
      syncUrlState();
      renderGrid(reg().tools, $('#tools-q').value);
      renderFilterbar();
    };
  });
  bar.querySelectorAll('[data-sort]').forEach((el) => {
    el.onclick = () => {
      activeSort = el.dataset.sort;
      curPage = 1;
      syncUrlState();
      renderGrid(reg().tools, $('#tools-q').value);
      renderFilterbar();
    };
  });
}

function renderRecent(tools) {
  const row = $('#recent-row');
  if (!row) return;
  const ids = (D.recentIds() || []).filter((id) => tools.some((t) => t.id === id && t.runtime !== 'link'));
  if (!ids.length) {
    row.style.display = 'none';
    return;
  }
  row.style.display = '';
  row.innerHTML = `<span class="recent-label">${tr('最近使用', 'recent')}</span>` +
    ids
      .slice(0, 6)
      .map((id) => {
        const t = tools.find((x) => x.id === id);
        return `<div class="related-chip" data-id="${t.id}">${D.CAT_ICONS[t.category] || ''} ${t.name}</div>`;
      })
      .join('');
  row.querySelectorAll('.related-chip').forEach((el) => {
    D.kbLink(el, () => D.navigate('/tools/' + el.dataset.id + '/'));
  });
}

function renderTasks() {
  const box = $('#task-row');
  if (!box) return;
  box.innerHTML =
    `<span class="task-label">${tr('我想…', 'taskLabel')}</span>` +
    D.taskList().map((x) => `<button class="task-chip" data-kw="${x.kw}">${x.label}</button>`).join('');
  $$('#task-row .task-chip').forEach((el) => {
    el.onclick = () => {
      const kw = el.dataset.kw;
      $('#tools-q').value = kw;
      activeCategory = '全部';
      activeRuntime = 'all';
      curPage = 1;
      renderChips(reg().categories);
      renderFilterbar();
      renderGrid(reg().tools, kw);
      ensureAliases();
      const g = $('#grid');
      if (g) g.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
  });
}

/* ---------- 网格 + 分页 ---------- */
function renderGrid(tools, keyword) {
  const gridEl = $('#grid');
  if (!gridEl) return;
  const raw = (keyword || '').trim();
  if (raw) ensureAliases();
  const kw = raw.toLowerCase();
  const favList = favs();
  const usage = usageMap();
  const idxOf = new Map((reg() ? reg().tools : tools).map((x, i) => [x.id, i]));
  const newOrder = (tool) => (tool.runtime === 'link' ? 10000 + (idxOf.get(tool.id) || 0) : -(idxOf.get(tool.id) || 0));
  const runtimeOk = (tool) => activeRuntime === 'all' || (activeRuntime === 'local' ? D.isLocalTool(tool) : isOfflineTool(tool));
  const list = tools
    .map((tool) => {
      if (!runtimeOk(tool)) return null;
      if (activeCategory === '⭐ 收藏' && !favList.includes(tool.id)) return null;
      if (activeCategory === '🔥 最常用' && !usage[tool.id]) return null;
      const catOk =
        activeCategory === '全部' || activeCategory === '⭐ 收藏' || activeCategory === '🔥 最常用' || tool.category === activeCategory;
      if (!catOk) return null;
      const score = kw ? toolScore(tool, kw) : 0;
      if (kw && score <= 0) return null;
      return [tool, score];
    })
    .filter(Boolean)
    .sort((a, b) => {
      if (kw) {
        return (
          b[1] - a[1] ||
          (b[0].runtime === 'browser') - (a[0].runtime === 'browser') ||
          (b[0].hot ? 1 : 0) - (a[0].hot ? 1 : 0)
        );
      }
      if (activeSort === 'used') {
        const d = (usage[b[0].id] || 0) - (usage[a[0].id] || 0);
        if (d) return d;
      }
      if (activeSort === 'new') {
        const d = newOrder(a[0]) - newOrder(b[0]);
        if (d) return d;
      }
      if (activeCategory === '🔥 最常用') return (usage[b[0].id] || 0) - (usage[a[0].id] || 0);
      return (
        (b[0].runtime === 'browser') - (a[0].runtime === 'browser') ||
        (b[0].hot ? 1 : 0) - (a[0].hot ? 1 : 0)
      );
    })
    .map((x) => x[0]);

  const total = list.length;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (curPage > pages) curPage = pages;
  if (curPage < 1) curPage = 1;
  const start = (curPage - 1) * PAGE_SIZE;
  const pageList = list.slice(start, start + PAGE_SIZE);

  gridEl.dataset.total = String(total);
  gridEl.dataset.shown = String(pageList.length);
  gridEl.dataset.page = String(curPage);

  const countEl = $('#fb-count');
  if (countEl) countEl.textContent = lang() === 'en' ? `${total} tool${total === 1 ? '' : 's'}` : `共 ${total} 个`;

  if (!list.length) {
    const loadingAlias = kw && ALIAS_PROMISE && !ALIAS_READY;
    const emptyMsg = loadingAlias
      ? lang() === 'en'
        ? 'Loading the search index…'
        : '正在加载搜索词库…'
      : activeCategory === '⭐ 收藏'
        ? tr('收藏夹是空的，点卡片右上角 ☆ 添加', 'emptyFav')
        : activeCategory === '🔥 最常用'
          ? tr('还没有使用记录，运行任意工具后这里会自动统计', 'emptyUsed')
          : activeRuntime !== 'all'
            ? tr('当前筛选下没有工具，试试切回「全部」', 'emptyRuntime')
            : tr('没有匹配的工具，换个关键词试试', 'emptyAll');
    const kwMiss = kw && activeCategory === '全部' && activeRuntime === 'all';
    const fix = kwMiss ? suggestFix(kw) : null;
    const recs = kwMiss ? reg().tools.filter((x) => x.hot).slice(0, 6) : [];
    gridEl.innerHTML = `
      <div class="empty">
        ${emptyMsg}
        ${fix ? `<div style="margin-top:12px;font-size:13px">${tr('没有找到', 'fixNo')}「${D.esc(kw)}」，${tr('是不是要找', 'fixAsk')}：<button class="btn ghost" id="fix-kw" data-kw="${D.esc(fix)}">${D.esc(fix)}</button></div>` : ''}
        ${recs.length ? `<div class="rec-title">${tr('试试这些热门工具：', 'tryThese')}</div><div class="rec-row">${recs.map((r) => `<a class="btn ghost" href="/tools/${r.id}/">${D.esc(r.name)}</a>`).join('')}</div>` : ''}
        <div style="margin-top:14px"><button class="btn ghost" id="reset-filter">${tr('查看全部工具', 'viewAll')}</button></div>
      </div>`;
    const fixBtn = gridEl.querySelector('#fix-kw');
    if (fixBtn)
      fixBtn.onclick = () => {
        const v = fixBtn.dataset.kw;
        $('#tools-q').value = v;
        curPage = 1;
        renderGrid(reg().tools, v);
      };
    renderPager(0, 1, 0);
    const rb = $('#reset-filter');
    if (rb)
      rb.onclick = () => {
        activeCategory = '全部';
        activeRuntime = 'all';
        curPage = 1;
        $('#tools-q').value = '';
        syncUrlState();
        renderChips(reg().categories);
        renderFilterbar();
        renderGrid(reg().tools, '');
      };
    return;
  }
  gridEl.innerHTML = pageList.map((tool) => cardHTML(tool)).join('');
  bindCards(gridEl);
  renderPager(total, pages, start);
  syncUrlState();
}

function renderPager(total, pages, start) {
  const box = $('#pager');
  if (!box) return;
  if (total <= PAGE_SIZE) {
    box.innerHTML = '';
    return;
  }
  const nums = [];
  const push = (n) =>
    nums.push(`<button type="button" class="pg-btn ${n === curPage ? 'active' : ''}" data-page="${n}"${n === curPage ? ' aria-current="page"' : ''}>${n}</button>`);
  const gap = '<span class="pg-gap">…</span>';
  if (pages <= 7) {
    for (let n = 1; n <= pages; n++) push(n);
  } else {
    push(1);
    if (curPage > 3) nums.push(gap);
    for (let n = Math.max(2, curPage - 1); n <= Math.min(pages - 1, curPage + 1); n++) push(n);
    if (curPage < pages - 2) nums.push(gap);
    push(pages);
  }
  const shownFrom = start + 1;
  const shownTo = Math.min(start + PAGE_SIZE, total);
  const prevLabel = lang() === 'en' ? 'Previous page' : '上一页';
  const nextLabel = lang() === 'en' ? 'Next page' : '下一页';
  const info =
    lang() === 'en'
      ? `Page ${curPage}/${pages} · ${shownFrom}–${shownTo} of ${total}`
      : `第 ${curPage}/${pages} 页 · ${shownFrom}–${shownTo}，共 ${total} 个`;
  box.innerHTML =
    `<button type="button" class="pg-btn" data-page="${curPage - 1}"${curPage === 1 ? ' disabled' : ''} aria-label="${prevLabel}">‹</button>` +
    nums.join('') +
    `<button type="button" class="pg-btn" data-page="${curPage + 1}"${curPage === pages ? ' disabled' : ''} aria-label="${nextLabel}">›</button>` +
    `<span class="pg-info" role="status" aria-live="polite">${info}</span>`;
  $$('#pager .pg-btn[data-page]').forEach((el) => {
    el.onclick = () => goPage(parseInt(el.dataset.page, 10));
  });
}

function goPage(n) {
  if (!Number.isFinite(n)) return;
  const box = $('#grid');
  const total = parseInt((box && box.dataset.total) || '0', 10) || 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  curPage = Math.min(Math.max(1, n), pages);
  syncUrlState();
  renderGrid(reg().tools, $('#tools-q').value);
  if (box) box.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/* ---------- 全局监听：只装一次 ---------- */
function boot() {
  if (booted) return;
  booted = true;
  // 顶栏搜索框：在 /tools/ 上输入即筛；其它页面没有 #grid，由 app.js 的回车跳转负责
  const search = $('#tools-q');
  if (search) {
    search.addEventListener('input', () => {
      if (!reg() || !$('#grid')) return;
      curPage = 1;
      renderGrid(reg().tools, search.value);
    });
    search.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        search.value = '';
        if (reg() && $('#grid')) {
          curPage = 1;
          renderGrid(reg().tools, '');
        }
      }
    });
  }
  // 收藏变化：重画 chips（「收藏」筛选按钮出现/消失）
  document.addEventListener('th:fav', () => {
    if (reg() && $('#chips')) renderChips(reg().categories);
  });
  // 键盘：j/k 选卡、Enter 打开、Esc 取消；左右方向键翻页。只在工具箱网格可见时接管。
  document.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const g = $('#grid');
    if (!g || g.offsetParent === null) return;
    const t = e.target;
    const tag = t && t.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (t && t.isContentEditable)) return;
    const pal = document.getElementById('palette');
    const kbd = document.getElementById('kbd-help');
    if ((pal && pal.classList.contains('show')) || (kbd && kbd.classList.contains('show'))) return;
    if (e.key === 'j' || e.key === 'k') {
      if (!kbCards().length) return;
      e.preventDefault();
      kbMove(e.key === 'j' ? 1 : -1);
      return;
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const total = parseInt(g.dataset.total || '0', 10) || 0;
      if (total <= PAGE_SIZE) return;
      e.preventDefault();
      goPage(curPage + (e.key === 'ArrowRight' ? 1 : -1));
      return;
    }
    if (e.key === 'Enter' && KB.idx >= 0 && document.activeElement) {
      const cur = document.activeElement;
      if (cur.dataset && cur.dataset.id) {
        e.preventDefault();
        kbOpen();
      }
      return;
    }
    if (e.key === 'Escape' && KB.idx >= 0) {
      kbClear();
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    }
  });
}

/** 进入 /tools/：画壳、读 URL 状态、接上所有筛选。由 content-pages.js 的 openTools() 调用。 */
export async function openToolsPage(deps) {
  D = deps;
  if (deps.ensureCss) deps.ensureCss('/assets/style.tools.css');
  const R = reg();
  const qs = new URLSearchParams(location.search);
  activeCategory = qs.get('cat') || '全部';
  activeRuntime = ['local', 'offline'].includes(qs.get('runtime')) ? qs.get('runtime') : 'all';
  activeSort = ['used', 'new'].includes(qs.get('sort')) ? qs.get('sort') : 'default';
  curPage = Math.max(1, parseInt(qs.get('page') || '1', 10) || 1);
  const q0 = (qs.get('q') || '').trim();

  const body = $('#page-body');
  body.innerHTML = `
    <div class="page tools-page">
      <div class="crumb" style="margin-bottom:10px"><a data-spa href="/">首页</a> / 全部工具</div>
      <h1>${tr('全部工具', 'allToolsTitle')}</h1>
      <p class="lead">${R.tools.length} ${tr('个工具，按用途分成', 'allToolsLeadA')} ${R.categories.length} ${tr('类。标「本地」的在浏览器里执行，文件不出你的电脑；标「在线」的写明会传给谁。', 'allToolsLeadB')}</p>
      <div class="tools-search"><input id="tools-q" type="search" placeholder="${tr('筛选当前列表：名称、标签或拼音', 'toolsFilter')}" aria-label="${tr('筛选当前工具列表', 'toolsFilterAria')}" autocomplete="off" /></div>
      <div class="chips" id="chips"></div>
      <div class="filterbar" id="filterbar"></div>
      <div class="recent-row" id="recent-row" style="display:none"></div>
      <div class="task-row" id="task-row"></div>
      <div class="grid" id="grid"></div>
      <div class="pager" id="pager"></div>
      <div class="crumb" style="margin-top:24px"><a data-spa href="/categories/">按分类浏览</a> · <a data-spa href="/">← 返回首页</a></div>
    </div>`;
  boot();
  const sBox = $('#tools-q');
  if (sBox) sBox.value = q0;
  renderChips(R.categories);
  renderFilterbar();
  renderRecent(R.tools);
  renderTasks();
  renderGrid(R.tools, q0);
  D.bindSpaLinks('#page-body');
}
