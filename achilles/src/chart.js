// chart.js — zero-dependency canvas charts: candlesticks, line, volume,
// overlays (SMA/EMA/Bollinger/VWAP), RSI/MACD panels, tooltips via hover.
// Gold/obsidian palette baked in; callers can override colors.

const PALETTE = {
  up: '#3ddc97',
  down: '#ff4d5e',
  grid: 'rgba(255,255,255,0.05)',
  axis: 'rgba(255,255,255,0.25)',
  text: '#b8b8c8',
  gold: '#ffb300',
  overlay1: '#4dd0e1',
  overlay2: '#ba68c8',
  overlay3: '#ffd54f',
  bg: 'transparent',
}

function setupCanvas(canvas) {
  const dpr = window.devicePixelRatio || 1
  const rect = canvas.getBoundingClientRect()
  const w = Math.max(rect.width || 600, 50)
  const h = Math.max(rect.height || 300, 50)
  canvas.width = w * dpr
  canvas.height = h * dpr
  const ctx = canvas.getContext('2d')
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, w, h)
  return { ctx, w, h }
}

function niceTicks(min, max, count = 5) {
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return [min || 0, (max || 1) + 1]
  const span = max - min
  const step0 = span / count
  const mag = Math.pow(10, Math.floor(Math.log10(step0)))
  const norm = step0 / mag
  const step = (norm >= 5 ? 5 : norm >= 2 ? 2 : 1) * mag
  const start = Math.ceil(min / step) * step
  const ticks = []
  for (let v = start; v <= max + step * 0.001; v += step) ticks.push(v)
  return ticks
}

function fmtPrice(v) {
  if (v == null || !Number.isFinite(v)) return '—'
  const a = Math.abs(v)
  if (a >= 1000) return v.toFixed(1)
  if (a >= 1) return v.toFixed(3)
  if (a >= 0.001) return v.toFixed(5)
  return v.toExponential(2)
}

function fmtVol(v) {
  const a = Math.abs(v)
  if (a >= 1e9) return (v / 1e9).toFixed(1) + 'B'
  if (a >= 1e6) return (v / 1e6).toFixed(1) + 'M'
  if (a >= 1e3) return (v / 1e3).toFixed(1) + 'k'
  return v.toFixed(1)
}

