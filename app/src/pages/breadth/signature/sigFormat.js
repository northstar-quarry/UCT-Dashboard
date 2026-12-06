/**
 * ⭐ Breadth · one date format and one chart palette for every tab (owner 2026-11-30).
 *
 * Dates (input: 'YYYY-MM-DD', a Date, or epoch ms; read as a calendar day, never shifted by time zone):
 *   fmtDay('2026-11-27')   → 'Nov 27, 2026'   full date (tables, "as of", matches)
 *   fmtShort('2026-11-27') → 'Nov 27'         inside a card that already says the year / "latest"
 *   fmtAxis(d, spanDays)   → axis ticks: 'Nov 27' under ~200 days, "Nov '26" under ~6 years, '2026' beyond
 *
 * SERIES: the data colors for lines and bars. NO gold or amber — UCT gold is reserved for "you are here"
 * (spec §2b) and a gold data line competes with it. Up / down stay the theme's --br-up / --br-down.
 */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function parts(d) {
  if (d == null || d === '') return null
  if (typeof d === 'string') {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d)
    if (m) return { y: +m[1], m: +m[2] - 1, d: +m[3] }
    const t = Date.parse(d)
    if (Number.isNaN(t)) return null
    d = new Date(t)
  }
  if (typeof d === 'number') d = new Date(d)
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return null
  return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate() }
}

export function fmtDay(d) {
  const p = parts(d)
  return p ? `${MONTHS[p.m]} ${p.d}, ${p.y}` : '—'
}

export function fmtShort(d) {
  const p = parts(d)
  return p ? `${MONTHS[p.m]} ${p.d}` : '—'
}

export function fmtAxis(d, spanDays = 365) {
  const p = parts(d)
  if (!p) return ''
  if (spanDays <= 200) return `${MONTHS[p.m]} ${p.d}`
  if (spanDays <= 2200) return `${MONTHS[p.m]} '${String(p.y).slice(2)}`
  return String(p.y)
}

/** Data colors, in pick order. Distinct at a glance on graphite, none of them gold. */
export const SERIES = [
  '#5b9cf5', // blue
  '#3fbfb0', // teal
  '#a58cf2', // violet
  '#e58aa8', // rose
  '#7cc8f0', // sky
  '#9fd07a', // lime
  '#c9c6be', // warm grey (the S&P / price context line uses BRIGHT instead)
]
/** The price-context line (S&P 500 / SPY) under breadth charts: quiet near-white, never a series color. */
export const PRICE_LINE = 'rgba(237, 237, 237, 0.72)'
/** Gridlines and axis text on graphite. */
export const GRID = '#26282c'
export const AXIS_TEXT = '#93939a'

/**
 * The Charts-tab lenses' palette (regime clock, divergence, rotation, heat ribbon): up / down in three
 * strengths mixed onto the card, a neutral grey middle and a quiet "no reading" — no gold or amber.
 * Hex because the lenses paint SVG / canvas fills, which cannot read CSS variables.
 */
const UP = '#3fbf9a'
const DOWN = '#e8665a'
/** Down / drawdown ink for canvas fills (chart shading reads it at low alpha). */
export const DOWN_INK = DOWN
export const SIG_LENS_PALETTE = Object.freeze({
  tier: Object.freeze({
    g3: UP, g2: '#348e75', g1: '#2b6556',
    a: '#3a3c42',
    r1: '#773d3a', r2: '#aa5048', r3: DOWN,
    '': GRID,
  }),
  bull: UP,
  bear: DOWN,
})
