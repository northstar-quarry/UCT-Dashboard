// Lightweight Charts v5 SERIES primitive: prints the price at each notable swing
// high (above the bar) and swing low (below the bar), MarketSurge-style. Attached
// to the candle series so `attached({ chart, series })` provides priceToCoordinate;
// time→x comes from chart.timeScale(). Pivot points come from swingPivots.js.

const FONT_FAMILY = "'Instrument Sans', sans-serif"
const GAP = 10         // px gap between the wick tip and the label
const PAD_X = 3        // px horizontal padding inside the background box
const PAD_Y = 2        // px vertical padding inside the background box
const RADIUS = 3       // px corner radius of the background box

// Factory → { primitive, setPoints, setOptions }.
// opts: { enabled, points:[{time,price,type}], color, tintByType, upColor, downColor, bg, fontPx }
import { snapshotOf, sameSnapshot } from './optionsCovered'
export function createSwingLabelsPrimitive(initial) {
  let opts = {
    enabled: false,
    points: [],
    color: '#d4d0c4',
    tintByType: false,
    upColor: '#4ade80',
    downColor: '#f87171',
    showBg: true,
    bg: '#1a1c17',
    fontPx: 11,
    ...initial,
  }
  let chart = null
  let series = null
  let requestUpdate = null

  function colorFor(type) {
    if (!opts.tintByType) return opts.color
    return type === 'high' ? opts.upColor : opts.downColor
  }

  // Skip a label whose box intersects an already-drawn box (light de-clutter).
  function intersects(rect, drawn) {
    for (const d of drawn) {
      if (rect.x < d.x + d.w && rect.x + rect.w > d.x && rect.y < d.y + d.h && rect.y + rect.h > d.y) {
        return true
      }
    }
    return false
  }

  const paneView = {
    zOrder: () => 'top',
    renderer: () => ({
      draw: (target) => {
        if (!opts.enabled || !opts.points.length || !chart || !series) return
        const ts = chart.timeScale()
        target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
          ctx.save()
          ctx.font = `600 ${opts.fontPx}px ${FONT_FAMILY}`
          ctx.textAlign = 'center'
          const fh = opts.fontPx
          const drawn = []
          for (const p of opts.points) {
            const x = ts.timeToCoordinate(p.time)
            if (x == null || x < 0 || x > mediaSize.width) continue
            const y = series.priceToCoordinate(p.price)
            if (y == null || y < 0 || y > mediaSize.height) continue
            const label = Number(p.price).toFixed(2)
            const w = ctx.measureText(label).width
            const isHigh = p.type === 'high'
            const ty = isHigh ? y - GAP : y + GAP
            const boxY = isHigh ? ty - fh : ty
            const rect = { x: x - w / 2 - PAD_X, y: boxY - PAD_Y, w: w + PAD_X * 2, h: fh + PAD_Y * 2 }
            if (rect.x < 0 || rect.x + rect.w > mediaSize.width) continue
            if (intersects(rect, drawn)) continue
            drawn.push(rect)
            // Filled rounded background box (toggle via opts.showBg; user-colorable
            // via opts.bg, defaulting to the canvas color so it reads as a clean
            // readability plate over candles). When off, the price prints bare.
            if (opts.showBg) {
              ctx.fillStyle = opts.bg
              if (typeof ctx.roundRect === 'function') {
                ctx.beginPath()
                ctx.roundRect(rect.x, rect.y, rect.w, rect.h, RADIUS)
                ctx.fill()
              } else {
                ctx.fillRect(rect.x, rect.y, rect.w, rect.h)   // pre-roundRect fallback
              }
            }
            ctx.textBaseline = isHigh ? 'bottom' : 'top'
            ctx.fillStyle = colorFor(p.type)
            ctx.fillText(label, x, ty)
          }
          ctx.restore()
        })
      },
    }),
  }

  const primitive = {
    paneViews: () => [paneView],
    updateAllViews: () => {},
    attached: (param) => { chart = param.chart; series = param.series; requestUpdate = param.requestUpdate },
    detached: () => { chart = null; series = null; requestUpdate = null },
  }

  function redraw() { if (requestUpdate) requestUpdate() }
  const handed = {}
  let handedPoints

  return {
    primitive,
    setPoints(points) {
      const next = Array.isArray(points) ? points : []
      const snap = snapshotOf(next)
      if (handedPoints !== undefined && sameSnapshot(handedPoints, snap)) return   // the same points: no frame (see setOptions)
      handedPoints = snap
      opts.points = next; redraw()
    },
    // ⚡ (2026-12-02, rig 46990435020) a patch that changes no option asks for no frame: the chart hands its options here
    // on every pass, and `requestUpdate` invalidates the whole chart. Compared with a snapshot of what was last handed
    // per key (chart/optionsCovered.js), so a caller that mutates its object in place is still seen.
    setOptions(patch) {
      const ks = Object.keys(patch || {})
      if (ks.length && ks.every((k) => Object.prototype.hasOwnProperty.call(handed, k) && sameSnapshot(handed[k], snapshotOf(patch[k])))) return
      for (const k of ks) handed[k] = snapshotOf(patch[k])
      opts = { ...opts, ...patch }; redraw()
    },
  }
}
