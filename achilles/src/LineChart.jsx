// LineChart — canvas line/area chart for equity curves and series.
import React, { useEffect, useRef, useState } from 'react'
import { drawLine, drawIndicatorPanel } from './chart'

export default function LineChart({ values, labels = [], color = '#ffb300', height = 160, fmtY, emptyText = 'No data' }) {
  const canvasRef = useRef(null)
  const wrapRef = useRef(null)

  useEffect(() => {
    const c = canvasRef.current
    if (c) drawLine(c, values, { color, height, fmtY, labels, emptyText })
  }, [values, color, height, fmtY, labels, emptyText])

  return (
    <div ref={wrapRef} style={{ width: '100%' }}>
      <canvas ref={canvasRef} style={{ width: '100%', height, display: 'block' }} />
    </div>
  )
}

// IndicatorPanel — RSI / MACD histogram panel.
export function IndicatorPanel({ values, label, type = 'line', min, max, guides = [], color, height = 90 }) {
  const canvasRef = useRef(null)

  useEffect(() => {
    const c = canvasRef.current
    if (c) {
      drawIndicatorPanel(c, values, { label, type, min, max, guides, color })
    }
  }, [values, label, type, min, max, guides, color])

  return <canvas ref={canvasRef} style={{ width: '100%', height, display: 'block' }} />
}
