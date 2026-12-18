# 内容债务清单

> 由 `npm run content:debt` 生成，数据口径日期 **2026-12-19**。数字全部由脚本从本地数据算，不手写；
> 这份清单只回答「还欠什么」，不替数据补结论——缺的项就写「缺」。

## 总览

| 板块 | 规模 | 已核实 / 已完成 | 缺口 |
| --- | --- | --- | --- |
| 教程 | 30 篇 | 已实测 5 篇 | 未实测 25 篇（high 2 · mid 9） |
| 资源 | 8 个合集 / 64 条 | — | 缺核查时间 54 条 |
| AI 能力矩阵 | 28 条 / 196 格 | 已知 116 格 | 未知 80 格 |
| 优惠库 | 在库 235 条 | 已核实 33 条（精选 8 条） | 待核实 202 条 · 数据 0 天前 |
| 每周精选 | 1 期 | 最近一期 2026-11-29（第 1 期） | — |

## 1. 教程：先补实测，再补过期核对

- 已实测 **5 / 30**：`csv-clean-merge`、`dns-troubleshoot`、`pwa-install`、`ai-local-rag`、`ai-cost-control`
- 未实测且标了 `risk: high`：**2** 篇；`mid` **9** 篇——风险标得越高，越该有人真跑一遍。
- `lastChecked` 超过 30 天：**16** 篇（最旧 2026-11-02）。

队列（未实测，按风险从高到低、再按最后核对日期从旧到新，最多 12 条）：

| # | 教程 | 分类 | 风险 | 最后核对 | 距今天数 |
| --- | --- | --- | --- | --- | --- |
| 1 | 旧电视盒子改成小型服务器（`tv-box-server`） | 自建与内网 | high | 2026-11-02 | 47 |
| 2 | 把家里的服务安全地放到公网（Cloudflare Tunnel）（`cloudflare-tunnel-home`） | 自建与内网 | high | 2026-11-05 | 44 |
| 3 | Cloudflare 免费套餐：给网站加速和挡爬虫（`cloudflare-free`） | 建站与上线 | mid | 2026-11-05 | 44 |
| 4 | 小程序云开发：不写后端也有数据库（`miniprogram-cloud`） | 小程序与手机 | mid | 2026-11-05 | 44 |
| 5 | 在自己电脑上跑一个离线 AI 对话（Ollama 篇）（`ollama-local-ai`） | 自建与内网 | mid | 2026-11-05 | 44 |
| 6 | 微信小程序从注册到上线第一课（`wechat-miniprogram-first`） | 小程序与手机 | mid | 2026-11-05 | 44 |
| 7 | 用 WorkBuddy 搭一个带后台的工作台（`workbuddy-workbench`） | AI 与效率 | mid | 2026-11-07 | 42 |
| 8 | 一台小主机跑起五个自建服务（`docker-selfhost-stack`） | 自建与内网 | mid | 2026-11-26 | 23 |
| 9 | 把旧电脑变成家庭相册服务器（`home-nas-photos`） | 自建与内网 | mid | 2026-11-26 | 23 |
| 10 | 第一次给编辑器接一个 MCP（`ai-mcp-first`） | AI 与效率 | mid | 2026-11-28 | 21 |
| 11 | 团队共用一套模型入口：Key 不进个人电脑（`ai-team-gateway`） | 自建与内网 | mid | 2026-11-28 | 21 |
| 12 | 免费 AI 工具批量处理图片和文档（`ai-batch-media`） | 图片与文档 | low | 2026-11-05 | 44 |
| … | 另有 13 篇未列出 | | | | |

> **下一步动作**：从 high 的两篇开始——`tv-box-server`、`cloudflare-tunnel-home`。它们都能用 `node` 脚本验（查端口、查连通性），跑完把结论写进 `testedBy`，别只改一个日期。

## 2. 资源：64 条里，54 条没有「哪天核的」

| 字段 | 缺失条数 | 说明 |
| --- | --- | --- |
| `checkedAt` / `lastChecked` | 54 / 64 | 已标 10 条；还有 54 条缺核查日期 |
| `license` | 0 / 64 | 授权字段 |
| `source` + `url` + `license` 三项齐全 | 64 / 64 | 边界三件套 |

按合集看：

