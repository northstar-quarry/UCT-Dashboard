// Settings > Charts showpiece (owner's pick B, 2026-12-06): a small, fixed chart drawn from the member's chart settings
// (canvas colour, candle colours, chart type, grid, volume and its pane), so a change shows here as it is made.
// Pure SVG, no chart engine: it never loads bars and costs nothing to redraw.
const W = 640
const H = 200

/** A fixed, gently trending series in screen units (y grows down), fitted to `height`. Same picture every time. */
export function previewBars(n, height) {
  let p = 0
  let s = 11
  const r = () => { s = (s * 9301 + 49297) % 233280; return s / 233280 }
  const raw = []
  for (let i = 0; i < n; i++) {
    const o = p
    const c = o + (r() - 0.47) * 2 + Math.sin(i / 7) * 0.6
    p = c
    raw.push({ o, c, hi: Math.max(o, c) + r() * 0.9, lo: Math.min(o, c) - r() * 0.9, v: 0.25 + r() * 0.75 })
  }
  const lo = Math.min(...raw.map((b) => b.lo))
  const hi = Math.max(...raw.map((b) => b.hi))
  const y = (v) => height * 0.92 - ((v - lo) / (hi - lo)) * height * 0.84
  return raw.map((b) => ({ o: y(b.o), c: y(b.c), h: y(b.hi), l: y(b.lo), v: b.v }))
}

export default function ChartPreview({ settings: cs }) {
  const vol = cs.volume || {}
  const showVol = vol.visible !== false
  const ownPane = showVol && !!vol.separatePane
  const priceH = ownPane ? H * 0.74 : H
  const n = 48
  const step = W / n
  const bars = previewBars(n, priceH)
  const up = cs.candles?.upColor || '#2faf68'
  const down = cs.candles?.downColor || '#df4646'
  const type = cs.chartType || 'candles'
  const gridOn = cs.grid?.visible !== false
  const fill = cs.bgMode === 'gradient' && cs.bgGradient ? 'url(#settings-preview-bg)' : (cs.background || '#17181a')

  const line = bars.map((b, i) => `${i ? 'L' : 'M'}${(i * step + step / 2).toFixed(1)},${b.c.toFixed(1)}`).join('')
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="Preview of your chart settings"
      style={{ display: 'block', width: '100%', height: '100%' }}>
      {cs.bgMode === 'gradient' && cs.bgGradient && (
        <defs>
          <linearGradient id="settings-preview-bg" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={cs.bgGradient.top} />
            <stop offset="1" stopColor={cs.bgGradient.bottom} />
          </linearGradient>
        </defs>
      )}
      <rect data-bg="" x="0" y="0" width={W} height={H} fill={fill} />
      {gridOn && [1, 2, 3, 4, 5].map((k) => (
        <line key={k} data-grid="" x1="0" x2={W} y1={(k * H) / 6} y2={(k * H) / 6} stroke={cs.grid?.color || 'rgba(128,128,128,.2)'} />
      ))}
      {showVol && bars.map((b, i) => {
        const vh = b.v * (ownPane ? H * 0.22 : H * 0.16)
        const col = b.c < b.o ? (vol.upColor || up) : (vol.downColor || down)
        return <rect key={`v${i}`} data-vol="" x={i * step + step * 0.2} width={step * 0.6} y={H - vh} height={vh} fill={col} opacity={ownPane ? 0.55 : 0.2} />
      })}
      {ownPane && <line data-vol-divider="" x1="0" x2={W} y1={priceH + 4} y2={priceH + 4} stroke={cs.grid?.color || 'rgba(128,128,128,.3)'} />}
      {(type === 'line' || type === 'area') ? (
        <>
          {type === 'area' && <path d={`${line}L${W - step / 2},${priceH}L${step / 2},${priceH}Z`} fill={up} opacity="0.15" />}
          <path data-line="" d={line} fill="none" stroke={up} strokeWidth="2" />
        </>
      ) : bars.map((b, i) => {
        const x = i * step + step / 2
        const isUp = b.c < b.o
        const col = isUp ? up : down
        if (type === 'bars') {
          return (
            <g key={i} stroke={col}>
              <line x1={x} x2={x} y1={b.h} y2={b.l} />
              <line x1={x - step * 0.3} x2={x} y1={b.o} y2={b.o} />
              <line x1={x} x2={x + step * 0.3} y1={b.c} y2={b.c} />
            </g>
          )
        }
        return (
          <g key={i}>
            <line x1={x} x2={x} y1={b.h} y2={b.l} stroke={col} />
            <rect data-body="" x={x - step * 0.32} width={step * 0.64} y={Math.min(b.o, b.c)} height={Math.max(1, Math.abs(b.c - b.o))}
              fill={type === 'hollow' && isUp ? fill === 'url(#settings-preview-bg)' ? 'none' : (cs.background || 'none') : col} stroke={col} />
          </g>
        )
      })}
    </svg>
  )
}
