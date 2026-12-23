'use strict';
/**
 * regime.js — Market regime detection for APEX-SOL.
 *
 * Detects bull/flat/bear conditions from market data and switches
 * strategy profiles accordingly. Wired into paperlab tick loop.
 *
 * Regimes:
 *   BULL   → momentum entries, wider TP, looser size
 *   FLAT   → mean-reversion entries, tighter TP, reduced size
 *   BEAR   → no new entries, tight stops, cash preservation
 *   UNKNOWN → conservative defaults until enough data
 *
 * API used by paperlab.js:
 *   new MarketRegime(cfg)
 *   .snapshot(universe)  → regime snapshot from feed universe
 *   .pivot(snapshot)    → pivot adjustments for entry logic
 *   .log(snapshot, pivot) → persist to disk
 *   .neutralPivot()     → safe fallback pivot
 *   .recordOutcome(sig, pnlPct) → feed trade results back
 *   .status()           → current regime status
 */

// ── SHARED-BRAIN REPOINT (ACHILLES) ─────────────────────────────────────────
// This module is shared with apex-sol. ALL data paths are repointed at the
// apex-sol data dir via APEX_SOL_DATA_DIR (default C:\Users\vdako\apex-sol\data)
// so ACHILLES and apex-sol read/write the SAME regime_log, learnings, and
// archive — one regime bias, one learning gate, one wallet.
const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.APEX_SOL_DATA_DIR
  || path.join(__dirname, '..', '..', '..', '..', 'apex-sol', 'data');
const REGIME_LOG = path.join(DATA_DIR, 'regime_log.jsonl');
const REGIME_STATE = path.join(DATA_DIR, 'regime_state.json');
const REGIME_BOOK = path.join(DATA_DIR, 'regime_book.json');

// Historical priming (backfilled OKX OHLCV) — grounds the thresholds below in
// real market behaviour instead of guesses. Optional: detector works without it.
let MarketPriming = null;
try { ({ MarketPriming } = require('./market-priming.cjs')); } catch (_) {}

// Thresholds (tunable via env).
//
// UNITS MATTER: `combinedSignal` below is momentum-dominated and expressed in
// PERCENT-like units (a universe averaging +6%/5m reads ~6). The defaults here
// must match those units.
//
// History: these were once bull=0.001 / bear=-999 / flat=0.02. In percent units
// that made BEAR and FLAT mathematically UNREACHABLE, and a perfectly flat
// market still read BULL because the volatility term floored the signal at
// +0.2. Result: the trader sized UP in dead markets and never went defensive.
// Calibrated against 900d of SOL/BTC/ETH backfill: SOL daily runs BULL 42% /
// FLAT 19% / BEAR 38%, and SOL 5m is FLAT ~94% of the time.
const THRESHOLDS = {
  bullMomentum: Number(process.env.REGIME_BULL_MOMENTUM || 3.0),
  bearMomentum: Number(process.env.REGIME_BEAR_MOMENTUM || -5.0),
  flatRange: Number(process.env.REGIME_FLAT_RANGE || 3.0),
  lookbackN: Number(process.env.REGIME_LOOKBACK || 20),
  minSamples: Number(process.env.REGIME_MIN_SAMPLES || 5),
};


class MarketRegime {
  constructor(cfg = {}) {
    this.cfg = cfg;
    this.currentRegime = 'UNKNOWN';
    this.regimeSince = Date.now();
    this.history = [];       // { ts, pnlPct, volume, price, regimeSig }
        this.outcomes = [];      // { ts, regimeSig, pnlPct }
        // Log throttle: the detector is evaluated every loop tick (sub-second) but
        // the regime is a slow state. Writing a row per tick grew data/regime_log
        // to ~476k rows in a week (99.98% identical), which is pure disk churn with
        // no signal. Log on a regime change, or every REGIME_LOG_MIN_INTERVAL_MS.
        this._lastLogAt = 0;
        this._lastLoggedRegime = null;
    // Historical education (backfilled OHLCV). Grounds the detector in how
    // crypto actually behaves so it does not have to relearn volatility from
    // live trades alone. Null when no backfill is present — fully optional.
    try {
      this.priming = MarketPriming ? new MarketPriming(cfg) : null;
      if (this.priming && !this.priming.loaded()) this.priming = null;
    } catch (_) { this.priming = null; }
    this._loadState();
  }

