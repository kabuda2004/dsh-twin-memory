# Changelog

## 0.1.1 — 2026-12-18

### Documentation and onboarding

- Fixed a broken pointer in `examples/README.md` to a file that is not shipped in the public package.
- Added an isolated DSH-plugin trial walkthrough to the README (fresh test profile, `dsh plugin add link`, minimal patch, `--dump-config` check, and removal). A real model turn still requires the adopter's own DSH provider configuration.
- Clarified that new deployments must set their own `ownerName` / `DSH_TWIN_OWNER_NAME`; examples remain placeholders only.
- Test count in public docs updated to match the exported suite: **84 tests**, including the read-only multi-night/trial observation helpers and timeline-mode coverage. No new commercial hosted service, cloud credential, scheduler, or model call is enabled by installation.

## 0.1.0 — 2026-12-18

First public release of the local-first layered memory plugin for DSH.

### Highlights

- **Originals (L0)**: append-only event capture with redaction/truncation, SQLite + JSONL projections, and local FTS5 trigram search with a Chinese short-token `LIKE` fallback.
- **Facts (L1)**: active / archived / superseded / disputed lifecycle with evidence labels and source references; newer single-valued observations can supersede older current values and record `valid_to`; late-arriving older snapshots are stored as superseded history. Same-time conflicts remain in a review queue.
- **Night shift**: resumable, batched distillation with idempotent staging, failure-safe checkpoints, nightly reports, and hardening against transient execution-log/page-snapshot noise.
- **Versioned profiles and four ledgers**: learning cards, calibrated judgments, self-reviews, evolution log with owner authorization guards for layer 0/1 changes; profiles and evolution entries remain drafts/trials until reviewed.
- **Operations**: export/backup with hashes, restore drill with optional index rebuild, read-only health check, rollback helpers, and a dependency-free synthetic end-to-end demo.

### Public-package notes

- No runtime npm dependencies; requires Node.js >= 24 (`node:sqlite`).
- The public package contains generic examples and neutral synthetic test fixtures. Personal evaluation sets, real reports, production databases and private archives are not included.
- Personalised query synonyms are intentionally not shipped; deployments can add their own groups in `lib/synonyms.mjs`.
- `node --test`: 78 tests pass; `node eval/e2e-demo.mjs`: 7-step synthetic smoke passes.
- License: MIT.

## Earlier history

Pre-release prototype snapshots existed under version 0.0.1 on the public GitHub repository. Version 0.1.0 supersedes them with the complete tested public tree.
