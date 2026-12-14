#!/usr/bin/env node
// 优惠页交互性能量尺（v3.51）
//
// 为什么要单独一把尺：这一页的卡顿不是「加载慢」，是**每次按键重建 200 张卡片**。
// Lighthouse 那种分数看不出这个——它只测首屏，不测你打字。所以这里直接量三件事：
//   1. 文档到可交互的耗时与体积（decodedBodySize 是解析成本的下界）；
//   2. 切到「全部在库」重建 200 条要多久；
//   3. 在搜索框里连打 6 个字符，每次 input 到画完要多久（用户感知的卡顿就在这一项）。
//
// 用法：node scripts/serve.mjs --port 8899 &  然后
//       node scripts/deals-perf.mjs http://127.0.0.1:8899 [--json out.json]
// 退出码：0 量到了 / 1 环境不对（浏览器起不来、页面没渲染）
import { spawn } from 'node:child_process';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const args = process.argv.slice(2);
const BASE = (args.find((a) => /^https?:/.test(a)) || 'http://127.0.0.1:8899').replace(/\/$/, '');
// --path= 用来量对照组（例如去掉静态全量列表的探针页），默认就是线上那一页
const PATH = (args.find((a) => a.startsWith('--path=')) || '--path=/deals/?view=featured').slice(7);
const JSON_OUT = args.includes('--json') ? args[args.indexOf('--json') + 1] : '';
const PORT = 9721 + Math.floor(Math.random() * 120);
const PROFILE = join(tmpdir(), 'toolhub-dealsperf-' + Date.now());

const CANDIDATES = [
  process.env.BROWSER_PATH,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);
const exe = CANDIDATES.find((p) => existsSync(p));
if (!exe) {
  console.error('❌ 未找到 Edge / Chrome');
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener('message', (e) => {
      const msg = JSON.parse(e.data);
      const p = msg.id && this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result);
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error('CDP 超时: ' + method));
      }, 30000);
    });
  }
}

async function waitDevtools(port, timeout = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (r.ok) return r.json();
    } catch {}
    await sleep(150);
  }
  throw new Error('DevTools 端口未就绪');
}

const browser = spawn(
  exe,
  [
    '--headless=new',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${PROFILE}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--disable-extensions',
    '--window-size=1440,900',
    BASE + PATH,
  ],
  { stdio: 'ignore' }
);
const bye = () => {
  try {
    browser.kill('SIGKILL');
  } catch {}
  try {
    rmSync(PROFILE, { recursive: true, force: true });
  } catch {}
};
process.on('exit', bye);

// 硬超时：量尺自己挂住比量出坏数字更糟——没输出就没法判断是页面慢还是脚本坏了。
const HARD = setTimeout(() => {
  console.error('❌ 量尺超时（90s 未完成），已放弃');
  bye();
  process.exit(1);
}, 90000);
HARD.unref?.();

