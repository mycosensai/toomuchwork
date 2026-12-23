// TokenTable — reusable token/pool table (trending, new, top, gainers, search).
// Props: tokens [normalized pool objects], onSelect(pool), selectedPool,
//        emptyText. Renders the Robinhood/OKX-style dense metric grid.
import React from 'react'
import { PnlValue } from './ui.jsx'

function usd(v) {
  if (v == null || !Number.isFinite(v)) return '—'
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`
  if (v >= 1e6) return `$${(v / 1e6).toFixed(2)}M`
  if (v >= 1e3) return `$${(v / 1e3).toFixed(1)}k`
  return `$${v.toFixed(0)}`
}

function price(v) {
  if (v == null || !Number.isFinite(v)) return '—'
  if (v >= 1) return `$${v.toFixed(4)}`
  if (v >= 0.00001) return `$${v.toFixed(7)}`
  return `$${v.toExponential(2)}`
}

export default function TokenTable({ tokens, onSelect, selectedPool, emptyText = 'No tokens' }) {
  if (!tokens || !tokens.length) {
    return <p style={{ fontSize: 12, color: 'var(--muted)' }}>{emptyText}</p>
  }
  return (
    <div style={{ overflowX: 'auto' }}>
      <table>
        <thead>
          <tr>
            <th>Token</th><th>Price</th><th>5m</th><th>1h</th><th>24h</th>
            <th>Vol 24h</th><th>Liq</th><th>MCap</th><th>Buys/Sells</th>
          </tr>
        </thead>
        <tbody>
          {tokens.map((t) => {
            const sel = t.pool === selectedPool
            return (
              <tr
                key={t.pool || t.tokenAddress || t.symbol}
                onClick={() => onSelect && onSelect(t)}
                style={{
                  cursor: onSelect ? 'pointer' : 'default',
                  background: sel ? 'rgba(255,179,0,0.10)' : 'transparent',
                  borderLeft: sel ? '2px solid var(--gold)' : '2px solid transparent',
                }}
              >
                <td>
                  <div style={{ fontWeight: 600 }}>{t.symbol || t.name}</div>
                  {t.tokenAddress && (
                    <div style={{ fontSize: 9, color: 'var(--muted)', fontFamily: 'monospace' }}>
                      {t.tokenAddress.slice(0, 4)}…{t.tokenAddress.slice(-4)}
                    </div>
                  )}
                </td>
                <td>{price(t.priceUsd)}</td>
                <td><PnlValue value={t.chg5m} /></td>
                <td><PnlValue value={t.chg1h} /></td>
                <td><PnlValue value={t.chg24h} /></td>
                <td>{usd(t.volUsd24)}</td>
                <td>{usd(t.liqUsd)}</td>
                <td>{usd(t.mcapUsd || t.fdvUsd)}</td>
                <td style={{ fontSize: 11, color: 'var(--muted)' }}>
                  <span style={{ color: 'var(--green)' }}>{t.buys24 || 0}</span>/
                  <span style={{ color: 'var(--red)' }}>{t.sells24 || 0}</span>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
