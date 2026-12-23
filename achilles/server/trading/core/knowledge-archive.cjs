/**
 * knowledge-archive.js — shared append-only persistence for APEX-SOL
 * paper-trader knowledge. Every record written here is IMMUTABLE and
 * FOREVER: it is appended (never truncated, never overwritten), and
 * de-duplicated by content hash so re-runs / dual-writes are safe.
 *
 * This is the loss-proof layer underneath the live files, which are
 * inherently lossy:
 *   - paper_db.json       keeps only tradeLog.slice(-500)
 *   - learnings.json      whole-file overwrite each tick
 *   - training_log.json   rotated to .bak-<ts> on deploy
 *
 * Layout (under ./archive):
 *   paper_trades.jsonl     one line per paper trade, deduped
 *   lessons.jsonl          one line per learning lesson close, deduped
 *   training_examples.jsonl one line per training example (sweep only)
 *   snapshots/<file>-<ts>.json  full copies (sweep only)
 *   logs/<log>-<ts>.log    full run-log copies (sweep only)
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(process.env.APEX_SOL_DATA_DIR || path.join(__dirname, '..', '..', '..', '..', 'apex-sol', 'data'), 'archive');
const ARCHIVE = ROOT;
const PAPER_TRADES = path.join(ARCHIVE, 'paper_trades.jsonl');
const LESSONS = path.join(ARCHIVE, 'lessons.jsonl');
const INDEX = path.join(ARCHIVE, '_live_index.json');

function sha1(s) { return crypto.createHash('sha1').update(s).digest('hex'); }
function ensureDir(d) { fs.mkdirSync(d, { recursive: true }); }
function loadLiveIdx() {
  try { return JSON.parse(fs.readFileSync(INDEX, 'utf8')); } catch { return {}; }
}

/**
 * Append a paper trade to the permanent log. Deduped by a stable hash of the
 * trade's identity fields so the same trade is never stored twice even if the
 * engine is restarted and replays it.
 */
function archivePaperTrade(t) {
  if (!t || typeof t !== 'object') return;
  ensureDir(path.dirname(PAPER_TRADES));
  const key = sha1(JSON.stringify([
    t.mint, t.symbol, t.side, t.pnlPct, t.holdSec ?? t.holdMs, t.reason, t.at, t.sizeSol,
  ]));
  const idx = loadLiveIdx();
  if (idx[key]) return;
  const rec = { archivedAt: new Date().toISOString(), ...t };
  fs.appendFileSync(PAPER_TRADES, JSON.stringify(rec) + '\n');
  idx[key] = 1;
  fs.writeFileSync(INDEX, JSON.stringify(idx));
}

/**
 * Append a learning-lesson close to the permanent log. Deduped by signature+
 * outcome so re-runs don't double-count.
 */
function archiveLesson(lesson) {
  if (!lesson || typeof lesson !== 'object') return;
  // ── SANITY GUARD: reject absurd PnL artifacts before they poison the
  //    learning corpus. A realistic close can't exceed ~500000% unless the
  //    size was 0 (divide-by-zero / data-append bug) — e.g. the "goon" ~9.9M%
  //    trade that distorted every aggregate. The size-0 + big-pnl case is the
  //    tell: no real capital, so the % is meaningless. ──
  const pnl = parseFloat(lesson.lastPnl ?? lesson.pnlPct);
  if (isFinite(pnl) && (Math.abs(pnl) > 500000 || (Math.abs(pnl) > 500 && !(parseFloat(lesson.sizeSol) || parseFloat(lesson.positionSizeSol))))) return;
  ensureDir(path.dirname(LESSONS));
  const key = sha1(JSON.stringify(lesson));
  const idx = loadLiveIdx();
  if (idx['L:' + key]) return;
  const rec = { archivedAt: new Date().toISOString(), ...lesson };
  fs.appendFileSync(LESSONS, JSON.stringify(rec) + '\n');
  idx['L:' + key] = 1;
  fs.writeFileSync(INDEX, JSON.stringify(idx));
}

module.exports = { archivePaperTrade, archiveLesson, ARCHIVE };
