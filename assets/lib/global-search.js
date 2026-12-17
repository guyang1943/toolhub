/**
 * 统一站内搜索（v3.54）：首页 hero 大框（#hero-search）与顶栏 #search 共用这一套结果面板。
 *
 * 三件事都在这里，不在 app.js：
 *   1. 按需取索引（/assets/data/search-index.json，约 150 KB raw / 43 KB gzip）与纯检索核心
 *      （/assets/lib/search-core.js）——不聚焦、不输入就不下载一字节，首屏启动数据也不含它；
 *   2. 把五类结果（工具 / 资源 / 教程 / 优惠 / 专题）分组件渲染到 #gsearch，并直接标出
 *      「本机 / 在线」「已核实 / 待核实」「实测」——v3.53 提案里的验收项；
 *   3. 键盘与点击：↑↓ 选择、Enter 打开（无选中时：有「也许你要」就走意图，否则落 /tools/?q=），
 *      Esc 第一下关面板、第二下清空；/tools/ 页上的回车改为把关键词交给页内 #tools-q 就地筛。
 *
 * 依赖由 app.js 注入（$ / $$ / esc / t / navigate / ensureCss / getLang / getRegistry / toolMeta），
 * 所以这里不 import app.js，也不碰 store 与路由表。
 */

let D = null;
let panel = null;
let activeInput = null;
let opened = false;
let bound = false;

let index = null;
let core = null;
let loading = null;
let loadError = '';
let debounce = 0;

let rows = [];
let cursor = -1;
let lastQ = null;
let token = 0;

let intentMod = null;
let intentPromise = null;
let intentQ = '';
let intentSug = null;
let intentPending = '';

const GROUP_LABEL = {
  tools: ['工具', 'Tools'],
  resources: ['资源', 'Resources'],
  guides: ['教程', 'Guides'],
  deals: ['优惠', 'Deals'],
  topics: ['专题', 'Topics'],
};
const MARKS = {
  local: ['本机', 'Local'],
  online: ['在线', 'Online'],
  verified: ['已核实', 'Verified'],
  pending: ['待核实', 'Pending'],
  tested: ['实测', 'Tested'],
  col: ['合集', 'Collection'],
  item: ['条目', 'Entry'],
};
const HINT_KEYS = ['↑↓ 选择 · Enter 打开 · Esc 关闭', '↑↓ select · Enter open · Esc close'];
const SCOPE = ['工具 · 资源 · 教程 · 优惠 · 专题', 'Tools · Resources · Guides · Deals · Topics'];

const lang = () => (D && D.getLang ? D.getLang() : 'zh');
const pick = (pair) => (lang() === 'en' ? pair[1] : pair[0]);
const esc = (v) => (D && D.esc ? D.esc(v) : String(v == null ? '' : v));

function ensurePanel() {
  if (panel) return panel;
  panel = document.getElementById('gsearch');
  if (!panel) {
    panel = document.createElement('div');
    panel.id = 'gsearch';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', '站内搜索');
    panel.hidden = true;
    document.body.appendChild(panel);
  }
  if (panel.classList && !panel.classList.contains('gs-panel')) panel.classList.add('gs-panel');
  return panel;
}

/* ---------- 索引与检索核心：第一次用搜索才取 ---------- */
function loadEngine() {
  if (core && index) return Promise.resolve(true);
  if (!loading) {
    loading = Promise.all([
      fetch('/assets/data/search-index.json').then((r) => {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }),
      import('/assets/lib/search-core.js'),
    ])
      .then(([idx, mod]) => {
        index = idx;
        core = mod;
        loadError = '';
        return true;
      })
      .catch((err) => {
        loadError = (err && err.message) || '加载失败';
        loading = null;
        return false;
      });
  }
  return loading;
}

function ensureIntent() {
  if (!intentPromise) {
    intentPromise = import('/assets/lib/intent.js')
      .then((m) => (intentMod = m))
      .catch(() => null);
  }
  return intentPromise;
}