const PROBE = `(async () => {
  // 不用 requestAnimationFrame：无头窗口可能被判为不可见，rAF 永不回调，
  // 量尺会挂在这里（踩过一次，5 分钟没输出）。强制布局用读 offsetHeight 代替。
  const raf = () => new Promise((r) => setTimeout(r, 0));
  const nav = performance.getEntriesByType('navigation')[0] || {};
  const res = {
    domInteractive: Math.round(nav.domInteractive || 0),
    domContentLoaded: Math.round(nav.domContentLoadedEventEnd || 0),
    load: Math.round(nav.loadEventEnd || 0),
    responseEnd: Math.round(nav.responseEnd || 0),
    firstPaint: Math.round((performance.getEntriesByType('paint').find((p) => p.name === 'first-contentful-paint') || {}).startTime || 0),
    decodedBodySize: nav.decodedBodySize || 0,
    transferSize: nav.transferSize || 0,
    nodes: document.getElementsByTagName('*').length,
    rowsStatic: document.querySelectorAll('.dl-static .dl-row').length,
    rowsLive: document.querySelectorAll('#dl-results .dl-row').length,
    // 谁在吃这 1 秒：按耗时排序取前 8 条（scout 用，不进断言）
    slow: performance.getEntriesByType('resource')
      .map((e) => ({ u: e.name.replace(location.origin, ''), ms: Math.round(e.duration), kb: Math.round((e.decodedBodySize || 0) / 1024) }))
      .filter((e) => e.ms > 20)
      .sort((a, b) => b.ms - a.ms)
      .slice(0, 8),
  };

  const out = document.getElementById('dl-results');
  const tabAll = document.querySelector('a[data-view="all"]');
  const diag = {
    ready: document.readyState,
    hasApp: !!document.getElementById('deals-app'),
    views: (() => { const v = document.getElementById('dl-views'); return v ? String(v.hidden) : 'none'; })(),
    outRows: out ? out.querySelectorAll('.dl-row').length : -1,
    bodyChars: (document.getElementById('page-body') || document.body).innerHTML.length,
  };
  if (!out || !tabAll) return Object.assign(res, { error: '页面没挂上（#dl-results 或视图条缺失）', diag });

  // 1) 切到「全部在库」：一次同步重建 202 条
  await raf();
  let t0 = performance.now();
  tabAll.click();
  void out.offsetHeight; // 强制布局：只量 innerHTML 解析会低估用户真实感知
  let t1 = performance.now();
  res.switchToAll = Math.round(t1 - t0);
  res.rowsAll = out.querySelectorAll('.dl-row').length;
  res.htmlAllKB = Math.round(out.innerHTML.length / 1024);
  await raf();

  // 1b) 「显示更多」：只追加下一页，不重画前面的；序号必须接着数（重画会让滚动位置跳回顶部）
  const more = out.querySelector('[data-more]');
  if (more) {
    t0 = performance.now();
    more.click();
    void out.offsetHeight;
    t1 = performance.now();
    res.moreMs = Math.round(t1 - t0);
    res.rowsAfterMore = out.querySelectorAll('.dl-row').length;
    const ranks = [...out.querySelectorAll('.rank')].map((n) => n.textContent.trim());
    res.rankFirst = ranks[0] || '';
    res.rankAfter40 = ranks[40] || '';
  }

  // 2) 搜索框连打 6 个字符：每次 input 都整表重建
  const q = document.getElementById('dl-q');
  const keys = ['f', 'r', 'e', 'e', 'd', 'o'];
  res.keystrokes = [];
  if (q) {
    for (const k of keys) {
      q.value += k;
      t0 = performance.now();
      q.dispatchEvent(new Event('input', { bubbles: true }));
      void out.offsetHeight;
      t1 = performance.now();
      res.keystrokes.push(Math.round(t1 - t0));
    }
    res.q = q.value;
    res.rowsAfterType = out.querySelectorAll('.dl-row').length;
  }

  // 3) 重置回精选，量一次视图切换回来
  const reset = document.getElementById('dl-reset');
  if (reset) {
    t0 = performance.now();
    reset.click();
    t1 = performance.now();
    res.resetMs = Math.round(t1 - t0);
  }
  await raf();
  res.nodesAfter = document.getElementsByTagName('*').length;
  res.scrollHeight = document.documentElement.scrollHeight;
  return res;
})()`;

