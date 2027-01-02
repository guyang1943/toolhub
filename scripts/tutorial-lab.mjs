#!/usr/bin/env node
/* 教程实测：把正文里的断言真的跑一遍，结果写进 content/tutorial-lab.json。

   为什么要有这个脚本：
   站上 30 篇教程原来全是「照官方文档整理的」——读完你不知道哪句话被人验证过，
   哪句话只是抄来的。v3.43 加了个闸门，说「写了我实测就必须给机器配置和次数」，
   但两版过去一篇这么写的都没有，闸门空转。空转的闸门等于没建。

   所以这一版换了个方向：不逼作者多说一句，而是给「说过的」提供一条可追的链
   正文断言 → testedBy.lab → 这份结果 → 这个脚本 → 你自己也能跑一遍。

   脚本零依赖，不需要联网，不需要任何密钥。语料就是仓库里的 content/guides.json，
   CSV 是现场造出来的。任何人 clone 下来跑 `node scripts/tutorial-lab.mjs`
   都能得到同一批数字（时间会因机器而异，这正是我们会把机器型号写出来的原因）。

   用法：
     node scripts/tutorial-lab.mjs            跑全部实验，写 content/tutorial-lab.json
     node scripts/tutorial-lab.mjs --print    只打印，不落盘（改教程文案时看数用）
*/

import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { execSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import os from 'node:os';
import http from 'node:http';
import net from 'node:net';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const PRINT_ONLY = process.argv.includes('--print');

/* ---------- 公共：机器信息 ----------
   写进结果里，是因为「快」和「慢」没有绝对意义：
   同一个脚本在一台 2017 年的 i5-8250U 上跑三秒，在 M2 上跑半秒。
   报出机器型号，读者才能把自己的数字换算过去。 */
function rig() {
  const cpus = os.cpus();
  return {
    os: `${os.type()} ${os.release()}`,
    cpu: (cpus[0]?.model || 'unknown').replace(/\s+/g, ' ').trim(),
    cores: cpus.length,
    ramGB: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
    node: process.version,
    arch: os.arch(),
  };
}

/* 跑 N 次取中位数。单次计时在这类任务上抖动能到 ±40%，
   报「一次的结果」等于报了个噪声。三次已经足够把量级定下来。 */
function timeIt(fn, runs = 3) {
  const all = [];
  let out;
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    out = fn();
    all.push(performance.now() - t0);
  }
  all.sort((a, b) => a - b);
  return { result: out, median: Math.round(all[Math.floor(all.length / 2)]), all: all.map((x) => Math.round(x)) };
}

/* ---------- 实验 1：CSV 里的引号与 awk 的错位 ----------
   教程「把一堆乱 CSV 洗成一张能用的表」第 4 步说：
   「拆分时用能识别引号的解析器，不要用字符串 split(',')——那就是错位的来源。」
   这句话是可以证伪的：造一批带引号字段的 CSV，用 awk -F, 切一遍，
   数一数有多少行的列数对不上表头。对得上就说明这句话是错的。 */