/* 自然语言意图（v3.11 的「也许你要」/ v3.31 的整条流程）——并进面板第一行，不再单独占一条框 */
function intentState(q) {
  if (intentQ === q) return { ready: true, sug: intentSug };
  if (intentMod && intentPending !== q) {
    intentPending = q;
    intentMod
      .loadContext()
      .then((ctx) => {
        const reg = D.getRegistry && D.getRegistry();
        const nameOf = (id) => {
          const x = reg && reg.tools && reg.tools.find((r) => r.id === id);
          return x && x.runtime !== 'link' ? (D.toolMeta ? D.toolMeta(x).name : x.name) : null;
        };
        let sug = null;
        try {
          sug = intentMod.recommend(q, { ...(ctx || {}), nameOf, t: D.t });
        } catch {
          sug = null;
        }
        if (intentPending !== q) return;
        intentQ = q;
        intentSug = sug;
        intentPending = '';
        if (opened && activeInput && activeInput.value.trim() === q) render(q);
      })
      .catch(() => {
        if (intentPending === q) intentPending = '';
      });
  }
  return { ready: false, sug: null };
}

/* ---------- 定位：贴着当前输入框，不超出视口 ---------- */
function placePanel(input) {
  if (!panel || !panel.style || !input || typeof input.getBoundingClientRect !== 'function') return;
  const r = input.getBoundingClientRect();
  if (!r || (!r.width && !r.height)) return;
  const vw = window.innerWidth || document.documentElement.clientWidth || 1024;
  const vh = window.innerHeight || 768;
  let w = Math.max(r.width, 380);
  if (w > vw - 24) w = vw - 24;
  let left = r.left;
  if (left + w > vw - 12) left = vw - 12 - w;
  if (left < 12) left = 12;
  panel.style.position = 'fixed';
  panel.style.left = left + 'px';
  panel.style.top = Math.min(r.bottom + 6, Math.max(12, vh - 180)) + 'px';
  panel.style.width = w + 'px';
}

/* ---------- 渲染 ---------- */
function mark(text, cls) {
  return `<span class="gs-mark${cls ? ' ' + cls : ''}">${esc(text)}</span>`;
}

function itemMarks(it) {
  const out = [];
  if (it.group === 'tools') out.push(mark(pick(it.local ? MARKS.local : MARKS.online), it.local ? 'is-local' : ''));
  else if (it.group === 'deals') {
    out.push(
      it.verified
        ? mark(pick(MARKS.verified) + (it.verifiedAt ? ' · ' + it.verifiedAt : ''), 'is-verified')
        : mark(pick(MARKS.pending), '')
    );
  } else if (it.group === 'guides') {
    if (it.tested) out.push(mark(pick(MARKS.tested) + (it.testedAt ? ' · ' + it.testedAt : ''), 'is-tested'));
  } else if (it.group === 'resources') {
    out.push(mark(pick(it.kind === 'col' ? MARKS.col : MARKS.item), ''));
  }
  return out;
}

function itemHTML(it, i, opts) {
  const o = opts || {};
  const marks = (o.marks || []).join('');
  const go = o.go ? `<span class="gs-go">${esc(o.go)}</span>` : '';
  const meta =
    it.sub || it.desc
      ? `<span class="gs-sub">${it.sub ? `<span class="gs-subt">${esc(it.sub)}</span>` : ''}${it.desc ? `<span class="gs-desc">${esc(it.desc)}</span>` : ''}</span>`
      : '';
  return (
    `<a class="gs-item${i === cursor ? ' active' : ''}${o.intent ? ' gs-item--intent' : ''}" data-i="${i}" href="${esc(it.href || '#')}">` +
    `<span class="gs-main"><span class="gs-title">${esc(it.title)}</span>${marks}${go}</span>${meta}</a>`
  );
}