// ── Candlestick chart with overlays ─────────────────────────────────
export function drawCandles(canvas, candles, opts = {}) {
  const { ctx, w, h } = setupCanvas(canvas)
  if (!candles || candles.length < 2) {
    ctx.fillStyle = PALETTE.text
    ctx.font = '12px monospace'
    ctx.fillText('No candle data', 10, 20)
    return
  }
  const showVolume = opts.volume !== false
  const volH = showVolume ? Math.round(h * 0.18) : 0
  const padR = 64, padL = 6, padT = 8
  const plotH = h - volH - padT - 18
  const plotW = w - padL - padR

  let min = Infinity, max = -Infinity, maxVol = 0
  for (const c of candles) {
    if (c.l < min) min = c.l
    if (c.h > max) max = c.h
    if (c.v > maxVol) maxVol = c.v
  }
  const pad = (max - min) * 0.06 || max * 0.01 || 1
  min -= pad; max += pad

  const x = (i) => padL + (i + 0.5) * (plotW / candles.length)
  const y = (p) => padT + plotH - ((p - min) / (max - min)) * plotH
  const bw = Math.max(1, (plotW / candles.length) * 0.7)

  // grid + price axis
  ctx.font = '10px monospace'
  for (const t of niceTicks(min, max, 5)) {
    const yy = y(t)
    if (yy < padT || yy > padT + plotH) continue
    ctx.strokeStyle = PALETTE.grid
    ctx.beginPath(); ctx.moveTo(padL, yy); ctx.lineTo(padL + plotW, yy); ctx.stroke()
    ctx.fillStyle = PALETTE.axis
    ctx.textAlign = 'left'
    ctx.fillText(fmtPrice(t), padL + plotW + 6, yy + 3)
  }

  // volume bars
  if (showVolume) {
    const volTop = h - volH
    for (let i = 0; i < candles.length; i++) {
      const c = candles[i]
      const vh = maxVol > 0 ? (c.v / maxVol) * (volH - 6) : 0
      ctx.fillStyle = c.c >= c.o ? 'rgba(61,220,151,0.4)' : 'rgba(255,77,94,0.4)'
      ctx.fillRect(x(i) - bw / 2, volTop + (volH - 4 - vh), bw, vh)
    }
    ctx.strokeStyle = PALETTE.grid
    ctx.strokeRect(padL, volTop, plotW, volH)
    ctx.fillStyle = PALETTE.axis
    ctx.fillText(`vol ${fmtVol(maxVol)}`, padL + 4, volTop + 12)
  }

  // candles
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i]
    const up = c.c >= c.o
    const col = up ? PALETTE.up : PALETTE.down
    ctx.strokeStyle = col
    ctx.fillStyle = col
    ctx.beginPath()
    ctx.moveTo(x(i), y(c.h)); ctx.lineTo(x(i), y(c.l))
    ctx.stroke()
    const yo = y(c.o), yc = y(c.c)
    const top = Math.min(yo, yc)
    const bodyH = Math.max(1, Math.abs(yc - yo))
    if (up && candles.length <= 90) {
      ctx.fillRect(x(i) - bw / 2, top, bw, bodyH)
    } else {
      ctx.fillRect(x(i) - bw / 2, top, bw, bodyH)
    }
  }

  // overlays
  const overlays = opts.overlays || []
  const colors = [PALETTE.overlay1, PALETTE.overlay2, PALETTE.overlay3]
  overlays.forEach((series, si) => {
    if (!series || !series.length) return
    const off = candles.length - series.length
    if (off < 0) return
    ctx.strokeStyle = colors[si % colors.length]
    ctx.lineWidth = 1.4
    ctx.beginPath()
    let started = false
    for (let i = 0; i < series.length; i++) {
      const v = series[i]
      if (v == null || !Number.isFinite(v)) continue
      const px = x(i + off), py = y(v)
      if (!started) { ctx.moveTo(px, py); started = true } else ctx.lineTo(px, py)
    }
    ctx.stroke()
    ctx.lineWidth = 1
  })

  // last price tag
  const last = candles[candles.length - 1]
  const lastUp = last.c >= last.o
  ctx.fillStyle = lastUp ? PALETTE.up : PALETTE.down
  ctx.fillRect(padL + plotW + 2, y(last.c) - 8, padR - 4, 16)
  ctx.fillStyle = '#05060f'
  ctx.font = 'bold 10px monospace'
  ctx.textAlign = 'left'
  ctx.fillText(fmtPrice(last.c), padL + plotW + 6, y(last.c) + 3)

  // hover crosshair
  if (opts.hover != null && opts.hover >= 0 && opts.hover < candles.length) {
    const i = opts.hover
    const c = candles[i]
    ctx.strokeStyle = 'rgba(255,179,0,0.5)'
    ctx.setLineDash([3, 3])
    ctx.beginPath(); ctx.moveTo(x(i), padT); ctx.lineTo(x(i), padT + plotH); ctx.stroke()
    ctx.beginPath(); ctx.moveTo(padL, y(c.c)); ctx.lineTo(padL + plotW, y(c.c)); ctx.stroke()
    ctx.setLineDash([])
    // OHLC tooltip
    const lines = [
      `O ${fmtPrice(c.o)}  H ${fmtPrice(c.h)}`,
      `L ${fmtPrice(c.l)}  C ${fmtPrice(c.c)}`,
      `V ${fmtVol(c.v)}`,
    ]
    ctx.font = '10px monospace'
    const tw = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 10
    const tx = Math.min(x(i) + 8, w - tw - 4)
    const ty = padT + 4
    ctx.fillStyle = 'rgba(10,10,18,0.92)'
    ctx.fillRect(tx, ty, tw, lines.length * 13 + 6)
    ctx.strokeStyle = 'rgba(255,179,0,0.4)'
    ctx.strokeRect(tx, ty, tw, lines.length * 13 + 6)
    ctx.fillStyle = PALETTE.text
    lines.forEach((l, li) => ctx.fillText(l, tx + 5, ty + 13 + li * 13))
  }
}

