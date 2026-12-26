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
// …and of two more, whose series Lightweight Charts draws another way (hist-check-479 to 488, NYSE:RDDT 1D, 5, 14 and 30 px a bar):
//   sticks         `plot.style_histogram`: a bar `linewidth` px wide whatever the zoom, from `histbase` to the value, in the
//                  bar's own colour (`plot.style_columns` is the wide one). ⚰️ Both were drawn as columns.
//   area           `plot.style_area`: ONE flat colour, its own transparency and no fading, from the line to `histbase`, with
//                  the line over it; each stretch takes the colour of the bar it runs into. `style_areabr` stops at a gap.
//                  ⚰️ It was drawn as a fading tint down to the bottom of the pane, whatever `histbase` said.
//   Both bring `histbase` into the scale (`pool.js`); an area with breaks does not (hist-check-482).
//
// ⛔ It draws the very points the series was handed (`{time, value, color}`) and changes none of them.

import { xReader } from './aheadOfNewest'

/** (only a Pine script's plot is drawn here: its dashes are TradingView's, `tvDashes.js`) */
const DASH = Object.freeze({ dotted: [1, 3], dashed: [5, 6], largeDashed: [6, 6], sparseDotted: [1, 4] })
export const HALO_ALPHA = 0.15
export const diamondReach = (width) => 1.75 * width + 3
export const haloReach = (width) => 4.5 * width + 8

/** Which of them a plot asks for, or null: the one question the pool (is the series' own ink off) and the binder (is
 *  the layer on) both ask. A member's restyle to another shape answers it again from the shape they chose. */
export function pointInkOf(plot) {
  if (!plot || plot.levelOnly === true || plot.readingOnly === true) return null
  if (plot.style === 'histogram') return plot.bars === 'width' ? 'sticks' : null
  if (plot.style === 'area') return plot.fillTo === 'base' ? 'area' : null
  if (plot.style === 'stepline') return plot.stepAt === 'mid' ? (plot.dot === 'diamond' ? 'diamond' : 'step') : null
  if (plot.style !== 'markers' || (plot.marker && typeof plot.marker === 'object')) return null
  return plot.dot === 'cross' ? 'cross' : plot.join === true ? 'join' : null
}

/** Where the sticks grow from and an area is filled to, and whether it counts in the scale. */
export const inkBaseOf = (plot) => (plot && Number.isFinite(plot.base) ? plot.base : 0)
export const inkScalesBase = (plot) => { const ink = pointInkOf(plot); return ink === 'sticks' || (ink === 'area' && plot.sparse !== true) }

export const POINT_INK_FIELDS = Object.freeze(['dot', 'stepAt', 'join', 'bars', 'fillTo'])
/** The fields a row carries for it, on the shape that draws each (a row restyled since drops what no longer fits). */
export function pointInkFieldsOf(row, style) {
  const r = row || {}
  return style === 'markers' ? { ...(r.dot === 'cross' && !r.marker ? { dot: 'cross' } : {}), ...(r.join === true && !r.marker ? { join: true } : {}) }
    : style === 'stepline' ? { ...(r.dot === 'diamond' ? { dot: 'diamond' } : {}), ...(r.stepAt === 'mid' ? { stepAt: 'mid' } : {}) }
      : style === 'histogram' ? (r.bars === 'width' ? { bars: 'width' } : {})
        : style === 'area' ? (r.fillTo === 'base' ? { fillTo: 'base' } : {}) : {}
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
  if (o.ink === 'sticks' || o.ink === 'area') {
    if (!Number.isFinite(o.baseY)) { ctx.restore(); return }
    const base = snap(o.baseY)
    if (o.ink === 'sticks') {
      const w = Math.max(1, Math.round(width * ratio)) / ratio
      for (const p of live) {
        const y = snap(p.y)
        if (y === base) continue
        ctx.fillStyle = p.color || o.color
        ctx.fillRect(Math.round((p.x - w / 2) * ratio) / ratio, Math.min(y, base), w, Math.abs(base - y))
      }
      ctx.restore()
      return
    }
    ctx.lineWidth = width
    ctx.lineJoin = 'round'
    if (ctx.setLineDash) ctx.setLineDash((DASH[o.lineStyle] || []).map((d) => d * width))
    for (let k = 1; k < live.length;) {
      if (o.breaks && live[k].i !== live[k - 1].i + 1) { k += 1; continue }
      const color = live[k].color || o.color
      const run = [live[k - 1], live[k]]
      for (k += 1; k < live.length && (live[k].color || o.color) === color && !(o.breaks && live[k].i !== live[k - 1].i + 1); k += 1) run.push(live[k])
      // two colours meet on a whole pixel, or a pale seam stands between them
      const x = run.map((p, n) => (n === 0 || n === run.length - 1 ? snap(p.x) : p.x))
      ctx.fillStyle = color
      ctx.strokeStyle = color
      ctx.beginPath()
      ctx.moveTo(x[0], base)
      run.forEach((p, n) => ctx.lineTo(x[n], p.y))
      ctx.lineTo(x[x.length - 1], base)
      ctx.closePath()
      ctx.fill()
      ctx.beginPath()
      run.forEach((p, n) => (n ? ctx.lineTo(x[n], p.y) : ctx.moveTo(x[n], p.y)))
      ctx.stroke()
    }
    if (ctx.setLineDash) ctx.setLineDash([])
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

/** The series primitive. `setOptions({ points, ink, color, width, breaks, join, lineStyle, base })`. */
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
          let baseY = null
          if (Number.isFinite(opts.base)) { try { baseY = series.priceToCoordinate(opts.base) } catch { baseY = null } }
          paintPointInk(context, inkPoints(opts.points, {
            timeToX: xReader(ts),
            priceToY: (p) => { try { return series.priceToCoordinate(p) } catch { return null } },
            width: mediaSize ? mediaSize.width : Infinity,
          }), { ...opts, spacing, baseY, ratio: globalThis.devicePixelRatio })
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
