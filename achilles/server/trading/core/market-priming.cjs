// market-priming.js — grounds the trader's market understanding in REAL
// historical data (backfilled via ccxt/OKX). The regime detector consults this
// so it starts with knowledge of how crypto markets actually move (volatility,
// trend context, direction ratio) instead of only learning from live trades.
//
// Data source: data/market_priming/*.csv (SOL/BTC/ETH, daily+hourly+intraday)
'use strict';
const fs = require('fs');
const path = require('path');

const DIR = path.join(process.env.APEX_SOL_DATA_DIR || path.join(__dirname, '..', '..', '..', '..', 'apex-sol', 'data'), 'market_priming');

function loadCSV(f) {
  try {
    const txt = fs.readFileSync(path.join(DIR, f), 'utf8');
    const lines = txt.trim().split('\n').slice(1);
    return lines.map(l => { const p = l.split(','); return { t: +p[0], o:+p[1], h:+p[2], l:+p[3], c:+p[4], v:+p[5] }; });
  } catch (_) { return []; }
}

class MarketPriming {
  constructor(cfg = {}) {
    this.cfg = cfg;
    this.solDaily = loadCSV('SOL_USDT_1d.csv');
    this.solHourly = loadCSV('SOL_USDT_1h.csv');
    this.sol5m = loadCSV('SOL_USDT_5m.csv');
    this.btcDaily = loadCSV('BTC_USDT_1d.csv');
    this.ethDaily = loadCSV('ETH_USDT_1d.csv');
  }

  /* Average per-bar move (%) on SOL daily — the trader's volatility baseline. */
  get solAvgDailyMovePct() {
    return this._avgMove(this.solDaily);
  }
  /* Average per-bar move on SOL hourly + 5m (for intraday/micro-scalp band). */
  get solAvgHourlyMovePct() { return this._avgMove(this.solHourly); }
  get solAvg5mMovePct() { return this._avgMove(this.sol5m); }

  _avgMove(bars) {
    if (bars.length < 2) return null;
    let s = 0;
    for (let i = 1; i < bars.length; i++) s += Math.abs(bars[i].c / bars[i - 1].c - 1);
    return (s / (bars.length - 1)) * 100;
  }

  /* Long-run direction ratio (0.5 = balanced, >0.5 = uptrend bias). */
  get solUpRatio() {
    const b = this.solDaily; if (b.length < 2) return null;
    let up = 0;
    for (let i = 1; i < b.length; i++) if (b[i].c > b[i - 1].c) up++;
    return up / (b.length - 1);
  }

  /* Recent (last N bars) trend context: pct change. Positive = bullish now. */
  recentTrend(bars, n = 30) {
    if (bars.length < 2) return null;
    const slice = bars.slice(-n);
    return (slice[slice.length - 1].c / slice[0].c - 1) * 100;
  }
  get solRecentDailyTrend() { return this.recentTrend(this.solDaily, 30); }
  get solRecentHourlyTrend() { return this.recentTrend(this.solHourly, 120); }

  /* Correlation of SOL to BTC daily closes (macro regime signal). */
  solBtcCorrelation() {
    const s = this.solDaily, b = this.btcDaily;
    const n = Math.min(s.length, b.length);
    if (n < 30) return null;
    let retS = [], retB = [];
    for (let i = 1; i < n; i++) { retS.push(s[i].c / s[i-1].c - 1); retB.push(b[i].c / b[i-1].c - 1); }
    const mean = a => a.reduce((x,y)=>x+y,0)/a.length;
    const ms = mean(retS), mb = mean(retB);
    let num = 0, ds = 0, db = 0;
    for (let i = 0; i < retS.length; i++) {
      num += (retS[i]-ms)*(retB[i]-mb); ds += (retS[i]-ms)**2; db += (retB[i]-mb)**2;
    }
    return ds && db ? num / Math.sqrt(ds*db) : null;
  }

  /* A compact "how markets behave" digest for priming the regime detector. */
  digest() {
    return {
      source: 'ccxt/OKX historical backfill',
      sol: {
        avgDailyMovePct: this.solAvgDailyMovePct,
        avgHourlyMovePct: this.solAvgHourlyMovePct,
        avg5mMovePct: this.solAvg5mMovePct,
        upRatio: this.solUpRatio,
        recent30dTrendPct: this.solRecentDailyTrend,
        recent120hTrendPct: this.solRecentHourlyTrend,
        solBtcCorrelation: this.solBtcCorrelation(),
      },
    };
  }

  loaded() {
    return this.solDaily.length > 0;
  }
}

module.exports = { MarketPriming };