  /**
   * Blend historical priming into the live snapshot as an EDUCATED PRIOR.
   * The backfill says what regime mix and volatility are normal for this
   * market; without it the detector treats every quiet tape as novel.
   *
   * Returns a small adjustment + labels; never overrides live data outright.
   */
  _primingAdjustment() {
    if (!this.priming) return { delta: 0, labels: {}, prior: null };
    try {
      const digest = this.priming.digest();
      const sol = digest.sol || {};
      const recentDaily = sol.recent30dTrendPct;     // near-term macro direction
      const recentHourly = sol.recent120hTrendPct;   // intraday direction
      const avgDaily = sol.avgDailyMovePct;
      const labels = {};

      let delta = 0;
      // Strong macro uptrend is a real tailwind; strong downtrend a headwind.
      if (recentDaily != null && recentDaily > 10) { delta += 1.5; labels.macro = 'uptrend'; }
      else if (recentDaily != null && recentDaily < -10) { delta -= 1.5; labels.macro = 'downtrend'; }
      else { labels.macro = 'range'; }

      // Intraday confirmation.
      if (recentHourly != null && recentHourly > 3) delta += 0.5;
      else if (recentHourly != null && recentHourly < -3) delta -= 0.5;

      // Historically high volatility means a big absolute move is NOT an
      // anomaly — don't let the live detector over-read it as a regime break.
      if (avgDaily != null) {
        labels.histVol = avgDaily > 4 ? 'high' : (avgDaily > 2.5 ? 'normal' : 'low');
      }
      if (sol.solBtcCorrelation != null) {
        labels.solBtcCorr = sol.solBtcCorrelation;
      }
      return { delta, labels, prior: digest };
    } catch (_) {
      return { delta: 0, labels: {}, prior: null };
    }
  }

  _loadState() {
    try {
      if (fs.existsSync(REGIME_STATE)) {
        const s = JSON.parse(fs.readFileSync(REGIME_STATE, 'utf8'));
        this.currentRegime = s.regime || 'UNKNOWN';
        this.regimeSince = s.since || Date.now();
        this.history = s.history || [];
        this.outcomes = s.outcomes || [];
      }
    } catch (_) {}
  }

  _saveState() {
    try {
      fs.mkdirSync(path.dirname(REGIME_STATE), { recursive: true });
      fs.writeFileSync(REGIME_STATE, JSON.stringify({
        regime: this.currentRegime,
        since: this.regimeSince,
        history: this.history.slice(-200),
        outcomes: this.outcomes.slice(-200),
        updated: Date.now(),
      }, null, 2));
    } catch (_) {}
  }