function welcomeHTML() {
  const n = (a) => (a ? a.length : 0);
  const stats =
    lang() === 'en'
      ? `Search ${n(index.tools)} tools · ${n(index.resources)} resources · ${n(index.guides)} guides · ${n(index.deals)} deals · ${n(index.topics)} topics`
      : `可搜 ${n(index.tools)} 个工具 · ${n(index.resources)} 条资源 · ${n(index.guides)} 篇教程 · ${n(index.deals)} 条优惠 · ${n(index.topics)} 个专题`;
  const hot = (index && index.hot) || [];
  let h = `<div class="gs-stats">${esc(stats)}</div>`;
  if (hot.length) {
    h +=
      `<div class="gs-hot-wrap"><span class="gs-hot-lbl">${esc(pick(['热搜', 'Trending']))}</span><div class="gs-hot-list">` +
      hot.map((term) => `<button type="button" class="gs-hot-btn" data-q="${esc(term)}">${esc(term)}</button>`).join('') +
      `</div></div>`;
  }
  h += `<div class="gs-foot"><span>${esc(pick(HINT_KEYS))}</span><span class="gs-foot-n">${esc(pick(SCOPE))}</span></div>`;
  return h;
}

function syncExpanded() {
  if (activeInput && activeInput.setAttribute) activeInput.setAttribute('aria-expanded', opened ? 'true' : 'false');
}

function render(value) {
  ensurePanel();
  if (!panel) return;
  const raw = String(value == null ? '' : value).trim();
  const my = ++token;

  if (!index || !core) {
    if (loadError) {
      panel.innerHTML =
        `<div class="gs-empty"><b>${esc(pick(['搜索索引没取到', 'Search index unavailable']))}</b><span>${esc(loadError)}</span>` +
        (raw
          ? `<button type="button" class="gs-all" data-all="${esc(raw)}">${esc(pick(['去工具页筛选「' + raw + '」 →', 'Filter tools for “' + raw + '” →']))}</button>`
          : '') +
        `</div>`;
      syncExpanded();
      return;
    }
    panel.innerHTML = `<div class="gs-state">${esc(pick(['正在加载站内搜索…', 'Loading site search…']))}</div>`;
    loadEngine().then(() => {
      if (my !== token || !opened || !activeInput || activeInput.value.trim() !== raw) return;
      render(activeInput.value);
    });
    syncExpanded();
    return;
  }

  if (!raw) {
    lastQ = '';
    cursor = -1;
    rows = [];
    panel.innerHTML = welcomeHTML();
    syncExpanded();
    return;
  }

  if (lastQ !== raw) {
    lastQ = raw;
    cursor = -1;
  }

  let res;
  try {
    res = core.searchIndex(index, raw);
  } catch {
    res = { query: raw, total: 0, groups: [] };
  }

  const sentence = raw.length >= 4 && /[\u4e00-\u9fa5]/.test(raw);
  let intent = { ready: true, sug: null };
  if (sentence) {
    if (!intentMod) {
      ensureIntent().then(() => {
        if (my !== token || !opened || !activeInput || activeInput.value.trim() !== raw) return;
        render(activeInput.value);
      });
    } else {
      intent = intentState(raw);
    }
  }

  rows = [];
  let html = '';
  if (sentence && intent.ready && intent.sug) {
    const sug = intent.sug;
    const row = { kind: 'intent', href: sug.url };
    rows.push(row);
    html +=
      `<div class="gs-group gs-group--intent"><div class="gs-gh"><b>${esc(sug.tag)}</b></div>` +
      itemHTML({ title: sug.name, sub: sug.desc || '', desc: '' }, 0, { go: sug.go, intent: true }) +
      `</div>`;
  }
  for (const g of res.groups) {
    const label = GROUP_LABEL[g.key] || [g.key, g.key];
    let body = '';
    for (const it of g.items) {
      const i = rows.length;
      rows.push(it);
      body += itemHTML(it, i, { marks: itemMarks(it) });
    }
    html +=
      `<div class="gs-group" data-group="${esc(g.key)}" role="group" aria-label="${esc(pick(label))}">` +
      `<div class="gs-gh"><b>${esc(pick(label))}</b><em>${g.total > g.items.length ? `${g.items.length} / ${g.total}` : String(g.total)}</em></div>` +
      body +
      `</div>`;
  }

  if (!rows.length) {
    html =
      `<div class="gs-empty"><b>${esc(pick(['没有找到「' + raw + '」', 'Nothing for “' + raw + '”']))}</b>` +
      `<span>${esc(pick(['换个词试试；拼音首字母、英文词和口语说法也能搜。', 'Try another word — pinyin initials, English terms and slang work too.']))}</span>` +
      `<button type="button" class="gs-all" data-all="${esc(raw)}">${esc(pick(['在工具页筛选「' + raw + '」 →', 'Filter tools for “' + raw + '” →']))}</button></div>`;
  } else {
    html += `<div class="gs-foot"><span>${esc(pick(HINT_KEYS))}</span><span class="gs-foot-n">${esc(pick(['全站五类结果', 'Five content types']))}</span></div>`;
  }
  panel.innerHTML = html;
  syncExpanded();
}

