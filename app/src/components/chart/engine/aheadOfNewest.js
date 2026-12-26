// app/src/components/chart/engine/aheadOfNewest.js: engine 152
//
// ⭐⭐ THE PART OF A PLOT DRAWN PAST THE NEWEST BAR. Pine's `offset = N` with N above zero draws bar i's value at bar
// i + N, so the newest N values stand where the chart has no bar yet: an Ichimoku cloud's 26 bars ahead, a rainbow's
// projection. ⚰️ A chart series holds no point where there is no bar, so those values were dropped and a cloud stopped at
// the last candle (131 real scripts draw a plot ahead, 79 of them with a fill).
//
// ONE IDEA, READ BY EVERY LAYER: a column drawn ahead is N longer than the bars, and so is its list of times; an entry
// past the newest bar is `{ ahead: k, last }`, k bars after the time `last`. `xReader` places it a whole number of bar
// spacings right of the newest bar, which is where the chart's own time axis has no bar yet.
//
// ⛔ Nothing is computed here: the column, and everything that reads it (the scan, an alert, the legend), is untouched.

/** How far ahead anything is drawn, as Pine bounds a plot's own offset. */
export const AHEAD_BARS_MAX = 500

export const isAhead = (t) => !!t && typeof t === 'object' && Number.isInteger(t.ahead)

/** How many bars past the newest one a plot shifted `d` bars reaches (0 for a shift back, or none). */
export const aheadBarsOf = (d) => (Number.isInteger(d) && d > 0 ? Math.min(d, AHEAD_BARS_MAX) : 0)

const _times = new WeakMap()
/** The bars' times with `d` more after them. One array per (times, d), so a layer sees the same list while nothing moved. */
export function timesAhead(times, d) {
  const n = times ? times.length : 0
  if (!aheadBarsOf(d) || !n) return times
  let byShift = _times.get(times)
  if (!byShift) { byShift = new Map(); _times.set(times, byShift) }
  let out = byShift.get(d)
  if (!out) {
    out = Array.from(times)
    const last = times[n - 1]
    for (let k = 1; k <= aheadBarsOf(d); k += 1) out.push({ ahead: k, last })
    byShift.set(d, out)
  }
  return out
}

const _columns = new WeakMap()
/** `column` as it is drawn `d` bars later (earlier below zero) on `m` places, the ones past the newest bar included: NaN
 *  (null in a list of colours) wherever no value stands. */
export function columnTo(column, d, m) {
  if (!column || typeof column.length !== 'number') return column
  let byPlace = _columns.get(column)
  if (!byPlace) { byPlace = new Map(); _columns.set(column, byPlace) }
  const key = `${d}|${m}`
  let out = byPlace.get(key)
  if (!out) {
    const n = column.length
    const numeric = column instanceof Float64Array || column instanceof Float32Array
    out = numeric ? new Float64Array(m).fill(NaN) : new Array(m).fill(null)
    for (let j = Math.max(0, d); j < m && j - d < n; j += 1) out[j] = column[j - d]
    byPlace.set(key, out)
  }
  return out
}

/** The parts of a band between two plots: each edge where its own plot is drawn, and the colours with the edge that stops
 *  first, whichever is written first (hist-check-472: 0 with 5, 5 with 0, 10 with 5, 5 with 10, 0 with -4, -4 with 0, each
 *  band's last bar in the newest bar's colour). Past the newest bar as far as both edges reach. */
export function bandAhead({ upper, lower, colors, times, own, other }) {
  const n = times ? times.length : 0
  const least = Math.min(own, other)
  const m = n + aheadBarsOf(least)
  const at = (column, d) => (d === 0 && m === n ? column : columnTo(column, d, m))
  return { upper: at(upper, own), lower: at(lower, other), colors: at(colors, least), times: timesAhead(times, m - n) }
}

/** Time -> x, for a bar's own time and for an entry past the newest bar. */
export function xReader(ts) {
  const own = (t) => { try { return ts.timeToCoordinate(t) } catch { return null } }
  let spacing = null
  return (t) => {
    if (!isAhead(t)) return own(t)
    const x = own(t.last)
    if (spacing === null) { try { spacing = Number(ts.options().barSpacing) } catch { spacing = NaN } }
    return typeof x === 'number' && spacing > 0 ? x + t.ahead * spacing : null
  }
}

