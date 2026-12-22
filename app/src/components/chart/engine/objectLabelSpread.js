// app/src/components/chart/engine/objectLabelSpread.js
//
// ⭐⭐ (2026-12-12, lane V; A2m canary volatility_regime-004, multi_part-027) LABELS AT NEIGHBOURING BARS DO NOT LIE ON EACH OTHER.
// A JavaScript indicator's labels are placed at their bars by a writer who never sees the chart, so labels a few bars apart
// covered each other and the candles between them. The body moves on, away from its bar, past what is in the way; the pointer
// stays on the bar, joined to it. The newest label is placed first and moves least. ⛔ Nothing is hidden, shortened or moved
// sideways, and ⛔ never a Pine script's: its labels stand where TradingView stands them.
// Pure: boxes in, distances out.

const GAP = 2
/** Further than this from its bar a label no longer reads as that bar's: it keeps its own place instead. */
export const MOST_PX = 96

const across = (a, b) => a.x0 < b.x1 && a.x1 > b.x0
const meets = (a, b) => across(a, b) && a.y0 < b.y1 + GAP && a.y1 + GAP > b.y0

/** Going to the other side of its bar costs this much: a label stays on the side it was given unless that is clearly worse. */
const OTHER_SIDE_PX = 30

/**
 * @param boxes   `{x0, x1, y0, y1, dir, other?}` in the order drawn (oldest first); `dir` -1 a label above its bar, 1 below;
 *                `other` the `{y0, y1}` it would have on the bar's other side
 * @param blocks  `(box) => [{x0, x1, y0, y1}]`, the candles a box would stand over
 * @param top, height  where the labels' pane starts and ends: a label is not pushed out of it
 * @returns {{dy: number, flip: boolean}[]} how far each body moves down the screen (negative: up), and whether it changed side
 */
export function spreadLabels(boxes, { top = 0, height, blocks = () => [] }) {
  // ⛔ where an indicator uses both sides, the side says something (above in an uptrend, below in a downtrend): none changes it
  const oneSided = boxes.every((b) => b.dir === boxes[0].dir)
  const out = boxes.map(() => ({ dy: 0, flip: false }))
  const placed = []
  for (let i = boxes.length - 1; i >= 0; i -= 1) {
    const b = boxes[i]
    const walls = [...placed, ...blocks(b)]
    /** The first free place from `at`, stepping `dir` past whatever is in the way; null when none is near or on the plot. */
    const free = (at, dir) => {
      let dy = 0
      for (let n = 0; n <= walls.length; n += 1) {
        const now = { x0: b.x0, x1: b.x1, y0: at.y0 + dy, y1: at.y1 + dy }
        if (Math.abs(dy) > MOST_PX || now.y0 < top || now.y1 > height) return null
        const hit = walls.find((w) => meets(now, w))
        if (!hit) return { now, dy }
        dy = dir < 0 ? hit.y0 - GAP - at.y1 : hit.y1 + GAP - at.y0
      }
      return null
    }
    const here = free(b, b.dir)
    const there = oneSided && b.other && !(here && Math.abs(here.dy) <= OTHER_SIDE_PX) ? free(b.other, -b.dir) : null
    const flip = !!there && (!here || Math.abs(there.dy) + OTHER_SIDE_PX < Math.abs(here.dy))
    const took = flip ? there : here
    if (took) out[i] = { dy: took.dy, flip }
    placed.push(took ? took.now : { x0: b.x0, x1: b.x1, y0: b.y0, y1: b.y1 })
  }
  return out
}

/** Are this indicator's labels kept apart: a JavaScript indicator's, unless the member turned it off ("Label spacing"). */
export const labelSpacingOn = (def, inst) => !!(def && def.compute && def.compute.kind === 'script')
  && !(inst && inst.presentation && inst.presentation.labelSpacing === false)

// ⭐⭐ (2026-12-19, dev ask M035: "unrequested stage-change labels ... one is cut off at the left edge") ... AND A LABEL IS NOT
// CUT AT THE PLOT'S LEFT EDGE. The one move sideways there is: a label whose bar is in view and whose box would start left
// of the plot starts at the plot's edge instead, whole. ⛔ Not one whose bar is off the plot (the member scrolled it away:
// it leaves with its bar), and, as above, never a Pine script's.
/** px between the plot's left edge and a label moved in from it. */
export const EDGE_PAD = 2

/** How far right a label moves to start inside the plot: 0 where it already does, or where its bar is not in view.
 *  @param x0      where its box starts   @param anchorX  its bar   @param left, right  the plot */
export function leftEdgeShift({ x0, anchorX, left = 0, right = Infinity, pad = EDGE_PAD }) {
  if (!Number.isFinite(x0) || !Number.isFinite(anchorX) || anchorX < left || anchorX > right) return 0
  return x0 < left ? left + pad - x0 : 0
}

/** The same up and down, for texts that share one point: how far they move, together, so that the pane cuts none of them.
 *  0 where it cuts none, or where their point is not in the pane (it was panned or zoomed away, and they leave with it).
 *  Taller than the pane, they start at its top.
 *  @param y0, y1  where the texts start and end   @param anchorY  their point   @param top, bottom  the pane */
export function paneEdgeShift({ y0, y1, anchorY, top, bottom, pad = EDGE_PAD }) {
  if (!Number.isFinite(y0) || !Number.isFinite(y1) || !(anchorY >= top && anchorY <= bottom)) return 0
  const up = y1 > bottom ? bottom - pad - y1 : 0
  return y0 + up < top ? top + pad - y0 : up
}
