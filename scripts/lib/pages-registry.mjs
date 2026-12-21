// 页面注册表：一处声明「本站有哪些页面」，七个脚本读它（v3.20）
//
// 为什么要有这个文件：
//   新增一个页面，过去要改 7 个脚本——build-pages / gen-sw / verify / smoke / spa-render /
//   browser-test / audit，其中 gen-sw 里同一份清单还写了两遍。漏一处不会报错，只会静默失效：
//   62 个目录工具页当初就是这么成为测试盲区的（页面建出来了，没人测）。
//   「七处接线、漏一处不报错」是这一类问题的共同形状，治法是让清单只有一个来源。
//
// 但这里不是「147 个页面逐条列出来」——那只是把七份清单换成一份更长的清单，仍然会漂。
// 所以分两层：
//   · STATIC_PAGES   路径固定的页面，逐条写清楚（15 个）
//   · PAGE_FAMILIES  由数据生成的页面族，只声明**模式**与策略（6 族，133 个页面）
// 新增工具 / 分类 / 教程会自动落进对应的族，不需要改这里，也不需要改任何脚本。
//
// 字段含义：
//   offline  'core' 首屏必需（装完就能打开首页搜索）| 'full' 进完整离线包 | false 不进
//   audit    是否进全站体检：true / 'all' / 'sample'（抽样，页面太多跑不动）| false
//   smoke    是否进冒烟可达性
//
// 消费方：gen-sw（离线包）、verify（双向闸门）、audit（体检范围）、smoke-test（可达性）、
//         build-pages（生成）。browser-test / spa-render-test 不按清单跑，它们测的是行为，
//         但「某个页面有没有被测到」由 verify 的反向闸门兜底：产物里每个页面都必须在册。

/** 路径固定的页面 */
export const STATIC_PAGES = [
  { path: '/', title: '首页', offline: 'core', audit: true, smoke: true },
  // v3.40：AI 中心。它进离线包是有理由的——站内 AI 的两个工具都在本机跑，
  // 断网时「这台机器能跑多大模型」更应该量得出来。
  { path: '/ai/', title: 'AI 中心', offline: 'full', audit: true, smoke: true },
  // v3.43：能力矩阵。它单独进离线包的账算得清——正文只有一张表加一份 10 KB 的 JSON，
  // 而「断网时我还能不能核对这条说法」正是这一页的用处。数据文件由 gen-sw 扫 assets/data 收进包。
  { path: '/ai/matrix/', title: 'AI 能力矩阵', offline: 'full', audit: true, smoke: true },
  // v3.44：决策表与成本页。两页都只有文字和一张表（成本页多一个本机计算器），
  // 进完整离线包的理由和能力矩阵一样——「断网时还能不能查这件事该在哪跑」正是它们的用处。
  { path: '/ai/where/', title: '这件事该在哪跑', offline: 'full', audit: true, smoke: true },
  { path: '/ai/cost/', title: 'AI 要花多少钱', offline: 'full', audit: true, smoke: true },
  // v3.45：教程索引。它只排站内已有的篇目，正文与 /guides/ 同源（guides/index.json），
  // 所以进离线包的代价只有本页 + 那份索引（索引本来就在包里）。
  { path: '/ai/how/', title: 'AI 教程', offline: 'full', audit: true, smoke: true },
  // v3.46：每周精选。进离线包的理由和别的内容页不同——它读的 picks.json 是自带的数据，
  // 断网时「上次看到的五个替代方案」仍然要能翻回来查。
  { path: '/picks/', title: '每周精选', offline: 'full', audit: true, smoke: true },
  // v3.48：优惠库。进离线包的理由和精选一样——它的全部内容在 assets/data/deals.json 里，
  // 断网时「上次看到的那条优惠要什么条件」仍然要能翻回来查。194 KB 只在用户点
  // 「下载离线包」时才下，普通访客打开这一页才取，不进首屏也不进启动数据。
  { path: '/deals/', title: '优惠库', offline: 'full', audit: true, smoke: true },
  // v3.56：/now/ 周更页。节奏表与最近动作都由数据日期推导（assets/data/now.json，不进首屏 CORE），
  // 断网时「这周到底更新了什么」仍然查得到，所以进完整离线包。
  { path: '/now/', title: '本周更新', offline: 'full', audit: true, smoke: true },
  // v3.57：/more/ 更多栏目。四根柱子之外的栏目总览（台账由 assets/data/columns.json 落盘），
  // 断网时「还有哪些栏目、哪些停更了」仍然查得到，所以进完整离线包。
  { path: '/more/', title: '更多栏目', offline: 'full', audit: true, smoke: true },
  { path: '/tools/', title: '全部工具', offline: 'full', audit: true, smoke: true },
  { path: '/categories/', title: '全部分类', offline: 'full', audit: true, smoke: true },
  { path: '/guides/', title: '教程总览', offline: 'full', audit: true, smoke: true },
  { path: '/topics/', title: '专题总览', offline: 'full', audit: true, smoke: true },
  { path: '/evaluations/', title: '测评总览', offline: 'full', audit: true, smoke: true },
  { path: '/resources/', title: '资源库', offline: 'full', audit: true, smoke: true },
  { path: '/compare/', title: '工具对比', offline: 'full', audit: true, smoke: true },
  { path: '/changelog/', title: '更新日志', offline: 'full', audit: true, smoke: true },
  { path: '/about/', title: '关于', offline: 'full', audit: true, smoke: true },
  { path: '/privacy/', title: '隐私说明', offline: 'full', audit: true, smoke: true },
  { path: '/submit/', title: '投稿', offline: 'full', audit: true, smoke: true },
  // v3.20：/feedback/ 以前没进离线包。它是页脚常驻入口，断网点进去就是 404——
  // 「能点到的页面都该在包里」这条比「包小一点」重要。
  { path: '/feedback/', title: '反馈', offline: 'full', audit: true, smoke: true },
  { path: '/batch/', title: '批量处理', offline: 'full', audit: true, smoke: true },
  // v3.22：「我的数据」页。进离线包是有意义的——它读的 localStorage 完全不依赖网络，
  // 断网时正是「我到底存了什么」最需要被查清的时候。
  { path: '/my/', title: '我的数据', offline: 'full', audit: true, smoke: true },
  // v3.23：工作流页。它跑的全是本地工具，断网时更该能用——所以整条链（页面 + 引擎 +
  // workflows.json + 每一步的 run.js）都进离线包，见 gen-sw.mjs。
  { path: '/workflows/', title: '工作流', offline: 'full', audit: true, smoke: true },
  // v3.55：六个场景 Hub（做图与 PDF / 建站上线 / 写作办公 / 数据表格 / 本地 AI / 省钱）。
  // 进完整离线包（四栏数据在 assets/data/scenes.json，由 gen-sw 扫 assets/data 收进包），
  // 但不进首屏 CORE——首页只放 6 条链接，不为场景页付一个字节。
  { path: '/scenes/image-pdf/', title: '场景 · 做图与 PDF', offline: 'full', audit: true, smoke: true },
  { path: '/scenes/site-build/', title: '场景 · 建站上线', offline: 'full', audit: true, smoke: true },
  { path: '/scenes/writing-office/', title: '场景 · 写作办公', offline: 'full', audit: true, smoke: true },
  { path: '/scenes/data-table/', title: '场景 · 数据表格', offline: 'full', audit: true, smoke: true },
  { path: '/scenes/local-ai/', title: '场景 · 本地 AI', offline: 'full', audit: true, smoke: true },
  { path: '/scenes/save-money/', title: '场景 · 省钱', offline: 'full', audit: true, smoke: true },
  { path: '/offline/', title: '离线说明', offline: 'core', audit: true, smoke: true },
];