/** By lightweight-charts' own `LineStyle` numbers: solid, dotted, dashed, large dashed, sparse dotted; then the two of `tvDashes.js`. */
const DASH = Object.freeze([null, [1, 1], [2, 2], [6, 6], [1, 4], [5, 6], [1, 3]])

/**
 * Paint a line's points from the newest bar on. @param pts `[{ x, y, color }]`, `y` null on a bar without a value
 * @param o `{ kind: 'line' | 'step' | 'dots', color, width, breaks, lineStyle }`
 * The first point stands ON the newest bar: the series drew it, and the path starts from it. A stretch into a bar is that
 * bar's colour, as the series' own is.
 */
export function paintAhead(ctx, pts, o) {
  const width = Math.max(1, Number(o.width) || 1)
  ctx.save()
  if (o.kind === 'dots') {
    pts.forEach((p, i) => {
      if (i === 0 || p.y === null || p.x === null) return
      ctx.fillStyle = p.color || o.color
      ctx.beginPath(); ctx.arc(p.x, p.y, width, 0, Math.PI * 2); ctx.fill()
    })
    ctx.restore()
    return
  }
  ctx.lineWidth = width
  ctx.lineJoin = 'round'
  const dash = DASH[o.lineStyle]
  if (dash && ctx.setLineDash) ctx.setLineDash(dash.map((d) => d * width))
  let prev = null
  let pen = null   // the colour of the path being drawn
  for (const p of pts) {
    if (p.x === null || p.y === null) { if (o.breaks) prev = null; continue }
    if (prev) {
      const color = p.color || o.color
      if (pen !== color || prev.fresh) {
        if (pen !== null) ctx.stroke()
        pen = color
        ctx.strokeStyle = color
        ctx.beginPath()
        ctx.moveTo(prev.x, prev.y)
      }
      if (o.kind === 'step') ctx.lineTo(p.x, prev.y)
      ctx.lineTo(p.x, p.y)
    }
    prev = { x: p.x, y: p.y, fresh: !prev }
  }
  if (pen !== null) ctx.stroke()
  ctx.restore()
}

/** The series primitive. `setOptions({ points: [{ time, value, color }], kind, color, width, breaks, lineStyle })`, the
 *  first point the newest bar's own. */
export function createAheadPrimitive() {
  let opts = { points: [], kind: 'line', color: '#2962FF', width: 1 }
  let series = null, chart = null, requestUpdate = null
  const live = () => !!series && !!chart && opts.points.length > 1
  const paneView = {
    zOrder: () => 'normal',
    renderer: () => ({
      draw: (target) => {
        if (!live()) return
        const xOf = xReader(chart.timeScale())
        target.useMediaCoordinateSpace(({ context }) => {
          paintAhead(context, opts.points.map((p) => {
            const x = xOf(p.time)
            let y = null
            if (Number.isFinite(p.value)) { try { y = series.priceToCoordinate(p.value) } catch { y = null } }
            return { x: Number.isFinite(x) ? x : null, y: Number.isFinite(y) ? y : null, color: p.color }
          }), opts)
        })
      },
    }),
  }
  return {
    primitive: {
      paneViews: () => [paneView],
      updateAllViews: () => {},
      // the price scale fits what is drawn ahead as it fits the line: the values standing inside the visible range
      autoscaleInfo: (from, to) => {
        if (!live()) return null
        let last = null
        try {
          const ts = chart.timeScale()
          last = ts.coordinateToLogical(ts.timeToCoordinate(opts.points[0].time))
        } catch { last = null }
        if (last === null || !Number.isFinite(last)) return null
        let min = Infinity, max = -Infinity
        opts.points.forEach((p, k) => {
          if (k === 0 || !Number.isFinite(p.value) || last + k < from || last + k > to) return
          if (p.value < min) min = p.value
          if (p.value > max) max = p.value
        })
        return max >= min ? { priceRange: { minValue: min, maxValue: max } } : null
      },
      attached: (param) => { series = param.series || null; chart = param.chart || null; requestUpdate = param.requestUpdate || null },
      detached: () => { series = null; chart = null; requestUpdate = null },
    },
    setOptions(next) { opts = { ...opts, ...next }; if (requestUpdate) requestUpdate() },
    get options() { return opts },
  }
}
