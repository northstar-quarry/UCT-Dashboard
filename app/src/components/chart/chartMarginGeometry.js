// Pure geometry for ChartMarginHandles.jsx (TC2000-style margins, owner 12-01). Separate so the component file
// exports only the component (fast refresh).
import { VERT_MARGIN_MAX, RIGHT_MARGIN_MAX } from './chartViewOptions'

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
// The candles keep at least this share of the pane whatever the two margins add to.
const MIN_BAND = 0.1

/** Pure: the price pane's vertical margin fraction for a pointer at `y` (px from the pane top), or null. */
export function marginFromPointer(which, y, paneH, other) {
  if (!(paneH > 0) || !Number.isFinite(y)) return null
  const max = Math.min(VERT_MARGIN_MAX / 100, 1 - MIN_BAND - (other || 0))
  const raw = which === 'top' ? y / paneH : 1 - y / paneH
  return clamp(raw, 0, Math.max(0, max))
}

/** Pure: the right gap in whole bars for a pointer at `x` (px from the plot's left edge), or null. */
export function gapFromPointer(x, plotW, barSpacing) {
  if (!(plotW > 0) || !(barSpacing > 0) || !Number.isFinite(x)) return null
  return clamp(Math.round((plotW - x) / barSpacing - 0.5), 0, RIGHT_MARGIN_MAX)
}
