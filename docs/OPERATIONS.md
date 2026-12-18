# 运维与回滚手册（dsh-twin-memory）

> 本文件只写通用做法，不含任何个人路径、凭据或运行数据。

## 1. 安装（link，本地开发阶段）

1. 备份目标 profile 的 `package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`、`cordis.patch.yml`（放仓库外；其中配置可能含个人凭据，按机密处理）。
2. 在 profile 目录外执行：
   `dsh plugin --profile web add link:<绝对路径到 dsh-twin-memory>`
   - 实测：自动把依赖写为 `link:...`，并**自动追加到 `dsh.profile.bundles`**；node_modules 下为符号链接。
   - 安装本身不会改旧记忆插件；若插件默认 `enabled:false`，加载后不注册监听/工具、不建库。
3. 启用（影子模式）——在 profile `cordis.patch.yml` 末尾追加：
   ```yaml
   - id: twin-memory
     config:
       enabled: true
       capture: true
       injectCards: false
       dataDir: '<数据目录>'
   ```
   - **实测 web profile：保存 `cordis.patch.yml` 会触发热重载，进程 PID 不变、无需重启**；启用后数据目录出现 `twin.sqlite` 并开始写 L0。
   - 若宿主版本/其他 profile 不热重载：用原重启协议重启 web（不要在本会话进程内直接杀 web）。
4. 验证：`node bin/twin-memory.mjs status --json --data-dir <数据目录>` 的 `l0Events` 增长；`l0/events/YYYY-MM-DD.jsonl` 可读；用真实会话确认条目来源正确。
5. 修改插件**代码**仍需要重启 web（无 HMR）；只有配置热重载。

## 2. 停用 / 回滚

### A. 只停采集（秒级，可逆）
- 将 profile patch 中 `twin-memory` 块 `enabled: true → false`（或删除该块）。
- 实测热重载后 L0 计数在两个后续会话事件下**冻结**（12→12）；改回 `true` 后下个事件恢复增长（→14）。
- 插件已 dispose：监听/工具移除，SQLite 句柄关闭；已落盘数据保留不动。
- 读取数据不依赖插件运行，随时可用 CLI/DB 工具查。

### B. 完整卸载
1. 按 A 停用；确认计数不再变化。
2. `dsh plugin --profile web remove dsh-twin-memory`（或从 `package.json`/bundles 去掉后 `pnpm install`）。
3. 需要恢复安装前状态时，用备份四件覆盖 profile 文件后重启 web。
4. `dataDir` 保留作证/可重装；**不自动删除**。

## 3. 数据与备份

- 默认数据目录：`$DSH_HOME/twin-memory/`（可用配置 `dataDir` 覆盖）；与代码仓物理分离，不入库。
- `twin.sqlite`（WAL）+ `l0/events/YYYY-MM-DD.jsonl`（追加投影）。运行中直接用只读查询或 CLI status 可并发读。
- 备份数据目录时用 SQLite 在线备份或停用后复制整个目录（含 `-wal/-shm`）；JSONL 可直接复制。
- 季度自描述快照见路线图 M4-6（尚未实现）。

## 4. 配置项（M1）

| 键 | 默认 | 含义 |
|---|---|---|
| `enabled` | false | 总开关（休眠：不监听、不建库、不注册工具） |
| `dataDir` | `$DSH_HOME/twin-memory` | 持久化目录 |
| `capture` | true | 是否采集 session/event |
| `injectCards` | false | M2 才用；M1 必须 false（不注入提示词） |
| `maxToolResultChars` | 8000 | 单条 tool/result 入库上限（超出截断并记 `meta.truncated`） |
| `maxToolArgsChars` | 2000 | 单条 tool/call 参数上限 |

## 5. 已知边界（M1）

- 只写 L0 影子；不读旧 KEY、不改注入、不替旧记忆；可随时关停。
- 仅订阅 `session/event`；`reasoning`/`stream` 不入库；工具输出截断。
- L0 脱敏是最小防线（见 DATA-SCHEMA §5），不是完整 DLP；敏感原件仍存在 DSH 会话文件本身。
- 不采集历史存量（M1 只捕获启用后的新事件）；历史回填用 `import-legacy`（见 §6）。

## 6. 历史记忆只读导入（L0，`import-legacy`）

```powershell
node bin/twin-memory.mjs import-legacy --dry-run --json          # 只读清点，不建库不写盘
node bin/twin-memory.mjs import-legacy --json --data-dir <dir>   # 追加进 L0
# 可显式指定来源（默认 $DSH_HOME/../memories 与 $DSH_HOME/memories-evolve）
node bin/twin-memory.mjs import-legacy --memories C:/DS/memories --evolve C:/DS/dsh-home/memories-evolve --max-chunk-chars 3000
```

- 来源边界：`memories` 下 `.md`（跳过 `archive/`、`legacy/`、隐藏目录）；`memories-evolve` 只取 `projects/*/{KEY,MEMORY}.md` 与 `daily/*.md`，跳过 `*-archive.md`、`.pending/.captures`。
- 正文按 Markdown 块切片（默认 ≤3000 字符/块，超长硬切）；**先全文脱敏再切片**，每块 `role=document`、`type=import/markdown`，`meta` 带 `origin=legacy-import / sourceKind / sourceRel / sourcePath / sourceMtimeMs / sourceHash / chunkIndex / chunkCount`。
- **幂等追加**：`eventId=legacy:<kind>:<relPath>#<i>:<chunkHash16>`；重跑只增加新内容，不重写旧块。源文件只读、不改位、不删；旧库仍是唯一编辑态真源（待 M5 才谈摘要化/退役）。
- 检索默认只含 `user/assistant/document`（工具调用/结果噪声大，要查须显式 `role='tool'` 或 `'tool_call'`，或内部选项 `includeToolRoles`）。
- 导入是幂等的：重跑只补新内容，不会重复或改写已入库的块；导入量以 `twin_memory_status` / CLI status 的 `l0Events` 为准。
