#!/usr/bin/env node
/* ToolHub MCP server（v3.70）：把站里的家底暴露给本机 MCP 客户端。
 *
 * 为什么它不违反「无服务端」边界（2026-11-27 决策三）：
 *   这是纯本地 stdio 进程——客户端（Claude Desktop / WorkBuddy / 任何 MCP host）
 *   把它当子进程拉起来，走标准输入输出，不开端口、不收请求、不存用户数据。
 *   它是「发现层」，不是「执行层」：MCP 客户端能搜到工具、读到教程步骤和已核实优惠，
 *   真正跑工具仍然要打开对应的网页（74 个本地工具全在浏览器里跑）。
 *
 * 数据从构建产物读（api/tools.json / guides/index.json / assets/data/deals.json），
 * 与网站同源——不另维护第二份清单，verify 会钉住两边的条数一致。
 *
 * 协议：MCP stdio 传输 = 按行分隔的 JSON-RPC 2.0。实现了客户端启动所需的最小集：
 *   initialize / notifications/initialized / ping / tools/list / tools/call。
 * 零依赖：不用 SDK，一个文件就能跑，`node scripts/mcp-server.mjs`。
 *
 * 客户端配置示例（Claude Desktop / WorkBuddy 等）：
 *   { "mcpServers": { "toolhub": { "command": "node", "args": ["<仓库路径>/scripts/mcp-server.mjs"] } } }
 */

import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { verifiedDeals, DEAL_CATEGORIES } from '../assets/lib/deals.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const BASE = 'https://toolhub.bot.cd';

const readJson = (p) => JSON.parse(readFileSync(join(ROOT, p), 'utf8'));
const API = readJson('api/tools.json');
const GUIDES = readJson('guides/index.json').guides || [];
const DEALS = readJson('assets/data/deals.json');

/* 工具检索：id / 名称 / 描述 / 标签里找词，本地工具排前面（这正是本站与外链目录的分界）。 */
function searchTools(query, category) {
  const q = String(query || '').toLowerCase().trim();
  let pool = API.tools || [];
  if (category) {
    const c = String(category).toLowerCase();
    pool = pool.filter((t) => String(t.category || '').toLowerCase().includes(c));
  }
  if (!q) return pool.slice(0, 10);
  const hit = (t) =>
    [t.id, t.name, t.desc, ...(Array.isArray(t.tags) ? t.tags : [])]
      .join(' ')
      .toLowerCase()
      .includes(q);
  return pool.filter(hit).sort((a, b) => {
    // runtime=link 是「收录的外站」，browser 等是本站可跑的——本地优先，同组按 id 稳定排序
    const la = a.runtime === 'link' ? 1 : 0;
    const lb = b.runtime === 'link' ? 1 : 0;
    return la - lb || String(a.id).localeCompare(String(b.id));
  }).slice(0, 10);
}

function toolLine(t) {
  const runs = t.runtime === 'link' ? '外站收录' : '本站可跑';
  return `- ${t.name}（id: ${t.id} · ${t.category} · ${runs}）${t.desc}\n  ${t.url}`;
}

function getTool(id) {
  const t = (API.tools || []).find((x) => x.id === id);
  if (!t) return null;
  const guides = GUIDES.filter((g) => (g.tools || []).includes(id)).map((g) => ({ title: g.title, url: `${BASE}/guides/${g.slug}/` }));
  return { ...t, relatedGuides: guides };
}

/* 教程正文按篇取：步骤、坑、回退都给文本——MCP 客户端要的是「能照着做的事」，不是链接列表。 */
function getGuide(slug) {
  const idx = GUIDES.find((g) => g.slug === slug);
  if (!idx) return null;
  let body = {};
  try {
    body = readJson(join('guides', slug + '.json'));
  } catch {
    body = {};
  }
  const steps = (body.steps || []).map((s, i) => `${i + 1}. ${s.title || s.body || ''}`.trim());
  return {
    title: idx.title,
    tagline: idx.tagline || '',
    category: idx.category,
    minutes: idx.minutes,
    url: `${BASE}/guides/${slug}/`,
    prereqs: (body.prereqs || []).map((p) => p.body || p.title || ''),
    steps,
    pitfalls: (body.pitfalls || []).map((p) => p.body || p.title || ''),
    faq: (body.faq || []).map((f) => ({ q: f.title || f.q || '', a: (f.a || f.body || '').slice(0, 300) })),
  };
}

