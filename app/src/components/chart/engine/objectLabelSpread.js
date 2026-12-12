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

/**
 * @param boxes   `{x0, x1, y0, y1, dir}` in the order drawn (oldest first); `dir` -1 a label above its bar, 1 below
 * @param blocks  `(box) => [{x0, x1, y0, y1}]`, the candles a box would stand over
 * @param height  the plot's height: a label is not pushed out of it
 * @returns {number[]} how far each body moves down the screen (negative: up), 0 for one that stays
 */
export function spreadLabels(boxes, { height, blocks = () => [] }) {
  const out = boxes.map(() => 0)
  const placed = []
  for (let i = boxes.length - 1; i >= 0; i -= 1) {
    const b = boxes[i]
    const at = { ...b }
    const walls = [...placed, ...blocks(b)]
    let dy = 0
    for (let n = 0; n <= walls.length; n += 1) {
      const hit = walls.find((w) => meets(at, w))
      if (!hit) break
      dy = b.dir < 0 ? hit.y0 - GAP - b.y1 : hit.y1 + GAP - b.y0
      at.y0 = b.y0 + dy; at.y1 = b.y1 + dy
    }
    if (Math.abs(dy) > MOST_PX || at.y0 < 0 || at.y1 > height || walls.some((w) => meets(at, w))) { dy = 0; at.y0 = b.y0; at.y1 = b.y1 }
    out[i] = dy
    placed.push(at)
  }
  return out
}

/** Are this indicator's labels kept apart: a JavaScript indicator's, unless the member turned it off ("Label spacing"). */
export const labelSpacingOn = (def, inst) => !!(def && def.compute && def.compute.kind === 'script')
  && !(inst && inst.presentation && inst.presentation.labelSpacing === false)
