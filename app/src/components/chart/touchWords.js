// ── TOUCH WORDS — a finger taps, a mouse clicks (top-tier audit ROUND-3 #7, lane CH) ──
//
// The phone and iPad charts are a release target for every change (CLAUDE.md "EVERY FEATURE REACHES MOBILE"), and
// a hint that says "Click the chart" on an iPhone reads as a desktop page squeezed onto a phone. These helpers pick
// the verb by the PRIMARY pointer (`(pointer: coarse)`: a phone, an iPad, the iOS / Android app), so a touch laptop
// with a mouse keeps "click" and an iPad keeps "tap" even with a keyboard case.
//
// Read at the moment the words render (a hint that appears when a mode is armed): no subscription, no render cost
// on a chart that never shows the hint. The media-query hook's first-paint staleness does not apply to a tap-armed
// hint.

/** True when the primary pointer is a finger (or stylus). Never throws; false without `matchMedia` (SSR, old jsdom). */
export function isCoarsePointer(win = typeof window === 'undefined' ? undefined : window) {
  try { return !!win?.matchMedia?.('(pointer: coarse)')?.matches } catch { return false }
}

/** True for a pointer event a finger or pen made (a missing pointerType is a mouse: old browsers, synthetic events). */
export const isTouchPointerEvent = (e) => !!(e && e.pointerType && e.pointerType !== 'mouse')

/** How far (CSS px) a finger may wander and still count as a tap, not a pan. */
export const TAP_SLOP_PX = 10

/** The verb for the device: 'tap' / 'click' (capitalised when `cap`). */
export function pressVerb(coarse, cap = false) {
  const w = coarse ? 'tap' : 'click'
  return cap ? w[0].toUpperCase() + w.slice(1) : w
}

/** The armed-mode hint under "Set replay cutoff" / "Highlight time period" on the chart. Pure. */
export function chartPickHint(kind, coarse) {
  if (kind === 'replay') return `${pressVerb(coarse, true)} the chart where price should cut off`
  // A finger drag pans the chart, so on touch the period is two taps: its first bar, then its last.
  return coarse ? 'Tap where the period starts, then tap where it ends' : 'Click, hold, and drag across the chart'
}