function verifiedDealsText(now = Date.now()) {
  const list = verifiedDeals(DEALS, now);
  if (!list.length) return '现在没有在架的已核实优惠（都到期下架了）——过几天再看，或看 /deals/?view=verified。';
  const fmt = (d) => (d ? String(d).slice(0, 10) : '长期');
  return list
    .map(
      (x) =>
        `- ${x.title}（核实于 ${String(x.lastVerifiedAt || '').slice(0, 10)} · 截止 ${fmt(x.endAt)}）\n  ${x.conditions || ''}\n  ${BASE}/deals/?view=verified`
    )
    .join('\n');
}

/* ---------- 工具定义：schema 给客户端做参数校验，description 写清边界 ---------- */
const TOOLS = [
  {
    name: 'toolhub_search_tools',
    description:
      '在 ToolHub（toolhub.bot.cd）的 144 个工具里按关键词搜索。74 个是本站浏览器里直接可跑的本地工具（数据不出本机），70 个是人工收录的开源工具官网。返回名称、说明与打开链接——真正使用请打开链接在浏览器里跑。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '关键词，如「json」「图片压缩」「二维码」；留空返回前 10 个' },
        category: { type: 'string', description: '按分类过滤，如「文本」「图片」「数据」「AI」「建站」' },
      },
    },
    run: (args) => {
      const hits = searchTools(args.query, args.category);
      if (!hits.length) return `没有匹配「${args.query || ''}」的工具。试试更短的词，或换分类（文本 / 图片 / 数据 / AI / 建站）。`;
      const local = hits.filter((t) => t.runtime !== 'link').length;
      return `命中 ${hits.length} 个（其中 ${local} 个本站可跑）：\n` + hits.map(toolLine).join('\n');
    },
  },
  {
    name: 'toolhub_get_tool',
    description: '按 id 查一个工具的详情：说明、分类、运行方式、开源协议、链接，以及站内哪些教程用到它。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: '工具 id，如 json-format、image-compress' } },
      required: ['id'],
    },
    run: (args) => {
      const t = getTool(String(args.id || '').trim());
      if (!t) return `没有 id 为「${args.id}」的工具。先用 toolhub_search_tools 搜关键词拿到正确的 id。`;
      const lines = [
        `${t.name}（id: ${t.id}）`,
        `说明：${t.desc}`,
        `分类：${t.category} · 运行：${t.runtime === 'link' ? '外站收录（打开官网用）' : '本站浏览器可跑'} · 协议：${t.license || '未标注'}`,
        `链接：${t.url}`,
      ];
      if (t.source) lines.push(`来源：${t.source}`);
      if (t.relatedGuides.length) lines.push(`相关教程：${t.relatedGuides.map((g) => `${g.title}（${g.url}）`).join('；')}`);
      return lines.join('\n');
    },
  },
  {
    name: 'toolhub_list_guides',
    description:
      '列出 ToolHub 的 30 篇手把手教程（每篇都有前置条件、风险与回退路径，11 篇带机器实测数据）。可按分类过滤：建站与上线 / 自建与内网 / 小程序与手机 / AI 与效率 / 图片与文档。',
    inputSchema: {
      type: 'object',
      properties: { category: { type: 'string', description: '可选，按分类过滤' } },
    },
    run: (args) => {
      let list = GUIDES;
      if (args.category) {
        const c = String(args.category).toLowerCase();
        list = list.filter((g) => String(g.category || '').toLowerCase().includes(c));
      }
      if (!list.length) return '这个分类下没有教程。可用分类：建站与上线 / 自建与内网 / 小程序与手机 / AI 与效率 / 图片与文档。';
      return list
        .map((g) => `- ${g.title}（${g.category} · ${g.difficulty} · ${g.minutes} 分钟）\n  ${g.tagline || ''}\n  ${BASE}/guides/${g.slug}/`)
        .join('\n');
    },
  },
  {
    name: 'toolhub_get_guide',
    description: '按 slug 读一篇教程的正文骨架：前置条件、步骤清单、常见的坑与 FAQ——适合让 AI 带着读者走完一遍。',
    inputSchema: {
      type: 'object',
      properties: { slug: { type: 'string', description: '教程 slug，从 toolhub_list_guides 拿' } },
      required: ['slug'],
    },
    run: (args) => {
      const g = getGuide(String(args.slug || '').trim());
      if (!g) return `没有 slug 为「${args.slug}」的教程。先用 toolhub_list_guides 列出全部教程拿正确的 slug。`;
      const parts = [`${g.title}（${g.category} · 约 ${g.minutes} 分钟）\n${g.tagline}\n${g.url}`];
      if (g.prereqs.length) parts.push('前置条件：\n' + g.prereqs.map((p) => '- ' + p).join('\n'));
      if (g.steps.length) parts.push('步骤：\n' + g.steps.join('\n'));
      if (g.pitfalls.length) parts.push('常见的坑：\n' + g.pitfalls.map((p) => '- ' + p).join('\n'));
      if (g.faq.length) parts.push('FAQ：\n' + g.faq.map((f) => `Q: ${f.q}\nA: ${f.a}`).join('\n'));
      return parts.join('\n\n');
    },
  },
  {
    name: 'toolhub_verified_deals',
    description:
      '列出 ToolHub 人工核过条件的优惠（每条带核实日期与截止时间，过期自动下架）。这些是开发工具与学生/教育资格类优惠，不包含加密货币与需要入金交易的高风险条目。',
    inputSchema: { type: 'object', properties: {} },
    run: () => verifiedDealsText(),
  },
];

