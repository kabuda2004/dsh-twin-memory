# dsh-twin-memory 交接手册（HANDOFF / Handover notes）

> 目标读者：接手这份代码的未来的你（或任何人）。本文件只写通用事实，不含个人路径、凭据或运行数据。
> 配套：安装/启停/回滚见 [docs/OPERATIONS.md](docs/OPERATIONS.md)；数据结构细节见源码注释与测试。

## 1. 真值与边界（先看，不要信任何旧叙述）

- 真值只有三处：**代码本仓**、**运行数据目录 `dataDir`**（SQLite + JSONL 投影，不入库）、**测试结果**。其余叙述（README、旧报告）都可能是过时的。
- 数据与代码物理分离：代码仓永远不含 `dataDir`、真实卡片、凭据。
- 所有派生物（索引、事实、画像、报告）都可由 L0 原件重建；原件不可变，派生品可疑时重建即可。

## 2. 代码地图（`lib/`）

| 文件 | 职责 |
|---|---|
| `index.js` | 插件入口：cordis 生命周期、配置解析、session/event 采集、工具注册、卡片注入 |
| `capture.mjs` | session/event → L0 的采集管线（脱敏、截断、分块） |
| `redact.mjs` | 入库前脱敏（凭据/密钥等模式替换为 `[REDACTED_*]`） |
| `store.mjs` | SQLite 存储（`twin.sqlite`，WAL）：建表、追加、统计、JSONL 投影、schema 版本闸 |
| `facts.mjs` | 时间线事实（staging → 固化） |
| `search.mjs` | 本地检索：FTS5 trigram + 两字词 LIKE 兜底、查询拆词、去重降权、重排、低置信提示 |
| `tools.mjs` | `twin_recall` / `twin_expand` / `twin_memory_status` 返回文本格式化（纯函数） |
| `cards.mjs` | 宪法卡/状态卡读取与预算内注入 |
| `profiles.mjs` | 版本化画像（变更需 owner 确认，旧版本保留） |
| `night.mjs` / `night-report.mjs` | 夜班蒸馏：抽取当日 eligible 数据 → 事实/画像候选/账本；无云端凭据时记 `partial` |
| `distill-adapter.mjs` | 云端抽取适配器（可插拔；送云前已脱敏，云侧不保存） |
| `fact-quality.mjs` | 事实质量闸：时间解析、多值/同时刻冲突进复核队列、temporal 写入保护 |
| `ledgers.mjs` | 四本账：学习 / 判断（含对账与 Brier 校准）/ 自省 / 进化 |
| `self-review.mjs` | 自回顾 runner（默认 dry-run、同日不覆盖、输出不合格拒绝写盘） |
| `owner.mjs` | owner 身份解析（`DSH_TWIN_OWNER_NAME` 环境变量 / 显式传参） |
| `synonyms.mjs` | 公开包为空的查询同义词表——部署方可自行补充领域同义词 |
| `mmx-adapter.mjs` / `thcli-adapter.mjs` | 本地模型 CLI 适配器（夜班蒸馏/自回顾的可选算力来源） |
| `cadence.mjs` | 周/月节律报告 |
| `quarterly.mjs` | 季度自描述快照 |
| `legacy-import.mjs` | 旧 Markdown 记忆只读导入（dry-run、幂等、脱敏后切片） |
| `reindex.mjs` | 由 L0 原件重建派生索引 |
| `watch.mjs` | 观察窗/试用记录读取与汇总 |
| `bin/twin-memory.mjs` | CLI：`status` / `import-legacy` / `night` / `night-report` / `reindex` / `quarterly-review` / `trials` |

## 3. CLI 速查（`node bin/twin-memory.mjs <cmd> --data-dir <dir>`）

```sh
status [--json]                                  # 条数/库大小/schema/账本计数
import-legacy [--dry-run] [--json] [--memories <dir>] [--evolve <dir>] [--max-chunk-chars N]
night [--dry-run] [--json]                       # 跑一次夜班蒸馏（无云端凭据时记 partial）
night-report [--date YYYY-MM-DD]                 # 查看某夜报告
reindex                                          # 由 L0 重建全部派生索引
quarterly-review                                 # 生成季度自描述快照
trials                                           # 查看 watch/试用记录汇总
```

## 4. 测试与验证

- `node --test`：全部用例在临时目录运行，不碰真实数据。包含负向用例（未来 schema 拒绝打开、未 open 先调用报错、噪声降权、reasoning 块不得泄漏等）。
- `npm run e2e`：临时目录端到端演示（7 步，无网络）。
- 改动后的最小验证链：`node --test`（78 例，含负向）→ `npm run privacy:scan` → 在临时 dataDir 上跑 `status`/`reindex`。

## 5. 已知边界与未完成（诚实清单）

- 检索是词法层（FTS5 trigram + LIKE 兜底 + 重排），没有向量/嵌入；泛化能力只在真实任务上小样验证过。
- 夜班蒸馏的抽取质量取决于所配模型；无凭据时记 `partial`，不会编造。
- 同事件重抽、superseded 链条治理、画像自动确认等仍在演进；账本里的历史积压需要逐组人工复核，**不要把计数当成完成度**。
- 脱敏是入库前最小防线，不是完整 DLP：敏感原件本就存在于 DSH 会话文件里，插件不扩大也不缩小这个面。
- M 线推进节奏与验收口径见 git 历史与测试；接手后先跑 `node --test`，再读 §2 的表。

## 6. 交接原则

- 可交接高于可炫技：开放格式、可导出、可恢复、可回滚；改了什么，在提交信息里说清为何改。
- 失败与反例不删：账本与测试里的负例是资产。
- 任何涉及“这个人是谁”的变更，必须由 owner 确认——这是本项目的宪法级约束。