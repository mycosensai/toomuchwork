/**
 * hyperopt-loss.js — Freqtrade-inspired hyperopt loss functions
 *
 * Ported from freqtrade/optimize/hyperopt_loss/ (Drakkar-Software). Freqtrade
 * ranks backtest parameter sets with DIFFERENT objective functions — the loss
 * you pick changes what "good" means:
 *
 *   - only_profit      → raw total profit (greedy)
 *   - sharpe / sortino → risk-adjusted return
 *   - calmar           → return / max drawdown
 *   - max_drawdown_relative → profit minus drawdown penalty
 *   - multi_metric     → ★ multiplicative composite: profit × log(profit
 *     factor) × log(expectancy) × log(winrate) × drawdown penalty × trade-
 *     count penalty. The log-transforms keep it numerically stable and
 *     reward BALANCED performance (a set that wins a lot but bleeds on
 *     losers scores worse than one with clean risk-adjusted gains).
 *
 * APEX-SOL uses these to score trade windows / candidate parameter sets from
 * the learning cortex's recent_closes — the same data OctoBot's optimizer
 * consumed, now with freqtrade-grade objective functions.
 *
 * All functions return a LOSS (lower = better) so callers can min().
 */

'use strict';

/** Profit factor: gross win / gross loss (floor at tiny epsilon). */
function profitFactor(pnlPcts) {
  const grossWin = pnlPcts.filter(p => p > 0).reduce((a, b) => a + b, 0);
  const grossLoss = Math.abs(pnlPcts.filter(p => p < 0).reduce((a, b) => a + b, 0));
  return grossWin / (grossLoss + 1e-6);
}

/** Expectancy ratio (freqtrade calculate_expectancy): avg win / avg loss. */
function expectancyRatio(pnlPcts) {
  const wins = pnlPcts.filter(p => p > 0);
  const losses = pnlPcts.filter(p => p < 0);
  if (!losses.length) return wins.length ? 3 : 0;
  const avgWin = wins.length ? wins.reduce((a, b) => a + b, 0) / wins.length : 0;
  const avgLoss = Math.abs(losses.reduce((a, b) => a + b, 0) / losses.length);
  return avgLoss > 0 ? avgWin / avgLoss : 3;
}

/** Max drawdown (%) from a cumulative PnL series. */
function maxDrawdownPct(pnlPcts) {
  let peak = 0, maxDd = 0, cum = 0;
  for (const p of pnlPcts) {
    cum += p;
    if (cum > peak) peak = cum;
    const dd = peak - cum;
    if (dd > maxDd) maxDd = dd;
  }
  return maxDd; // in % units (same scale as pnlPcts)
}

/** Sortino-like: mean return / downside deviation. */
function sortinoRatio(pnlPcts) {
  if (pnlPcts.length < 2) return 0;
  const mean = pnlPcts.reduce((a, b) => a + b, 0) / pnlPcts.length;
  const downside = pnlPcts.filter(p => p < 0);
  if (!downside.length) return mean > 0 ? 3 : 0;
  const ddMean = downside.reduce((a, b) => a + b, 0) / downside.length;
  const variance = downside.reduce((a, b) => a + (b - ddMean) * (b - ddMean), 0) / downside.length;
  const ddStdev = Math.sqrt(variance);
  return ddStdev > 0 ? mean / ddStdev : (mean > 0 ? 3 : 0);
}

/** Calmar-like: total return / max drawdown. */
function calmarRatio(pnlPcts) {
  const total = pnlPcts.reduce((a, b) => a + b, 0);
  const dd = maxDrawdownPct(pnlPcts);
  return dd > 0 ? total / dd : (total > 0 ? 3 : 0);
}

// ── Loss functions (LOWER = better; freqtrade convention) ──────────────

/** Raw total profit — greedy. */
function lossOnlyProfit(pnlPcts) {
  const total = pnlPcts.reduce((a, b) => a + b, 0);
  return -total;
}

/** Sortino ratio loss. */
function lossSortino(pnlPcts) {
  return -sortinoRatio(pnlPcts);
}

