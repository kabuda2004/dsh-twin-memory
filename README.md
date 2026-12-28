# dsh-twin-memory

**A long-term memory body for your digital self — designed to run on your own machine for decades.**

[![CI](https://github.com/kabuda2004/dsh-twin-memory/actions/workflows/ci.yml/badge.svg)](https://github.com/kabuda2004/dsh-twin-memory/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

A local-first, layered long-term memory plugin for [DeepSeek Harness (DSH)](https://github.com/deepseek-ai). Evidence is the source of truth: immutable L0 originals, reconciled L1 facts, versioned L2 profiles, rebuildable indexes, and four self-maintenance ledgers.

## Why “another memory plugin” isn't enough

DSH already has many memory plugins with different features. But they are all, at heart, an advanced notepad. A real brain-like memory body cannot be derived from an advanced notepad: it should persist for decades, never bloat as context grows, and it should **forget, self-reflect, iterate, combine, and distill**.

“Digital immortality” sounds like sci-fi. Before it can even be discussed, there is a plainer precondition: a memory store that can accompany you for decades — living on your own machine, not on any company's servers, surviving model turnover and product shutdowns. That is what this project is building first. It is a direction, not a promise: what this repository delivers today is a memory layer that is **preservable, restorable, and auditable**. Without that layer, nothing else follows.

## Three design goals

### 1. A memory body that lasts decades

- **Data lives on your machine.** Node 24 built-in SQLite (`node:sqlite`), zero runtime npm dependencies. Open formats: SQLite + append-only JSONL projections.
- **Rebuildable everything.** Indexes are derived and can be rebuilt from originals (`reindex`); export/restore are rehearsed as drills, not hopes (`export-backup` / `restore-drill`).
- **Reversible by design.** Capture, injection, and profile changes all have rollback paths. A system meant to run for decades must assume it will be broken and repaired.

### 2. Borrow the human memory system wherever possible

The brain has run a memory system for millions of years; we saw no reason to reinvent it:

| Human memory mechanism | dsh-twin-memory implementation |
|---|---|
| Experiences themselves cannot be rewritten | **Immutable L0 originals** — redacted, truncated-at-ingest, hash-addressed; bad summaries never corrupt the source |
| Hippocampal buffer → long-term consolidation | **Staging → L1 timeline facts** with evidence labels, temporal write guards, and an active/superseded/disputed lifecycle |
| Sleep replays and consolidates the day | **Nightly distillation** (batched, resumable, failure-safe): cloud model as temporary compute only via pluggable adapters, text redacted before it leaves the machine; the public core never calls a model by itself |
| Forgetting is a feature: faded but recallable | **Retrieval decay + low-confidence hints** — rarely-hit items sink, nothing is deleted |
| Episodic memory returns to the scene | **`twin_recall` → `twin_expand`**: fragment first, then the original text plus neighboring events from the same session |
| Semantic memory slowly updates “who I am” | **Versioned L2 profiles** with line diffs; identity/preference changes require owner confirmation, old versions kept |
| Metacognition: what I judged and how often I was right | **Four ledgers** (learning / judgment with Brier scoring / self-review / evolution) with owner-authorization guards on identity-level changes |
| A Chinese native speaker's recall | **FTS5 trigram + 2-character LIKE fallback**, query decomposition and reranking — no embedding API, no cloud |

### 3. Merge human memory and agent working memory

This is what sets it apart: it is not only an agent's work journal — it is also a home for *your* memory.

- **Agent side:** session events are captured into L0 automatically (with redaction and size caps);
- **Human side:** your old notes and Markdown memory files can be imported read-only (`import-legacy`, dry-run first, idempotent chunks);
- **Owner in the loop:** profile/identity changes always require the owner's confirmation (`ownerName` / `DSH_TWIN_OWNER_NAME`) — the machine never decides who you are.

Both sides flow into one store, one retrieval, one distillation pipeline. If “distilling myself into the digital world” ever becomes real, it will need exactly this: a continuous, verifiable, original-backed memory asset.

## Architecture in one picture

```
 session events ──┐                          ┌─ L1 facts (temporal, evidence-labeled)
                  ├─► redact ► L0 originals ─┼─ L2 profiles (versioned, owner-confirmed)
 legacy import ───┘   (immutable)           ├─ four ledgers (learn/judge/review/evolve)
                  nightly distillation ─────┘   ▲
                                                 └── cards (constitution/status) ──► budgeted prompt injection
```

## What the agent gets

- `twin_recall` — search the L0 store by keyword (FTS5 trigram + 2-char fallback, decomposition + rerank, low-confidence warning), or walk a **timeline** by date range;
- `twin_expand` — fetch the full original of any recalled event, plus neighboring events from the same session (provenance, not vibes);
- `twin_memory_status` — capture volume, store size, schema version, ledger counts;
- constitution/status **cards** injected into the system prompt within a fixed budget (off by default).

## Quick start

Requirements: Node ≥ 24 (built-in `node:sqlite`). Zero runtime npm dependencies; the public core never calls a model by itself.

```sh
# tests (all in temp dirs, nothing touches your data)
node --test

# end-to-end demo in a temp dir (no network, no production data)
node eval/e2e-demo.mjs

# inspect a store
node bin/twin-memory.mjs status --data-dir <DATA_DIR>

# rebuild derived indexes from originals
node bin/twin-memory.mjs reindex --data-dir <DATA_DIR>

# import your old Markdown memories (read-only source, dry-run first)
node bin/twin-memory.mjs import-legacy --dry-run
node bin/twin-memory.mjs import-legacy --data-dir <DATA_DIR>

# integrity / restore drills
node scripts/health-check.mjs --data-dir <DATA_DIR>
node scripts/restore-drill.mjs --from <exportDir> --drop-index
```

### Install as a DSH plugin

The plugin ships with `enabled: false` and `injectCards: false` — after install it is dormant: no listeners, no tools, no store. Enable it in your profile patch (see [docs/OPERATIONS.md](docs/OPERATIONS.md)) and start with shadow capture (`capture: true, injectCards: false`) before turning anything on. Installation, enable/disable, rollback, and post-uninstall reads are all covered in the docs.

## Documentation

- [docs/OPERATIONS.md](docs/OPERATIONS.md) — install / enable / disable / rollback / backup / config keys / legacy import
- [docs/HANDOFF.md](docs/HANDOFF.md) — code map, CLI cheat sheet, testing, honest known-limits list
- [CHANGELOG.md](CHANGELOG.md) — what changed between releases
- **Retrieval eval dataset** — a fully synthetic zh/en benchmark (100 events, 37 queries) for regression-testing local-first memory retrieval: https://huggingface.co/datasets/kabuda2004/dsh-twin-memory-retrieval-eval
- [examples/](examples/) — placeholder constitution card, status card, and config (never put real cards or data here)

## Status (honest)

- **v0.1.3**, early but end-to-end: L0 capture, recall/expand/status tools, card injection, nightly distillation, self-review runner, four ledgers, legacy import, export/restore drills. This patch improves L1 ranking (direct terms over optional synonym expansion, answer-bearing object/predicate matches), volatile-fact tie-breaking toward newer snapshots, short-TTL active-fact caching, and opt-in live-capture noise filtering.
- 86 tests pass (including negative cases: future-schema rejection, temporal write guards, owner-authorization guards, noise demotion, reasoning-block leakage, and runtime-wrapper filtering), plus a synthetic 7-step demo.
- Retrieval generalisation is validated only on small samples; the four-ledger loops (especially evolution and automated self-review) need more nights of evidence. It is infrastructure, not a silver bullet.
- Roadmap: retrieval evaluation harness, packaging/distribution, richer distillation quality gates, cross-device restore rehearsal.

## Privacy stance

- Runtime data (`dataDir`) never enters the repository; examples are placeholders.
- Cloud adapters are pluggable and send redacted/truncated text only when explicitly invoked; the core library and tests need no cloud account.
- Run `npm run privacy:scan` before sharing anything derived from this repo.

## Feedback we want

1. **Decades scale** — what is missing in formats, export/restore, and privacy before anyone entrusts decades of memory to it?
2. **Human-memory mapping** — which mappings are wrong, and which human mechanisms are missing (emotional weighting, associative activation, active forgetting)?
3. **Human + agent confluence** — what would you hand over to it, and what must never be decided by a machine?

Issues and PRs welcome. If something is wrong, tell us straight — this memory body is meant to last, so the earlier it gets corrected, the better.

## License

MIT

---

## 中文说明

**给数字版的自己，装一套能陪你几十年的本地记忆体。**

“数字永生”听起来像科幻，但它有一个朴素的前置条件：一个一直在你自己手里、不寄存在任何公司服务器上、不因模型换代而作废的记忆体。这个项目就是先把这个“记忆层”做成**可保存、可恢复、可审计**的——方向而非承诺。

- **证据优先**：一切先落成不可变的 L0 原件（脱敏、截断、可回溯）；L1 事实带证据标签与时间写入保护（active/superseded/disputed 生命周期）；L2 画像需本人确认、旧版本保留——错了也不污染源头；
- **借用人类记忆机制**：睡眠巩固→夜班蒸馏（可插拔适配器，送云前先脱敏，核心库自己不调模型）；遗忘→检索降权而非删除；情景记忆→先召回片段、再取回原文；语义记忆→版本化画像；元认知→四本账（学习/判断/自省/进化）+ Brier 校准分；
- **人机记忆合流**：Agent 的会话事件自动入库，你的旧 Markdown 记忆只读导入，同一个库、同一套检索、同一条蒸馏管线；
- **本地优先**：Node 24 内置 SQLite，零运行时 npm 依赖，核心库不调云端；
- **为中文检索设计**：FTS5 trigram + 两字词兜底，长问句自动拆词召回并重排。

当前状态：v0.1.3，端到端可跑，86 个测试通过（含负向用例）+ 7 步合成演示，已声明兼容 DSH 0.3.0-rc.1 ~ 0.4.0-rc.1；检索泛化仍待真实任务持续验证。详见上方英文说明与 `docs/`。欢迎按三个设计目标提建议——这份记忆体要陪很久，越早被拍砖越好。
