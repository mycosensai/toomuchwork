// CandlestickChart — canvas candlestick + volume + overlay panel.
// Props: candles [{t,o,h,l,c,v}], overlays [{name,data}], height, showVolume,
//        onHover(bar). Self-contains resize handling.
import React, { useEffect, useRef, useState } from 'react'
import { drawCandles } from './chart'

export default function CandlestickChart({ candles, overlays = [], height = 340, showVolume = true }) {
  const canvasRef = useRef(null)
  const wrapRef = useRef(null)
  const [hover, setHover] = useState(null)
  const [dims, setDims] = useState({ w: 600, h: height })

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver((entries) => {
      const r = entries[0].contentRect
      setDims({ w: Math.max(r.width, 120), h: height })
    })
    ro.observe(el)
    setDims({ w: Math.max(el.clientWidth, 120), h: height })
    return () => ro.disconnect()
  }, [height])

  useEffect(() => {
    const c = canvasRef.current
    if (!c) return
    drawCandles(c, candles, { overlays: overlays.map((o) => o.data), volume: showVolume, hover })
  }, [candles, overlays, showVolume, hover])

  const onMove = (e) => {
    const c = canvasRef.current
    if (!c || !candles?.length) return
    const rect = c.getBoundingClientRect()
    const padL = 6, padR = 64
    const plotW = rect.width - padL - padR
    const i = Math.floor(((e.clientX - rect.left - padL) / plotW) * candles.length)
    setHover(i >= 0 && i < candles.length ? i : null)
  }

  return (
    <div ref={wrapRef} style={{ position: 'relative', width: '100%' }}>
      {overlays.length > 0 && (
        <div style={{ position: 'absolute', top: 4, left: 8, display: 'flex', gap: 12, fontSize: 10, zIndex: 2, pointerEvents: 'none' }}>
          {overlays.map((o, i) => (
            <span key={o.name} style={{ color: ['#4dd0e1', '#ba68c8', '#ffd54f'][i % 3] }}>— {o.name}</span>
          ))}
        </div>
      )}
      <canvas
        ref={canvasRef}
        style={{ width: '100%', height, display: 'block', cursor: 'crosshair' }}
        onMouseMove={onMove}
        onMouseLeave={() => setHover(null)}
      />
    </div>
  )
}
