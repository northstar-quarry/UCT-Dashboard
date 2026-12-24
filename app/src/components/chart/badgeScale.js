// The size of the event badges on a chart (earnings E, splits S, dividends D, IPO, the next-earnings chip), by the size of
// the price pane they sit in (owner 2026-12-22: "I want [them] to be scaled to size properly"). They were one fixed size, made
// for the main chart, so on a grid card they covered candles. Full size from the area of a normal single chart up, then
// smaller with the pane's area, never under a readable letter.
const FULL_AREA = 720 * 400
export const BADGE_SCALE_MIN = 0.64

export function badgeScale(paneW, paneH) {
  const area = Number(paneW) * Number(paneH)
  if (!Number.isFinite(area) || area <= 0) return 1
  return Math.min(1, Math.max(BADGE_SCALE_MIN, Math.sqrt(area / FULL_AREA)))
}