/* ---------- stdio JSON-RPC：按行收发，未知方法回 -32601，不崩 ---------- */
const SERVER_INFO = { name: 'toolhub', version: '1.0.0' };

function reply(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
}
function replyError(id, code, message) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n');
}

const handle = (msg) => {
  const { id, method, params } = msg || {};
  switch (method) {
    case 'initialize':
      reply(id, {
        protocolVersion: (params && params.protocolVersion) || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      });
      return;
    case 'notifications/initialized':
    case 'notifications/cancelled':
      return; // 通知不回
    case 'ping':
      reply(id, {});
      return;
    case 'tools/list':
      reply(id, {
        tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
      });
      return;
    case 'tools/call': {
      const name = params && params.name;
      const tool = TOOLS.find((t) => t.name === name);
      if (!tool) {
        replyError(id, -32602, `没有名为 ${name} 的工具。可用：${TOOLS.map((t) => t.name).join(', ')}`);
        return;
      }
      try {
        const text = String(tool.run((params && params.arguments) || {}));
        reply(id, { content: [{ type: 'text', text }], isError: false });
      } catch (e) {
        reply(id, { content: [{ type: 'text', text: `工具执行失败：${e.message}` }], isError: true });
      }
      return;
    }
    default:
      if (id != null) replyError(id, -32601, `不支持的方法：${method}`);
  }
};

const rl = createInterface({ input: process.stdin, terminal: false });
rl.on('line', (line) => {
  const s = line.trim();
  if (!s) return;
  let msg;
  try {
    msg = JSON.parse(s);
  } catch {
    return; // 非整行的杂音按协议忽略，不回不崩
  }
  try {
    handle(msg);
  } catch (e) {
    if (msg && msg.id != null) replyError(msg.id, -32603, `内部错误：${e.message}`);
  }
});
rl.on('close', () => process.exit(0));

// 启动自检：数据缺了就当场报错退出，不给客户端一个「能连上但查不到东西」的空壳
for (const f of ['api/tools.json', 'guides/index.json', 'assets/data/deals.json']) {
  try {
    readJson(f);
  } catch (e) {
    console.error(`toolhub mcp: 数据文件读取失败 ${f}（先跑 npm run build:prod）: ${e.message}`);
    process.exit(1);
  }
}
if (!(API.tools || []).length || !GUIDES.length) {
  console.error('toolhub mcp: 数据为空——先跑 npm run build:prod 再启动');
  process.exit(1);
}