// ── Line chart (equity curves, sparkline) ───────────────────────────
export function drawLine(canvas, values, opts = {}) {
  const { ctx, w, h } = setupCanvas(canvas)
  if (!values || values.length < 2) {
    ctx.fillStyle = PALETTE.text
    ctx.font = '12px monospace'
    ctx.fillText(opts.emptyText || 'No data', 10, 20)
    return
  }
  const padR = 60, padL = 6, padT = 10, padB = 16
  const plotW = w - padL - padR
  const plotH = h - padT - padB
  let min = Math.min(...values), max = Math.max(...values)
  if (min === max) { min -= 1; max += 1 }
  const pad = (max - min) * 0.08
  min -= pad; max += pad

  const x = (i) => padL + (i / (values.length - 1)) * plotW
  const y = (v) => padT + plotH - ((v - min) / (max - min)) * plotH

  // zero line if series spans it
  if (min < 0 && max > 0) {
    ctx.strokeStyle = 'rgba(255,255,255,0.15)'
    ctx.beginPath(); ctx.moveTo(padL, y(0)); ctx.lineTo(padL + plotW, y(0)); ctx.stroke()
  }

  ctx.font = '10px monospace'
  for (const t of niceTicks(min, max, 4)) {
    const yy = y(t)
    if (yy < padT || yy > padT + plotH) continue
    ctx.strokeStyle = PALETTE.grid
    ctx.beginPath(); ctx.moveTo(padL, yy); ctx.lineTo(padL + plotW, yy); ctx.stroke()
    ctx.fillStyle = PALETTE.axis
    ctx.textAlign = 'left'
    ctx.fillText(opts.fmtY ? opts.fmtY(t) : fmtPrice(t), padL + plotW + 6, yy + 3)
  }

  // area fill
  const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH)
  const lineColor = opts.color || PALETTE.gold
  grad.addColorStop(0, lineColor + '55')
  grad.addColorStop(1, lineColor + '05')
  ctx.beginPath()
  ctx.moveTo(x(0), y(values[0]))
  for (let i = 1; i < values.length; i++) ctx.lineTo(x(i), y(values[i]))
  ctx.lineTo(x(values.length - 1), padT + plotH)
  ctx.lineTo(x(0), padT + plotH)
  ctx.closePath()
  ctx.fillStyle = grad
  ctx.fill()

  // line
  ctx.beginPath()
  ctx.moveTo(x(0), y(values[0]))
  for (let i = 1; i < values.length; i++) ctx.lineTo(x(i), y(values[i]))
  ctx.strokeStyle = lineColor
  ctx.lineWidth = 1.8
  ctx.stroke()
  ctx.lineWidth = 1

  // last point
  ctx.fillStyle = lineColor
  ctx.beginPath()
  ctx.arc(x(values.length - 1), y(values[values.length - 1]), 3, 0, Math.PI * 2)
  ctx.fill()

  // x labels (first/last only)
  ctx.fillStyle = PALETTE.axis
  ctx.textAlign = 'left'
  if (opts.labels?.length) {
    ctx.fillText(opts.labels[0], padL, h - 4)
    ctx.textAlign = 'right'
    ctx.fillText(opts.labels[opts.labels.length - 1], padL + plotW, h - 4)
  }
}

// ── Bottom indicator panel (RSI / MACD histogram) ───────────────────
export function drawIndicatorPanel(canvas, values, opts = {}) {
  const { ctx, w, h } = setupCanvas(canvas)
  if (!values || !values.length) return
  const padR = 60, padL = 6, padT = 12, padB = 12
  const plotW = w - padL - padR
  const plotH = h - padT - padB
  let min = opts.min ?? Math.min(...values.filter((v) => Number.isFinite(v)))
  let max = opts.max ?? Math.max(...values.filter((v) => Number.isFinite(v)))
  if (min === max) { min -= 1; max += 1 }
  const x = (i) => padL + (i / (values.length - 1)) * plotW
  const y = (v) => padT + plotH - ((v - min) / (max - min)) * plotH

  ctx.font = '9px monospace'
  // guide lines
  const guides = opts.guides || []
  for (const g of guides) {
    if (g < min || g > max) continue
    ctx.strokeStyle = g === (opts.mid ?? 50) ? 'rgba(255,255,255,0.18)' : 'rgba(255,255,255,0.08)'
    ctx.setLineDash(g === (opts.mid ?? 50) ? [] : [2, 3])
    ctx.beginPath(); ctx.moveTo(padL, y(g)); ctx.lineTo(padL + plotW, y(g)); ctx.stroke()
    ctx.setLineDash([])
    ctx.fillStyle = PALETTE.axis
    ctx.textAlign = 'left'
    ctx.fillText(String(g), padL + plotW + 6, y(g) + 3)
  }

  // bars or line
  const hist = opts.type === 'hist'
  for (let i = 0; i < values.length; i++) {
    const v = values[i]
    if (!Number.isFinite(v)) continue
    if (hist) {
      const zero = min < 0 && max > 0 ? y(0) : padT + plotH
      const yv = y(v)
      ctx.fillStyle = v >= 0 ? 'rgba(61,220,151,0.6)' : 'rgba(255,77,94,0.6)'
      ctx.fillRect(x(i) - 1, Math.min(yv, zero), 2, Math.abs(zero - yv))
    } else {
      if (i > 0 && Number.isFinite(values[i - 1])) {
        ctx.beginPath()
        ctx.moveTo(x(i - 1), y(values[i - 1]))
        ctx.lineTo(x(i), y(v))
        ctx.strokeStyle = opts.color || PALETTE.overlay1
        ctx.lineWidth = 1.3
        ctx.stroke()
        ctx.lineWidth = 1
      }
    }
  }

  // label
  ctx.fillStyle = PALETTE.text
  ctx.textAlign = 'left'
  const label = `${opts.label || ''} ${opts.label && values.length ? values[values.length - 1]?.toFixed(2) : ''}`.trim()
  if (label) ctx.fillText(label, padL + 2, 10)
}

export { PALETTE, fmtPrice, fmtVol }
