# 示例与去个人化部署

本目录只含占位示例，**不含任何真实个人记忆、凭据或卡片**。

## 新机器/开源使用者怎么起步

1. 安装依赖：需要 Node ≥24（使用内置 `node:sqlite`，零运行时 npm 依赖）。
2. 建一个数据目录，例如 `D:\twin-data`，复制示例卡片：
   - `examples/cards/constitution.md` → `<dataDir>/cards/constitution.md`
   - `examples/cards/status.md` → `<dataDir>/cards/status.md`
   然后按你自己/使用者本人确认的内容改写；身份内核变更须本人批准。
3. 参考 `twin-memory.config.example.json` 的字段在 DSH profile 的 `cordis.patch.yml` 里配置 `dataDir` / `constitutionPath` / `statusPath` / `enabled` / `injectCards`。
   - `ownerName` 是身份/价值观变更（layer 0/1）与画像确认的唯一批准人。新部署请明确设置自己的 `DSH_TWIN_OWNER_NAME`（或在相关 API 传入同一个 `ownerName`），示例使用占位 `Owner`；不要依赖库里的旧默认值。
   - 默认 `enabled:false`、`injectCards:false`：不碰磁盘、不注入。
   - 启用后先跑影子采集，确认 `state/plugin-build.json` 出现并检查 `twin_memory_status`。
4. 导入旧 Markdown 记忆（可选，只读源文件）：`node bin/twin-memory.mjs import-legacy --dry-run` 先看，再执行。
5. 跑测试：`node --test`（应为全绿；全部在临时目录运行）。
6. 建可重建索引：`node bin/twin-memory.mjs reindex --data-dir <dataDir>`。
7. 夜班/四本账：默认不会自动联网；`night` 无 extractor 时只记 `partial`。要真实云端抽取必须显式配置 `DEEPSEEK_API_KEY` 并得到许可；送云前会再次脱敏，云不存任何数据。
8. 隔离试装成 DSH 插件：先备份目标 profile；建议用全新临时 `DSH_HOME` 建测试 profile（如 `try-twin`），执行 `dsh plugin --profile try-twin add link:<本仓库绝对路径>`，在 `$DSH_HOME/profiles/try-twin/cordis.patch.yml` 配 `enabled:true,capture:true,injectCards:true,ownerName:Owner,dataDir:<你的目录>`，再用 `dsh --profile try-twin --dump-config` 验证组合包含 `twin-memory`。真实模型回合需要你自己配置 DSH provider。试用结束用 `dsh plugin --profile try-twin remove dsh-twin-memory` 卸载，导入的 SQLite/JSONL 数据仍保留可读。公开包不含私有部署交接文档；备份/恢复请以 README 的 Quick start、本示例与脚本自身的 `--help` 为准，不要在公开 issue 里贴真实记忆或凭据。

## 隐私清理清单（开源/分享前）

- 不提交真实 `dataDir`（SQLite、L0 JSONL、staging、报告）、`cards/` 真实内容、`.env`、`cordis.patch.yml`、任何凭据。
- 示例卡片保持占位符；日志与测试夹具不得包含真实姓名/邮箱/密钥。
- 发布前再跑一遍 `git grep -nE "(api[_-]?key|password|secret|Bearer )"` 与人工复核。
