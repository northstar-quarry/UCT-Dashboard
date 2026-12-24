// app/src/components/chart/engine/pointInkPrimitive.js: engine 152
//
// ⭐⭐ THE INK OF THREE PINE PLOT STYLES LIGHTWEIGHT-CHARTS HAS NO SERIES FOR: the cross, the step line whose steps fall
// BETWEEN bars, and the step line with diamonds (and `join`, the thin line through circles or crosses).
// ⚰️ `plot.style_cross` (89 real scripts), `style_steplinebr` and `style_stepline_diamond` were each drawn as a plain line,
// and nothing said so; `style_stepline` stepped AT each bar, half a bar to the right of TradingView's.
//
// Read from TradingView's own canvas (hist-check-461, NYSE:RDDT 1D, 24 px a bar):
//   cross          a plus 3 x linewidth across with arms linewidth thick (3, 6, 9, 12 px at widths 1 to 4), centred on the value
//   step line      each value spans its own bar, half a bar either side: the level changes half way between two bars, and a
//                  value after a gap is reached half a bar before it; `steplinebr` ends half a bar after its last value
//   diamond        stands where a value's step begins, not on the bar: 1.75 x linewidth + 3 px from centre to tip, over a
//                  halo of the same colour at 15 percent, 4.5 x linewidth + 8 px from centre to tip
//   join           a 1 px line from value to value, broken where a bar has none
//
// ⛔ It draws the very points the series was handed (`{time, value, color}`) and changes none of them.

const DASH = Object.freeze({ dotted: [1, 1], dashed: [2, 2], largeDashed: [6, 6], sparseDotted: [1, 4] })
export const HALO_ALPHA = 0.15
export const diamondReach = (width) => 1.75 * width + 3
export const haloReach = (width) => 4.5 * width + 8

/** Which of the three a plot asks for, or null: the one question the pool (is the series' own ink off) and the binder (is
 *  the layer on) both ask. A member's restyle to another shape answers it again from the shape they chose. */
export function pointInkOf(plot) {
  if (!plot || plot.levelOnly === true || plot.readingOnly === true) return null
  if (plot.style === 'stepline') return plot.stepAt === 'mid' ? (plot.dot === 'diamond' ? 'diamond' : 'step') : null
  if (plot.style !== 'markers' || (plot.marker && typeof plot.marker === 'object')) return null
  return plot.dot === 'cross' ? 'cross' : plot.join === true ? 'join' : null
}

export const POINT_INK_FIELDS = Object.freeze(['dot', 'stepAt', 'join'])
/** The three fields a row carries for it, on the shape that draws each (a row restyled since drops what no longer fits). */
export function pointInkFieldsOf(row, style) {
  const r = row || {}
  return style === 'markers' ? { ...(r.dot === 'cross' && !r.marker ? { dot: 'cross' } : {}), ...(r.join === true && !r.marker ? { join: true } : {}) }
    : style === 'stepline' ? { ...(r.dot === 'diamond' ? { dot: 'diamond' } : {}), ...(r.stepAt === 'mid' ? { stepAt: 'mid' } : {}) } : {}
}

/** The points on screen (and one either side) as `{ i, x, y, color }`; a blank bar is `{ i, x, y: null }`. */
export function inkPoints(points, m) {
  const n = Array.isArray(points) ? points.length : 0
  const xAt = (i) => { const x = m.timeToX(points[i].time); return Number.isFinite(x) ? x : null }
  const w = Number.isFinite(m.width) ? m.width : Infinity
  const first = (past) => { let a = 0, b = n; while (a < b) { const mid = (a + b) >> 1, x = xAt(mid); if (x === null || !past(x)) a = mid + 1; else b = mid } return a }
  // a step line joins the last value before the screen to the first on it, however wide the gap
  let lo = Math.max(0, first((x) => x >= 0) - 1), hi = Math.min(n, first((x) => x > w) + 1)
  while (lo > 0 && !Number.isFinite(points[lo].value)) lo -= 1
  while (hi < n && !Number.isFinite(points[hi - 1].value)) hi += 1
  const out = []
  for (let i = lo; i < hi; i += 1) {
    const x = xAt(i)
    if (x === null) continue
    const y = Number.isFinite(points[i].value) ? m.priceToY(points[i].value) : null
    out.push({ i, x, y: Number.isFinite(y) ? y : null, color: points[i].color })
  }
  return out
}