/** Calmar ratio loss. */
function lossCalmar(pnlPcts) {
  return -calmarRatio(pnlPcts);
}

/** Profit weighted by drawdown (max_drawdown_relative analog). */
function lossMaxDrawdownRelative(pnlPcts) {
  const total = pnlPcts.reduce((a, b) => a + b, 0);
  const dd = maxDrawdownPct(pnlPcts);
  if (dd === 0) return -total;
  return -(total - dd * 0.5); // penalize half the drawdown
}

/**
 * ★ MultiMetric loss — the flagship. Multiplicative composite with
 * log-transforms, tuned constants from freqtrade:
 *   DRAWDOWN_MULT 0.055 (stricter drawdown), EXPECTANCY_CONST 2.0,
 *   PF_CONST 1.0, WINRATE_CONST 1.2, TARGET_TRADE_AMOUNT 50.
 * @param {number[]} pnlPcts — per-trade PnL %
 * @returns {number} loss (lower = better)
 */
function lossMultiMetric(pnlPcts, opts = {}) {
  const DRAWDOWN_MULT = opts.DRAWDOWN_MULT || 0.055;
  const TARGET_TRADE_AMOUNT = opts.TARGET_TRADE_AMOUNT || 50;
  const EXPECTANCY_CONST = opts.EXPECTANCY_CONST || 2.0;
  const PF_CONST = opts.PF_CONST || 1.0;
  const WINRATE_CONST = opts.WINRATE_CONST || 1.2;

  const total = pnlPcts.reduce((a, b) => a + b, 0);
  const n = pnlPcts.length;
  if (!n) return 1e6;

  const pf = profitFactor(pnlPcts);
  const logPf = Math.log(pf + PF_CONST);

  const exp = expectancyRatio(pnlPcts);
  const logExp = Math.log(Math.min(10, exp) + EXPECTANCY_CONST);

  const wins = pnlPcts.filter(p => p > 0).length;
  const wr = wins / n;
  const logWr = Math.log(WINRATE_CONST + wr);

  const dd = maxDrawdownPct(pnlPcts);
  const relDd = total > 0 ? Math.min(1, dd / Math.max(1, total)) : 0;

  const tradePenalty = n < TARGET_TRADE_AMOUNT
    ? Math.max(0.1, 1 - (TARGET_TRADE_AMOUNT - n) / TARGET_TRADE_AMOUNT)
    : 1.0;

  const profitDraw = total - (relDd * total) * (1 - DRAWDOWN_MULT);
  return -1 * (profitDraw * logPf * logExp * logWr * tradePenalty);
}

// Registry of loss functions by name.
const LOSS_FUNCTIONS = {
  only_profit: lossOnlyProfit,
  sortino: lossSortino,
  calmar: lossCalmar,
  max_drawdown_relative: lossMaxDrawdownRelative,
  multi_metric: lossMultiMetric,
};

/** Score a trade window with the named loss. Returns loss (lower = better). */
function hyperoptLoss(name, pnlPcts, opts) {
  const fn = LOSS_FUNCTIONS[name || 'multi_metric'] || LOSS_FUNCTIONS.multi_metric;
  return fn(pnlPcts, opts);
}

/**
 * Rank candidate parameter sets by a chosen loss function (lower = better).
 * @param {Array} runs — [{id, params, pnlPcts: number[]}]
 * @param {string} lossName — 'multi_metric' | 'sortino' | 'calmar' | 'only_profit' | 'max_drawdown_relative'
 * @returns {Array} sorted best→worst with loss attached
 */
function rankByLoss(runs, lossName = 'multi_metric', opts) {
  return runs
    .map(r => ({ ...r, loss: hyperoptLoss(lossName, r.pnlPcts || [], opts), n: (r.pnlPcts || []).length }))
    .sort((a, b) => a.loss - b.loss);
}

module.exports = {
  profitFactor, expectancyRatio, maxDrawdownPct, sortinoRatio, calmarRatio,
  lossOnlyProfit, lossSortino, lossCalmar, lossMaxDrawdownRelative, lossMultiMetric,
  hyperoptLoss, rankByLoss, LOSS_FUNCTIONS,
};
