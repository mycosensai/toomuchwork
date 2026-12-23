/**
 * fitness-optimizer.js — OctoBot-inspired weighted fitness scoring + auto-tune
 *
 * Ported from OctoBot's strategy_optimizer (Drakkar-Software). The core idea:
 * score any trading window / parameter set with a WEIGHTED MULTI-METRIC
 * FITNESS SCORE — normalize each metric (profit %, win rate, risk-adjusted
 * return, trade count) to a 0-1 ratio-from-max across all runs, weight each,
 * sum, and rank. Filters reject degenerate runs (too few trades, negative
 * gains, no variance).
 *
 * APEX-SOL uses this to:
 *   1. Score the last N trade windows → detect which regime config performs
 *   2. Rank candidate parameter sets (TP/SL/conviction/caps) → pick the best
 *   3. Auto-tune: when a parameter set wins with enough samples, write it to
 *      the strategy registry (STRATEGY_WEIGHTS / exit params) for the next
 *      window.
 *
 * Usage:
 *   const { scoreRun, rankRuns, DEFAULT_FITNESS_PARAMS, DEFAULT_FILTERS } =
 *     require('./fitness-optimizer');
 *
 *   const score = scoreRun({ pnlPct: 12.4, winRate: 0.58, trades: 20, sharpe: 1.2 }, allRuns);
 *   const ranked = rankRuns(runs);   // runs = [{params, metrics}]
 */

'use strict';

// Default fitness parameters (weights sum to 1).
//   - pnlPct:      total return % (ratio-from-max normalization)
//   - winRate:     win rate 0..1 (ratio-from-max)
//   - riskAdj:     avg win / avg loss (ratio-from-max) — skew/R-multiple proxy
//   - trades:      trade count (log-scaled, so 5→20 trades matters, 100→500 doesn't)
const DEFAULT_FITNESS_PARAMS = [
  { name: 'pnlPct', weight: 0.45, isRatioFromMax: true },
  { name: 'winRate', weight: 0.25, isRatioFromMax: true },
  { name: 'riskAdj', weight: 0.20, isRatioFromMax: true },
  { name: 'trades', weight: 0.10, isRatioFromMax: false, logScale: true },
];

// Default filters — reject degenerate runs so they can't rank.
const DEFAULT_FILTERS = [
  { key: 'trades', op: 'lt', value: 3 },        // need ≥3 trades
  { key: 'pnlPct', op: 'lt', value: 0 },        // need non-negative return
];

/**
 * Normalize a raw metric to 0..1.
 *  - isRatioFromMax: (value - min) / (max - min) across all runs
 *  - logScale: log1p(value) / log1p(max) — diminishing returns on count
 * @param {number} value
 * @param {number} max
 * @param {number} min
 * @param {boolean} isRatioFromMax
 * @param {boolean} logScale
 */
function normalize(value, max, min, isRatioFromMax, logScale) {
  if (isRatioFromMax) {
    if (max === min) return 1;
    return (value - min) / (max - min);
  }
  if (logScale) {
    const v = Math.log1p(Math.max(0, value));
    const m = Math.log1p(Math.max(0, max));
    return m > 0 ? v / m : 0;
  }
  return max > 0 ? Math.min(1, value / max) : 0;
}

/** Check a run's metrics against the filters. Filters REJECT runs: a filter
 *  { key: 'trades', op: 'lt', value: 3 } means "reject if trades < 3". */
function passesFilters(metrics, filters = DEFAULT_FILTERS) {
  for (const f of filters) {
    const v = metrics[f.key];
    if (v == null) continue;
    if (f.op === 'lt' && v < f.value) return false;   // reject below floor
    if (f.op === 'gt' && v > f.value) return false;   // reject above ceiling
    if (f.op === 'lte' && v <= f.value) return false;
    if (f.op === 'gte' && v >= f.value) return false;
  }
  return true;
}

/**
 * Score ONE run's metrics against the cohort (for ratio-from-max) + params.
 * @param {object} metrics  { pnlPct, winRate, riskAdj, trades, ... }
 * @param {object[]} cohort  all runs' metrics (for min/max normalization)
 * @param {object[]} params  fitness params (default DEFAULT_FITNESS_PARAMS)
 * @returns {{score:number, values:object, passed:boolean}}
 */
function scoreRun(metrics, cohort, params = DEFAULT_FITNESS_PARAMS) {
  const passed = passesFilters(metrics, DEFAULT_FILTERS);
  if (!passed) return { score: -Infinity, values: {}, passed };

  const all = cohort && cohort.length ? cohort : [metrics];
  const maxOf = (k) => Math.max(...all.map(m => Number(m[k] || 0)));
  const minOf = (k) => Math.min(...all.map(m => Number(m[k] || 0)));

  let score = 0, totalWeight = 0;
  const values = {};
  for (const p of params) {
    const raw = Number(metrics[p.name] || 0);
    values[p.name] = raw;
    const norm = normalize(raw, maxOf(p.name), minOf(p.name), p.isRatioFromMax !== false, !!p.logScale);
    score += norm * p.weight;
    totalWeight += p.weight;
  }
  return { score: totalWeight > 0 ? score / totalWeight : 0, values, passed };
}

/**
 * Rank a list of runs by fitness. Runs = [{ id, params, metrics }].
 * @returns {Array} sorted best→worst with score attached
 */
function rankRuns(runs, params = DEFAULT_FITNESS_PARAMS) {
  const cohort = runs.map(r => r.metrics);
  const scored = runs.map(r => {
    const s = scoreRun(r.metrics, cohort, params);
    return { ...r, score: s.score, passed: s.passed, _values: s.values };
  }).filter(r => r.passed);
  scored.sort((a, b) => b.score - a.score);
  return scored;
}

/**
 * Auto-tune: given ranked runs, return the best parameter set IF it has
 * enough samples and a clear margin over the incumbent.
 * @param {object[]} ranked  output of rankRuns
 * @param {object} opts { minSample, marginPct, incumbent }
 * @returns {null|{params, score, reason}}
 */
function pickBest(ranked, opts = {}) {
  const minSample = opts.minSample || 10;
  const marginPct = opts.marginPct || 0.05;
  if (!ranked.length) return null;
  const best = ranked[0];
  const sample = best.metrics ? best.metrics.trades || 0 : 0;
  if (sample < minSample) return null; // not enough evidence
  if (opts.incumbent != null && (best.score - opts.incumbent) < marginPct) return null;
  return { params: best.params, score: best.score, reason: `best of ${ranked.length} runs (score ${best.score.toFixed(3)}, ${sample} trades)` };
}

/**
 * Convenience: compute risk-adjusted return (avgWin/avgLoss) from raw closes.
 * @param {number[]} pnlPcts — per-trade PnL %
 */
function riskAdjFromCloses(pnlPcts = []) {
  const wins = pnlPcts.filter(p => p > 0);
  const losses = pnlPcts.filter(p => p < 0);
  if (!losses.length) return wins.length ? 3 : 0; // no losses = excellent
  const avgWin = wins.length ? wins.reduce((a, b) => a + b, 0) / wins.length : 0;
  const avgLoss = Math.abs(losses.reduce((a, b) => a + b, 0) / losses.length);
  return avgLoss > 0 ? avgWin / avgLoss : 3;
}

module.exports = {
  DEFAULT_FITNESS_PARAMS, DEFAULT_FILTERS,
  normalize, passesFilters, scoreRun, rankRuns, pickBest, riskAdjFromCloses,
};