(async () => {
  await waitDevtools(PORT);
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const page = list.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  const cdp = new CDP(ws);
  // 页面报错要看得见：量尺的「未挂载」既可能是设计如此，也可能是脚本炸了，两者得能区分。
  const pageErrs = [];
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      pageErrs.push((d.exception?.description || d.text || '').split('\n')[0].slice(0, 160));
    }
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      pageErrs.push(m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 160));
    }
  });
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  // 直接以目标页启动浏览器：先 about:blank 再 Page.navigate 会在本机偶发
  // 「Inspected target navigated or closed」（进程换主，Runtime 目标失效）。
  // 等的是「挂载完成」而不是「有行」：静态首帧本来就有 8 条精选行，
  // 用行数判断会在 mount 之前就开始量，量出来的数字是假的（踩过一次）。
  for (let i = 0; i < 80; i++) {
    const ready = await evalPage(
      cdp,
      `(() => { const v = document.getElementById('dl-views'); return !!v && v.hidden === false; })()`
    ).catch(() => false);
    if (ready) break;
    await sleep(150);
  }
  await sleep(300);

  const r = await evalPage(cdp, PROBE);
  if (r && r.error) {
    // 对照组（例如去掉静态全量的探针页）不挂脚本，交互项量不到——但解析与首绘仍然可量，
    // 这正是要对比的那部分，所以打出来再退出，不要当成失败。
    console.log('\n📊 ' + PATH + '（未挂载：' + r.error + '）');
    console.log('  文档解码 ' + Math.round(r.decodedBodySize / 1024) + ' KB · 解析约 ' + (r.domInteractive - r.responseEnd) + ' ms · DOMReady ' + r.domContentLoaded + ' ms · 首绘 ' + r.firstPaint + ' ms');
    if (pageErrs.length) console.log('  页面报错：' + pageErrs.slice(0, 3).join(' | '));
    console.log('  诊断：' + JSON.stringify(r.diag));
    clearTimeout(HARD);
    bye();
    process.exit(0);
  }
  const avg = r.keystrokes && r.keystrokes.length ? Math.round(r.keystrokes.reduce((a, b) => a + b, 0) / r.keystrokes.length) : 0;

  console.log('\n📊 ' + PATH + ' 交互性能（' + BASE + '）');
  console.log('─'.repeat(58));
  console.log('  可交互 DOMReady      ' + r.domContentLoaded + ' ms（load ' + r.load + ' ms）');
  console.log('  首字节→DOM 就绪      ' + r.responseEnd + ' → ' + r.domInteractive + ' ms（解析约 ' + (r.domInteractive - r.responseEnd) + ' ms）');
  console.log('  首次内容绘制          ' + r.firstPaint + ' ms');
  console.log('  文档解码体积          ' + Math.round(r.decodedBodySize / 1024) + ' KB');
  console.log('  DOM 节点              ' + r.nodes + '（操作后 ' + r.nodesAfter + '）');
  console.log('  静态兜底行 / 结果行    ' + r.rowsStatic + ' / ' + r.rowsLive);
  console.log('  切到全部在库          ' + r.switchToAll + ' ms，' + r.rowsAll + ' 行，innerHTML ' + r.htmlAllKB + ' KB');
  console.log('  连打 6 键             ' + (r.keystrokes || []).join(' / ') + ' ms（均值 ' + avg + ' ms）');
  console.log('  显示更多              ' + (r.moreMs ?? '-') + ' ms，' + r.rowsAfterMore + ' 行，第 41 条序号 ' + r.rankAfter40 + '（首条 ' + r.rankFirst + '）');
  console.log('  重置                  ' + (r.resetMs ?? '-') + ' ms');
  if (r.slow && r.slow.length) {
    console.log('  最慢的请求');
    for (const s of r.slow) console.log('    ' + String(s.ms + ' ms').padStart(7) + '  ' + String(s.kb + ' KB').padStart(7) + '  ' + s.u);
  }
  console.log('─'.repeat(58));
  if (JSON_OUT) writeFileSync(JSON_OUT, JSON.stringify({ at: new Date().toISOString(), url: BASE, avg, ...r }, null, 1));
  // 量完就退：WebSocket 与浏览器进程会一直挂着，不退就要等硬超时，日志里还会多一行假错误。
  clearTimeout(HARD);
  bye();
  process.exit(0);
})().catch((e) => {
  console.error('❌ 量尺失败：' + e.message);
  bye();
  process.exit(1);
});

async function evalPage(cdp, expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}
