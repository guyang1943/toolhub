/**
 * /ai/how/ —— AI 教程索引（v3.45）
 *
 * 为什么不直接链到 /guides/ 的「AI 与效率」分类：
 * 分类是按「这条路是什么」分的，而读者来的时候脑子里是「我要干一件事」。
 * 同一件事经常会落到不同分类——比如「让 AI 读我的合同」要一篇 AI 教程加一篇 PDF 教程，
 * 它们在 /guides/ 里分属两类，在这里必须排在一起。
 *
 * 两条硬规矩：
 *   1. 每个 slug 必须真实存在，且「AI 与效率」分类里的每一篇都必须在这里出现——
 *      漏一篇就等于悄悄告诉读者「这条路上只有这些」。构建期与 verify 各查一次。
 *   2. 组按任务排，不按工具排，也不按难度排。顺序就是推荐顺序：先选路，再动手。
 */

export const HOW_LEAD =
  '这里按「你要做什么」排，不按工具名、也不按难度。同一件事常常要跨分类才做得完——' +
  '「让 AI 读我的合同」既需要一篇 AI 教程，也需要一篇把扫描件变成可搜索文字的教程，' +
  '所以它们在这里排在一起。';

/** 组：title 是任务，when 是「什么时候看这一组」，items 是 slug。 */
export const HOW_GROUPS = [
  {
    title: '先决定「在哪跑」',
    when: '你在纠结本机还是云端、机器跑不跑得动、要不要给团队统一搭一套。先选路，再学操作——顺序反了会白装一遍。',
    items: [
      { slug: 'ai-model-pick', note: '按内存和显卡选一个真能跑起来的模型' },
      { slug: 'ollama-local-ai', note: '第一次在本机装一个能对话的模型' },
      { slug: 'ai-team-gateway', note: '几个人共用一套入口，Key 不进个人电脑' },
    ],
  },
  {
    title: '读一份长材料',
    when: '合同、手册、一叠 PDF——读完要记住某几条，或者反复问同一批问题。整本塞给对话框是最贵也最不准的做法。',
    items: [
      { slug: 'ai-local-rag', note: '切块、检索、只把命中的几段交给模型，全程本机' },
      { slug: 'pdf-scan-searchable', note: '扫描件先变成能选中的文字，否则后面每一步都建在乱码上' },
    ],
  },
  {
    title: '写东西',
    when: '周报、邮件、简历、方案。目标不是「让 AI 写完」，是写完能直接用，而且读起来是你。',
    items: [
      { slug: 'ai-write-draft', note: '起草之后按三个动作改回自己的话，附事实核对清单' },
      { slug: 'ai-prompts-resume', note: '提示词怎么写：背景、材料、要求三样给全' },
    ],
  },
  {
    title: '写代码与接工具',
    when: '补全不想出本机，或者想让模型能读你的项目文件、调本机的命令。',
    items: [
      { slug: 'local-ai-coding', note: '本地模型接编辑器，什么时候够用、什么时候换云端' },
      { slug: 'ai-mcp-first', note: '第一次接 MCP：只读、限定目录、先验证边界' },
      { slug: 'mcp-toolhub', note: '接本站的 MCP server：AI 直接查 144 个工具、读教程、看已核实优惠' },
      { slug: 'workbuddy-workbench', note: '把 AI 生成的东西变成一个有数据的页面' },
    ],
  },
  {
    title: '花钱与素材',
    when: '账单开始看得见了，或者手里有一批图要处理。这两件事的共同点是：都不需要更聪明的模型，只需要更合适的流程。',
    items: [
      { slug: 'ai-cost-control', note: '五个旋钮按性价比排，三个是改配置级别的' },
      { slug: 'ai-batch-media', note: '一次处理几十张图，不上传、不排队' },
    ],
  },
];

const esc = (s) =>
  String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** 本页引用的全部 slug（去重）。 */
export function howSlugs() {
  return [...new Set(HOW_GROUPS.flatMap((g) => g.items.map((i) => i.slug)))];
}

/**
 * 自检：哪些 slug 在教程数据里找不到，哪些「AI 与效率」的教程没被收进来。
 * 后者更重要——它保证「这个分类里的每一篇都能从这一页走到」。
 */
export function howValidate(guides = []) {
  const known = new Set(guides.map((g) => g.slug));
  const missing = howSlugs().filter((s) => !known.has(s));
  const covered = new Set(howSlugs());
  const uncovered = guides.filter((g) => g.category === 'AI 与效率' && !covered.has(g.slug)).map((g) => g.slug);
  return { missing, uncovered };
}

export function howBody(guides = []) {
  const bySlug = new Map(guides.map((g) => [g.slug, g]));
  const rowsOf = (items) =>
    items
      .map((it, i) => {
        const g = bySlug.get(it.slug);
        // 数据缺失时不静默跳过：留一行显眼的占位，构建期与 verify 另有断言会红。
        if (!g) {
          return `<a class="fl-row" href="/guides/${esc(it.slug)}/"><span class="rank">${String(i + 1).padStart(2, '0')}</span><div class="f-body"><div class="f-name">（缺数据：${esc(it.slug)}）</div><div class="f-desc">教程数据里没有这一篇</div></div><span class="f-meta">—</span></a>`;
        }
        return (
          `<a class="fl-row" href="/guides/${esc(g.slug)}/">` +
          `<span class="rank">${String(i + 1).padStart(2, '0')}</span>` +
          `<div class="f-body"><div class="f-name">${esc(g.title)}</div><div class="f-desc">${esc(it.note || g.tagline)}</div></div>` +
          `<span class="f-meta">${esc(g.difficulty)} · ${esc(g.minutes)} 分钟</span>` +
          `</a>`
        );
      })
      .join('');

  const groups = HOW_GROUPS.map(
    (grp) =>
      `<h3 class="how-t">${esc(grp.title)}</h3>` +
      `<p class="how-when">${esc(grp.when)}</p>` +
      `<div class="how-rows">${rowsOf(grp.items)}</div>`
  ).join('');

  const total = howSlugs().length;

  return `
      <div class="mx-sum"><p class="mx-num"><b>${total}</b> 篇 · <b>${HOW_GROUPS.length}</b> 组</p>
      <p>按任务分，不按工具分。组内的顺序就是建议顺序：先选路，再动手。</p></div>

      <h2>按任务查</h2>
      ${groups}

      <h2>三张参考页，不是教程</h2>
      <p>教程教你「一步步做完」，这三页回答「为什么这么选」。卡住的时候先看它们，比再装一遍更快。</p>
      <ul>
        <li><a href="/ai/where/">这件事该在哪跑</a> —— 按任务与数据敏感度查，每条给出代价。</li>
        <li><a href="/ai/cost/">AI 要花多少钱</a> —— 公式、三个反直觉点、一个换算器，不给价格表。</li>
        <li><a href="/ai/matrix/">AI 能力矩阵</a> —— 七项属性逐条查官方文档，文档没说的留问号。</li>
      </ul>

      <h2>这一页不做什么</h2>
      <p>不按工具名排，不做「AI 教程大全」，也不收搬运的提示词模板。选进来的每一篇都要能走完：
      有前置条件、有每一步的命令、有「翻车了怎么办」。同一件事如果还没人能走通，就不该出现在索引里。</p>
      <p>另外，这一页只收站内自己写的教程。外面有更好的，会在正文里直接给链接——但不会把它们混进这个列表，
      因为没法替别人的步骤负责。</p>`;
}
