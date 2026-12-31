// The size of the event badges on a chart (earnings E, splits S, dividends D, IPO, the next-earnings chip), by the size of
// the price pane they sit in (owner 2026-12-22: "I want [them] to be scaled to size properly"). They were one fixed size, made
// for the main chart, so on a grid card they covered candles. Full size from the area of a normal single chart up, then
// smaller with the pane's area, never under a readable letter.
const FULL_AREA = 720 * 400
export const BADGE_SCALE_MIN = 0.64
// The badge itself at full size, and the row it stands in at the bottom of the price pane.
export const BADGE_FONT_PX = 11
export const BADGE_PAD_Y = 3
export const BADGE_ROW_BOTTOM = 6

export function badgeScale(paneW, paneH) {
  const area = Number(paneW) * Number(paneH)
  if (!Number.isFinite(area) || area <= 0) return 1
  return Math.min(1, Math.max(BADGE_SCALE_MIN, Math.sqrt(area / FULL_AREA)))
}

/** The height the badges' row takes at the bottom of the price pane. What stands over it (the range buttons) sits above. */
export const badgeRowPx = (paneW, paneH) => Math.ceil((BADGE_ROW_BOTTOM + BADGE_FONT_PX + 2 * BADGE_PAD_Y) * badgeScale(paneW, paneH))

/** The "S" and "D" pills until the member (or a chart made from a picture) picks `markers.splitColor` / `markers.dividendColor`. */
export const SPLIT_BADGE_COLOR = '#f59e0b'
export const DIVIDEND_BADGE_COLOR = '#3b82f6'