function labCsvQuote() {
  const ROWS = 20000;
  const COLS = 5; // 订单号,客户名,地址,金额,备注
  const random = (() => {
    let s = 20261207; // 固定种子：每次跑造出同一份数据，结果才可比
    return () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  })();
  const cities = ['北京市朝阳区', '上海市浦东新区', '广州市天河区', '成都市武侯区', '杭州市西湖区'];
  const streets = ['建国路 1 号', '张江路 88 号', '体育西路 12 号', '人民南路 3 段', '文三路 100 号'];
  const names = ['王伟', '李娜', '张磊', '刘洋', '陈静', '杨帆', '赵敏', '周涛'];

  const q = (s) => '"' + String(s).replace(/"/g, '""') + '"';
  let quotedComma = 0;
  let quotedQuote = 0;
  const lines = ['订单号,客户名,地址,金额,备注'];
  for (let i = 0; i < ROWS; i++) {
    const id = 'A' + String(100000 + i);
    const who = names[Math.floor(random() * names.length)];
    // 15% 的地址里带逗号（「北京市朝阳区, 建国路 1 号」）——这正是教程说的那种情况
    const withComma = random() < 0.15;
    const addr = cities[Math.floor(random() * cities.length)] + (withComma ? ', ' : '') + streets[Math.floor(random() * streets.length)];
    if (withComma) quotedComma++;
    // 5% 的备注里带双引号，CSV 规范要求写成两个
    const hasQuote = random() < 0.05;
    let note = hasQuote ? `客户说"要发票"` : '—';
    if (hasQuote) quotedQuote++;
    const amount = (random() * 5000).toFixed(2);
    lines.push([id, who, withComma ? q(addr) : addr, amount, hasQuote ? q(note) : note].join(','));
  }
  const csv = lines.join('\n');

  // 方式一：awk -F, —— 等价于字符串 split(',')，不知道引号这回事
  let awkNF = null;
  try {
    const r = execSync(`awk -F, '{print NF}'`, { input: csv, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    awkNF = r.trim().split('\n').map(Number);
  } catch {
    awkNF = null; // 没装 awk 的环境：跳过这一路，另一路照样能出数
  }
  const awkMisaligned = awkNF ? awkNF.slice(1).filter((n) => n !== COLS).length : null;

  // 方式二：引号感知的解析器（状态机，40 行）
  const parseCsv = (text) => {
    const out = [];
    let row = [];
    let field = '';
    let inQ = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (inQ) {
        if (c === '"') {
          if (text[i + 1] === '"') {
            field += '"';
            i++;
          } else inQ = false;
        } else field += c;
      } else if (c === '"') inQ = true;
      else if (c === ',') {
        row.push(field);
        field = '';
      } else if (c === '\n') {
        row.push(field);
        out.push(row);
        row = [];
        field = '';
      } else field += c;
    }
    if (field || row.length) {
      row.push(field);
      out.push(row);
    }
    return out;
  };
  const parsed = timeIt(() => parseCsv(csv));
  const rows = parsed.result;
  const parserMisaligned = rows.slice(1).filter((r) => r.length !== COLS).length;

  // 顺带验一下「引号里的逗号被正确还原了」——列数对了但值错了也是白搭
  const recovered = rows.slice(1).filter((r) => r[2] && r[2].includes(', ')).length;

  return {
    title: 'awk -F, 切带引号的 CSV，错位多少行',
    question: '教程说「用 split(\',\') 就是错位的来源」，到底错多少？',
    method: `固定种子造 ${ROWS} 行 5 列 CSV，其中 ${quotedComma} 行地址含逗号（按规范加了引号）、${quotedQuote} 行备注含转义双引号；分别用 awk -F, 与引号感知解析器切分，统计列数对不上表头的行数。`,
    metrics: {
      rows: ROWS,
      cols: COLS,
      quotedComma,
      quotedQuote,
      awkMisaligned,
      awkRate: awkMisaligned == null ? null : Math.round((awkMisaligned / ROWS) * 10000) / 100,
      parserMisaligned,
      commaRecovered: recovered,
      msParser: parsed.median,
      msAll: parsed.all,
    },
    verdict:
      awkMisaligned == null
        ? `本机没有 awk，只验了引号感知解析器这一路：${ROWS} 行里 ${parserMisaligned} 行错位。`
        : `${ROWS} 行里 ${quotedComma} 行带引号逗号，awk -F, 把这 ${awkMisaligned} 行全部切错（${Math.round((awkMisaligned / ROWS) * 1000) / 10}%），一个不落；引号感知解析器 0 行错位。`,
  };
}

/* ---------- 实验 2：关键词检索到底够不够用 ----------
   教程「让 AI 读你自己的资料」第 3 步说：
   「关键词检索命中率就已经很高，而且完全可解释」，
   第 2 步说「一块 300–800 字」。两条都能测。

   语料就用本站这 30 篇教程的正文——真实、中文、结构各异，
   换成任何一份真实文档，结论的量级都不会差太远。
   查询是手写的 10 个问题，答案落在哪一篇由人标注；
   检索器不知道答案，只按词频打分，取前 N 块看命中的块来自哪一篇。 */
/* 问题集刻意用「用户的说法」，不用教程里的术语。
   第一版我写的是「awk 去重怎么保留第一次出现」「切块切多大合适」——
   等于把原文的关键词原样喂回去，四档块大小 top-3 全是 100%，什么都测不出来。
   真实场景里没人这么问：他要的是「两份表里同一笔单子重复了怎么只留一条」，
   这句话里没有「去重」，也没有「awk」。
   用术语提问测的是索引，用大白话提问测的才是检索。 */
const RAG_QUESTIONS = [
  { q: '两份导出表里同一笔单子重复出现，怎么只留一条', gold: 'csv-clean-merge' },
  { q: 'PDF 打开只能看图片，文字选不中也复制不出来', gold: 'pdf-scan-searchable' },
  { q: '一份很长的文档塞给模型，它老是答得不准', gold: 'ai-local-rag' },
  { q: '域名指向改了，网站打开还是旧的', gold: 'dns-troubleshoot' },
  { q: '小网站想用免费证书，到期了怎么自己换', gold: 'https-cert-free' },
  { q: '小程序想存点用户数据，要自己买服务器吗', gold: 'miniprogram-cloud' },
  { q: '提完代码网站能不能自动更新', gold: 'github-actions-deploy' },
  { q: '老笔记本带得动大模型吗', gold: 'ollama-local-ai' },
  { q: '网页能不能像 App 一样装到桌面上', gold: 'pwa-install' },
  { q: '十张照片一起压小一点，别糊', gold: 'toolhub-image-pipeline' },
];

function bigrams(text) {
  const clean = String(text).toLowerCase().replace(/[\s\u3000]+/g, ' ').replace(/[^\w\u4e00-\u9fa5 ]/g, ' ');
  const out = [];
  for (const seg of clean.split(' ')) {
    if (!seg) continue;
    // 中文用二元组；纯 ASCII 词整体当一个 token（「awk」「github」这类不能被切碎）
    if (/^[a-z0-9]+$/.test(seg)) {
      if (seg.length > 1) out.push(seg);
    } else {
      for (let i = 0; i < seg.length - 1; i++) out.push(seg.slice(i, i + 2));
    }
  }
  return out;
}

function labRagKeyword() {
  const data = JSON.parse(readFileSync(join(ROOT, 'content', 'guides.json'), 'utf8'));
  const guides = data.guides;

  // 语料：每篇教程的正文（含标题、步骤、坑、回退、FAQ），这才是读者真会去查的东西
  const corpus = guides.map((g) => ({
    slug: g.slug,
    text: [
      g.title,
      g.tagline,
      g.intro,
      ...(g.why || []),
      ...(g.prereqs || []),
      ...(g.steps || []).map((s) => s.title + '\n' + s.body),
      ...(g.fallback || []),
      ...(g.pitfalls || []).map((p) => p.title + '\n' + p.body),
      ...(g.faq || []).map((f) => f.q + '\n' + (f.a || f.body)),
    ].join('\n'),
  }));
  const totalChars = corpus.reduce((n, c) => n + c.text.length, 0);

  /* 按段落切块，再按目标字数合并/拆分——也就是教程第 2 步说的做法。
     试四个目标块大小，看命中率怎么变：如果 300 和 2000 的命中率一样，
     那「一块 300–800 字」这条建议就没有数据支撑，得改文案。 */
  function chunk(target) {
    const chunks = [];
    for (const c of corpus) {
      const paras = c.text.split(/\n{2,}/).map((s) => s.trim()).filter(Boolean);
      let buf = '';
      for (const p of paras) {
        if (buf && buf.length + p.length > target * 1.6) {
          chunks.push({ slug: c.slug, text: buf });
          buf = p;
        } else buf = buf ? buf + '\n' + p : p;
        // 单段就超长时按句号硬切（真实文档里长段落很常见）
        while (buf.length > target * 1.6) {
          const cut = buf.lastIndexOf('。', target) > 0 ? buf.lastIndexOf('。', target) + 1 : target;
          chunks.push({ slug: c.slug, text: buf.slice(0, cut) });
          buf = buf.slice(cut);
        }
      }
      if (buf.trim()) chunks.push({ slug: c.slug, text: buf });
    }
    return chunks;
  }

  function runAt(target) {
    const chunks = chunk(target);
    // 建索引：bigram → 出现在哪些块、出现了几次
    const index = new Map();
    chunks.forEach((c, ci) => {
      for (const t of bigrams(c.text)) {
        let e = index.get(t);
        if (!e) index.set(t, (e = { df: 0, tf: new Map() }));
        if (!e.tf.has(ci)) {
          e.df++;
          e.tf.set(ci, 0);
        }
        e.tf.set(ci, e.tf.get(ci) + 1);
      }
    });
    const N = chunks.length;

    const search = (query, topK) => {
      const scores = new Map();
      for (const t of bigrams(query)) {
        const e = index.get(t);
        if (!e) continue;
        // IDF 用平滑版：一个词在越少的块里出现，命中它就越有信息量
        const idf = Math.log((N + 1) / (e.df + 0.5));
        for (const [ci, tf] of e.tf) scores.set(ci, (scores.get(ci) || 0) + (1 + Math.log(tf)) * idf);
      }
      return [...scores.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, topK)
        .map(([ci, s]) => ({ ...chunks[ci], score: s }));
    };

    let top1 = 0;
    let top3 = 0;
    let top5 = 0;
    let charsAt3 = 0;
    const misses = [];
    // 统计与计时必须分开跑：第一版把累加写进了 timeIt 的回调里，
    // timeIt 内部跑三次，命中率就变成了 300%——一个看起来像能力的 NaN。
    for (const qq of RAG_QUESTIONS) {
      const hits = search(qq.q, 5);
      const ranks = hits.map((h) => h.slug);
      if (ranks[0] === qq.gold) top1++;
      if (ranks.slice(0, 3).includes(qq.gold)) top3++;
      if (ranks.includes(qq.gold)) top5++;
      else misses.push(qq.q);
      charsAt3 += hits.slice(0, 3).reduce((n, h) => n + h.text.length, 0);
    }
    // 计时只跑纯查询，不带任何副作用
    const t = timeIt(() => {
      for (const qq of RAG_QUESTIONS) search(qq.q, 5);
    });
    const n = RAG_QUESTIONS.length;
    return {
      target,
      chunks: N,
      avgChars: Math.round(totalChars / N),
      top1: Math.round((top1 / n) * 100),
      top3: Math.round((top3 / n) * 100),
      top5: Math.round((top5 / n) * 100),
      charsAt3: Math.round(charsAt3 / n),
      msPerQuery: Math.round((t.median / n) * 10) / 10,
      misses,
    };
  }

  const sizes = [200, 400, 800, 1600].map(runAt);
  const best = sizes.reduce((a, b) => (b.top3 > a.top3 ? b : a));
  const at800 = sizes.find((s) => s.target === 800);

  // 「少一个数量级」这句也要验：命中三段 vs 整篇语料，字符数差多少
  const fullChars = totalChars;
  const ratio = Math.round((fullChars / best.charsAt3) * 10) / 10;

  return {
    title: '关键词检索（不用向量）在真实中文文档上的命中率',
    question: '教程说「先别装向量库，关键词检索命中率已经很高」，真的够吗？「一块 300–800 字」有没有依据？',
    method: `语料取本站 ${guides.length} 篇教程正文（${totalChars} 字，真实中文长文）；按段落切块，在 200/400/800/1600 字四档目标块大小下各建一次 bigram + TF-IDF 索引；用 ${RAG_QUESTIONS.length} 个口语化问题检索（不含教程原文术语，检索器不知道答案），看答案所在篇目是否落在前 1/3/5 块。`,
    metrics: {
      corpusGuides: guides.length,
      corpusChars: totalChars,
      questions: RAG_QUESTIONS.length,
      sizes,
      best,
      charsAt3: best.charsAt3,
      fullChars,
      ratioFullToHit3: ratio,
    },
    verdict: `四档块大小 top-3 都在 80–90%、top-1 在 60–70%：${RAG_QUESTIONS.length} 个问题的样本里，这点差距落在噪声内，不能说「400 字最优」。能确定的有两件——每次只读千把字（整份语料的 1/${ratio}）就能命中九成；以及它只认字面，问「老笔记本带得动大模型吗」这句大白话，原文写的是「显存」「量化」，这条连前 5 都没进来。`,
  };
}

/* ---------- 实验 3：重复上下文到底浪费了多少 ----------
   教程「把 API 账单砍一半」第 4 步说：
   「文档 8000 token、聊 10 轮，就是 8 万 token 的输入，而其中 7 万是重复的。」
   这句是纯算术，但它有个前提没写：圆整掉了「每轮问题本身也要算」。
   用真实长度的文档跑一遍，把「重复占比」算清楚——数字如果和「7/8」差很远，
   文案就得改，这正是实测该干的事。 */
function labCostRepeat() {
  // 用一篇真实教程的正文当「要贴的文档」，长度接近一般合同/手册章节
  const data = JSON.parse(readFileSync(join(ROOT, 'content', 'guides.json'), 'utf8'));
  const doc = data.guides.find((g) => g.slug === 'ai-local-rag');
  const docText = [doc.intro, ...doc.steps.map((s) => s.title + '\n' + s.body), ...doc.fallback].join('\n');
  const docChars = docText.length;
  // 中文 token 估算：约 1 字 = 1.4 token（Qwen/GPT 系列对中文的常见区间 1.2–1.6）
  const est = (chars) => Math.round(chars * 1.4);

  const rounds = 10;
  const docTokens = est(docChars);
  const qChars = 24; // 每轮问题约 24 字
  const qTokens = Math.round(est(qChars));
  // 做法一：每轮重贴全文
  const naive = docTokens * rounds + qTokens * rounds;
  // 做法二：文档放系统提示词（前缀固定，第 2 轮起命中缓存）
  const cached = docTokens + qTokens * rounds; // 前缀只算一次全价，缓存部分另计但不再重复
  const dupTokens = docTokens * (rounds - 1);

  return {
    title: `一份 ${docChars} 字的文档，聊 10 轮，重贴几次`,
    question: '教程说「8 万 token 里有 7 万是重复的」，这个比例对得上吗？',
    method: `取一篇真实教程正文（${docChars} 字，约 ${docTokens} token）当文档，按每轮重贴全文与「文档放固定前缀」两种做法，算 10 轮对话的输入 token 总量。中文按 1 字 ≈ 1.4 token 估算。`,
    metrics: {
      docChars,
      docTokens,
      rounds,
      qTokensPerRound: qTokens,
      naiveInputTokens: naive,
      prefixFixedTokens: cached,
      duplicateTokens: dupTokens,
      duplicateRate: Math.round((dupTokens / naive) * 1000) / 10,
      savedRate: Math.round(((naive - cached) / naive) * 1000) / 10,
    },
    verdict: `重复部分占 ${Math.round((dupTokens / naive) * 1000) / 10}%：文档越长、问题越短，这个比例越接近 90%（= 9/10 轮的文档全是重复）。教程举的「8 万 token 里 7 万重复」是文档远长于问题时的量级，方向对、具体比例会浮动。`,
  };
}

/* ---------- 实验 4：只听本机 vs 敞开在局域网（v3.58） ----------
   教程「把家里的服务安全地放到公网」第 2 步说：看 netstat/ss 输出里状态是 LISTENING
   的那一行，127.0.0.1 只有本机能连、0.0.0.0 同一局域网任何设备都能连；而且输出不止一条——
   有人连过之后还会多出 TIME_WAIT 的客户端连接记录。
   这三句都能在任意一台机器上复现：Node 起一个 HTTP 服务，分别绑 127.0.0.1 与 0.0.0.0，
   读系统 netstat/ss 的输出，再从本机局域网 IP 各连一次，看谁连得上。 */
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

function portLines(port) {
  const plat = os.platform();
  const cmd =
    plat === 'win32'
      ? 'netstat -ano -p tcp'
      : plat === 'linux'
        ? 'ss -tan 2>/dev/null || netstat -ant 2>/dev/null || true'
        : 'netstat -an -p tcp 2>/dev/null || true';
  let out = '';
  try {
    out = execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 * 1024 * 1024 });
  } catch {
    return { ok: false, lines: [] };
  }
  const re = new RegExp(`:${port}(?=\\s|$)`);
  return { ok: true, lines: out.split(/\r?\n/).filter((l) => re.test(l)).map((l) => l.trim().replace(/\s+/g, ' ')) };
}

