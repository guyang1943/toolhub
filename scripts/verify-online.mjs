#!/usr/bin/env node
// 上线复验：一次回答「发上去了吗、线上是不是这一版」。
// 这轮踩过的坑都在这里收口：
//   1) 推完立刻探新路径会 404 —— Pages 构建有几十秒滞后，不是没发上去；
//   2) 本机 node 的 fetch 直连 GitHub Pages 会间歇超时（curl 走系统代理才稳）；
//   3) 判断「哪一版在线」最可靠的证据是 sw.js 里的版本号，它跟 changelog.json 走。
// 用法：node scripts/verify-online.mjs [https://toolhub.bot.cd] [--wait 90]
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const BASE = (args.find((a) => a.startsWith('http')) || 'https://toolhub.bot.cd').replace(/\/$/, '');
const waitIdx = args.indexOf('--wait');
const WAIT = waitIdx >= 0 ? Number(args[waitIdx + 1] || 90) : 0;

// v3.23：工作流页与它的三个文件都在这里。新页面上线时最容易漏的正是这一步——
// 本地七套测试全绿、推送也成功，但线上少个文件，用户点进去就是空壳。
// 加页面时同步加一条：页面本体、它按需加载的脚本、它读的数据。
const PATHS = [
  '/', '/tools/', '/guides/', '/categories/', '/categories/image/', '/evaluations/',
  '/workflows/', '/workflows/workflows.json',
  '/assets/workflow.js', '/assets/style.workflows.css', '/assets/lib/workflow-core.js',
  '/sw.js', '/assets/content-pages.js', '/sitemap.xml',
  // v3.24：llms.txt 是新发布物（给 AI 抓取）。它不在任何页面里，漏传不会有 404 报错，
  // 只有「AI 拿不到」——线上核对必须主动探一次。
  '/llms.txt',
  // v3.24：资源正文从 resources.json 拆出来了。它是合集页唯一的正文来源，
  // 漏传这一份不会报错，只会让所有合集页的正文变成空白——线上核对必须盯着它。
  '/resources.json', '/resources-notes.json', '/resources/icons/',
  // v3.25 / v3.26 / v3.27 连着三版都在「手抽探活」：发完版拿浏览器点几个新页面看 200，
  // 因为这份清单一直没跟着长。/categories/ai/ 尤其冤——它是 10 个分类页里唯一没被探过的，
  // 而分类页是 SPA 的主入口之一，静态文件缺席时线上表现是「点进去空白」，不是 404。
  '/categories/ai/',
  // 本地工具页：抽三个不同技术路线的（Canvas / 媒体解码 / 动态注入第三方库），
  // 它们坏掉的方式各不相同（白屏 / 静默无反应 / 点了没反应），只探首页发现不了。
  '/tools/image-round/', '/tools/media-info/', '/tools/barcode-gen/',
  // 工具目录里的同源第三方库：它只被 barcode-gen 动态 <script> 注入，页面本身 200 也可能是 404 的库。
  // 漏传这一个文件，线上表现是「条码工具点了没反应」，控制台才有一行 404。
  '/tools/barcode-gen/jsbarcode.min.js',
  // v3.28：教程从 1 篇变 5 篇，新增的四篇共用一层正文渲染（assets/lib/guide-text.js）。
  // 只探 /guides/ 总览是不够的：总览 200 只说明列表在，单篇的正文渲染坏了要真打开才看得见
  // （静态页把 ``` 原样拼进 HTML，示例里的 <html> 会被浏览器吃掉，页面看着「少了一段」而不是报错）。
  // 抽两篇：一篇带围栏代码块（渲染层最容易坏的地方），一篇是最高访问量的入口类目。
  '/guides/github-pages-first-site/', '/guides/custom-domain/',
  // v3.29：教程 5 篇变 8 篇。抽两种最不一样的：一篇是纯站内工具串起来的流程（工具用法），
  // 一篇是 risk=high、唯一会渲染 .guide-risk 风险块的（开源部署）。这两篇坏了的表现完全不同。
  '/guides/toolhub-image-pipeline/', '/guides/cloudflare-tunnel-home/',
  // v3.29 第三批四篇（muse 草稿）：抽一篇带围栏代码块的（pwa-install，围栏前后少一个空行
  // 就会把 ``` 原样吐到页面上）和一篇 risk=mid 的（小程序注册，规定不渲染风险块）。
  '/guides/pwa-install/', '/guides/wechat-miniprogram-first/',
  // muse-guides-batch-4 第四批三篇：Actions 工作流 / AI 提示词 / AI 批量处理，都是 risk=low。
  // 三篇全探，不只抽样：这一批的正文里有整段 YAML 和提示词模板，渲染坏了是「少一段」而不是 404。
  '/guides/github-actions-deploy/', '/guides/ai-prompts-resume/', '/guides/ai-batch-media/',
  // 第五批：用 WorkBuddy 资料库搭工作台。正文有两段「一句话示例」围栏，且是首篇
  // 讲云端资料库 + 公开发布权限的 mid 风险篇，探一篇就能同时盯住渲染与权限提示。
  '/guides/workbuddy-workbench/',
  // 教程页与 SPA 共用的正文渲染模块——它一坏，五篇的代码示例同时出问题。
  '/assets/lib/guide-text.js',
  // TP7：5 个新工具页逐个探（页面 200 不代表工具能用），外加它们按需注入的四个 vendor 文件。
  // 这四个漏传时页面照常 200，只有点「运行」才会发现库 404，所以必须主动探。
  '/tools/ua-parse/', '/tools/mock-data/', '/tools/json-yaml/', '/tools/ascii-art/', '/tools/pinyin-convert/',
  '/assets/vendor/js-yaml.min.js', '/assets/vendor/figlet.min.js', '/assets/vendor/figlet-fonts.js',
  '/assets/vendor/pinyin.min.js',
  // v3.32：教程到 16 篇这个规模，抽样就没道理了——之前每批只抽 2–3 篇，剩下 6 篇
  // 从上线起从没被线上探过。单篇坏掉的表现是「少一段正文」或「示例原样吐出来」，
  // 总览页 200 完全看不出来，只有真打开那一页才知道。至此 16 篇全探。
  '/guides/tv-box-server/', '/guides/cloudflare-free/', '/guides/github-first-lesson/',
  '/guides/ollama-local-ai/', '/guides/phone-automation/', '/guides/miniprogram-cloud/',
  // v3.31 加的端口声明与它的加载器一直没进这份清单：它们只在助手推荐流程时才取，
  // 漏传的表现是「打了字没反应」，控制台才有一行 404——正是这份清单要盯的那类沉默故障。
  '/tools/io.json', '/assets/lib/tool-io.js',
  // v3.32：浏览器改取目录的「启动副本」。漏传这一份，线上首页的目录卡片会整片消失
  // （源文件还在，但没有任何页面去取它了）。
  '/tools/directory-boot.json',
  // v3.43–v3.48：这份清单从 v3.32 起就没再长过，中间连着六版新页面全靠人工抽探，
  // 而它们坏掉的样子和前面几批一模一样——HTTP 200，页面空白。
  // AI 中心五个入口各自按需取一份数据：首页四卡 + 矩阵（季度级数据，带 checkedAt）
  // + 选址（决策表）+ 成本（纯前端换算器）+ 教程（HOW_GROUPS 双份清单里的第二份）。
  // 少任何一个，对应那一页在线上都是「点进去空白」，而 200 让抽探看不出来。
  '/ai/', '/ai/matrix/', '/ai/where/', '/ai/cost/', '/ai/how/',
  '/assets/data/ai-matrix.json', '/assets/style.ai.css',
  '/assets/lib/ai-matrix.js', '/assets/lib/ai-where.js', '/assets/lib/ai-cost.js', '/assets/lib/ai-how.js',
  // 精选与优惠库是同一种形态：正文全在那一个 JSON 里，页面只是个壳。
  // 数据漏传时页面 200、列表零条，是这份清单最该盯的那类沉默故障（v3.46 / v3.48）。
  '/picks/', '/picks.json', '/assets/lib/picks.js', '/assets/style.picks.css',
  '/deals/', '/assets/data/deals.json', '/assets/lib/deals.js', '/assets/style.deals.css',
  // v3.56：/now/ 周更页。正文只在壳里，数字全在 now.json；漏传就是页面 200、周表空白。
  '/now/', '/assets/data/now.json', '/assets/lib/now.js', '/assets/style.now.css',
  // v3.57：/more/ 更多栏目（栏目台账）。正文是壳，日期与分类全在 columns.json；漏传就是页面 200、台账空白。
  '/more/', '/assets/data/columns.json', '/assets/lib/columns.js', '/assets/style.more.css',
  // v3.53：首页重构新增的数据/模块/样式（首页模块、SPA 回首页重画、工具箱网格搬 /tools/）。
  '/assets/data/home.json', '/assets/lib/home-view.js', '/assets/lib/tools-page.js', '/assets/style.tools.css',
  // v3.54：统一搜索的按需模块与索引。漏传时页面 200，只是「一搜就空」——必须主动探。
  '/assets/data/search-index.json', '/assets/lib/search-core.js', '/assets/lib/global-search.js', '/assets/style.search.css',
];

