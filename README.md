# dsh-twin-memory

A local-first, open-source long-term memory plugin for [DSH (DeepSeek Harness)](https://github.com/deepseek-ai).

> Evidence is the source of truth: immutable L0 originals, derived/searchable notes, versioned profiles, rebuildable indexes, and self-learning / self-judgment / self-review / self-evolution ledgers.

## Status

Early-stage but working end-to-end: M1 capture (L0), M2 tools (`twin_memory_status`, `twin_recall`, `twin_expand`), constitution/status card injection, nightly cloud-assisted distillation (with local redaction), cadence reports, four ledgers, export/restore drills, and rollback helpers. All runtime data stays on the local machine; cloud APIs are only used as temporary compute for nightly distillation and the raw text is redacted first.

Personal evaluation sets and real reports are intentionally kept private and are not part of this repository.

## Requirements

- Node.js >= 24 (uses built-in `node:sqlite`, no runtime npm dependencies)
- DSH profile (web/headless) if you want to install it as a plugin

## Quick start

```powershell
node --test                       # unit + negative tests
npm run e2e:demo                  # end-to-end demo in a temp dir
node bin/twin-memory.mjs status --data-dir <DATA_DIR>
```

See `examples/` for a placeholder constitution card, status card, and config. Do not publish production cards or data. License: MIT.
