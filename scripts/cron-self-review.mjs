#!/usr/bin/env node
/**
 * 四本账·无限 daily 自省编排器（p5-8 基础件；默认只读 dry-run，不调用任何模型）。
 * 只写无限自己的三问：证据不足/模型失败/输出不合格 → 不写；当天已有自省 → already_done，永不覆盖手写或既有条目。
 * 真实调用须显式 --live（走本机已登录的 mmx CLI 订阅；不读/不打印密钥，不自动换付费渠道）。是否接入定时任务由所有者另行决定。
 * 用法：node scripts/cron-self-review.mjs [--data-dir <dir>] [--date YYYY-MM-DD] [--live] [--model MiniMax-M3]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { TwinStore } from '../lib/store.mjs';
import { listSelfReviews, listLearningCards, listJudgments, calibrationSummary, getSelfReview, putSelfReview } from '../lib/ledgers.mjs';
import { buildSelfReviewPrompt, parseSelfReviewOutput } from '../lib/self-review.mjs';
import { redactSecrets } from '../lib/redact.mjs';

/** 自省按本地自然日（默认 Asia/Shanghai；可用 TWIN_TZ 覆盖显示时区）归属，而不是按UTC日期。 */
export function localDateString(d = new Date(), timeZone = process.env.TWIN_TZ || 'Asia/Shanghai') {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d).filter((p) => p.type !== 'literal').map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function collectSelfReviewEvidence(store, dataDir, date) {
  const db = store.db;
  // 本地自然日边界：固定按北京时间 UTC+8 解析，避免本机/UTC日期错位把凌晨夜班算到前一天。
  const start = new Date(date + 'T00:00:00+08:00').getTime(), end = start + 86400000;
  if (!Number.isFinite(start)) throw new Error('date 非法');
  const rows = db.prepare('SELECT role, COUNT(*) AS c FROM l0_events WHERE time_ms >= ? AND time_ms < ? GROUP BY role').all(start, end);
  const stats = store.stats();
  const night = db.prepare('SELECT id,status,started_at,finished_at FROM night_runs WHERE run_date=? ORDER BY started_at DESC LIMIT 1').get(date) || null;
  const recentNights = db.prepare('SELECT id,run_date,status,stats_json FROM night_runs ORDER BY started_at DESC LIMIT 3').all().map((r) => { let s = {}; try { s = JSON.parse(r.stats_json || '{}'); } catch { /* ignore */ } return { id: r.id, run_date: r.run_date, status: r.status, candidates: s.candidates ?? null, facts_candidates: s.facts_candidates ?? null, last_rowid: s.last_rowid ?? null }; });
  const factsRecordedToday = Object.fromEntries(db.prepare('SELECT status, COUNT(*) AS c FROM facts WHERE recorded_at >= ? AND recorded_at < ? GROUP BY status').all(new Date(start).toISOString(), new Date(end).toISOString()).map((r) => [r.status, r.c]));
  return {
    date,
    l0Today: Object.fromEntries(rows.map((r) => [r.role, r.c])),
    l0Total: stats.l0Events,
    night,
    recentNights,
    factsRecordedToday,
    recentSelfReviews: listSelfReviews(store, { limit: 5 }).map((r) => ({ id: r.id, date: r.date, kind: r.kind, chars: [...r.content_md].length })),
    learningCards: listLearningCards(store, { limit: 5 }).map((c) => ({ id: c.id, new_view: c.new_view, confidence: c.confidence, verify_status: c.verify_status })),
    openJudgments: listJudgments(store, { status: 'open', limit: 20 }).map((j) => ({ id: j.id, question: j.question, probability: j.probability, check_at: j.check_at })),
    calibration: calibrationSummary(store),
    guidance: '这些只是只读证据摘要，不是自省正文；只写无限自己的三问，证据不足就跳过，不编造经历/情绪，不代写主人三问。',
  };
}

/** 可注入 chat(messages)->Promise<string> 便于离线测试；只有 --live 的 CLI 入口才构造真实 mmx chat。 */
export async function generateAndStoreSelfReview(store, { dataDir, date, chat, now = new Date() }) {
  const existing = getSelfReview(store, `self-${date}-daily`);
  if (existing) return { status: 'already_done', id: existing.id, note: '保留既有自省，不覆盖' };
  const evidence = collectSelfReviewEvidence(store, dataDir, date);
  const prompt = buildSelfReviewPrompt(evidence, date);
  let raw;
  try { raw = await chat([{ role: 'user', content: prompt }]); } catch (e) { return { status: 'failed', stage: 'model', error: String(e?.message || e).slice(0, 300) }; }
  let parsed;
  try { parsed = parseSelfReviewOutput(raw); } catch (e) { return { status: 'failed', stage: 'validate', error: String(e?.message || e).slice(0, 300) }; }
  if (parsed.insufficient) return { status: 'insufficient_evidence', note: '模型判断证据不足，不写入' };
  const r = putSelfReview(store, { date, kind: 'daily', content_md: parsed.content_md, authored_by: 'infinite', source_refs: ['evidence:collectSelfReviewEvidence', `night:${evidence.night?.id || 'none'}`, 'prompt:self-review-v1'] }, { now });
  return { status: 'done', id: r.id, chars: [...r.content_md].length, authored_by: r.authored_by };
}

export function makeMmxChat({ model = process.env.TWIN_SELF_REVIEW_MODEL || 'MiniMax-M3', timeoutMs = 300000, maxTokens = 2000 } = {}) {
  const cliMain = process.env.MMX_MAIN || path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'npm', 'node_modules', 'mmx-cli', 'dist', 'mmx.mjs');
  if (!fs.existsSync(cliMain)) throw new Error('找不到 mmx CLI：' + cliMain);
  return async (messages) => {
    const tmp = path.join(os.tmpdir(), `twin-selfreview-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
    fs.writeFileSync(tmp, JSON.stringify(messages), 'utf8');
    try { return execFileSync(process.execPath, [cliMain, 'text', 'chat', '--model', model, '--messages-file', tmp, '--max-tokens', String(maxTokens), '--quiet', '--non-interactive'], { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, windowsHide: true }); }
    finally { try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ } }
  };
}

async function main() {
  const argv = process.argv.slice(2);
  const opt = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback; };
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const dataDir = path.resolve(opt('--data-dir', path.join(dshHome, 'twin-memory')));
  const date = opt('--date', localDateString());
  const live = argv.includes('--live');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { console.error('date 必须是 YYYY-MM-DD'); process.exitCode = 2; return; }
  const store = new TwinStore({ dataDir }).open();
  try {
    const existing = getSelfReview(store, `self-${date}-daily`);
    if (existing) { console.log(JSON.stringify({ status: 'already_done', date, id: existing.id, live })); return; }
    if (!live) {
      const ev = collectSelfReviewEvidence(store, dataDir, date);
      const prompt = redactSecrets(buildSelfReviewPrompt(ev, date));
      console.log(JSON.stringify({ status: 'DRY_RUN_READY', date, live: false, wouldCallModel: false, evidenceSummary: { l0Today: ev.l0Today, l0Total: ev.l0Total, night: ev.night?.status || null, openJudgments: ev.openJudgments.length }, promptChars: prompt.text.length, redactions: prompt.count }));
      return;
    }
    const result = await generateAndStoreSelfReview(store, { dataDir, date, chat: makeMmxChat({ model: opt('--model', undefined) }) });
    console.log(JSON.stringify({ ...result, date, live: true }));
    if (result.status === 'failed') process.exitCode = 1;
  } finally { store.close(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