async function get(path, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(BASE + path, { signal: AbortSignal.timeout(12000) });
      return r;
    } catch {
      // 直连超时是常态，隔一秒再来；三次都不通才判失败
      await new Promise((res) => setTimeout(res, 1000));
    }
  }
  return null;
}

function localVersion() {
  const cl = JSON.parse(readFileSync(join(root, 'changelog.json'), 'utf8'));
  const list = cl.entries || cl;
  // changelog 里存的是 "v3.14"，sw.js 里是 "toolhub-v3.14"。统一在这里收口成完整 token，
  // 免得调用处再拼一次前缀（v3.14 首次上线时就这样比出了 "toolhub-vv3.14"，误报未到位）。
  const v = String(list[0].version || list[0].v || '').replace(/^v/, '');
  return 'toolhub-v' + v;
}

function gitHead(kind) {
  try {
    const out =
      kind === 'local'
        ? execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' })
        : execFileSync('git', ['ls-remote', 'origin', 'main'], { cwd: root, encoding: 'utf8', timeout: 60000 });
    return out.trim().slice(0, 7);
  } catch {
    return '?';
  }
}

if (WAIT) {
  // Pages 构建滞后：先探一次，404 就等（不是失败）
  const first = await get('/', 1);
  const probe = await get('/sw.js', 1);
  const txt = probe ? await probe.text() : '';
  const v = (txt.match(/toolhub-v[\d.]+/) || [])[0];
  if (!first || first.status !== 200 || v !== localVersion()) {
    console.log(`   首次探测：${first ? first.status : '超时'} / ${v || '无版本号'}，等 ${WAIT}s 再验（Pages 构建有滞后）`);
    await new Promise((res) => setTimeout(res, WAIT * 1000));
  }
}

