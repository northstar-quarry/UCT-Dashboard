// app/src/components/chart/engine/drawingAnchor.js
//
// ⭐⭐ (2026-12-12, lane V; style_heavy-028) A PANE THAT HOLDS ONLY DRAWINGS HAS A PRICE SCALE OF ITS OWN.
// ⚰️ A script that draws 300 RSI segments with `bar.line` and plots nothing had an EMPTY pane: the chart gives a pane a scale
// only from a series, there was none, and its drawings were placed by the candles' scale, off the pane. Its guide levels
// (70 / 30) hang on a series too, so they were missing with it.
// So such an indicator keeps one series that draws nothing. Its scale fits the drawings in view, as a plotted line's scale
// fits the line: it follows a pan and a zoom, a member's own drag of the axis is left alone, and a live bar moves it only
// when a drawing really leaves the range. An indicator with a plotted series never gets one.
// The binder owns them (`binder.js::syncDrawingAnchors`) and makes the series: this holds what they are told and when.

/** One value is a range the chart cannot show: a little room around it. */
const roomy = ({ min, max }) => (min === max ? { min: min - (Math.abs(min) * 0.01 || 1), max: max + (Math.abs(max) * 0.01 || 1) } : { min, max })

/**
 * The lowest and highest value of the drawings in view, or null when there is none. What stands on the price chart
 * (`overlay`) and a label with no price of its own are not in this pane's range.
 * @param toX  `(time) => pixel|null`
 */
export function drawingsRange(state, toX, width) {
  if (!state) return null
  let min = Infinity
  let max = -Infinity
  const take = (xs, ys, left = false, right = false) => {
    const at = xs.map(toX).filter((x) => x !== null && Number.isFinite(x))
    if (!at.length || (Math.max(...at) < 0 && !right) || (Math.min(...at) > width && !left)) return
    for (const y of ys) if (Number.isFinite(y)) { if (y < min) min = y; if (y > max) max = y }
  }
  const reach = (o, side) => o.extend === side || o.extend === 'both'
  for (const o of state.lines || []) if (!o.overlay) take([o.x1, o.x2], [o.y1, o.y2], reach(o, 'left'), reach(o, 'right'))
  for (const o of state.boxes || []) if (!o.overlay) take([o.left, o.right], [o.top, o.bottom], reach(o, 'left'), reach(o, 'right'))
  for (const o of state.labels || []) if (!o.overlay && o.y !== null) take([o.x], [o.y])
  for (const o of state.polylines || []) if (!o.overlay) take((o.points || []).map((p) => p.x), (o.points || []).map((p) => p.y))
  return min <= max ? roomy({ min, max }) : null
}

/** Does this picture stand on a pane's scale at all? (A dashboard's tables do not.) */
export const needsScale = (state) => !!state && ['lines', 'boxes', 'labels', 'polylines']
  .some((k) => (state[k] || []).some((o) => !o.overlay && (k !== 'labels' || o.y !== null)))

/** The options of a series that draws nothing and whose scale is `rangeOf`'s. */
export const anchorOptions = (rangeOf, scaleId) => ({
  color: 'rgba(0, 0, 0, 0)', lineVisible: false, pointMarkersVisible: false, crosshairMarkerVisible: false,
  lastValueVisible: false, priceLineVisible: false, priceScaleId: scaleId || 'right',
  autoscaleInfoProvider: () => {
    const r = rangeOf()
    return r ? { priceRange: { minValue: r.min, maxValue: r.max } } : null
  },
})