| 合集 | 条目 | 缺核查时间 | 缺授权 |
| --- | --- | --- | --- |
| 免费图标库（`icons`） | 10 | 0 | 0 |
| 免费商用字体（`fonts`） | 8 | 8 | 0 |
| 配色方案与调色板（`colors`） | 8 | 8 | 0 |
| 学习路线与免费课程（`learning`） | 8 | 8 | 0 |
| 值得收藏的开源项目清单（`open-source`） | 8 | 8 | 0 |
| 模板与设计素材站（`templates`） | 8 | 8 | 0 |
| 公文写作字库（`gov-doc-fonts`） | 8 | 8 | 0 |
| 本地优先的开发者客户端（`dev-clients`） | 6 | 6 | 0 |

> **下一步动作**：给 `resources.json` 的条目补 `checkedAt`（一条一个日期即可，不必逐条重写正文）。没有日期的授权声明，过半年就没人知道还算不算数；补日期之前，导读里不要写「已核实」。

## 3. AI 能力矩阵：问号最多的那一列，就是最该去查的事

- 28 条 × 7 项属性 = 196 格，其中 **80** 格是「?」（文档没说，不等于不支持）。
- 按属性：`multiAgent` 24 · `localModel` 16 · `freeTier` 11 · `ownKey` 10 · `headless` 8 · `mcp` 6 · `openSource` 5
- 按条目：Trae 6 · Claude Code 5 · Codex CLI 5 · Continue 5 · GitHub Copilot CLI 5
- 超过 `staleAfterDays` 未复核：**0** 条。

| 属性 | 未知格数 | 占该列 |
| --- | --- | --- |
| `multiAgent` | 24 | 86% |
| `localModel` | 16 | 57% |
| `freeTier` | 11 | 39% |
| `ownKey` | 10 | 36% |
| `headless` | 8 | 29% |
| `mcp` | 6 | 21% |
| `openSource` | 5 | 18% |

> **下一步动作**：先填 `multiAgent` 这一列——它一家占 24 格，且多数官方文档里有原文可引；填一格要同时写 `source` 与 `checkedAt`，别用「应该支持」凑数。

## 4. 优惠：33 条核过、202 条待核，剩下的按「值不值得核」排队

- 在库 **235** 条：已核实 **33** 条（14%）、待核实 **202** 条。
- 已核实精选 **8** 条（规则：已核实 + 已开始 + 非加密银行 + 非入金交易）。
- 数据年龄：0 天；超过 30 天页面会自曝，超过 60 天构建失败。
- 还没开始：**1** 条（`204` 2026-12-20）。
- 属于高风险（加密 / 银行 / 入金 / 交易）：**139** 条——它们不进精选，也不该进。

待核实但值得先核的队列（AI / 软件 / 云主机 / 其他、非入金交易，按价值分降序，最多 20 条）：

| # | 条目 | 类别 | 成本 | 价值分 | 截止 |
| --- | --- | --- | --- | --- | --- |
| 1 | Oracle Cloud Always Free 免费VPS（`23`） | vps | free | 90 | 未注 |
| 2 | Algolia Startup Program（`94`） | software | free | 85 | 未注 |
| 3 | GitHub Student Developer Pack（`26`） | software | free | 85 | 未注 |
| 4 | Oracle Cloud 免费云服务器额度（`161`） | vps | free | 85 | 未注 |
| 5 | Northwest 首个域名注册及续费免费最高$25（`119`） | other | free | 85 | 未注 |
| 6 | Google AI学生优惠：符合条件大学生免费1年（`259`） | ai | free | 82 | 未注 |
| 7 | Student Discounts on Tech: Every Deal Computer Science Students Should Know（`192`） | software | free | 80 | 未注 |
| 8 | Google Cloud Free Tier e2-micro 免费虚拟机（`24`） | vps | free | 80 | 未注 |
| 9 | 肯尼亚大学生免费一年 Google AI Plus（`2`） | ai | free | 80 | 未注 |
| 10 | Zed Pro for Students（`27`） | software | free | 80 | 未注 |
| 11 | ChatGPT Plus 免费 1 年（符合条件的美国服务人员）（`34`） | ai | free | 75 | 未注 |
| 12 | 学生 $100 ChatGPT Codex 额度（`273`） | ai | free | 75 | 未注 |
| 13 | AWS新用户最高200美元额度（`181`） | ai | free | 75 | 未注 |
| 14 | AWS 新客户最高 $200 免费额度（`131`） | ai | free | 75 | 未注 |
| 15 | Sourcegraph Amp BYOK 免费（`110`） | ai | free | 75 | 未注 |
| 16 | SnipMark 限时免费：终身版免费领取（`47`） | software | free | 75 | 未注 |
| 17 | JetBrains 教育免费许可（`222`） | software | free | 72 | 未注 |
| 18 | DStatus 监控面板 1 元终身授权（`185`） | software | paid_discount | 72 | 未注 |
| 19 | Office 365 Education（`28`） | software | free | 70 | 未注 |
| 20 | NamesLink free .xyz domain: $0 after AI preview（`237`） | other | free | 70 | 未注 |

