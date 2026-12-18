// app/src/components/chart/legend/legendHoverPeek.js
//
// ─── 'HOLD' LEGEND: HOVERING THE LEGEND'S CORNER ALSO REVEALS IT ────────────
//
// Member feedback (Manrav, #ideas, 2026-12-17): with the legend on "hold", the
// indicator rows' gear / eye / ⋯ buttons are unreachable. The legend only exists
// while the mouse button is DOWN, and a held button cannot click a gear.
//
// THE RULE: in 'hold' mode the legend ALSO shows while a mouse rests over the
// area the legend occupies. Press-and-hold still peeks from anywhere on the chart;
// moving onto the legend's corner keeps it up long enough to reach its controls.
//
// The zone is the legend's own rectangle the last time it was drawn (so it grows
// and shrinks with the member's indicator list), padded a little; before it has
// ever been drawn, a default top-left block of the price pane stands in.
//
// ⛔ MOUSE / PEN ONLY. A touch has no resting pointer — hold already works there.
//
// No React and no DOM, so the decision runs in a plain unit test.

/** Slack around the legend's rectangle, so an edge row is not a knife's edge. */
export const LEGEND_ZONE_PAD = 10
/** How long the legend lingers after the pointer leaves the zone (a diagonal
 *  move from the zone onto a row's ⋯ must not drop it mid-flight). */
export const LEGEND_PEEK_LINGER_MS = 220
/** The stand-in zone before the legend has ever been drawn: top-left of the pane. */
export const DEFAULT_ZONE = Object.freeze({ width: 320, height: 220 })

/**
 * The zone, in the coordinate space of `origin` (the element the pointer events
 * are read against). `last` is the legend's last-drawn rect in that same space.
 */
export function legendZone(last, paneTop = 0) {
  if (last && last.width > 0 && last.height > 0) {
    return {
      left: last.left - LEGEND_ZONE_PAD,
      top: last.top - LEGEND_ZONE_PAD,
      right: last.left + last.width + LEGEND_ZONE_PAD,
      bottom: last.top + last.height + LEGEND_ZONE_PAD,
    }
  }
  return { left: 0, top: paneTop, right: DEFAULT_ZONE.width, bottom: paneTop + DEFAULT_ZONE.height }
}

export function inZone(zone, x, y) {
  return !!zone && x >= zone.left && x <= zone.right && y >= zone.top && y <= zone.bottom
}

/**
 * @param {object} env
 * @param {(on: boolean) => void} env.setPeek  show / hide the hover peek
 * @param {() => object|null} env.zone          the current zone (see `legendZone`)
 * @param {Function} [env.setTimer]
 * @param {Function} [env.clearTimer]
 */
export function createLegendHoverPeek(env) {
  const setTimer = env.setTimer || ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = env.clearTimer || ((id) => clearTimeout(id))
  let on = false
  let timer = null
  const cancel = () => { if (timer != null) { clearTimer(timer); timer = null } }
  const show = () => { cancel(); if (!on) { on = true; env.setPeek(true) } }
  const hideSoon = () => {
    if (!on || timer != null) return
    timer = setTimer(() => { timer = null; on = false; env.setPeek(false) }, LEGEND_PEEK_LINGER_MS)
  }
  return {
    /** A pointer moved; `x`/`y` in the zone's coordinate space. */
    move(e, x, y) {
      if (e && e.pointerType === 'touch') return
      if (inZone(env.zone(), x, y)) show()
      else hideSoon()
    },
    /** The pointer left the chart entirely. */
    leave() { hideSoon() },
    isOn() { return on },
    /** Mode change / unmount: drop the peek now, no linger. */
    reset() { cancel(); if (on) { on = false; env.setPeek(false) } },
  }
}
