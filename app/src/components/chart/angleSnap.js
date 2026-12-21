// 45° snap for line drawings (Lane Y5 / continuity analysis X9, TradingView's touch "45° snap" button).
//
// A keyboard member holds Shift; a touch member has no Shift, so the drawing bar carries a toggle. Both
// snap the SECOND point of a line tool (and a dragged end of one) so the segment from its other end sits at
// 0°, 45°, 90°, 135°... ON SCREEN (pixels), the angle a member sees, never a price/time ratio.

/** Tools whose two points are a line's two ends. */
export const ANGLE_SNAP_TOOLS = Object.freeze(new Set(['trendline', 'ray', 'extended', 'arrow']))

export const ANGLE_SNAP_KEY = 'uct.chart.angleSnap45.v1'

export function readAngleSnap(storage = globalThis.localStorage) {
  try { return storage?.getItem(ANGLE_SNAP_KEY) === '1' } catch { return false }
}
export function saveAngleSnap(on, storage = globalThis.localStorage) {
  try { storage?.setItem(ANGLE_SNAP_KEY, on ? '1' : '0') } catch { /* storage off: this session only */ }
}

/**
 * The pixel the free end should take: (bx, by) projected onto the nearest 45° ray from (ax, ay).
 * Returns { x, y, dir } where dir is 0..7 (multiples of 45°, screen y pointing DOWN).
 */
export function snapAngle45(ax, ay, bx, by) {
  const dx = bx - ax
  const dy = by - ay
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return { x: bx, y: by, dir: 0 }
  const step = Math.PI / 4
  const k = Math.round(Math.atan2(dy, dx) / step)
  const ang = k * step
  const ux = Math.round(Math.cos(ang) * 1e9) / 1e9
  const uy = Math.round(Math.sin(ang) * 1e9) / 1e9
  const len = dx * ux + dy * uy             // projection keeps the finger's reach along the snapped ray
  return { x: ax + ux * len, y: ay + uy * len, dir: ((k % 8) + 8) % 8 }
}
