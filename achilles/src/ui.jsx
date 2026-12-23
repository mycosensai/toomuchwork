// ui.js — shared presentational primitives (Stat, PnlValue, Loading,
// SectionTitle, helpers). Extracted so feature modules don't import App
// (circular). Purely visual — no data fetching.
import React from 'react'

export function PnlValue({ value }) {
  if (value == null || isNaN(value)) return <span className="flat">—</span>
  const n = Number(value)
  const cls = n > 0 ? 'up' : n < 0 ? 'down' : 'flat'
  return <span className={cls}>{(n >= 0 ? '+' : '') + n.toFixed(2)}%</span>
}

export function Stat({ label, value, hint }) {
  return (
    <div className="stat">
      <div className="label">{label}</div>
      <div className="value">{value}</div>
      {hint && <div className="hint">{hint}</div>}
    </div>
  )
}

export function Loading({ label = 'Loading...' }) {
  return (
    <div className="loading">
      <div className="spinner" />
      <span>{label}</span>
    </div>
  )
}

export function SectionTitle({ icon, title }) {
  return <h2><span className="section-icon">{icon}</span> {title}</h2>
}

export function formatSol(sol) {
  if (sol == null || isNaN(sol)) return '—'
  return Number(sol).toFixed(4)
}

export function formatPct(pct) {
  if (pct == null || isNaN(pct)) return '—'
  const n = Number(pct)
  return (n >= 0 ? '+' : '') + n.toFixed(2) + '%'
}

export function formatTime(ts) {
  if (!ts) return '—'
  try { return new Date(ts).toLocaleTimeString() } catch { return '—' }
}

export function truncateAddress(addr, head = 8, tail = 6) {
  const s = addr?.toBase58 ? addr.toBase58() : String(addr)
  if (s.length <= head + tail + 3) return s
  return `${s.slice(0, head)}…${s.slice(-tail)}`
}