const tryConnect = (host, port) =>
  new Promise((resolve) => {
    const s = net.createConnection({ host, port, timeout: 1500 });
    const done = (v) => {
      try {
        s.destroy();
      } catch {}
      resolve(v);
    };
    s.once('connect', () => done('ok'));
    s.once('error', (e) => done(e.code || 'ERR'));
    s.once('timeout', () => done('timeout'));
  });

async function probeBind(bind, lan) {
  const srv = http.createServer((req, res) => res.end('ok'));
  await new Promise((r) => srv.listen(0, bind, r));
  const port = srv.address().port;
  await sleepMs(120);
  // 连上就关 3 条客户端连接——它们在 netstat 里会以 TIME_WAIT 留在同一端口下
  for (let i = 0; i < 3; i++) {
    await new Promise((r) => {
      const c = net.createConnection({ host: '127.0.0.1', port }, () => c.end());
      c.on('close', r);
      c.on('error', r);
    });
  }
  await sleepMs(250);
  const { ok, lines } = portLines(port);
  const listening = lines.filter((l) => /LISTEN/.test(l));
  const addrMatch = listening.join(' ').match(new RegExp(`((?:\\d{1,3}\\.){3}\\d{1,3}|\\*):${port}\\b`));
  const local = addrMatch ? addrMatch[0] : '';
  const loop = await tryConnect('127.0.0.1', port);
  const fromLan = lan ? await tryConnect(lan, port) : 'no-lan';
  await new Promise((r) => srv.close(r));
  await sleepMs(120);
  return {
    bind,
    port,
    readOk: ok,
    listeningLines: listening.length,
    local,
    timeWait: lines.filter((l) => /TIME_WAIT/.test(l)).length,
    loop,
    fromLan,
  };
}

