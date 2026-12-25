// Where the trades behind a figure open on a board: over the page, not inside the card that would cut them off.
const GAP = 4
const MARGIN = 8
const LEAST_H = 120
const FLOAT_W = 400
export const FLOAT_MAX_H = 420
/** Where the floating panel stands in a window `vw` by `vh`: its left edge at the mark's, under it when there is room for
 *  the whole panel or more room than over it, else over it; always whole inside the window. Pure. */
export function floatPosition(mark, vw, vh, panelW = FLOAT_W) {
  const width = Math.min(panelW, Math.max(0, vw - MARGIN * 2))
  const left = Math.round(Math.max(MARGIN, Math.min(mark.left, vw - MARGIN - width)))
  const below = vh - mark.bottom - GAP - MARGIN
  const above = mark.top - GAP - MARGIN
  const under = below >= FLOAT_MAX_H || below >= above
  const maxHeight = Math.round(Math.max(LEAST_H, Math.min(FLOAT_MAX_H, under ? below : above)))
  // a mark taller than the window, or scrolled out of it: the panel stays in view
  return under ? { left, top: Math.round(Math.max(MARGIN, Math.min(mark.bottom + GAP, vh - MARGIN - maxHeight))), width, maxHeight }
    : { left, bottom: Math.round(Math.max(MARGIN, Math.min(vh - mark.top + GAP, vh - MARGIN - maxHeight))), width, maxHeight, above: true }
}
