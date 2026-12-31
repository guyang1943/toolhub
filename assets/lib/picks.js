/**
 * 每周精选（v3.46）
 *
 * 这一页与 /guides/、/resources/ 的区别在**时间**：那两页是目录，客观上「有多少算多少」；
 * 这一页是编辑动作，一期只放五个，凑不够就不发。所以数据里每一条都必须回答
 * 「替掉了什么、要什么代价、不适合谁」——只写「很强大、很轻量」的那种推荐，
 * 与电商详情页没有区别。
 *
 * 正文只有这一份：build-pages 生成静态页时调 picksBody()，SPA 跳转后调同一个函数。
 */

export const PICKS_LEAD =
  '一期五个，攒够才发。这里不放「本周热门」，只放我自己愿意推荐给朋友的东西——' +
  '每一条都写明它替掉哪个付费服务、需要一台什么机器、以及不适合谁。';

/** 数据闸门允许的取值。新增取值必须同时改这里，避免页面上出现「授权：随便」这种字。 */
export const PICKS_LICENSE = ['MIT', 'Apache-2.0', 'AGPL-3.0', 'GPL-3.0-or-later'];
export const PICKS_RUNS = ['docker', 'binary', 'node', 'compose'];

const RUNS_TEXT = {
  docker: '一个容器',
  binary: '一个二进制',
  node: '一个 Node 服务',
  // v3.61：Immich / Plane / Plausible CE 这类一个服务要起好几个容器的，不能写「一个容器」
  compose: '一份 compose 文件',
};

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/**
 * 构建期闸门。返回错误数组（空数组=通过），由 build-pages 决定是警告还是中止构建。
 *
 * 为什么这些必须挡在构建期：精选页的腐坏长得像「内容」，不像「故障」——
 * 一条链接写错、一个授权写成「开源」、一段 why 只有六个字，页面照常渲染，
 * 只有打开逐条读才发现。而这一页的可信度全靠逐条写清代价，所以宁可构建失败。
 */
export function picksValidate(picks, { guides = [], today = '', takenNames = [] } = {}) {
  const errs = [];
  const issues = (picks && picks.issues) || [];
  if (!issues.length) errs.push('picks.issues 为空：至少要有一期');

  const taken = new Set(takenNames.map((n) => String(n).toLowerCase()));
  const seenUrl = new Set();
  const seenNo = new Set();

  issues.forEach((it, i) => {
    const where = `第 ${it.no} 期`;
    if (!Number.isInteger(it.no) || it.no !== i + 1) errs.push(`${where}：期号必须从 1 连续递增（当前数组第 ${i + 1} 项是 ${it.no}）`);
    if (seenNo.has(it.no)) errs.push(`${where}：期号重复`);
    seenNo.add(it.no);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(it.date || '')) errs.push(`${where}：date 必须是 YYYY-MM-DD（当前 ${it.date}）`);
    else if (today && it.date > today) errs.push(`${where}：date 在未来（${it.date} > ${today}）`);
    if (!it.theme) errs.push(`${where}：缺 theme（这一期的共同点是什么）`);
    if (!it.note || String(it.note).length < 20) errs.push(`${where}：note 太短，写清这一期为什么放在一起`);

    const items = it.items || [];
    if (items.length < 3) errs.push(`${where}：只有 ${items.length} 条。少于三条不成一期，宁可不发`);

    items.forEach((x, j) => {
      const at = `${where} 第 ${j + 1} 条（${x.name || '未命名'}）`;
      if (!x.name) errs.push(`${at}：缺 name`);
      if (!/^https:\/\//.test(x.url || '')) errs.push(`${at}：url 必须是 https 链接`);
      if (seenUrl.has(x.url)) errs.push(`${at}：url 与前面某条重复`);
      seenUrl.add(x.url);
      if (!PICKS_LICENSE.includes(x.license)) errs.push(`${at}：license 必须是 ${PICKS_LICENSE.join(' / ')} 之一（当前 ${x.license}）`);
      if (!PICKS_RUNS.includes(x.runs)) errs.push(`${at}：runs 必须是 ${PICKS_RUNS.join(' / ')} 之一（当前 ${x.runs}）`);
      if (!x.replaces) errs.push(`${at}：缺 replaces——它替掉的是什么，这是这一页的立论`);
      if (String(x.why || '').length < 40) errs.push(`${at}：why 只有 ${String(x.why || '').length} 字，至少 40 字并写出代价`);
      if (!x.for) errs.push(`${at}：缺 for（适合谁）`);
      if (!x.notFor) errs.push(`${at}：缺 notFor——不写「不适合谁」的推荐等于广告`);
      if (x.guide && !guides.some((g) => g.slug === x.guide)) errs.push(`${at}：guide 指向不存在的教程 ${x.guide}`);
      // 不自荐：站里已收录的工具不该出现在「精选」里，否则这一页就成了自家的推荐位
      if (taken.has(String(x.name || '').toLowerCase())) errs.push(`${at}：这个名字与站内已收录工具重名，精选不推自己站里的东西`);
    });
  });

  if (picks && picks.updated && today && picks.updated > today) errs.push(`picks.updated 在未来（${picks.updated}）`);
  return errs;
}

/** 正文。静态页与 SPA 共用；h1 与 lead 由外层给，这里只出期号段。 */
export function picksBody(picks) {
  const issues = ((picks && picks.issues) || []).slice().sort((a, b) => b.no - a.no);
  if (!issues.length) return '<p>还没有发过一期。</p>';

  const out = issues.map((it) => {
    const rows = (it.items || [])
      .map(
        (x, i) =>
          `      <div class="pk-row">` +
          `<span class="rank">${String(i + 1).padStart(2, '0')}</span>` +
          `<div class="pk-body">` +
          `<div class="pk-name"><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.name)}</a>` +
          `<span class="pk-tag">${esc(x.license)}</span><span class="pk-tag">${esc(RUNS_TEXT[x.runs] || x.runs)}</span></div>` +
          `<p class="pk-why">${esc(x.why)}</p>` +
          `<p class="pk-kv"><b>替掉</b>${esc(x.replaces)}</p>` +
          `<p class="pk-kv"><b>适合</b>${esc(x.for)}</p>` +
          `<p class="pk-kv"><b>不适合</b>${esc(x.notFor)}</p>` +
          (x.guide ? `<p class="pk-kv"><a href="/guides/${esc(x.guide)}/">相关教程 →</a></p>` : '') +
          `</div></div>`
      )
      .join('\n');

    return (
      `    <h2 id="n${it.no}">第 ${it.no} 期 · ${esc(it.date)}</h2>\n` +
      `    <p class="pk-theme">${esc(it.theme)}</p>\n` +
      `    <p class="pk-note">${esc(it.note)}</p>\n` +
      `    <div class="pk-rows">\n${rows}\n    </div>`
    );
  });

  const nums = issues.map((it) => `<a href="#n${it.no}">第 ${it.no} 期</a>`).join('　');

  return (
    out.join('\n') +
    `\n    <h2>这一页不做什么</h2>` +
    `    <p>不排名、不打分、不收推广费。五个位置就是五个位置，凑不够就空着；被替掉的服务如果哪天真的更好用了，这里会写「继续用它」。</p>` +
    `    <h2>多久一期</h2><p>${esc(picks.policy || '')}</p>` +
    `    <h2>历史期号</h2><p>${nums}</p>` +
    `    <p>想推荐一个？走<a href="/submit/">投稿</a>，选「资源」那类，写清它替掉了什么、不适合谁——只写「好用」的会被退回来。</p>`
  );
}