const rows = [];
for (const p of PATHS) {
  const r = await get(p);
  rows.push({ p, code: r ? r.status : 0 });
}
const sw = await get('/sw.js');
const swText = sw ? await sw.text() : '';
const online = (swText.match(/toolhub-v[\d.]+/) || ['(读不到)'])[0];
const local = localVersion();
const head = gitHead('local');
const remote = gitHead('remote');

const bad = rows.filter((r) => r.code !== 200);
console.log(`🌐 线上复验 ${BASE}`);
for (const r of rows) console.log(`   ${r.code === 200 ? '✅' : '❌'} ${String(r.code).padEnd(3)} ${r.p}`);
console.log(`   版本  线上 ${online} / 本地 ${local}${online === local ? ' ✅' : ' ❌'}`);
// 「查不到远端 HEAD」不等于「没推上去」。这个脚本跑在沙箱里时读不到 SSH 凭证，
// git ls-remote 会失败并返回 '?'；把它当成未推送，就会得出「上线未确认」这种假结论
// （v3.23 当场踩到：其实 ef8fa61 早已推上去，只是脚本自己查不动）。
// 所以分三种状态：一致 / 不一致 / 查不到（跳过，不参与判定）。
const remoteKnown = remote !== '?';
console.log(
  `   提交  本地 ${head} / 远端 ${remoteKnown ? remote : '查不到（本机无 GitHub 凭证，跳过）'}` +
    (!remoteKnown ? ' ⏭️' : head === remote ? ' ✅ 已推送' : ' ⚠️ 未推送')
);

const ok = !bad.length && online === local && (!remoteKnown || head === remote);
console.log(ok ? '\n✅ 上线确认：路径全通，线上就是本地这一版' : '\n❌ 上线未确认，按上面标红的项排查');
process.exit(ok ? 0 : 1);
