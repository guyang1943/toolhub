# 内容栏目准入标准（v3.57）

这份文件回答一个问题：**站里什么时候可以多一个栏目、什么时候该把它撤下来。**
规则不是拍脑袋定的——v3.57 把「按热度 / 按感觉」换成「按数据日期」，因为站内访问统计一直是关的
（`analytics.json` 的 `provider=none`），谁也没有访问量可看，能看的只有数据自己的日期。

## 三条标准

1. **先有稳定内容来源。** 新栏目必须有一个能读的数据文件，且能从里面推出「最近更新日期」
   （字段如实写进 `content/columns.json` 的栏目定义、由 `scripts/lib/columns.mjs` 读取），
   并且有明确的更新机制：进 `npm run content:debt` 的每周节奏，或写清多久核一次、谁来核。
   没有数据来源的不算栏目，只做功能页（不占首页，也不进「更多」）。
2. **再给首页入口。** 最近 **30 天**（`content/columns.json` 的 `freshDays: 30`）内有更新的栏目
   才进「更多」（`/more/`）；超过 30 天没更新、或数据里没有日期记录的，算「停更」：
   入口撤下、写进 `/more/` 的停更留档表，页面本身仍然可查（页脚也保留链接）。
   数据日期一刷新，它自己会回到「更多」——不需要谁记得改开关。
3. **首页位只给四根柱子与有真实更新的区块。** 导航是「工具 / 资源 / 教程 / 优惠」四根柱子 +
   一行「更多」；首页的内容区块（最近更新、本期精选、教程路线、优惠雷达、资源清单）各自带数据日期，
   日期必须落在最近 30 天内。没有日期来源的区块不占首页位；超窗的条目 / 卡片 / 整块路线由
   `scripts/lib/home-data.mjs` 自动撤下（`verify` 用「把 today 拨到 60 天后」的故障注入钉住）。

## 现在谁在「更多」里（2026-12-21 口径）

| 栏目 | 状态 | 最近更新 | 距今 | 存量 | 读的字段 |
| --- | --- | --- | --- | --- | --- |
| 本周更新 `/now/` | 有更新 | 2026-12-19 | 2 天 | 本周三件事 3/3 | `now-core` 的 `lastActivity` |
| 更新日志 `/changelog/` | 有更新 | 2026-12-19 | 2 天 | 74 个版本 | `changelog.json` 的 `entries[].date` |
| 每周精选 `/picks/` | 有更新 | 2026-11-29 | 22 天 | 1 期 · 5 条 | `picks.json` 的 `updated` |
| AI 中心 `/ai/` | 有更新 | 2026-11-28 | 23 天 | 28 条 · 196 格 | `assets/data/ai-matrix.json` 的 `updated` |
| 专题 `/topics/` | 停更 · 留档 | 2026-10-25 | 57 天 | 10 个专题 | `topics.json` 的 `updated` |
| 测评 `/evaluations/` | 停更 · 留档 | 2026-11-02 | 49 天 | 8 篇 | `evaluations.json` 的 `updated` |
| 工作流 `/workflows/` | 工具型 | 2026-11-04 | 不按日期判 | 6 条流程 | `workflows/workflows.json` 的 `updated`（仅备注） |
| 工具对比 `/compare/` | 工具型 · 已并入工具目录 | — | 不按日期判 | — | — |

- **停更不等于删页**：`/topics/`、`/evaluations/` 的页面与数据原样保留，只是从「更多」的卡片区挪进停更表。
- **AI 中心**从主导航撤下后收进「更多」的卡片区（矩阵 23 天前核查，仍在 30 天窗口内）；
  首页不再有 `#home-ai` 决策区，但更新流第一条列着 AI 矩阵的核查日期、页脚也有 `/ai/` 入口。
- **工具对比**不是内容栏目（没有更新流），已并入工具目录，在「更多」的工具型入口里留了留档链接。

## 新开一个栏目怎么做

1. 先有数据文件，并在里面写 `updated`（或能推最近日期的字段，如条目上的 `checkedAt`）。
2. 在 `content/columns.json` 的 `columns` 里加一条：`id / zh / en / href / kind / desc`。
   若日期字段不在 `scripts/lib/columns.mjs` 的 `latestOf()` 里，就同时补一个分支和 `statOf()` 的存量文案。
3. 在 `assets/lib/pages.js` 加页面函数、`scripts/lib/pages-registry.mjs` 登记页面、`assets/open-page.js` 补标题、
   `assets/app.js` 补路由与按需样式、`scripts/verify-online.mjs` 补线上探活路径。
4. 跑 `npm run build:prod` 重建（会重新落盘 `assets/data/columns.json` 与 `/more/` 静态页），
   再跑 `node scripts/verify.mjs`——「更多栏目页与栏目台账（v3.57）」会核对台账口径、页面与数据逐字一致、
   离线包分工。

## 撤下一个栏目怎么做

什么都不用改开关：让它停在停更状态即可——超过 30 天后它自动从「更多」卡片区消失、进停更留档表。
真的决定永久下架时，删 `content/columns.json` 的对应条目、删页面与注册表项，并**保留一条 301 / 留档页或
在 `/more/` 说明去向**，不要让旧链接 404（对比页就是这么处理：并入 `/tools/`，留档页可达）。

## 相关文件

- `content/columns.json`：栏目定义（`freshDays`、`columns[]`；日期不在这里手写）。
- `scripts/lib/columns.mjs`：纯函数 `buildColumns()`——三态判定（`fresh` / `stale|undated` / `tool`）只此一份。
- `scripts/lib/columns-data.mjs`：读盘并调用 `buildColumns()`，构建期落盘 `assets/data/columns.json`，`verify` 重算比对。
- `assets/lib/columns.js` + `assets/style.more.css`：`/more/` 的正文与按需样式（静态页与 SPA 共用 `columnsBody()`）。
- `scripts/lib/home-data.mjs`：首页区块的新鲜度门控（读同一个 `content/columns.json` 的 `freshDays`）。
- `npm run content:debt`：`docs/CONTENT-DEBT.md` 第 8 节是这份台账的按时生成版。