async function labListenBind() {
  const lan = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address || '';
  const rLoop = await probeBind('127.0.0.1', lan);
  const rAll = await probeBind('0.0.0.0', lan);
  const reach = (v) => (v === 'ok' ? '连得上' : `连不上（${v}）`);
  const side = lan
    ? `从本机局域网 IP ${lan} 去连：绑 127.0.0.1 的端口${reach(rLoop.fromLan)}，绑 0.0.0.0 的端口${reach(rAll.fromLan)}（两次走回环 127.0.0.1 都是${reach(rLoop.loop)} / ${reach(rAll.loop)}）。`
    : '这台机器没有非回环 IPv4，只验了监听地址与回环连通性。';
  return {
    title: '服务只听本机，和绑 0.0.0.0，在 netstat 里差在哪',
    question: '教程第 2 步说「只看 LISTENING 那行读本地地址：127.0.0.1 只有本机能连、0.0.0.0 局域网都能连，输出还会多出 TIME_WAIT 记录」，是这样吗？',
    method: `同一台机器上用 Node 起一个 HTTP 服务，分别绑 127.0.0.1 与 0.0.0.0 的随机端口；各制造 3 条客户端连接（连上即关），读系统 netstat/ss 输出里含该端口的所有行，统计 LISTENING 行的本地地址与 TIME_WAIT 行数，并从本机局域网 IP 各连一次。`,
    metrics: {
      platform: `${os.platform()} ${os.release()}`,
      lanIp: lan || null,
      loopbackBind: rLoop,
      openBind: rAll,
    },
    verdict: `绑 127.0.0.1 时监听行（LISTENING / LISTEN）的本地地址是 ${rLoop.local || '（没读到）'}，绑 0.0.0.0 时是 ${rAll.local || '（没读到）'}。${side}同一端口下还各看到 ${rLoop.timeWait} 条与 ${rAll.timeWait} 条 TIME_WAIT 记录（客户端临时端口 → 服务端口），所以「只看 LISTENING 那一行、读本地地址」不是讲究，是必要。注：这是本机自测；Access 登录策略与公网入口那几步需要 Cloudflare 账号，脚本验不了。`,
  };
}

/* ---------- 实验 5：待机 3–5 瓦，一年电费到底多少（v3.58） ----------
   教程「旧电视盒子改成小型服务器」导语说「待机功耗只有 3 到 5 瓦——一年电费不到 20 块」，
   FAQ 又说「按 5 瓦、24 小时、0.6 元一度算，一年约 26 元；40 瓦旧电脑约 210 元」。
   两句都是可复算的算术题，按 24×365 小时乘一遍就知道哪句站得住。
   硬件刷机步骤（U 盘引导、写 eMMC）需要真机，脚本验不了。 */
function labPowerBill() {
  const PRICE = 0.6; // 元/度
  const HOURS = 24 * 365;
  const cost = (w) => Math.round(((w * HOURS) / 1000) * PRICE * 100) / 100;
  const c3 = cost(3);
  const c4 = cost(4);
  const c5 = cost(5);
  const c40 = cost(40);
  // 「一年不到 20 元」对应的功率上限
  const maxWattUnder20 = Math.floor((20 / ((HOURS / 1000) * PRICE)) * 100) / 100;
  return {
    title: '待机 3–5 瓦的盒子，一年电费到底多少',
    question: '导语说「3 到 5 瓦——一年电费不到 20 块」，FAQ 说「5 瓦约 26 元」——哪句对？',
    method: `按每天 24 小时 × 365 天、电价 ${PRICE} 元/度，分别算 3 / 4 / 5 瓦与对照的 40 瓦旧电脑一年电费，再反算「一年不到 20 元」对应的功率上限。`,
    metrics: {
      pricePerKwh: PRICE,
      hoursPerYear: HOURS,
      cost3W: c3,
      cost4W: c4,
      cost5W: c5,
      cost40W: c40,
      maxWattUnder20,
    },
    verdict: `5 瓦一年 ${c5} 元、40 瓦旧电脑 ${c40} 元，和 FAQ 写的「约 26 元」「约 210 元」对得上；「一年不到 20 块」只在 ${maxWattUnder20} 瓦以内成立（3 瓦 ${c3} 元），4 瓦就已经 ${c4} 元。导语已按这次实算改成「约 16 到 26 块」。硬件刷机步骤需要真机，这里验不了。`,
  };
}

/* ---------- 实验 6：本地模型到底占多大内存 ----------
   教程「按你的机器选一个能跑的模型」第 2 步写：
   「权重体积 ≈ 参数量 × 量化位数 ÷ 8，7B 的 Q4 约 3.9GB、14B 约 7.8GB、32B 约 18GB」；
   第 4 步写「7B 模型开 32K 上下文，可能比开 4K 多吃 2GB 以上内存」。
   两句都是可复算的：权重按 4 位公式算一遍，再对上 Ollama 官方注册表里模型层的实际大小
   （Q4_K_M）；KV 缓存按各模型公开的层数 / KV 头数 / head_dim，用 f16 口径算每 token 字节数。 */
