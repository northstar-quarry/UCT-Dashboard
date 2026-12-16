// app/src/components/chart/engine/objectTableCorner.js
//
// ⭐⭐ (2026-12-12, lane V) WHERE A TABLE GOES WHEN NOBODY SAID. A table over the top right hides the newest bars on any chart
// that is rising, and those are the ones being read. A table whose position is `auto` takes the corner of its pane that hides
// the fewest of the bars in view, the newest counting most; the legend, the pane's name row and the lookback buttons are
// obstacles. ⛔ A position a script, a conversation or the member named is never moved.
// Pure: the host hands in the marks (`objectTableMarks.js`), the layer hands in the table's measured size.

export const AUTO_POSITION = 'auto'
/** In the order a tie is settled: the corner readers expect first. The centres only when every corner costs more. */
const PLACES = Object.freeze([['top_right', 0], ['bottom_right', 0], ['bottom_left', 0], ['top_left', 0], ['top_center', 6], ['bottom_center', 6]])
/** Right after the indicator's own name, in a pane of its own: the table reads as part of its heading and hides old bars. */
export const BESIDE = 'top_beside'
const NEWEST = 8                  // the bars being read
const NEWEST_COST = 25
const OBSTACLE_COST = 400
/** A table moves only for a clear gain, so it does not hop while the chart is panned. */
const WORTH_MOVING = 8

const meets = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top

/** The box a `w` x `h` table takes at `place` inside `area` ({left, top, right, bottom}). */
export function boxAt(place, { w, h }, area, margin, beside = null) {
  if (place === BESIDE) return { left: beside, top: area.top + margin, right: beside + w, bottom: area.top + margin + h }
  const left = place.endsWith('left') ? area.left + margin : place.endsWith('right') ? area.right - margin - w
    : (area.left + area.right - w) / 2
  const top = place.startsWith('top') ? area.top + margin : area.bottom - margin - h
  return { left, top, right: left + w, bottom: top + h }
}

/** @param marks   `{x, top, bottom}` of each bar in view, oldest first (in the pane's own pixels)
 *  @param avoid   the chrome's boxes
 *  @param beside  where the indicator's name ends in a pane of its own, or null
 *  @param current where it is now, or null */
export function cornerFor({ size, area, marks = [], avoid = [], beside = null, current = null, margin = 8 }) {
  const firstNew = marks.length - NEWEST
  const cost = (place, extra) => {
    const b = boxAt(place, size, area, margin, beside)
    let n = extra
    for (const o of avoid) if (meets(b, o)) n += OBSTACLE_COST
    marks.forEach((m, i) => {
      if (m.x >= b.left && m.x <= b.right && m.bottom >= b.top && m.top <= b.bottom) n += i >= firstNew ? NEWEST_COST : 0.4 + 0.6 * (i / marks.length)
    })
    return n
  }
  const places = beside !== null && beside + size.w <= area.right ? [...PLACES, [BESIDE, 2]] : PLACES
  const scored = places.map(([p, extra]) => [p, cost(p, extra)])
  const best = scored.reduce((a, b) => (b[1] < a[1] ? b : a))
  const now = scored.find(([p]) => p === current)
  // (2026-12-16) a table sitting on bars moves to a place that hides nothing at all, however small the gain: it was
  // placed before the view settled (the bars loaded, the scale fitted), and it stayed over the candles beside an empty corner
  const clear = best[1] === 0 && now && now[1] > 0
  return now && !clear && now[1] - best[1] < WORTH_MOVING ? current : best[0]
}
