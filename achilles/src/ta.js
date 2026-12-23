// ta.js — technical analysis toolkit (pure functions, zero deps).
// The math layer behind the charts: SMA, EMA, RSI, MACD, Bollinger,
// ATR, VWAP, pivot points, correlation, z-score, Sharpe-ish metrics.

export function sma(values, period) {
  const out = []
  let sum = 0
  for (let i = 0; i < values.length; i++) {
    sum += values[i]
    if (i >= period) sum -= values[i - period]
    if (i >= period - 1) out.push(sum / period)
  }
  return out
}

export function ema(values, period) {
  const k = 2 / (period + 1)
  const out = []
  let prev = values.length ? values.slice(0, period).reduce((a, b) => a + b, 0) / period : 0
  for (let i = 0; i < values.length; i++) {
    if (i < period - 1) continue
    if (i === period - 1) { out.push(prev); continue }
    prev = values[i] * k + prev * (1 - k)
    out.push(prev)
  }
  return out
}

export function rsi(values, period = 14) {
  if (values.length < period + 1) return []
  let gain = 0, loss = 0
  for (let i = 1; i <= period; i++) {
    const d = values[i] - values[i - 1]
    if (d >= 0) gain += d; else loss -= d
  }
  let avgGain = gain / period
  let avgLoss = loss / period
  const out = []
  const rsiOf = () => (avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss))
  out.push(rsiOf())
  for (let i = period + 1; i < values.length; i++) {
    const d = values[i] - values[i - 1]
    avgGain = (avgGain * (period - 1) + Math.max(d, 0)) / period
    avgLoss = (avgLoss * (period - 1) + Math.max(-d, 0)) / period
    out.push(rsiOf())
  }
  return out
}

export function macd(values, fast = 12, slow = 26, signal = 9) {
  const emaFast = ema(values, fast)
  const emaSlow = ema(values, slow)
  const len = Math.min(emaFast.length, emaSlow.length)
  const macdLine = []
  for (let i = 0; i < len; i++) macdLine.push(emaFast[emaFast.length - len + i] - emaSlow[emaSlow.length - len + i])
  const signalLine = ema(macdLine, signal)
  const sigLen = signalLine.length
  const hist = macdLine.slice(macdLine.length - sigLen).map((v, i) => v - signalLine[i])
  return { macd: macdLine, signal: signalLine, hist }
}

export function bollinger(values, period = 20, mult = 2) {
  const mid = sma(values, period)
  const out = { mid, upper: [], lower: [] }
  for (let i = period - 1; i < values.length; i++) {
    const window = values.slice(i - period + 1, i + 1)
    const m = mid[i - period + 1]
    const sd = Math.sqrt(window.reduce((a, b) => a + (b - m) ** 2, 0) / period)
    out.upper.push(m + mult * sd)
    out.lower.push(m - mult * sd)
  }
  out.mid = mid
  return out
}

export function atr(candles, period = 14) {
  if (candles.length < 2) return []
  const trs = []
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i], p = candles[i - 1]
    trs.push(Math.max(c.h - c.l, Math.abs(c.h - p.c), Math.abs(c.l - p.c)))
  }
  let prev = trs.slice(0, period).reduce((a, b) => a + b, 0) / period
  const out = [prev]
  for (let i = period; i < trs.length; i++) {
    prev = (prev * (period - 1) + trs[i]) / period
    out.push(prev)
  }
  return out
}

// VWAP anchored at the first candle of the window (rolling session VWAP)
export function vwap(candles) {
  let pv = 0, vol = 0
  const out = []
  for (const c of candles) {
    const tp = (c.h + c.l + c.c) / 3
    pv += tp * c.v
    vol += c.v
    out.push(vol > 0 ? pv / vol : tp)
  }
  return out
}

// Classic floor-trader pivot points from the last full period
export function pivotPoints(candles) {
  if (candles.length < 2) return null
  const last = candles[candles.length - 1]
  const H = last.h, L = last.l, C = last.c
  const P = (H + L + C) / 3
  return {
    pivot: P,
    r1: 2 * P - L, s1: 2 * P - H,
    r2: P + (H - L), s2: P - (H - L),
    r3: H + 2 * (P - L), s3: L - 2 * (H - P),
  }
}

export function stddev(values) {
  if (values.length < 2) return 0
  const m = values.reduce((a, b) => a + b, 0) / values.length
  return Math.sqrt(values.reduce((a, b) => a + (b - m) ** 2, 0) / values.length)
}

// Z-score of the latest value vs the window
export function zScore(values) {
  if (values.length < 2) return 0
  const m = values.reduce((a, b) => a + b, 0) / values.length
  const sd = stddev(values)
  if (sd === 0) return 0
  return (values[values.length - 1] - m) / sd
}

