// GEX heatmap, strike x expiration.
//
// WHY. The bar chart sums every expiry together, so a level that is one 0DTE
// expiry and a level that repeats across months look identical. That is the
// difference between an artifact and a structural level, and it was invisible
// anywhere in the app. The matrix makes it the first thing you see.
//
// Pure: the scaling rule is testable without rendering.

/** Cells below this share of the strongest cell are drawn as empty. */
export const NOISE_FLOOR = 0.02

/**
 * Largest |value| in the matrix, which every cell is scaled against.
 * Returns 0 for an empty or all-null matrix, and callers must treat 0 as
 * "nothing to draw" rather than dividing by it.
 */
export function matrixAbsMax(cells) {
  if (!Array.isArray(cells)) return 0
  let m = 0
  for (const row of cells) {
    if (!Array.isArray(row)) continue
    for (const v of row) {
      if (typeof v !== 'number' || !isFinite(v)) continue
      const a = Math.abs(v)
      if (a > m) m = a
    }
  }
  return m
}

/**
 * Signed intensity in [-1, 1] for one cell.
 * null (no contracts at this strike/expiry) stays null, so the renderer can
 * show "nothing here" differently from "the gamma cancels out here" (0).
 */
export function cellIntensity(v, absMax) {
  if (typeof v !== 'number' || !isFinite(v)) return null
  if (!absMax || absMax <= 0) return 0
  const t = v / absMax
  if (Math.abs(t) < NOISE_FLOOR) return 0
  return t < -1 ? -1 : t > 1 ? 1 : t
}

/** Compact GEX for a cell tooltip: 1.2B, -340M, 5.1K. */
export function formatGexShort(v) {
  if (typeof v !== 'number' || !isFinite(v)) return '--'
  const a = Math.abs(v)
  const sign = v < 0 ? '-' : ''
  if (a >= 1e9) return sign + (a / 1e9).toFixed(a / 1e9 >= 10 ? 0 : 1) + 'B'
  if (a >= 1e6) return sign + (a / 1e6).toFixed(a / 1e6 >= 10 ? 0 : 1) + 'M'
  if (a >= 1e3) return sign + (a / 1e3).toFixed(a / 1e3 >= 10 ? 0 : 1) + 'K'
  return sign + a.toFixed(0)
}

/** "0DTE" / "3d" / "45d" for a column header. */
export function dteLabel(dte) {
  if (typeof dte !== 'number' || !isFinite(dte)) return ''
  if (dte <= 0) return '0DTE'
  return dte + 'd'
}

/** "Dec 28" from an ISO date, without constructing a Date (no timezone slip). */
export function expiryLabel(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''))
  if (!m) return String(iso || '')
  const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
  const mi = parseInt(m[2], 10) - 1
  if (mi < 0 || mi > 11) return String(iso)
  return MONTHS[mi] + ' ' + parseInt(m[3], 10)
}

/**
 * Which row index is nearest spot, so the renderer can mark the spot line.
 * -1 when there is nothing to mark.
 */
export function spotRowIndex(strikes, spot) {
  if (!Array.isArray(strikes) || !strikes.length) return -1
  if (typeof spot !== 'number' || !isFinite(spot) || spot <= 0) return -1
  let best = -1
  let bestD = Infinity
  strikes.forEach((k, i) => {
    if (typeof k !== 'number' || !isFinite(k)) return
    const d = Math.abs(k - spot)
    if (d < bestD) { bestD = d; best = i }
  })
  return best
}