function scheduleRender(input) {
  const raw = input.value;
  clearTimeout(debounce);
  if (!index || !core) {
    if (loadError) loadError = ''; // 失败后用户又敲字：允许再试一次
    render(raw);
    return;
  }
  debounce = setTimeout(() => {
    if (opened && activeInput === input && input.value === raw) render(raw);
  }, 60);
}

/* ---------- 键盘与点击 ---------- */
function refreshActive() {
  if (!panel || typeof panel.querySelectorAll !== 'function') return;
  let activeEl = null;
  panel.querySelectorAll('.gs-item').forEach((el) => {
    const on = Number(el.dataset && el.dataset.i) === cursor;
    if (el.classList) el.classList.toggle('active', on);
    if (on) activeEl = el;
  });
  if (activeEl && activeEl.scrollIntoView) activeEl.scrollIntoView({ block: 'nearest' });
}

function moveCursor(delta) {
  if (!rows.length) return;
  if (cursor < 0) cursor = delta > 0 ? 0 : rows.length - 1;
  else cursor = Math.max(0, Math.min(rows.length - 1, cursor + delta));
  refreshActive();
}

function goRow(row) {
  if (!row || !row.href) return;
  const href = row.href;
  close(true);
  D.navigate(href);
}

function fallbackSubmit(value) {
  const q = String(value == null ? '' : value).trim();
  close(true);
  const toolsQ = document.getElementById('tools-q');
  const grid = document.getElementById('grid');
  if (toolsQ && grid) {
    // /tools/ 页：把词交给页内筛选框，就地筛（不把用户送走）
    toolsQ.value = q;
    toolsQ.dispatchEvent(new Event('input', { bubbles: true }));
    if (toolsQ.focus) toolsQ.focus();
    if (toolsQ.scrollIntoView) toolsQ.scrollIntoView({ block: 'nearest' });
    return;
  }
  D.navigate('/tools/' + (q ? '?q=' + encodeURIComponent(q) : ''));
}

function submit(input) {
  const raw = String(((activeInput || input || {}).value) || '').trim();
  const target = cursor >= 0 ? rows[cursor] : rows[0] && rows[0].kind === 'intent' ? rows[0] : null;
  if (target) return goRow(target);
  fallbackSubmit(raw);
}

function onKeyDown(e) {
  const input = (e && e.currentTarget) || activeInput;
  const key = e && e.key;
  if (key === 'ArrowDown' || key === 'ArrowUp') {
    if (!opened || !rows.length) return;
    e.preventDefault();
    moveCursor(key === 'ArrowDown' ? 1 : -1);
  } else if (key === 'Enter') {
    e.preventDefault();
    if (!opened) return fallbackSubmit(input && input.value);
    submit(input);
  } else if (key === 'Escape') {
    if (opened) {
      e.preventDefault();
      if (e.stopPropagation) e.stopPropagation();
      close(false);
    } else if (input && input.value) {
      e.preventDefault();
      if (e.stopPropagation) e.stopPropagation();
      close(true);
      if (input.blur) input.blur();
    }
  } else if (key === 'Tab' && opened) {
    close(false);
  }
}