// Pearson correlation of two equal-length series
export function correlation(a, b) {
  const n = Math.min(a.length, b.length)
  if (n < 3) return 0
  const xs = a.slice(a.length - n), ys = b.slice(b.length - n)
  const mx = xs.reduce((p, c) => p + c, 0) / n
  const my = ys.reduce((p, c) => p + c, 0) / n
  let cov = 0, vx = 0, vy = 0
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx, dy = ys[i] - my
    cov += dx * dy; vx += dx * dx; vy += dy * dy
  }
  if (vx === 0 || vy === 0) return 0
  return cov / Math.sqrt(vx * vy)
}

// Simple linear-regression forecast n bars ahead
export function linregForecast(values, n = 1) {
  const nPts = values.length
  if (nPts < 5) return values[nPts - 1] || 0
  const xs = Array.from({ length: nPts }, (_, i) => i)
  const mx = xs.reduce((a, b) => a + b, 0) / nPts
  const my = values.reduce((a, b) => a + b, 0) / nPts
  let num = 0, den = 0
  for (let i = 0; i < nPts; i++) { num += (xs[i] - mx) * (values[i] - my); den += (xs[i] - mx) ** 2 }
  const slope = den === 0 ? 0 : num / den
  const intercept = my - slope * mx
  return slope * (nPts - 1 + n) + intercept
}

// ── Derived risk / performance math ─────────────────────────────────
export function maxDrawdown(values) {
  let peak = -Infinity, maxDD = 0
  for (const v of values) {
    if (v > peak) peak = v
    if (peak > 0) maxDD = Math.max(maxDD, (peak - v) / peak)
  }
  return maxDD
}

export function volatility(returns) {
  const m = returns.reduce((a, b) => a + b, 0) / (returns.length || 1)
  return Math.sqrt(returns.reduce((a, b) => a + (b - m) ** 2, 0) / (returns.length || 1))
}

// Bar returns from a close series
export function returns(closes) {
  const out = []
  for (let i = 1; i < closes.length; i++) {
    if (closes[i - 1] > 0) out.push((closes[i] - closes[i - 1]) / closes[i - 1])
  }
  return out
}

// Position sizing: fixed-fractional with optional Kelly cap.
// winRate, avgWin (x), avgLoss (x) → fraction of bankroll per trade.
export function kellyFraction(winRate, avgWin, avgLoss) {
  if (avgLoss <= 0) return 0
  const b = avgWin / avgLoss
  const f = (winRate * (b + 1) - 1) / b
  return Math.max(0, Math.min(f, 1))
}

// Expected value of a trade in SOL
export function expectedValue(winRate, avgWinSol, avgLossSol) {
  return winRate * avgWinSol - (1 - winRate) * avgLossSol
}

// Sharpe-like ratio from returns (no risk-free assumption)
export function sharpe(rets) {
  const sd = volatility(rets)
  if (sd === 0) return 0
  const m = rets.reduce((a, b) => a + b, 0) / (rets.length || 1)
  return m / sd * Math.sqrt(rets.length || 1)
}

// Signal scorer — fuses TA into a 0..100 conviction read.
export function convictionScore(candles) {
  if (candles.length < 30) return { score: 0, parts: {} }
  const closes = candles.map((c) => c.c)
  const r = rsi(closes)
  const m = macd(closes)
  const bb = bollinger(closes)
  const latest = closes[closes.length - 1]
  const parts = {
    rsi: r.length ? r[r.length - 1] : 50,
    macdHist: m.hist.length ? m.hist[m.hist.length - 1] : 0,
    bbPos: bb.upper.length ? (latest - bb.lower[bb.lower.length - 1]) / Math.max(bb.upper[bb.upper.length - 1] - bb.lower[bb.lower.length - 1], 1e-12) : 0.5,
    emaCross: (() => {
      const e9 = ema(closes, 9), e21 = ema(closes, 21)
      if (!e9.length || !e21.length) return 0
      return e9[e9.length - 1] - e21[e21.length - 1]
    })(),
    volZ: zScore(candles.slice(-20).map((c) => c.v)),
  }
  const score = Math.max(0, Math.min(100, Math.round(
    50
    + (parts.rsi - 50) * 0.3
    + Math.sign(parts.macdHist) * Math.min(Math.abs(parts.macdHist) / (latest * 0.001 || 1), 1) * 15
    + (parts.bbPos - 0.5) * 30
    + (parts.emaCross > 0 ? 10 : -10)
    + Math.max(-10, Math.min(10, parts.volZ * 5)),
  )))
  return { score, parts }
}