  /**
   * Snapshot the current market regime from the feed universe.
   * @param {object} universe  Feed universe (map of mint -> token data)
   * @returns {{ regime, confidence, momentum, volatility, avgPnl, sampleCount }}
   */
  snapshot(universe) {
    const tokens = universe && typeof universe.values === 'function'
      ? Array.from(universe.values())
      : (Array.isArray(universe) ? universe : []);

    // Calculate aggregate market momentum from universe
    let totalMomentum = 0;
    let totalVolatility = 0;
    let count = 0;
    const priceChanges = [];

    for (const t of tokens) {
      if (!t) continue;
      const chg5m = Number(t.priceChange5m || 0);
      const chg1h = Number(t.priceChange1h || 0);
      const liq = Number(t.liquiditySol || t.liquidityUsd || 0);

      // Weight by liquidity (more liquid = more signal weight)
      const weight = liq > 0 ? Math.log10(liq + 1) : 1;
      totalMomentum += (chg5m * 0.6 + chg1h * 0.4) * weight;
      priceChanges.push(chg5m);
      count += weight;
    }

    const avgMomentum = count > 0 ? totalMomentum / count : 0;

    // Volatility from price change dispersion
    if (priceChanges.length > 1) {
      const mean = priceChanges.reduce((a, b) => a + b, 0) / priceChanges.length;
      const variance = priceChanges.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / priceChanges.length;
      totalVolatility = Math.sqrt(variance);
    }

    // Also factor in trade history PnL
    const recentPnls = this.history.slice(-THRESHOLDS.lookbackN);
    const avgPnl = recentPnls.length > 0
      ? recentPnls.reduce((a, b) => a + (b.pnlPct || 0), 0) / recentPnls.length
      : 0;

    // Combined regime signal (momentum + PnL), in percent-like units.
    // NOTE: the volatility term is a *dampener* (0..0.2), never a floor that
    // can lift a dead market into BULL. Previously it was added unconditionally,
    // so a perfectly flat universe scored +0.2 and cleared bullMomentum.
    const volDamp = 1 / (1 + totalVolatility);
    const liveSignal = avgMomentum * 0.7 + avgPnl * 0.3 - (1 - volDamp) * 0.5;

    // Blend in the historical prior (backfilled OHLCV). Small nudge, not a
    // takeover — live data still leads.
    const prim = this._primingAdjustment();
    const combinedSignal = liveSignal + prim.delta;

    let regime = 'FLAT';
    let confidence = 0;

    const sampleCount = Math.max(tokens.length, recentPnls.length);

    // Calculate aggregate liquidity to determine thin/deep regimes
    let totalLiq = 0;
    for (const t of tokens) {
      if (!t) continue;
      const liq = Number(t.liquiditySol || t.liquidityUsd || 0);
      totalLiq += liq;
    }
    const avgLiqPerToken = tokens.length > 0 ? totalLiq / tokens.length : 0;

    // ── ADAPTIVE CLASSIFICATION ────────────────────────────────────────
    // Fixed absolute thresholds calibrated for one asset class do not
    // transfer: on a structurally-hot memecoin universe avgMomentum sits above
    // the fixed bull bar essentially always, so this detector reported BULL for
    // 99.98% of 476,257 logged samples (476,152 BULL vs 105 FLAT) and every
    // per-regime pivot was dead weight. Once there is a window of history,
    // judge the signal RELATIVE to its own recent distribution as well.
    //
    // The absolute bear floor is deliberately KEPT: a purely relative rule
    // would call the least-bad 30% of a collapsing market "BULL" and size UP
    // into the collapse. BULL must be both relatively high AND absolutely
    // positive; BEAR still fires on the absolute threshold.
    const adaptiveEnabled = String(this.cfg.REGIME_ADAPTIVE || process.env.REGIME_ADAPTIVE || 'true') !== 'false';
    this._signalWindow = this._signalWindow || [];
    this._signalWindow.push(combinedSignal);
    const win = Math.max(20, Number(this.cfg.REGIME_WINDOW || process.env.REGIME_WINDOW || 120));
    if (this._signalWindow.length > win) this._signalWindow.shift();
    const minAdaptive = Math.max(THRESHOLDS.minSamples, Number(this.cfg.REGIME_ADAPTIVE_MIN_SAMPLES || process.env.REGIME_ADAPTIVE_MIN_SAMPLES || 40));
    const adaptive = adaptiveEnabled && this._signalWindow.length >= minAdaptive;

    // First classify base regime (BULL/FLAT/BEAR)
    let baseRegime = 'FLAT';
    if (adaptive) {
      const sorted = [...this._signalWindow].sort((a, b) => a - b);
      const q = (f) => sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * f))];
      const lo = q(0.30), hi = q(0.70);
      const hasSpread = hi > lo;
      if (combinedSignal <= THRESHOLDS.bearMomentum) {
        baseRegime = 'BEAR';
        confidence = Math.min(1, Math.abs(combinedSignal) / (Math.abs(THRESHOLDS.bearMomentum) * 2));
      } else if (hasSpread && combinedSignal >= hi && combinedSignal > 0) {
        baseRegime = 'BULL';
        confidence = Math.min(1, 0.4 + (combinedSignal - hi) / Math.max(Math.abs(hi), 1) * 0.6);
      } else if (hasSpread && combinedSignal <= lo) {
        baseRegime = 'BEAR';
        confidence = Math.min(1, 0.4 + (lo - combinedSignal) / Math.max(Math.abs(lo), 1) * 0.6);
      } else {
        baseRegime = 'FLAT';
        confidence = hasSpread ? Math.max(0.2, 1 - Math.abs(combinedSignal - (lo + hi) / 2) / Math.max((hi - lo) / 2, 1e-9)) : 0.5;
      }
    } else if (combinedSignal >= THRESHOLDS.bullMomentum) {
      baseRegime = 'BULL';
      confidence = Math.min(1, combinedSignal / (THRESHOLDS.bullMomentum * 2));
    } else if (combinedSignal <= THRESHOLDS.bearMomentum) {
      baseRegime = 'BEAR';
      confidence = Math.min(1, Math.abs(combinedSignal) / (Math.abs(THRESHOLDS.bearMomentum) * 2));
    } else if (Math.abs(combinedSignal) < THRESHOLDS.flatRange) {
      baseRegime = 'FLAT';
      confidence = 1 - (Math.abs(combinedSignal) / THRESHOLDS.flatRange);
    } else if (combinedSignal > 0) {
      baseRegime = 'BULL';
      confidence = 0.4;
    } else {
      baseRegime = 'BEAR';
      confidence = 0.4;
    }

    // Now add modifiers: hot/cold (volatility) and thin/deep (liquidity)
    // Hot: high volatility + momentum
    // Cold: low volatility + low momentum
    // Thin: low average liquidity per token
    // Deep: high average liquidity per token
    const volatilityLabel = totalVolatility > 40 ? 'high' : (totalVolatility > 15 ? 'normal' : 'low');
    const liqLabel = avgLiqPerToken < 10 ? 'thin' : (avgLiqPerToken > 100 ? 'deep' : 'normal');

    // Combine base regime with modifiers
    if (baseRegime === 'BULL' && volatilityLabel === 'high') {
      regime = 'HOT';
    } else if (baseRegime === 'BEAR' && volatilityLabel === 'low') {
      regime = 'COLD';
    } else if (liqLabel === 'thin' && (baseRegime === 'FLAT' || baseRegime === 'BULL')) {
      regime = 'THIN';
    } else if (liqLabel === 'deep' && (baseRegime === 'FLAT' || baseRegime === 'BULL')) {
      regime = 'DEEP';
    } else {
      regime = baseRegime;
    }

    if (sampleCount < THRESHOLDS.minSamples) {
      regime = 'UNKNOWN';
      confidence = sampleCount / THRESHOLDS.minSamples;
    }

    return {
      regime,
      name: regime,
      confidence: +confidence.toFixed(3),
      momentum: +avgMomentum.toFixed(4),
      volatility: +totalVolatility.toFixed(4),
      avgPnl: +avgPnl.toFixed(4),
      sampleCount,
      sig: `${regime}_${Date.now()}`,
      universeSize: tokens.length,
      tradeHistorySize: this.history.length,
      // ── HISTORICAL PRIMING ── what the backfilled OHLCV says about the
      // market this trader actually operates in, plus the nudge it applied.
      primed: !!this.priming,
      primingDelta: +prim.delta.toFixed(3),
      primingLabels: prim.labels,
      liveSignal: +liveSignal.toFixed(4),
      // ── COMPAT SHAPE ── the live trader logs and strategy log read
      // .name / .composite.bias / .axes off the snapshot. Without them the
      // regime block throws and the pivot is replaced by neutralPivot(),
      // silently pinning the goal planner to NEUTRAL.
      composite: { bias: regime.toLowerCase() },
      axes: { momentum: +avgMomentum.toFixed(4), volatility: +totalVolatility.toFixed(4), pnl: +avgPnl.toFixed(4) },
      volatilityLabel: totalVolatility > 40 ? 'high' : (totalVolatility > 15 ? 'normal' : 'low'),
      greed: +Math.max(0, Math.min(100, 50 + avgMomentum)).toFixed(1),
    };
  }

  /**
   * Generate pivot adjustments from a regime snapshot.
   * Used by paperlab entry logic to adapt parameters.
   */
  pivot(snapshot) {
    if (!snapshot) return this.neutralPivot();

    const profiles = {
      BULL: {
        name: 'BULL',
        bias: 'bull',
        convictionFloor: 0,
        scoreDelta: 10,
        sizeMult: 1.15,
        focusMult: 1.2,
        tp1Mult: 1.2,
        tp2Mult: 1.2,
        slMult: 1.3,
        momentumFilter: 'loose',
        allowEntries: true,
        preferredProfiles: ['meme-pump', 'micro-edge', 'scalp-fast', 'senpai'],
      },
      FLAT: {
        name: 'FLAT',
        bias: 'mean-reversion',
        convictionFloor: 10,
        scoreDelta: 0,
        sizeMult: 0.7,
        focusMult: 0.8,
        tp1Mult: 0.8,
        tp2Mult: 0.7,
        slMult: 0.8,
        momentumFilter: 'strict',
        allowEntries: true,
        preferredProfiles: ['midcap-momentum', 'balanced', 'senpai'],
      },
      BEAR: {
        name: 'BEAR',
        bias: 'preservation',
        convictionFloor: 30,
        scoreDelta: -15,
        sizeMult: 0.0,
        focusMult: 0.5,
        tp1Mult: 0.5,
        tp2Mult: 0.3,
        slMult: 0.5,
        momentumFilter: 'none',
        allowEntries: false,
        preferredProfiles: ['whb-accumulation', 'slow-grind', 'blue-chip'],
      },
      UNKNOWN: {
        name: 'UNKNOWN',
        bias: 'conservative',
        convictionFloor: 15,
        scoreDelta: -5,
        sizeMult: 0.5,
        focusMult: 0.7,
        tp1Mult: 1.0,
        tp2Mult: 1.0,
        slMult: 1.0,
        momentumFilter: 'strict',
        allowEntries: true,
        preferredProfiles: ['balanced'],
      },
      HOT: {
        name: 'HOT',
        bias: 'bull',
        convictionFloor: 0,
        scoreDelta: 15,
        sizeMult: 1.2,
        focusMult: 1.3,
        tp1Mult: 1.3,
        tp2Mult: 1.3,
        slMult: 1.35,
        momentumFilter: 'loose',
        allowEntries: true,
        preferredProfiles: ['meme-pump', 'micro-edge', 'scalp-fast', 'senpai'],
      },
      COLD: {
        name: 'COLD',
        bias: 'preservation',
        convictionFloor: 25,
        scoreDelta: -10,
        sizeMult: 0.0,
        focusMult: 0.6,
        tp1Mult: 0.6,
        tp2Mult: 0.4,
        slMult: 0.6,
        momentumFilter: 'none',
        allowEntries: false,
        preferredProfiles: ['whb-accumulation', 'slow-grind', 'blue-chip'],
      },
      THIN: {
        name: 'THIN',
        bias: 'bull',
        convictionFloor: 15,
        scoreDelta: 5,
        sizeMult: 0.6,
        focusMult: 0.9,
        tp1Mult: 1.1,
        tp2Mult: 1.1,
        slMult: 1.2,
        momentumFilter: 'strict',
        allowEntries: true,
        preferredProfiles: ['hummingbot', 'slow-grind'],
      },
      DEEP: {
        name: 'DEEP',
        bias: 'mean-reversion',
        convictionFloor: 12,
        scoreDelta: 0,
        sizeMult: 0.8,
        focusMult: 1.0,
        tp1Mult: 1.0,
        tp2Mult: 0.9,
        slMult: 1.1,
        momentumFilter: 'strict',
        allowEntries: true,
        preferredProfiles: ['hummingbot', 'slow-grind'],
      },
    };

    const profile = profiles[snapshot.regime] || profiles.UNKNOWN;
    return {
      ...profile,
      confidence: snapshot.confidence,
      momentum: snapshot.momentum,
      volatility: snapshot.volatility,
      avgPnl: snapshot.avgPnl,
      sampleCount: snapshot.sampleCount,
      sig: snapshot.sig,
    };
  }

  /**
   * Safe fallback pivot when snapshot fails.
   */
  neutralPivot() {
    return {
      name: 'UNKNOWN',
      bias: 'conservative',
      convictionFloor: 15,
      scoreDelta: 0,
      sizeMult: 0.5,
      focusMult: 0.7,
      tp1Mult: 1.0,
      tp2Mult: 1.0,
      slMult: 1.0,
      momentumFilter: 'strict',
      allowEntries: true,
      confidence: 0,
      momentum: 0,
      volatility: 0,
      avgPnl: 0,
      sampleCount: 0,
      sig: 'NEUTRAL_' + Date.now(),
    };
  }

  /**
   * Log regime snapshot and pivot to disk.
   */
  log(snapshot, pivot) {
      try {
        // Throttle: write when the regime CHANGES, or at most every
        // REGIME_LOG_MIN_INTERVAL_MS (default 30s) as a heartbeat. Without this
        // the per-tick call sites grow the log unboundedly with identical rows.
        const now = Date.now();
        const minInterval = Number(this.cfg.REGIME_LOG_MIN_INTERVAL_MS || process.env.REGIME_LOG_MIN_INTERVAL_MS || 30000);
        const changed = snapshot.regime !== this._lastLoggedRegime;
        if (!changed && (now - this._lastLogAt) < minInterval) return;
        this._lastLogAt = now;
        this._lastLoggedRegime = snapshot.regime;
        fs.mkdirSync(path.dirname(REGIME_LOG), { recursive: true });
        const entry = JSON.stringify({
          ts: Date.now(),
          regime: snapshot.regime,
          confidence: snapshot.confidence,
          momentum: snapshot.momentum,
          volatility: snapshot.volatility,
          avgPnl: snapshot.avgPnl,
          pivot: {
            name: pivot.name,
            bias: pivot.bias,
            sizeMult: pivot.sizeMult,
            scoreDelta: pivot.scoreDelta,
            convictionFloor: pivot.convictionFloor,
          },
        });
        fs.appendFileSync(REGIME_LOG, entry + '\n');
      } catch (_) {}
    }

  /**
   * Record a trade outcome for regime learning.
   * @param {string} regimeSig  The regime signature at entry time
   * @param {number} pnlPct     Trade PnL percentage
   */
  recordOutcome(regimeSig, pnlPct) {
    try {
      this.history.push({ ts: Date.now(), pnlPct, regimeSig });
      this.outcomes.push({ ts: Date.now(), regimeSig, pnlPct });
      if (this.history.length > 200) this.history = this.history.slice(-200);
      if (this.outcomes.length > 200) this.outcomes = this.outcomes.slice(-200);
      this._saveState();

      // Update regime book (aggregate stats per regime)
      this._updateRegimeBook(regimeSig, pnlPct);
    } catch (_) {}
  }

  _updateRegimeBook(regimeSig, pnlPct) {
    try {
      let book = {};
      if (fs.existsSync(REGIME_BOOK)) {
        book = JSON.parse(fs.readFileSync(REGIME_BOOK, 'utf8'));
      }
      const regime = regimeSig.split('_')[0]; // BULL, FLAT, BEAR, UNKNOWN
      if (!book[regime]) book[regime] = { count: 0, totalPnl: 0, wins: 0, losses: 0 };
      book[regime].count++;
      book[regime].totalPnl += pnlPct;
      if (pnlPct >= 0) book[regime].wins++;
      else book[regime].losses++;
      book[regime].avgPnl = +(book[regime].totalPnl / book[regime].count).toFixed(4);
      fs.writeFileSync(REGIME_BOOK, JSON.stringify(book, null, 2));
    } catch (_) {}
  }

  /**
   * Get current regime status.
   */
  status() {
    return {
      regime: this.currentRegime,
      regimeSince: this.regimeSince,
      regimeDurationMs: Date.now() - this.regimeSince,
      historySize: this.history.length,
      outcomesSize: this.outcomes.length,
    };
  }
}

// Singleton for non-paperlab consumers
let _instance = null;
function getRegime() {
  if (!_instance) _instance = new MarketRegime();
  return _instance;
}

module.exports = { MarketRegime, getRegime, THRESHOLDS };