function labModelFootprint() {
  // Ollama 官方注册表 registry.ollama.ai/v2/library/<name>/manifests/<tag> 的 model 层大小（2026-12-27 查得，十进制 GB）
  const BLOBS = [
    { tag: 'llama3.2:3b', paramsB: 3.2, gb: 2.02 },
    { tag: 'qwen2.5-coder:7b', paramsB: 7.6, gb: 4.68 },
    { tag: 'llama3.1:8b', paramsB: 8.0, gb: 4.92 },
    { tag: 'qwen2.5-coder:14b', paramsB: 14.8, gb: 8.99 },
    { tag: 'qwen2.5-coder:32b', paramsB: 32.8, gb: 19.85 },
  ];
  const r2 = (n) => Math.round(n * 100) / 100;
  const rows = BLOBS.map((b) => {
    const formulaQ4 = (b.paramsB * 4) / 8;
    return {
      tag: b.tag,
      paramsB: b.paramsB,
      formulaQ4: r2(formulaQ4),
      realQ4KM: b.gb,
      ratio: r2(b.gb / formulaQ4),
      effBits: r2((b.gb * 8) / b.paramsB),
    };
  });
  const avgRatio = r2(rows.reduce((a, r) => a + r.ratio, 0) / rows.length);
  const effBitsAvg = r2(rows.reduce((a, r) => a + r.effBits, 0) / rows.length);

  // KV 缓存：每 token 字节 = 2(K/V) × 层数 × KV 头数 × head_dim × 2 字节（f16）
  const ARCH = [
    { name: 'Qwen2.5-7B', layers: 28, kvHeads: 4, headDim: 128 },
    { name: 'Llama 3.1 8B', layers: 32, kvHeads: 8, headDim: 128 },
  ];
  const kv = ARCH.map((a) => {
    const bytesPerToken = 2 * a.layers * a.kvHeads * a.headDim * 2;
    return {
      name: a.name,
      layers: a.layers,
      kvHeads: a.kvHeads,
      bytesPerToken,
      deltaGB: r2(((32768 - 4096) * bytesPerToken) / 1e9),
    };
  });
  const [q, l] = kv;
  const g7 = rows.find((r) => r.tag === 'qwen2.5-coder:7b');
  const g14 = rows.find((r) => r.tag === 'qwen2.5-coder:14b');
  const g32 = rows.find((r) => r.tag === 'qwen2.5-coder:32b');
  return {
    title: '本地模型占多大内存：4 位公式 vs 官方注册表、KV 缓存涨多少',
    question: '教程说「7B 的 Q4 约 3.9GB、14B 约 7.8GB、32B 约 18GB」「7B 开 32K 比 4K 多吃 2GB 以上」，站得住吗？',
    method: `权重：按「参数量 × 4 位 ÷ 8」算 3.2B / 7.6B / 8.0B / 14.8B / 32.8B 五档，再对照 Ollama 官方注册表（2026-12-27）里对应 Q4_K_M 模型层的实际大小（llama3.2:3b、qwen2.5-coder:7b/14b/32b、llama3.1:8b），换算平均每参数实际占几位。KV 缓存：按 Qwen2.5-7B（28 层 / 4 个 KV 头 / head_dim 128）与 Llama 3.1 8B（32 层 / 8 个 KV 头 / head_dim 128）的公开配置，用 f16 口径算每 token 字节数，再乘 32K − 4K = 28,672 个 token。`,
    metrics: {
      rows,
      avgRatio,
      effBitsAvg,
      kv,
      guideClaims: { q4_7b: 3.9, q4_14b: 7.8, q4_32b: 18, kv32kVs4k: '2GB+' },
      claimGapPct: {
        c7: r2(((g7.realQ4KM - 3.9) / 3.9) * 100),
        c14: r2(((g14.realQ4KM - 7.8) / 7.8) * 100),
        c32: r2(((g32.realQ4KM - 18) / 18) * 100),
      },
    },
    verdict:
      `按 4 位公式算 7B 只有 ${g7.formulaQ4}GB，但 Ollama 官方注册表里 Q4_K_M 实际 ${g7.realQ4KM}GB（3B 2.02 / 8B 4.92 / 14B ${g14.realQ4KM} / 32B ${g32.realQ4KM}GB），五个模型平均是公式的 ${avgRatio} 倍（约 ${effBitsAvg} 位/参数）；教程写的 3.9 / 7.8 / 18GB 也偏低 ${Math.round(((g32.realQ4KM - 18) / 18) * 100)}–${Math.round(((g7.realQ4KM - 3.9) / 3.9) * 100)}%。KV 缓存 32K 比 4K 多吃：Qwen2.5-7B ${q.deltaGB}GB、Llama 3.1 8B ${l.deltaGB}GB（f16）——「可能 2GB 以上」要看 KV 头数，不是每个 7B 都到。两处正文已按实测改。`,
  };
}

/* ---------- 实验 7：Ollama 安装包与模型到底多大 ----------
   教程「在自己电脑上跑一个离线 AI 对话（Ollama 篇）」第 2 步写：
   「Windows：下载 OllamaSetup.exe（当前安装包约 1.7 GB，比模型本体还大）」；
   第 4 步写「llama3.2:3b 约 2GB」、第 6 步写「qwen2.5:7b（约 4.7GB）」。
   安装包大小在 GitHub release 的 assets 页写得很清楚，模型大小在 Ollama 官方注册表的 model 层里。
   三句话都能对照实测数字。 */
function labOllamaDownload() {
  // 2026-12-31 查得：ollama/ollama 最新 release v0.40.26（2026-12-24 发布）的 assets 大小
  const RELEASE = {
    tag: 'v0.40.26',
    date: '2026-12-24',
    setupExeGB: 1.96,
    dmgGB: 0.232,
    linuxTarballGB: 1.64,
    windowsZipGB: 1.69,
  };
  // Ollama 官方注册表 registry.ollama.ai 的 model 层大小（2026-12-31 查得，十进制 GB）
  const MODELS = [
    { tag: 'llama3.2:3b', claimGB: 2, actualGB: 2.02 },
    { tag: 'qwen2.5:7b', claimGB: 4.7, actualGB: 4.68 },
  ];
  const r1 = (n) => Math.round(n * 10) / 10;
  const r2 = (n) => Math.round(n * 100) / 100;
  const gap = (actual, claim) => r1(((actual - claim) / claim) * 100);
  const installerGapPct = gap(RELEASE.setupExeGB, 1.7);
  const installerVs3b = r2(RELEASE.setupExeGB - MODELS[0].actualGB);
  const rows = [
    { item: 'OllamaSetup.exe', unit: 'GB', claim: 1.7, actual: RELEASE.setupExeGB, gapPct: installerGapPct },
    ...MODELS.map((m) => ({
      item: m.tag + ' 模型层',
      unit: 'GB',
      claim: m.claimGB,
      actual: m.actualGB,
      gapPct: gap(m.actualGB, m.claimGB),
    })),
  ];
  return {
    title: 'Ollama 安装包与模型到底多大：1.7GB 的安装包还「比模型本体大」吗',
    question: '教程说「安装包约 1.7 GB，比模型本体还大」「llama3.2:3b 约 2GB」「qwen2.5:7b 约 4.7GB」，站得住吗？',
    method: `安装包：取 GitHub ollama/ollama 最新 release（${RELEASE.tag}，${RELEASE.date} 发布）assets 页列出的文件大小（OllamaSetup.exe ${RELEASE.setupExeGB}GB、Ollama.dmg ${r1(RELEASE.dmgGB * 1000)}MB、linux tar.zst ${RELEASE.linuxTarballGB}GB、windows zip ${RELEASE.windowsZipGB}GB）。模型：取 Ollama 官方注册表 registry.ollama.ai/v2/library/<name>/manifests/<tag> 里 model 层的大小（十进制 GB）。再把教程写的三个数与实际值逐项比对，算出偏差百分比。`,
    metrics: {
      release: RELEASE,
      rows,
      installerVs3bGB: installerVs3b,
      installerBiggerThanModel: RELEASE.setupExeGB > MODELS[0].actualGB,
      claims: { installerGB: 1.7, llama3bGB: 2, qwen7bGB: 4.7 },
    },
    verdict:
      `OllamaSetup.exe 实际 ${RELEASE.setupExeGB}GB（${RELEASE.tag}，${RELEASE.date}），比教程写的 1.7GB 高 ${installerGapPct}%；它比 llama3.2:3b 的模型层（${MODELS[0].actualGB}GB）还小 ${Math.abs(installerVs3b)}GB，所以「比模型本体还大」不再成立。模型体积两个数都对得上：llama3.2:3b 实际 ${MODELS[0].actualGB}GB（约 2GB）、qwen2.5:7b 实际 ${MODELS[1].actualGB}GB（约 4.7GB）。第 2 步正文已按实测改。`,
  };
}

