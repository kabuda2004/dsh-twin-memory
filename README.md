# dsh-twin-memory

**Local-first, layered long-term memory for DSH (DeepSeek Harness).**

> Originals are evidence. Distilled facts are reviewed knowledge. Versioned profiles hold stable self-description. Derived indexes can be rebuilt from the original event log.

**Version 0.1.0 · MIT License · Public source release at [the GitHub repository](https://github.com/kabuda2004/dsh-twin-memory).** This is not a claim of production certification or of a finished autonomous self-evolution loop; see *Status and limits* below.

## What is in this package

- **L0 originals**: append-only events with redaction/truncation, stored locally in SQLite plus JSONL projections.
- **L1 facts**: `active` / `archived` / `superseded` / `disputed` lifecycle, evidence labels, source references, and temporal write guards. A newer single-valued observation can supersede older current values and record `valid_to`; late-arriving older snapshots are kept only as superseded history. Same-time conflicts go to the review queue.
- **L2 profiles**: versioned drafts with line diffs. Confirmation and rollback require the configured owner.
- **Rebuildable retrieval**: local FTS5 trigram search with a Chinese short-token `LIKE` fallback; indexes can be rebuilt from L0.
- **Night-shift memory consolidation**: resumable, batched distillation into staging before reconciliation, failure-safe checkpoints, nightly reports, and prompt-level + deterministic guards against transient task-execution/page-snapshot noise. The public core does not call a model by itself; adapters are pluggable and local mock adapters are used by the tests.
- **Four ledgers**: learning cards, judgments with Brier scoring, self-reviews, and evolution logs with owner authorization guards for layer 0/1 changes.
- **Self-review runner**: `scripts/cron-self-review.mjs` is included for inspection and offline mock tests. It defaults to read-only `dry-run`, never overwrites an existing review for the same day, and refuses to write on invalid/insufficient model output. `--live` is opt-in and uses an already-authenticated local `mmx` CLI; scheduling and any spend are deployment decisions outside this package.
- **Operational tooling**: local export/backup with hashes, restore drills with optional index rebuild, read-only health checks, safe rollback helpers, and a dependency-free synthetic seven-step end-to-end demo.

## Requirements

- Node.js **24 or newer** (`node:sqlite` is built in).
- Zero runtime npm dependencies.
- No cloud service is required by the core library, the tests, or the synthetic end-to-end demo.
- Optional: a DSH profile (web/headless) if you want to load it as a plugin, and your own model adapter/CLI credentials for cloud-assisted extraction or live self-review. Nothing in this repository contains credentials.

## Quick start

```powershell
node --test                         # 78 tests; temporary directories only
node eval/e2e-demo.mjs              # synthetic 7-step demo; temp dir, no network, no production data
node scripts/health-check.mjs --data-dir <yourDataDir>       # read-only integrity/index check
node scripts/restore-drill.mjs --from <exportDir> --drop-index   # restore + rebuild in a temporary copy
```

See `examples/README.md` for a placeholder configuration and starter cards. Copy the examples out of the package tree into your own data directory before editing them.

**Set your own owner.** The configured owner (for profile confirmation and layer 0/1 evolution approval) can be set with the `DSH_TWIN_OWNER_NAME` environment variable, or passed explicitly as `ownerName` / `approvedBy` to the relevant APIs. No personal name is required by the core design.

**Make it yours.** `lib/synonyms.mjs` is intentionally an empty query-synonym table in the public package. Deployments can add their own domain-specific groups there without putting personal context in core code or upstream.

## Data boundary and privacy

- Runtime data belongs under a user-chosen data directory (for example `$DSH_HOME/twin-memory`) and is never part of this package.
- This repository contains **no** production databases, JSONL event logs, real cards, real evaluation sets or reports, credentials, or local environment configuration.
- Tests use synthetic scenarios in temporary directories; personal evaluation sets and production reports stay private.
- Cloud adapters send redacted/truncated text when explicitly invoked; the core does not require any cloud account.
- `scripts/cron-self-review.mjs` is shipped as tooling for trusted local deployments: it is not a hosted service and is not enabled by installation.

## Status and limits (read before adopting)

- **Works end-to-end for local capture, search, fact reconciliation, ledgers, profiles and drills.** The automated suite covers 78 cases including negative/guard tests, and the synthetic demo passes seven steps.
- **Not a finished product or certified release.** Retrieval generalisation has been tested on small private sets only; exact expected behaviour on your domain is not proven by this repository.
- **Temporal facts are intentionally conservative.** Unparseable/missing times, multiple values, and same-time conflicts are not auto-overwritten; residual duplicates from imported history may need human review.
- **Memory is not judgment.** A recorded fact or draft is not an approved decision. Layer 0/1 changes and profile confirmation require the owner; evolution entries stay `trial` until evidence justifies adoption.
- **No default scheduler or cloud keys.** Running nightly jobs, self-review scheduling, backups and chosen model providers are deployment choices. See `examples/README.md` for starter configuration and operational boundaries in this package.
- **npm registry:** this release is distributed from the GitHub repository. `package.json` is marked `"private": false` to keep packaging open, but no npm registry publication is implied.

## Tests

```text
node --test  → 78 pass, 0 fail (Node 24)
node eval/e2e-demo.mjs → ok=true, 7 steps (temp dir, no network)
```

The test suite includes evidence-label downgrading, temporal write guards, review/no-overwrite self-review behaviour, owner-authorization guards and local-only data handling.

## License and contributions

MIT. See [LICENSE](LICENSE). Issues and pull requests are welcome via the GitHub repository. Please do not include real personal memories, credentials, or private evaluation data in issues.
