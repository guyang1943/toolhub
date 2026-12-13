#!/usr/bin/env node
/**
 * 优惠库同步（v3.49）
 *
 * 这是个纯本地脚本，不联网：聚合源那边导出一份新的 deals.json，这里负责
 * 「校验 → 对着旧文件算 diff → 写回 → 提示重建」。它不抓数据，也不改写条目——
 * 一个字节都不改，只决定这份文件能不能进仓库。
 *
 * 用法：
 *   node scripts/sync-deals.mjs <新导出的 deals.json>          # 只看 diff，不写
 *   node scripts/sync-deals.mjs <新导出的 deals.json> --write   # 校验通过后写回
 *
 * 为什么要有这一步：v3.48 只做了一个「updated_at 超 60 天就构建失败」的闸。
 * 到点之后的选择只剩两个——手动换文件赌没漏，或者把闸关掉。这个脚本是第三条路：
 * 换文件这件事本身有 diff 可看、有闸门把守。
 *
 * 退出码：0 = 校验通过（写了或没写）；1 = 校验失败或参数不对。
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainModule } from './lib/is-main.mjs';
import { dealsValidate, dealAgeDays, fmtStamp, liveDeals, DEALS_FAIL_DAYS, DEALS_WARN_DAYS } from '../assets/lib/deals.js';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const TARGET = join(root, 'assets', 'data', 'deals.json');

const STATUS = { verified: '已核实', pending: '待核实' };

function fail(msg) {
  console.error(`\n✗ ${msg}\n`);
  process.exit(1);
}

function readJson(path, label) {
  if (!existsSync(path)) fail(`${label}不存在：${path}`);
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    fail(`${label}读不出来：${e.message}`);
  }
  try {
    return { json: JSON.parse(text), text, bytes: Buffer.byteLength(text) };
  } catch (e) {
    fail(`${label}不是合法 JSON：${e.message}`);
  }
}

/** 按 id 对齐两份数据。id 是唯一键，闸门里已经断言过不重复。 */
function indexById(data) {
  const m = new Map();
  for (const x of (data && data.deals) || []) m.set(String(x.id), x);
  return m;
}

function head(list, n = 8) {
  const shown = list.slice(0, n).map((s) => `    · ${s}`);
  if (list.length > n) shown.push(`    · …另有 ${list.length - n} 条`);
  return shown.join('\n');
}

function main(argv) {
  const args = argv.slice(2);
  const write = args.includes('--write');
  const src = args.find((a) => !a.startsWith('--'));

  if (!src) {
    console.error(
      '\n用法：node scripts/sync-deals.mjs <新导出的 deals.json> [--write]\n' +
        '  不带 --write 只打印 diff，不落盘。\n'
    );
    process.exit(1);
  }

  const now = Date.now();
  const { json: next, text: nextText, bytes } = readJson(resolve(src), '新文件');
  const { json: cur, bytes: curBytes } = readJson(TARGET, '当前库文件');

  // 1) 先过闸门。构建期用同一个函数，这里过了那边基本也过。
  const errs = dealsValidate(next, { now });
  if (errs.length) {
    console.error(`\n✗ 新文件不合规（${errs.length} 处），没有写回：`);
    for (const e of errs.slice(0, 20)) console.error(`    - ${e}`);
    if (errs.length > 20) console.error(`    …另有 ${errs.length - 20} 处`);
    console.error('');
    process.exit(1);
  }

  // 2) 算 diff
  const a = indexById(cur);
  const b = indexById(next);
  const added = [...b.keys()].filter((k) => !a.has(k)).map((k) => b.get(k));
  const gone = [...a.keys()].filter((k) => !b.has(k)).map((k) => a.get(k));
  const verChanged = [];
  const endChanged = [];
  for (const [k, nx] of b) {
    const old = a.get(k);
    if (!old) continue;
    if (old.verification !== nx.verification) {
      verChanged.push(`${nx.title}：${STATUS[old.verification] || old.verification} → ${STATUS[nx.verification] || nx.verification}`);
    }
    if ((old.endAt || null) !== (nx.endAt || null)) {
      endChanged.push(`${nx.title}：${old.endAt || '未注截止'} → ${nx.endAt || '未注截止'}`);
    }
  }
  const liveNext = liveDeals(next, now);
  const liveCur = liveDeals(cur, now);
  const ageNext = dealAgeDays(next, now);
  const ageCur = dealAgeDays(cur, now);
  const nv = next.deals.filter((x) => x.verification === 'verified').length;
  const np = next.deals.length - nv;
  const ov = cur.deals.filter((x) => x.verification === 'verified').length;

  // 3) 打印报告
  const line = (s = '') => console.log(s);
  line('');
  line('  优惠库同步' + (write ? '（会写回）' : '（只预览，不写入）'));
  line('  ' + '─'.repeat(58));
  line(`  文件      ${bytes} B${write ? '' : '（当前 ' + curBytes + ' B）'}`);
  line(`  更新时间  ${fmtStamp(cur.updated_at)}（${ageCur === null ? '?' : ageCur} 天前）→ ${fmtStamp(next.updated_at)}（${ageNext === null ? '?' : ageNext} 天前）`);
  line(`  条数      ${cur.deals.length} → ${next.deals.length}    在页（未过期）${liveCur.length} → ${liveNext.length}`);
  line(`  已核实    ${ov} → ${nv}    待核实 ${cur.deals.length - ov} → ${np}`);
  line('');
  line(`  新增条目  ${added.length} 条`);
  if (added.length) line(head(added.map((x) => `[${STATUS[x.verification]}] ${x.title}`)));
  line(`  消失条目  ${gone.length} 条${gone.length ? '（过期或被源下架）' : ''}`);
  if (gone.length) line(head(gone.map((x) => `[${STATUS[x.verification]}] ${x.title}`)));
  line(`  核实变化  ${verChanged.length} 条`);
  if (verChanged.length) line(head(verChanged));
  line(`  截止变化  ${endChanged.length} 条`);
  if (endChanged.length) line(head(endChanged));
  line('');

  // 4) 写回
  if (!write) {
    line('  预览结束。确认无误后加 --write 写回，再跑 npm run build:prod。');
    line('');
    return;
  }

  if (added.length === 0 && gone.length === 0 && verChanged.length === 0) {
    line('  内容与当前文件一致，没有写回（只有 updated_at 变了不值得重建一次）。');
    line('');
    return;
  }

  // 原样写入导出文件的文本，不用 JSON.stringify 重排：源的字段顺序、缩进、
  // 甚至末尾换行都是它给的，重排会让下一次 diff 变成整文件重写，「这条到底改了什么」就看不清了。
  writeFileSync(TARGET, nextText, 'utf8');
  line(`  ✓ 已写回 ${TARGET}`);
  line('');
  line('  下一步：');
  line('    npm run build:prod     # 重建静态页与 sw');
  line('    npm run verify         # 闸门会再核一遍');
  line(`  当前数据 ${ageNext} 天新（页面自曝线 ${DEALS_WARN_DAYS} 天、构建失败线 ${DEALS_FAIL_DAYS} 天）。`);
  line('');
}

if (isMainModule(import.meta.url)) main(process.argv);