function attr(el, name) {
  if (el.getAttribute) {
    const v = el.getAttribute(name);
    if (v != null) return v;
  }
  return el.dataset ? el.dataset[name] || '' : '';
}

function onPanelClick(e) {
  const t = e && e.target;
  if (!t || typeof t.closest !== 'function') return;
  const hot = t.closest('.gs-hot-btn');
  if (hot) {
    if (e.preventDefault) e.preventDefault();
    const q = attr(hot, 'data-q') || attr(hot, 'q');
    if (activeInput) {
      activeInput.value = q;
      cursor = -1;
      render(q);
      if (activeInput.focus) activeInput.focus();
    }
    return;
  }
  const all = t.closest('.gs-all');
  if (all) {
    if (e.preventDefault) e.preventDefault();
    fallbackSubmit(attr(all, 'data-all') || attr(all, 'all'));
    return;
  }
  const item = t.closest('.gs-item');
  if (item) {
    if (e.preventDefault) e.preventDefault();
    const i = Number(item.dataset ? item.dataset.i : -1);
    const row = rows[i];
    if (row && row.href) goRow(row);
  }
}

function onDocPointer(e) {
  if (!opened) return;
  const t = e && e.target;
  if (t === activeInput) return;
  if (panel && typeof panel.contains === 'function' && panel.contains(t)) return;
  close(false);
}

function reposition() {
  if (opened && activeInput) placePanel(activeInput);
}

/* ---------- 对外接口 ---------- */
export function isOpen() {
  return opened;
}

export function openForInput(input) {
  if (!input) return;
  ensurePanel();
  const changed = activeInput !== input;
  if (changed && activeInput && activeInput.setAttribute) activeInput.setAttribute('aria-expanded', 'false');
  activeInput = input;
  if (!opened) {
    opened = true;
    if (panel) {
      panel.hidden = false;
      panel.setAttribute('aria-hidden', 'false');
    }
    if (document.body && document.body.classList) document.body.classList.add('gs-open');
  }
  if (changed) cursor = -1;
  if (D && D.ensureCss) D.ensureCss('/assets/style.search.css');
  if (input.focus && document.activeElement !== input) {
    try {
      input.focus({ preventScroll: true });
    } catch {
      /* 旧浏览器不接受参数，焦点已在输入框上也不影响 */
    }
  }
  placePanel(input);
  render(input.value);
}

export function close(clear) {
  clearTimeout(debounce);
  if (opened) {
    opened = false;
    if (panel) {
      panel.hidden = true;
      panel.setAttribute('aria-hidden', 'true');
    }
    if (document.body && document.body.classList) document.body.classList.remove('gs-open');
  }
  if (activeInput) {
    if (activeInput.setAttribute) activeInput.setAttribute('aria-expanded', 'false');
    if (clear) activeInput.value = '';
  }
  activeInput = null;
  cursor = -1;
}

export function initGlobalSearch(deps) {
  D = deps;
  ensurePanel();
  if (bound) return;
  bound = true;
  for (const id of ['hero-search', 'search']) {
    const el = document.getElementById(id);
    if (!el) continue;
    if (el.setAttribute) {
      el.setAttribute('role', 'combobox');
      el.setAttribute('aria-expanded', 'false');
      el.setAttribute('aria-controls', 'gsearch');
      el.setAttribute('aria-autocomplete', 'list');
      el.setAttribute('autocomplete', 'off');
    }
    el.addEventListener('input', () => {
      if (!opened || activeInput !== el) openForInput(el);
      else scheduleRender(el);
    });
    el.addEventListener('keydown', onKeyDown);
  }
  if (panel) {
    panel.addEventListener('mousedown', (e) => {
      if (e.preventDefault) e.preventDefault();
    });
    panel.addEventListener('click', onPanelClick);
  }
  if (typeof document.addEventListener === 'function') {
    document.addEventListener('pointerdown', onDocPointer, true);
  }
  if (window.addEventListener) {
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
  }
  const ae = document.activeElement;
  if (ae && (ae.id === 'hero-search' || ae.id === 'search')) openForInput(ae);
}
