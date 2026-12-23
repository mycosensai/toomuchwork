'use strict';
// Trading math helpers for the shared-brain service (mirrors src/ta.js).
// Pure functions; used by the /analyze and /signals endpoints.
const fs = require('fs');

function sma(values, period) {
  const out = [];
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out.push(sum / period);
  }
  return out;
}

function ema(values, period) {
  const k = 2 / (period + 1);
  const out = [];
  let prev = values.length ? values.slice(0, period).reduce((a, b) => a + b, 0) / period : 0;
  for (let i = 0; i < values.length; i++) {
    if (i < period - 1) continue;
    if (i === period - 1) { out.push(prev); continue; }
    prev = values[i] * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

function rsi(values, period = 14) {
  if (values.length < period + 1) return [];
  let gain = 0, loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = values[i] - values[i - 1];
    if (d >= 0) gain += d; else loss -= d;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  const out = [];
  const rsiOf = () => (avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss));
  out.push(rsiOf());
  for (let i = period + 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    avgGain = (avgGain * (period - 1) + Math.max(d, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-d, 0)) / period;
    out.push(rsiOf());
  }
  return out;
}

function macd(values, fast = 12, slow = 26, signal = 9) {
  const emaFast = ema(values, fast);
  const emaSlow = ema(values, slow);
  const len = Math.min(emaFast.length, emaSlow.length);
  const macdLine = [];
  for (let i = 0; i < len; i++) macdLine.push(emaFast[emaFast.length - len + i] - emaSlow[emaSlow.length - len + i]);
  const signalLine = ema(macdLine, signal);
  const sigLen = signalLine.length;
  const hist = macdLine.slice(macdLine.length - sigLen).map((v, i) => v - signalLine[i]);
  return { macd: macdLine, signal: signalLine, hist };
}

function atr(candles, period = 14) {
  if (candles.length < 2) return [];
  const trs = [];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i], p = candles[i - 1];
    trs.push(Math.max(c.h - c.l, Math.abs(c.h - p.c), Math.abs(c.l - p.c)));
  }
  let prev = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  const out = [prev];
  for (let i = period; i < trs.length; i++) {
    prev = (prev * (period - 1) + trs[i]) / period;
    out.push(prev);
  }
  return out;
}

function stddev(values) {
  if (values.length < 2) return 0;
  const m = values.reduce((a, b) => a + b, 0) / values.length;
  return Math.sqrt(values.reduce((a, b) => a + (b - m) ** 2, 0) / values.length);
}

function maxDrawdown(values) {
  let peak = -Infinity, maxDD = 0;
  for (const v of values) {
    if (v > peak) peak = v;
    if (peak > 0) maxDD = Math.max(maxDD, (peak - v) / peak);
  }
  return maxDD;
}

function kellyFraction(winRate, avgWin, avgLoss) {
  if (avgLoss <= 0) return 0;
  const b = avgWin / avgLoss;
  const f = (winRate * (b + 1) - 1) / b;
  return Math.max(0, Math.min(f, 1));
}

// Full analysis bundle for one pool's candles.
function analyze(candles) {
  if (!candles || candles.length < 26) return { ok: false, reason: 'need >=26 candles' };
  const closes = candles.map((c) => c.c);
  const r = rsi(closes);
  const m = macd(closes);
  const a = atr(candles);
  const e9 = ema(closes, 9);
  const e21 = ema(closes, 21);
  const s20 = sma(closes, 20);
  const rets = [];
  for (let i = 1; i < closes.length; i++) rets.push((closes[i] - closes[i - 1]) / closes[i - 1]);
  const dd = maxDrawdown(closes);
  const sd = stddev(rets);
  const latest = closes[closes.length - 1];
  return {
    ok: true,
    price: latest,
    rsi: r.length ? +r[r.length - 1].toFixed(2) : null,
    macdHist: m.hist.length ? +m.hist[m.hist.length - 1].toFixed(8) : null,
    atr: a.length ? +a[a.length - 1].toFixed(8) : null,
    atrPct: a.length && latest ? +((a[a.length - 1] / latest) * 100).toFixed(2) : null,
    ema9: e9.length ? +e9[e9.length - 1].toFixed(8) : null,
    ema21: e21.length ? +e21[e21.length - 1].toFixed(8) : null,
    sma20: s20.length ? +s20[s20.length - 1].toFixed(8) : null,
    trend: e9.length && e21.length ? (e9[e9.length - 1] > e21[e21.length - 1] ? 'up' : 'down') : 'flat',
    rsiState: r.length ? (r[r.length - 1] > 70 ? 'overbought' : r[r.length - 1] < 30 ? 'oversold' : 'neutral') : 'unknown',
    volatilityPct: rets.length ? +(sd * 100).toFixed(2) : null,
    maxDrawdownPct: +(dd * 100).toFixed(2),
    changePct: candles.length > 1 ? +(((closes[closes.length - 1] - closes[0]) / closes[0]) * 100).toFixed(2) : 0,
    bars: candles.length,
  };
}

module.exports = { sma, ema, rsi, macd, atr, stddev, maxDrawdown, kellyFraction, analyze, fs };