/** 由数据生成的页面族 */
export const PAGE_FAMILIES = [
  { id: 'tool', title: '工具详情', pattern: /^\/tools\/[^/]+\/$/, offline: 'full', audit: 'all' },
  { id: 'category', title: '分类详情', pattern: /^\/categories\/[^/]+\/$/, offline: 'full', audit: 'sample' },
  { id: 'guide', title: '教程正文', pattern: /^\/guides\/[^/]+\/$/, offline: 'full', audit: 'all' },
  { id: 'topic', title: '专题详情', pattern: /^\/topics\/[^/]+\/$/, offline: 'full', audit: 'sample' },
  { id: 'evaluation', title: '测评正文', pattern: /^\/evaluations\/[^/]+\/$/, offline: 'full', audit: 'sample' },
  { id: 'resource', title: '资源合集', pattern: /^\/resources\/[^/]+\/$/, offline: 'full', audit: 'sample' },
];

/** 所有页面模式（静态页 + 页面族），给「产物是否都在册」的反向闸门用 */
export function pagePatterns() {
  return [
    ...STATIC_PAGES.map((p) => ({ pattern: new RegExp('^' + p.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$'), meta: p })),
    ...PAGE_FAMILIES.map((f) => ({ pattern: f.pattern, meta: f })),
  ];
}

/** 一个构建产物路径（如 '/tools/qrcode/'）是否在册 */
export function matchPage(path) {
  for (const { pattern, meta } of pagePatterns()) if (pattern.test(path)) return meta;
  return null;
}

/** 静态页清单（含 '/'） */
export const staticPaths = () => STATIC_PAGES.map((p) => p.path);

/** 进首屏预缓存的页面 */
export const corePages = () => STATIC_PAGES.filter((p) => p.offline === 'core').map((p) => p.path);

/** 进完整离线包的固定页面（含 core） */
export const fullPages = () => STATIC_PAGES.filter((p) => p.offline).map((p) => p.path);

/** 需要进体检的静态页 */
export const auditPages = () => STATIC_PAGES.filter((p) => p.audit).map((p) => p.path);

/** 需要进冒烟的静态页 */
export const smokePages = () => STATIC_PAGES.filter((p) => p.smoke).map((p) => p.path);

/** 页面族按策略取：'all' 全取，'sample' 每隔 n 个取一个 */
export function familyMeta(id) {
  return PAGE_FAMILIES.find((f) => f.id === id) || null;
}