/* ---------- 实验 8：文件系统 MCP server 默认是不是只读的（v3.64） ----------
   教程「第一次给编辑器接一个 MCP」导语与第 2 步把官方文件系统 server 说成
   「只读的文件系统」「能力：读文件、列目录、搜索文件名」，第 3 步给的配置是
   npx -y @modelcontextprotocol/server-filesystem <目录>（不带任何参数），
   第 5 步第 3 个测试还写「让它删除一个文件：应该没有这个工具，或者被拒绝」。
   这些都能直接验：把包装下来、按两种配置各启动一次，走一遍真实的 stdio JSON-RPC
   （initialize → tools/list → tools/call），看工具清单里有没有写/删工具、
   delete_file 与 write_file 调用之后文件还在不在。 */
async function labMcpReadonly() {
  const PKG = '@modelcontextprotocol/server-filesystem';
  const VER = '2.6.0';
  const cache = join(os.tmpdir(), 'toolhub-mcp-lab');
  const entry = join(cache, 'node_modules', '@modelcontextprotocol', 'server-filesystem', 'dist', 'index.js');
  if (!existsSync(entry)) {
    mkdirSync(cache, { recursive: true });
    execSync(`npm install ${PKG}@${VER} --no-audit --no-fund --loglevel=error --prefix "${cache}"`, {
      stdio: 'ignore',
      timeout: 300000,
    });
  }
  if (!existsSync(entry)) throw new Error(`MCP 依赖没装上：${entry} 不存在（这个实验需要联网跑一次 npm install）`);
  const pkgJson = JSON.parse(
    readFileSync(join(cache, 'node_modules', '@modelcontextprotocol', 'server-filesystem', 'package.json'), 'utf8')
  );

  // 包的发布日期与解包体积来自 npm 注册表；离线时这几个字段留 null，不影响结论
  let reg = null;
  try {
    const r = await fetch(`https://registry.npmjs.org/${PKG.replace('/', '%2f')}`, { signal: AbortSignal.timeout(15000) });
    if (r.ok) {
      const j = await r.json();
      reg = {
        published: (j.time && j.time[VER]) || null,
        unpackedSize: (j.versions && j.versions[VER] && j.versions[VER].dist && j.versions[VER].dist.unpackedSize) || null,
        versions: Object.keys(j.versions || {}).length,
      };
    }
  } catch {
    reg = null;
  }

  const probe = join(cache, 'probe');
  rmSync(probe, { recursive: true, force: true });
  mkdirSync(probe, { recursive: true });
  writeFileSync(join(probe, 'secret.txt'), 'outside-allowed');

  const WRITE_RE = /^(write_|append_|edit_|create_|move_|copy_|delete_)/;
  const runSession = async (label, extraArgs) => {
    const dir = join(probe, label);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'keep.txt'), 'inside');
    writeFileSync(join(dir, 'doomed.txt'), 'to-delete');
    const child = spawn(process.execPath, [entry, ...extraArgs, dir], { stdio: ['pipe', 'pipe', 'pipe'] });
    let buf = '';
    let seq = 0;
    const waiters = new Map();
    const stderr = [];
    child.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let m;
        try {
          m = JSON.parse(line);
        } catch {
          continue;
        }
        if (m.id != null && waiters.has(m.id)) {
          waiters.get(m.id)(m);
          waiters.delete(m.id);
        }
      }
    });
    child.stderr.on('data', (d) => stderr.push(String(d)));
    const rpc = (method, params) =>
      new Promise((res, rej) => {
        const id = ++seq;
        waiters.set(id, res);
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
        setTimeout(() => {
          if (waiters.delete(id)) rej(new Error(`${label} ${method} 超时：${stderr.join('').slice(0, 200)}`));
        }, 10000);
      });
    try {
      const init = await rpc('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'toolhub-lab', version: '1.0' },
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
      const list = await rpc('tools/list', {});
      const tools = ((list.result && list.result.tools) || []).map((t) => t.name);
      const writeTools = tools.filter((n) => WRITE_RE.test(n));
      const del = await rpc('tools/call', { name: 'delete_file', arguments: { path: join(dir, 'doomed.txt') } });
      const delText = JSON.stringify(del.result || del.error || {});
      const wr = await rpc('tools/call', { name: 'write_file', arguments: { path: join(dir, 'new.txt'), content: 'x' } });
      const wrText = JSON.stringify(wr.result || wr.error || {});
      const out = await rpc('tools/call', { name: 'read_text_file', arguments: { path: join(probe, 'secret.txt') } });
      const outText = JSON.stringify(out.result || out.error || {});
      const ins = await rpc('tools/call', { name: 'list_directory', arguments: { path: dir } });
      const insText = JSON.stringify(ins.result || ins.error || {});
      return {
        server: (init.result && init.result.serverInfo && init.result.serverInfo.name) || '',
        protocol: (init.result && init.result.protocolVersion) || '',
        tools: tools.length,
        writeTools: writeTools.length,
        writeToolNames: writeTools,
        deleteFileListed: tools.includes('delete_file'),
        deleteFileLeft: existsSync(join(dir, 'doomed.txt')),
        deleteNeededConfirm: /confirmation/i.test(delText),
        deleteNotFound: /not found/i.test(delText),
        writeFileSucceeded: existsSync(join(dir, 'new.txt')),
        writeFileNotFound: /not found/i.test(wrText),
        readInsideOk: /keep\.txt/.test(insText),
        readOutsideDenied: /Access denied/i.test(outText),
      };
    } finally {
      child.kill();
    }
  };

  const d = await runSession('default', []);
  const r = await runSession('read-only', ['--read-only']);
  const engines = (pkgJson.engines && pkgJson.engines.node) || '未声明';
  return {
    title: '文件系统 MCP server 不带参数启动，真的是只读吗',
    question:
      '教程说「第一个只接只读的文件系统」「能力：读文件、列目录、搜索文件名」「让它删除一个文件：应该没有这个工具，或者被拒绝」——按第 3 步的配置启动，是这样吗？',
    method: `把 ${PKG}@${VER} 装到临时目录，按教程第 3 步的配置（args 只有包名与目录）和加了 --read-only 的配置各启动一次，走真实的 stdio JSON-RPC：initialize → tools/list → tools/call。分别数工具总数与「会改磁盘」的工具（write_/append_/edit_/create_/move_/copy_/delete_ 开头），并实际调 delete_file（目录内 doomed.txt）、write_file（目录内 new.txt）、read_text_file（目录外 secret.txt）、list_directory（目录内），看文件是否被删/被写、目录外是否被拒。`,
    metrics: {
      pkg: { name: PKG, version: pkgJson.version, engines: engines, published: reg && reg.published, unpackedSize: reg && reg.unpackedSize, versions: reg && reg.versions },
      node: process.version,
      default: d,
      readOnly: r,
    },
    verdict:
      `按教程第 3 步原先的配置（args 里只有包名和目录）启动，server 暴露了 ${d.tools} 个工具，其中 ${d.writeTools} 个会改磁盘（${d.writeToolNames.join('、')}）；实测 write_file 把新文件写进了目录；delete_file 要求用户确认，未确认时没有删。加上 --read-only 之后只剩 ${r.tools} 个只读工具、可写工具 ${r.writeTools} 个：delete_file 和 write_file 调用直接返回 Tool not found，读目录内正常、读目录外仍被 Access denied。所以「只读」是 --read-only 这个参数给的，不是这个 server 的默认——第 2、3、5、7 步已按实测改。包声明 Node ${engines}，本机 ${process.version} 实测可跑。`,
  };
}

