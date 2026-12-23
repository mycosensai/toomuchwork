/**
 * learning.js — LearningCortex
 * Consult + record close feedback so both paper and live agents improve
 * from every trade. Maintains compact per-signature win-rate model and
 * a small lesson cache persisted to disk.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { archiveLesson } = require('./knowledge-archive.cjs');

class LearningCortex {
  constructor(cfg) {
    this.cfg = cfg;
    this.lessons = {};
    this.cachePath = cfg.LEARNING_CACHE
      || path.join(process.env.APEX_SOL_DATA_DIR || path.join(__dirname, '..', '..', '..', '..', 'apex-sol', 'data'), 'learnings.json');
    this._load();
  }

  _load() {
    try { if (fs.existsSync(this.cachePath)) this.lessons = JSON.parse(fs.readFileSync(this.cachePath, 'utf8')); } catch(e) { this.lessons = {}; }
  }

  _save() {
    try { fs.writeFileSync(this.cachePath, JSON.stringify(this.lessons, null, 2)); } catch(e) {}
  }

  /* deterministic fingerprint of a trade signature */
  _baseSig(ctx) {
    const score = Math.round(ctx.score || ctx.rating || 0);
    const mcap = ctx.marketCapUsd ? Math.round(ctx.marketCapUsd / 10000) : 0;
    const vol = ctx.volume5mUsd ? Math.round(ctx.volume5mUsd / 1000) : 0;
    const liq = ctx.liquidityUsd ? Math.round(ctx.liquidityUsd / 1000) : 0;
    return `${score}|${mcap}|${vol}|${liq}|${Math.round(ctx.buys||0)}|${Math.round(ctx.sells||0)}`;
  }

  _sig(ctx) {
    const base = this._baseSig(ctx);
    const extras = [];
    if (ctx.trendAlign != null) extras.push(`ta${Math.round((Number(ctx.trendAlign) || 0) * 10)}`);
    if (ctx.priceChange1h != null) extras.push(`h1${Math.round((Number(ctx.priceChange1h) || 0) / 5)}`);
    if (ctx.priceChange5m != null) extras.push(`m5${Math.round((Number(ctx.priceChange5m) || 0) / 5)}`);
    if (ctx.buyRatio != null) extras.push(`br${Math.round((Number(ctx.buyRatio) || 0.5) * 10)}`);
    if (ctx.volumeToLiq != null) extras.push(`vl${Math.round((Number(ctx.volumeToLiq) || 0) * 10)}`);
    if (ctx.dipSignal != null) extras.push(`dp${Math.round(Number(ctx.dipSignal) || 0)}`);
    return extras.length ? `${base}|${extras.join('|')}` : base;
  }

  recordEntry(ctx) {
    const sig = this._sig(ctx);
    if (!this.lessons[sig]) this.lessons[sig] = { n: 0, wins: 0, losses: 0, pnl: 0, lastSeen: Date.now(), keys: ctx.keys || {} };
    this.lessons[sig].n += 1;
    this.lessons[sig].lastSeen = Date.now();
    this._save();
  }

  /* consult: returns {compat:0..1, bias:'buy'|'avoid'|'neutral', sample} */
  consult(ctx) {
    const sig = this._sig(ctx);
    const base = this._baseSig(ctx);
    // ── GRADUATED FALLBACK CHAIN (2026-08-30): exact-signature matching is
    //    too brittle — feed tokens fluctuate which fields are present and
    //    flow counts always differ, so a probe rarely hits the recorded
    //    lesson verbatim. Walk from most-specific to coarsest until a lesson
    //    with n>=3 is found:
    //      1. exact extended sig     12|0|0|0|5|2|m50|br5|vl0|dp0
    //      2. exact base sig         12|0|0|0|5|2
    //      3. flowless base sig      12|0|0|0|0|0   (buys/sells zeroed —
    //         "high score + no real assets" pattern, the paper trader's
    //         dominant losing setup, regardless of recent flow)
    //      4. asset-bucket sig       12|0|0|0       (score+mcap+vol+liq only,
    //         drops flow entirely — catches "score12 + zero liquidity")
    //    The seed script records all four shapes, so every rung is populated. ──
    const chain = [
      sig,                                          // 1. exact extended sig
      base,                                         // 2. exact base sig
      base.replace(/\|[0-9]+\|[0-9]+$/, '|0|0'),    // 3. flowless base (buys|sells zeroed)
      base.replace(/\|[0-9]+\|[0-9]+$/, ''),        // 4. asset-bucket (score|mcap|vol|liq only)
    ];
    let l = null, usedKey = null;
    for (const k of chain) {
      const cand = this.lessons[k];
      if (cand && cand.n >= 3) { l = cand; usedKey = k; break; }
    }
    if (!l) return { compat: 0.5, bias: 'neutral', sample: 0 };
    const wr = l.n > 0 ? l.wins / l.n : 0.5;
    const avgPnl = l.pnl / l.n;
    let bias = 'neutral', compat = 0.5;
    if (avgPnl > 2 && wr > 0.55) { bias = 'buy'; compat = 0.75; }
    else if (avgPnl < -2 || wr < 0.4) { bias = 'avoid'; compat = 0.25; }
    return { compat, bias, sample: l.n, sig: usedKey };
  }

  recordClose(ctx, pnlPct) {
    const sig = this._sig(ctx);
    if (!this.lessons[sig]) this.lessons[sig] = { n: 0, wins: 0, losses: 0, pnl: 0, keys: ctx.keys || {} };
    const l = this.lessons[sig];
    l.n += 1; l.pnl += pnlPct;
    if (pnlPct > 0) l.wins += 1; else if (pnlPct < 0) l.losses += 1;
    l.keys = ctx.keys || l.keys;
    l.lastSeen = Date.now();
    this._save();
    // ── Permanent knowledge capture: archive the lesson-close the instant it
    //    is recorded so the whole-file overwrite in _save() can't lose it. ──
    try {
      archiveLesson({ sig, ...l, lastPnl: pnlPct, closedAt: new Date().toISOString() });
    } catch (e) { /* non-fatal */ }
    // ── OctoBot-inspired fitness tracking: keep a rolling window of closes so
    //    the optimizer can score recent performance and auto-tune params. ──
    this._recentCloses = this._recentCloses || [];
    this._recentCloses.push({ pnlPct, at: Date.now(), sig });
    if (this._recentCloses.length > 200) this._recentCloses.shift();
    this._saveRecent();
  }

  /** Persist recent closes for the fitness optimizer (compact sidecar). */
  _saveRecent() {
    try {
      const p = this.cfg.FITNESS_LOG
      || require('path').join(process.env.APEX_SOL_DATA_DIR || require('path').join(__dirname, '..', '..', '..', '..', 'apex-sol', 'data'), 'recent_closes.json');
      require('fs').writeFileSync(p, JSON.stringify(this._recentCloses.slice(-100)), 'utf8');
    } catch (e) { /* non-fatal */ }
  }

  /**
   * OctoBot-inspired fitness score of the last N closes (weighted multi-metric:
   * pnlPct, winRate, riskAdj, trades). Returns null with fewer than minTrades
   * samples. Feed the result to registry auto-tune.
   */
  fitnessScore(windowMs = 30 * 60 * 1000, minTrades = 10) {
    const { scoreRun, riskAdjFromCloses } = require('../strategies/fitness-optimizer.cjs');
    const now = Date.now();
    const closes = (this._recentCloses || []).filter(c => now - c.at < windowMs);
    if (closes.length < minTrades) return null;
    const pnlPcts = closes.map(c => c.pnlPct);
    const wins = pnlPcts.filter(p => p > 0).length;
    const metrics = {
      pnlPct: pnlPcts.reduce((a, b) => a + b, 0),
      winRate: wins / pnlPcts.length,
      riskAdj: riskAdjFromCloses(pnlPcts),
      trades: pnlPcts.length,
    };
    // Score against itself (ratio-from-max of one run = 1.0 if positive) —
    // the raw score is less meaningful than the metrics; the registry uses
    // these metrics to rank candidate param sets.
    const s = scoreRun(metrics, [metrics]);
    // Freqtrade-grade risk-adjusted loss on the same window (lower = better).
    // multi_metric rewards clean risk-adjusted gains over raw profit with
    // deep drawdowns.
    let loss = null;
    try {
      const { hyperoptLoss } = require('../strategies/hyperopt-loss.cjs');
      loss = hyperoptLoss(this.cfg.FITNESS_LOSS || 'multi_metric', pnlPcts);
    } catch (_) { /* optional */ }
    return { metrics, score: s.passed ? s.score : null, loss };
  }

  stats() {
    const all = Object.values(this.lessons);
    const decided = all.filter(l => l.wins + l.losses > 0);
    const totalDecided = decided.reduce((s, l) => s + l.wins + l.losses, 0);
    const totalWins = decided.reduce((s, l) => s + l.wins, 0);
    const highConf = decided.filter(l => (l.wins / Math.max(1, l.wins + l.losses)) >= 0.65 && (l.wins + l.losses) >= 5);
    return {
      lessons: all.length,
      sampleDecided: totalDecided,
      winRate: totalDecided ? totalWins / totalDecided : 0,
      highConfidence: highConf.length,
      maxConfidence: decided.length ? Math.max(...decided.map(l => l.wins / Math.max(1, l.wins + l.losses))) : 0,
    };
  }
}

module.exports = { LearningCortex };