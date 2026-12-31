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

/** What an older label costs, beside the bars': words are read, so a few bars' worth. One at the newest bar costs what a newest bar does. */
const LABEL_COST = 4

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
 *                 (`spans`: the pieces of a bar several lines cross, each `{top, bottom}`)
 *  @param avoid   the chrome's boxes
 *  @param labels  the boxes of the indicator's own drawn labels
 *  @param beside  where the indicator's name ends in a pane of its own, or null
 *  @param current where it is now, or null */
export function cornerFor({ size, area, marks = [], avoid = [], labels = [], beside = null, current = null, margin = 8 }) {
  const firstNew = marks.length - NEWEST
  const newX = marks.length ? marks[Math.max(0, firstNew)].x : Infinity
  const cost = (place, extra) => {
    const b = boxAt(place, size, area, margin, beside)
    let n = extra
    for (const o of avoid) if (meets(b, o)) n += OBSTACLE_COST
    for (const l of labels) if (meets(b, l)) n += l.right >= newX ? NEWEST_COST : LABEL_COST
    marks.forEach((m, i) => {
      if (m.x >= b.left && m.x <= b.right && (m.spans || [m]).some((s) => s.bottom >= b.top && s.top <= b.bottom)) n += i >= firstNew ? NEWEST_COST : 0.4 + 0.6 * (i / marks.length)
    })
    return n
  }
  const places = beside !== null && beside + size.w <= area.right ? [...PLACES, [BESIDE, 2]] : PLACES
  const scored = places.map(([p, extra]) => [p, cost(p, extra)])
  const best = scored.reduce((a, b) => (b[1] < a[1] ? b : a))
  const now = scored.find(([p]) => p === current)
  // (2026-12-16) a table sitting on bars moves to a place that hides nothing at all, however small the gain: it was
  // placed before the view settled (the bars loaded, the scale fitted), and it stayed over the candles beside an empty corner
  // (2026-12-30) ...a centre too: what it hides is counted without the little a centre costs beside a corner, or a table
  // stayed over fifteen candles with the whole bottom centre empty
  const clear = now && cost(best[0], 0) === 0 && cost(now[0], 0) > 0
  return now && !clear && now[1] - best[1] < WORTH_MOVING ? current : best[0]
}

// ⭐⭐ (2026-12-19, dev asks M031, J028, M017: "a bottom-left table is drawn over the chart's own range buttons (3M/6M/YTD),
// so the label of its last row is overlapped") A NAMED TABLE KEEPS ITS CORNER AND STEPS CLEAR OF THE CHART'S OWN CONTROLS.
// ⛔ The rule above stands: it is never moved to another corner. It moves along the vertical axis only, away from its
// edge, just far enough to clear each of the chrome's boxes it would cover (a bottom table sits above the lookback
// buttons, a top one below the legend): never out of its pane, never more than that control's height and the margin.
/** px between a nudged table and the control it stepped clear of. */
const NUDGE_GAP = 4

/** @param place  the named position (`top_*` / `bottom_*`; a `middle_*` table is on no edge and is not nudged)
 *  @param avoid  the chrome's boxes, as `cornerFor` takes them
 *  @returns {{dx: 0, dy: number}} whole px; `dy` > 0 is down (a top table), < 0 is up (a bottom table) */
export function nudgeClear({ place, size, area, avoid = [], margin = 8, gap = NUDGE_GAP }) {
  const down = String(place || '').startsWith('top')
  const up = String(place || '').startsWith('bottom')
  if ((!down && !up) || !size || !(size.w > 0) || !(size.h > 0) || !area) return { dx: 0, dy: 0 }
  const at = boxAt(place, size, area, margin)
  const room = Math.max(0, down ? area.bottom - margin - at.bottom : at.top - area.top - margin)
  let far = 0
  for (let pass = 0; pass < avoid.length && far < room; pass += 1) {
    const now = { ...at, top: at.top + (down ? far : -far), bottom: at.bottom + (down ? far : -far) }
    const hit = avoid.find((r) => r && meets(now, r))
    if (!hit) break
    const need = down ? hit.bottom + gap - now.top : now.bottom - hit.top + gap
    const most = hit.bottom - hit.top + margin
    far += Math.min(need, most)
    if (need > most) break
  }
  const dy = Math.round(Math.min(far, room))
  return { dx: 0, dy: dy === 0 ? 0 : down ? dy : -dy }
}