function diamond(ctx, x, y, reach) {
  ctx.beginPath(); ctx.moveTo(x, y - reach); ctx.lineTo(x + reach, y); ctx.lineTo(x, y + reach); ctx.lineTo(x - reach, y); ctx.closePath(); ctx.fill()
}

/** Paint one plot's points. @param o `{ ink, color, width, breaks, join, lineStyle, spacing, ratio }` (px a bar; device pixels a px) */
export function paintPointInk(ctx, pts, o) {
  const width = Math.max(1, Number(o.width) || 1), half = (Number(o.spacing) || 0) / 2
  const live = pts.filter((p) => p.y !== null)
  if (!live.length) return
  ctx.save()
  // whole device pixels, as the chart's own lines stand on them: a plus or a step off the grid is a grey smear
  const ratio = Number(o.ratio) > 0 ? Number(o.ratio) : 1
  const snap = (v) => Math.round(v * ratio) / ratio
  const mid = Math.round(width * ratio) % 2 ? 0.5 / ratio : 0
  const rect = (x, y, w, h) => ctx.fillRect(snap(x), snap(y), w, h)
  const line = (x0, y0, x1, y1, color, w) => { ctx.strokeStyle = color; ctx.lineWidth = w; ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke() }
  if (o.ink === 'cross' || o.ink === 'join') {
    if (o.join) for (let k = 1; k < live.length; k += 1) {
      const a = live[k - 1], b = live[k]
      if (b.i === a.i + 1) line(a.x, a.y, b.x, b.y, b.color || o.color, 1)
    }
    if (o.ink === 'cross') for (const p of live) {
      ctx.fillStyle = p.color || o.color
      const x = snap(p.x - 1.5 * width), y = snap(p.y - 1.5 * width)
      rect(x, y + width, 3 * width, width)
      rect(x + width, y, width, 3 * width)
    }
    ctx.restore()
    return
  }
  if (o.ink === 'diamond') {
    ctx.globalAlpha = HALO_ALPHA
    for (const p of live) { ctx.fillStyle = p.color || o.color; diamond(ctx, p.x - half, p.y, haloReach(width)) }
    ctx.globalAlpha = 1
  }
  const dash = DASH[o.lineStyle]
  if (dash && ctx.setLineDash) ctx.setLineDash(dash.map((d) => d * width))
  const at = (v) => snap(v) + mid
  live.forEach((p, k) => {
    const color = p.color || o.color
    const prev = live[k - 1], next = live[k + 1]
    const cut = (a, b) => !a || !b || (o.breaks && b.i !== a.i + 1)
    if (!cut(prev, p)) line(at(p.x - half), at(prev.y), at(p.x - half), at(p.y), color, width)
    line(at(p.x - half), at(p.y), at(cut(p, next) ? p.x + half : next.x - half), at(p.y), color, width)
  })
  if (dash && ctx.setLineDash) ctx.setLineDash([])
  if (o.ink === 'diamond') for (const p of live) { ctx.fillStyle = p.color || o.color; diamond(ctx, p.x - half, p.y, diamondReach(width)) }
  ctx.restore()
}

/** The series primitive. `setOptions({ points, ink, color, width, breaks, join, lineStyle })`. */
export function createPointInkPrimitive() {
  let opts = { points: [], ink: null, color: '#2962FF', width: 1 }
  let series = null, chart = null, requestUpdate = null
  const paneView = {
    zOrder: () => 'normal',
    renderer: () => ({
      draw: (target) => {
        if (!series || !chart || !opts.ink || !opts.points.length) return
        const ts = chart.timeScale()
        target.useMediaCoordinateSpace(({ context, mediaSize }) => {
          let spacing = 0
          try { spacing = ts.options().barSpacing } catch { spacing = 0 }
          paintPointInk(context, inkPoints(opts.points, {
            timeToX: (t) => { try { return ts.timeToCoordinate(t) } catch { return null } },
            priceToY: (p) => { try { return series.priceToCoordinate(p) } catch { return null } },
            width: mediaSize ? mediaSize.width : Infinity,
          }), { ...opts, spacing, ratio: globalThis.devicePixelRatio })
        })
      },
    }),
  }
  return {
    primitive: {
      paneViews: () => [paneView],
      updateAllViews: () => {},
      attached: (param) => { series = param.series || null; chart = param.chart || null; requestUpdate = param.requestUpdate || null },
      detached: () => { series = null; chart = null; requestUpdate = null },
    },
    setOptions(next) { opts = { ...opts, ...next }; if (requestUpdate) requestUpdate() },
    get options() { return opts },
  }
}
