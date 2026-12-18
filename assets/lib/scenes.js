/**
 * 场景 Hub（v3.55）
 *
 * 六个场景页：做图与 PDF / 建站上线 / 写作办公 / 数据表格 / 本地 AI / 省钱。
 * 每页四栏（工具 / 资源 / 教程 / 优惠）全部引用既有条目——这个文件不新造数据，只负责：
 *   1) sceneBody(scene)：一份渲染函数，构建期写静态页与 SPA 跳转后重渲染共用；
 *   2) sceneValidate()：构建期闸门（四栏不许空、引用的 id 必须存在、不许重复）；
 *   3) scenePage(slug)：SPA 打开 /scenes/<slug>/ 时取 assets/data/scenes.json 再调 sceneBody。
 * 数据文件 content/scenes.json 只决定「谁属于这个场景」；条目本体仍在原数据文件里。
 */

export const SCENE_SLUGS = ['image-pdf', 'site-build', 'writing-office', 'data-table', 'local-ai', 'save-money'];

const esc = (v) =>
  String(v == null ? '' : v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const at = (v) => esc(v).replace(/'/g, '&#39;');

/** 构建期闸门：返回错误列表（空数组 = 通过） */
export function sceneValidate(scene, refs) {
  const errs = [];
  const s = scene || {};
  const tag = s.slug || '(无 slug)';
  if (!s.slug || !s.zh || !s.lead) errs.push(`${tag}：缺 slug / zh / lead`);
  for (const k of ['tools', 'resources', 'guides', 'deals']) {
    const list = s[k];
    if (!Array.isArray(list) || !list.length) {
      errs.push(`${tag}：${k} 栏为空——四栏都要有内容`);
      continue;
    }
    if (new Set(list).size !== list.length) errs.push(`${tag}：${k} 有重复条目`);
  }
  for (const id of s.tools || []) if (refs && !refs.toolIds.has(id)) errs.push(`${tag}：工具 ${id} 不存在`);
  for (const slug of s.resources || []) if (refs && !refs.resourceSlugs.has(slug)) errs.push(`${tag}：资源合集 ${slug} 不存在`);
  for (const slug of s.guides || []) if (refs && !refs.guideSlugs.has(slug)) errs.push(`${tag}：教程 ${slug} 不存在`);
  for (const id of s.deals || []) if (refs && !refs.dealIds.has(Number(id))) errs.push(`${tag}：优惠 id=${id} 不存在`);
  for (const sub of s.subpages || []) if (!sub || !sub.href || !sub.zh) errs.push(`${tag}：subpages 条目缺 href / zh`);
  return errs;
}

function colTools(scene) {
  const list = scene.tools || [];
  const rows = list
    .map(
      (t) =>
        `<li class="sc-row"><a href="/tools/${at(t.id)}/"><b>${esc(t.name)}</b>${
          t.local ? '<i class="sc-tag">本机</i>' : '<i class="sc-tag sc-tag-on">在线</i>'
        }</a><span class="sc-desc">${esc(t.desc || '')}</span></li>`
    )
    .join('');
  return (
    `<section class="sc-col" data-col="tools"><h2>工具 <span class="sc-n">${list.length}</span></h2>` +
    `<ul class="sc-list">${rows}</ul>` +
    `<p class="sc-more"><a href="/tools/">全部工具 →</a></p></section>`
  );
}

function colResources(scene) {
  const list = scene.resources || [];
  const rows = list
    .map(
      (r) =>
        `<li class="sc-row"><a href="/resources/${at(r.slug)}/"><b>${esc(r.title)}</b><i class="sc-tag">${esc(r.count)} 条</i></a></li>`
    )
    .join('');
  return (
    `<section class="sc-col" data-col="resources"><h2>资源 <span class="sc-n">${list.length}</span></h2>` +
    `<ul class="sc-list">${rows}</ul>` +
    `<p class="sc-more"><a href="/resources/">资源库 →</a></p></section>`
  );
}

function colGuides(scene) {
  const list = scene.guides || [];
  const rows = list
    .map(
      (g) =>
        `<li class="sc-row"><a href="/guides/${at(g.slug)}/"><b>${esc(g.title)}</b>${
          g.tested ? '<i class="sc-tag sc-tag-ok">实测</i>' : ''
        }</a><span class="sc-desc">${esc(g.category || '')}</span></li>`
    )
    .join('');
  return (
    `<section class="sc-col" data-col="guides"><h2>教程 <span class="sc-n">${list.length}</span></h2>` +
    `<ul class="sc-list">${rows}</ul>` +
    `<p class="sc-more"><a href="/guides/">全部教程 →</a></p></section>`
  );
}

function colDeals(scene) {
  const list = scene.deals || [];
  const rows = list
    .map((d) => {
      const href = d.verified ? '/deals/?view=featured' : '/deals/?view=all';
      const st = d.verified ? `已核实 · ${esc(d.verifiedAt || '')}` : '待核实';
      return (
        `<li class="sc-row"><a href="${href}"><b>${esc(d.title)}</b><i class="sc-tag${d.verified ? ' sc-tag-ok' : ' sc-tag-warn'}">${st}</i></a>` +
        `<span class="sc-desc">${esc(d.valueText || '')}${d.endAt ? ` · 截止 ${esc(d.endAt)}` : ''}</span></li>`
      );
    })
    .join('');
  return (
    `<section class="sc-col" data-col="deals"><h2>优惠 <span class="sc-n">${list.length}</span></h2>` +
    `<ul class="sc-list">${rows}</ul>` +
    `<p class="sc-more"><a href="/deals/">优惠库（标核实状态）→</a></p></section>`
  );
}

/** 场景页正文（静态页与 SPA 共用这一份） */
export function sceneBody(scene) {
  const subs = (scene.subpages || []).length
    ? `<nav class="sc-subs" aria-label="AI 子页">${scene.subpages
        .map((x) => `<a href="${at(x.href)}">${esc(x.zh)}</a>`)
        .join('')}</nav>`
    : '';
  return (
    subs +
    `<div class="sc-grid" data-scene="${at(scene.slug)}">` +
    colTools(scene) +
    colResources(scene) +
    colGuides(scene) +
    colDeals(scene) +
    `</div>` +
    `<p class="sc-note">四栏都只列站内已有条目；优惠只从优惠库按 id 取，核实状态与日期照原样标出，待核实的不会写成已核实。</p>`
  );
}

/** SPA 打开 /scenes/<slug>/：按需取 assets/data/scenes.json（不进启动数据、进离线包） */
export async function scenePage(slug) {
  let data = null;
  try {
    const r = await fetch('/assets/data/scenes.json');
    if (r.ok) data = await r.json();
  } catch {
    data = null;
  }
  const sc = data && (data.scenes || []).find((s) => s.slug === slug);
  if (!sc) {
    return `<div class="page"><h1>场景</h1><p>场景数据这次没取到。刷新一次试试；断网时请从离线包打开本页。</p><p><a href="/">← 回首页</a></p></div>`;
  }
  return `<div class="page"><h1>${esc(sc.zh)}</h1><p class="lead">${esc(sc.lead)}</p>${sceneBody(sc)}</div>`;
}