> **下一步动作**：从上表第一条开始，打开 `source_url` 对应的官方页面核一遍条件与截止时间，核完把 `verification` 改成 `verified` 并更新 `lastVerifiedAt`。核不动的那条就留在待核实——**不要把没核的写成已核实**。

## 5. 每周精选：下一期够不够

- 第 1 期 · 2026-11-29 · 5 条 · 用自托管替掉五个云服务

> **下一步动作**：第 1 期发于 2026-11-29（20 天前）。下一期开工会先看 `picks.json` 里的候选够不够 5 条、每条有没有 `notFor`；不够就继续攒，别为了按时发而凑数。

## 6. 每周节奏：把「更新」变成固定节奏

- 口径：每周 **1 篇教程实测**（`testedBy.at`）/ **1 次优惠核实巡检**（已核实条目的 `lastVerifiedAt`，同一天核完一批算 1 次）/ **1 个资源合集链接复核**（条目的 `checkedAt`）。
- 本周（2026-12-13 ~ 2026-12-19）：教程实测 **1** 篇、优惠巡检 **16** 条（3 次）、资源复核 **1** 个合集（10 条链接）——**三件事齐了**。
- 连续两周更新记录有新增：**是**（本周 8 条 · 上周 2 条）。

| 周 | 教程实测 | 优惠核实巡检 | 资源合集复核 | 更新记录 | 三件事 |
| --- | --- | --- | --- | --- | --- |
| **本周** 2026-12-13 ~ 2026-12-19 | 1 篇 | 16 条（3 次） | 1 个（10 条链接） | 8 条 | 齐 |
| 2026-12-06 ~ 2026-12-12 | 3 篇 | 3 条（3 次） | 0 个（0 条链接） | 2 条 | 缺 |
| 2026-11-29 ~ 2026-12-05 | 0 篇 | 4 条（3 次） | 0 个（0 条链接） | 1 条 | 缺 |
| 2026-11-22 ~ 2026-11-28 | 0 篇 | 5 条（4 次） | 0 个（0 条链接） | 12 条 | 缺 |

> **下一步动作**：每周先把缺的那一项补上——一篇教程真跑一遍写进 `testedBy`、打开已核实优惠的来源页复核并更新 `lastVerifiedAt`、挑一个资源合集逐条探活后写 `checkedAt`。`/now/` 页读的是同一份口径（`scripts/lib/now-core.mjs`）。

## 7. 超龄未核实条目

以数据口径日 2026-12-19 为基准，超过 30 天没有核对日期的条目——它们不是「已核实」，只是「还没过期到要下架」。

| 板块 | 超龄 / 缺失 | 判定 |
| --- | --- | --- |
| 教程（`lastChecked`） | 16 / 30 篇 | 超过 30 天未核对 |
| 已核实优惠（`lastVerifiedAt`） | 0 / 35 条 | 超过 30 天未复核 |
| 资源（`checkedAt` / `lastChecked`） | 缺 54 条 · 超龄 0 条（共 64 条） | 缺日期或超过 30 天 |
| AI 能力矩阵（`checkedAt`） | 0 / 28 条 | 超过 `staleAfterDays`（默认 180 天） |

- 教程超龄清单（16 篇）：`tv-box-server`（2026-11-02，47 天）、`ai-batch-media`（2026-11-05，44 天）、`ai-prompts-resume`（2026-11-05，44 天）、`cloudflare-free`（2026-11-05，44 天）、`cloudflare-tunnel-home`（2026-11-05，44 天）、`custom-domain`（2026-11-05，44 天）、`github-actions-deploy`（2026-11-05，44 天）、`github-first-lesson`（2026-11-05，44 天）、`github-pages-first-site`（2026-11-05，44 天）、`miniprogram-cloud`（2026-11-05，44 天）、`ollama-local-ai`（2026-11-05，44 天）、`phone-automation`（2026-11-05，44 天） 等

> **下一步动作**：先处理优惠与矩阵里超龄的条目——它们会直接影响读者对「已核实」的判断；教程与资源按风险队列逐篇复核，复核日期写进对应字段，不要只改 `updated`。

---

生成方式：`node scripts/content-debt.mjs --write --today=2026-12-19`
这份文件由脚本整体重写，不要手工编辑——改了下次生成就没了。