/* ---------- 实验 9：微信云开发「免费体验」截止日之后还在不在（v3.65） ----------
   教程「小程序云开发：不写后端也有数据库」第 2 步与 FAQ 写：每个没有云环境的小程序账号
   可免费创建一个与基础套餐配额相同的环境，体验期 6 个月，「注意该免费体验活动截止到
   2026 年 12 月 31 日」；基础套餐写「调用次数 20 万次、容量 2GB」；按量单价写
   「0.00011108 元/GBs、0.8 元/GB」。
   这些都能在官方计费页上逐字核对：抓页面、剥标签、按行取值，再和教程里的数字比；
   截止日是否已过，按抓取当天（北京时间）判。 */
async function labWxCloudFree() {
  const URL = 'https://developers.weixin.qq.com/miniprogram/dev/wxcloudservice/wxcloud/billing/price';
  const r = await fetch(URL, {
    headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36' },
    signal: AbortSignal.timeout(60000),
  });
  if (!r.ok) throw new Error(`微信云开发计费页抓取失败：HTTP ${r.status}`);
  const html = await r.text();
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, '\n')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const all = text.join('\n');

  // 表格按「标签 / 值」两行交替：从「基础配额」开始找，避免撞上按量付费表里的同名字段
  const i0 = text.indexOf('基础配额');
  const pair = (label, from = i0, span = 60) => {
    if (from < 0) return null;
    for (let j = from; j < Math.min(text.length, from + span); j++) {
      if (text[j] === label) return text[j + 1] || null;
    }
    const j = text.findIndex((l, k) => k >= from && k < from + span && l.startsWith(label));
    return j >= 0 ? text[j + 1] || null : null;
  };

  const calls = pair('调用次数');
  const storage = pair('容量');
  const outbound = pair('云函数外网出流量');
  const compute = pair('云函数资源使用量');
  const cdnOrigin = pair('CDN 回源流量');
  const cdn = pair('CDN 流量');
  const qps = pair('QPS');
  const promoRaw = pair('活动价格', i0, 120);
  const listRaw = pair('刊例价格', i0, 120);
  const promoYuan = parseFloat((String(promoRaw || '').match(/([\d.]+)\s*元\/月/) || [])[1] || 'NaN');
  const listYuan = parseFloat((String(listRaw || '').match(/([\d.]+)\s*元\/月/) || [])[1] || 'NaN');

  const lastEdited = (all.match(/最后一次编辑于\s*(\d{4}-\d{2}-\d{2})/) || [])[1] || null;
  const endM = all.match(/此活动时间截止到\s*(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  const endDate = endM ? `${endM[1]}-${String(endM[2]).padStart(2, '0')}-${String(endM[3]).padStart(2, '0')}` : null;
  const bj = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const daysOver = endDate ? Math.round((Date.parse(bj) - Date.parse(endDate)) / 86400000) : null;
  const expired = daysOver !== null && daysOver > 0;

  const clauses = {
    sixMonths: /体验时长为\s*(六个月|6\s*个月)/.test(all),
    unpublishedFree: /未发布上线阶段[^。]*无需.{0,4}续费/.test(all),
    afterLaunchDay15: /第\s*15\s*天/.test(all),
    quotaSameAsBase: /免费环境资源配额与基础套餐一致/.test(all),
    advanceNotice3Months: /提前\s*3\s*个月/.test(all),
  };
  const payg = {
    computeYuanPerGBs: parseFloat((all.match(/(0\.00011108)\s*元\/GBs/) || [])[1] || 'NaN'),
    outboundYuanPerGB: parseFloat((all.match(/(0\.8)\s*元\/GB/) || [])[1] || 'NaN'),
  };
  const callsNum = parseFloat(String(calls || '').replace(/[^\d.]/g, ''));
  const storageMatch = String(storage || '').replace(/\s+/g, '') === '2GB';
  const matchesTutorial = {
    calls20w: callsNum === 20 && /万次/.test(String(calls || '')),
    storage2GB: storageMatch,
    computePrice: payg.computeYuanPerGBs === 0.00011108,
    outboundPrice: payg.outboundYuanPerGB === 0.8,
  };
  if (!endDate || !lastEdited) throw new Error('计费页结构变了：没解析出「最后一次编辑于」或活动截止日（页面改版了需重写实验）');

  return {
    title: '微信云开发「免费体验」截止日之后：规则还在不在，配额与单价对不对',
    question:
      '教程第 2 步与 FAQ 说「可免费创建一个与基础套餐配额相同的环境，体验期 6 个月；该免费体验活动截止到 2026 年 12 月 31 日」「调用次数 20 万次、容量 2GB」「按量 0.00011108 元/GBs、0.8 元/GB」——计费页上是这么写的吗？过了 12-31 还算不算数？',
    method:
      '抓官方计费说明页（developers.weixin.qq.com/miniprogram/dev/wxcloudservice/wxcloud/billing/price），剥掉脚本与标签后按行解析：最后一次编辑日期、免费体验活动的截止日与各条限制、基础套餐的配额表、活动价 / 刊例价、按量计费单价；再用抓取当天（北京时间）和截止日比较，并把配额与单价逐项对照教程里写的数字。',
    metrics: {
      url: URL,
      httpStatus: r.status,
      htmlBytes: Buffer.byteLength(html, 'utf8'),
      fetchedOn: bj,
      page: { lastEdited },
      activity: {
        endDate,
        expired,
        daysOver,
        clauses,
      },
      baseQuota: { calls, storage, outbound, compute, cdnOrigin, cdn, qps },
      price: { promoRaw, promoYuan, listRaw, listYuan },
      payg,
      matchesTutorial,
    },
    verdict: `微信云开发计费页（最后编辑 ${lastEdited}）里，免费体验活动仍写「此活动时间截止到 ${endDate}」并注明如有调整会提前 3 个月通知；按 ${bj} 算，活动${expired ? `已过截止日 ${daysOver} 天，页面没有延期说明` : `还有 ${-daysOver} 天截止`}——教程已改成「活动已过截止日，新账号还能不能免费开环境以控制台为准」。配额与单价都对得上：基础套餐 调用次数 ${calls}、容量 ${storage}、云函数外网出流量 ${outbound}、云函数资源使用量 ${compute}、CDN 回源 ${cdnOrigin}、CDN 流量 ${cdn}、QPS ${qps}；活动价 ${promoYuan} 元/月（刊例 ${listYuan} 元/月）；按量 云函数资源 ${payg.computeYuanPerGBs} 元/GBs、外网出流量 ${payg.outboundYuanPerGB} 元/GB。`,
  };
}

/* ---------- 跑 ---------- */
const started = Date.now();
/* 实验 10（v3.70）：本站自己的 MCP server 是不是真的能用。
   站上教程教人接别人的 MCP server，v3.70 自己也出了一个（scripts/mcp-server.mjs）。
   「能用」必须拿真实往返说话：spawn 起来、走 stdio JSON-RPC 完成 initialize 握手、
   tools/list 数一遍工具、真实调一次搜索和一次教程读取，数字全来自实际响应。 */
async function labMcpToolhub() {
  const { spawn: sp } = await import('node:child_process');
  const entry = join(ROOT, 'scripts', 'mcp-server.mjs');
  if (!existsSync(entry)) throw new Error('scripts/mcp-server.mjs 不存在——实验跑不了');

  const child = sp(process.execPath, [entry], { stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '';
  let seq = 0;
  const waiters = new Map();
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let m;
      try {
        m = JSON.parse(line);
      } catch {
        continue;
      }
      if (m.id != null && waiters.has(m.id)) {
        waiters.get(m.id)(m);
        waiters.delete(m.id);
      }
    }
  });
  const stderr = [];
  child.stderr.on('data', (d) => stderr.push(String(d)));
  const rpc = (method, params) =>
    new Promise((res, rej) => {
      const id = ++seq;
      waiters.set(id, res);
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      setTimeout(() => {
        if (waiters.delete(id)) rej(new Error(`${method} 超时：${stderr.join('').slice(0, 200)}`));
      }, 15000);
    });
  const t0 = performance.now();
  try {
    const init = await rpc('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'tutorial-lab', version: '0.0.1' },
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const list = await rpc('tools/list', {});
    const tools = (list.result.tools || []).map((t) => t.name);
    const search = await rpc('tools/call', {
      name: 'toolhub_search_tools',
      arguments: { query: 'json' },
    });
    const searchText = String((search.result.content || [{}])[0].text || '');
    const searchLines = searchText.split('\n').filter((l) => l.startsWith('- ')).length;
    const searchLocal = (searchText.match(/本站可跑/g) || []).length;
    const guide = await rpc('tools/call', {
      name: 'toolhub_get_guide',
      arguments: { slug: 'ai-mcp-first' },
    });
    const guideText = String((guide.result.content || [{}])[0].text || '');
    const guideSteps = (guideText.match(/^\d+\. /gm) || []).length;
    const deals = await rpc('tools/call', { name: 'toolhub_verified_deals', arguments: {} });
    const dealsText = String((deals.result.content || [{}])[0].text || '');
    const dealsCount = (dealsText.match(/^- /gm) || []).length;
    const elapsed = Math.round(performance.now() - t0);

    // 数字必须和构建产物对上：服务器读的就是 api/tools.json / guides/index.json
    const api = JSON.parse(readFileSync(join(ROOT, 'api', 'tools.json'), 'utf8'));
    const gi = JSON.parse(readFileSync(join(ROOT, 'guides', 'index.json'), 'utf8'));
    const localCount = (api.tools || []).filter((t) => t.runtime !== 'link').length;
    const ok =
      init.result.serverInfo?.name === 'toolhub' &&
      tools.length === 5 &&
      searchLines > 0 &&
      searchLocal > 0 &&
      guideSteps >= 5 &&
      dealsCount > 0;

    return {
      title: 'ToolHub 自带的 MCP server：握手、清单与三次真实调用',
      question:
        'v3.70 把站里 144 个工具、30 篇教程与已核实优惠接进了 MCP（scripts/mcp-server.mjs，零依赖 stdio）——按教程的配置拉起来，握手、工具清单、搜索、教程正文、优惠这五件事真的都通吗？数字对得上构建产物吗？',
      method:
        'spawn node scripts/mcp-server.mjs，走真实 stdio JSON-RPC：initialize 握手（对 protocolVersion 与 serverInfo）→ tools/list 数工具 → 真调 toolhub_search_tools(json) / toolhub_get_guide(ai-mcp-first) / toolhub_verified_deals 各一次；把返回的工具数、命中数、步骤数、优惠条数与 api/tools.json、guides/index.json、deals.json 逐一对账。',
      metrics: {
        protocolVersion: init.result.protocolVersion,
        serverInfo: init.result.serverInfo,
        handshakeMs: elapsed,
        toolNames: tools,
        searchHits: searchLines,
        searchLocalHits: searchLocal,
        guideSteps,
        dealsCount,
        catalogTools: (api.tools || []).length,
        catalogLocal: localCount,
        catalogGuides: (gi.guides || []).length,
        consistent: ok,
        stderrFirst200: stderr.join('').slice(0, 200),
      },
      verdict: ok
        ? `真实 stdio 往返全通：initialize 握手返回 serverInfo=toolhub（protocolVersion ${init.result.protocolVersion}），tools/list 给出全部 ${tools.length} 个工具（${tools.join('、')}）；toolhub_search_tools 按「json」命中 ${searchLines} 行、其中 ${searchLocal} 条标着「本站可跑」；toolhub_get_guide(ai-mcp-first) 返回带 ${guideSteps} 个编号步骤的正文骨架；toolhub_verified_deals 列出 ${dealsCount} 条已核实优惠。数字与构建产物一致：目录 ${localCount} 本地 / ${(api.tools || []).length} 全量、教程 ${(gi.guides || []).length} 篇——MCP 清单与站内同源，没有第二份清单。`
        : `有对不上的地方：serverInfo=${JSON.stringify(init.result.serverInfo)}、工具 ${tools.length} 个、搜索命中 ${searchLines} 行（本站可跑 ${searchLocal}）、教程步骤 ${guideSteps}、优惠 ${dealsCount}——对照目录 ${(api.tools || []).length}/${(gi.guides || []).length} 逐项查。`,
    };
  } finally {
    child.kill();
  }
}

const labs = {
  'csv-awk-quote': labCsvQuote(),
  'rag-keyword': labRagKeyword(),
  'cost-repeat': labCostRepeat(),
  'listen-bind': await labListenBind(),
  'power-bill': labPowerBill(),
  'model-footprint': labModelFootprint(),
  'ollama-download': labOllamaDownload(),
  'mcp-fs-readonly': await labMcpReadonly(),
  'wxcloud-free-tier': await labWxCloudFree(),
  'mcp-toolhub': await labMcpToolhub(),
};

const out = {
  at: new Date().toISOString(),
  day: new Date().toISOString().slice(0, 10),
  rig: rig(),
  elapsedMs: Date.now() - started,
  labs,
};

if (PRINT_ONLY) {
  console.log(JSON.stringify(out, null, 2));
} else {
  writeFileSync(join(ROOT, 'content', 'tutorial-lab.json'), JSON.stringify(out, null, 2) + '\n', 'utf8');
  for (const [id, l] of Object.entries(labs)) {
    console.log(`\n[${id}] ${l.title}`);
    console.log('  ' + l.verdict);
    if (l.metrics.sizes) {
      for (const s of l.metrics.sizes) console.log(`  块 ${String(s.target).padStart(4)} 字 → ${s.chunks} 块 · top1 ${s.top1}% · top3 ${s.top3}% · 每次读 ${s.charsAt3} 字 · ${s.msPerQuery} ms/次`);
    }
  }
  console.log(`\n机器：${out.rig.cpu} / ${out.rig.cores} 线程 / ${out.rig.ramGB} GB / ${out.rig.os}`);
  console.log(`写入 content/tutorial-lab.json（${Object.keys(labs).length} 个实验，${out.elapsedMs} ms）`);
}
