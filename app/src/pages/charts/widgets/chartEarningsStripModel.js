/**
 * Pure model for the chart's earnings strip. Kept out of the component file so
 * that file only exports a component (react-refresh), and so the cell selection
 * can be tested without mounting a chart.
 *
 * ⛔ Everything here reads the SAME `/api/earnings-intel` payload the Company
 * Panel's Earnings tab reads, formatted with the SAME `earningsRows` helpers —
 * `growthCell` in particular, which owns the green/red/gold rule and the guard
 * that a swing off a loss never earns gold. Nothing re-derives EPS, revenue,
 * YoY or the estimate state.
 */
import { epsIn, fmtDateShort, growthCell, quartersCurrency, shortLabel } from './earningsRows'
import { formatCompact, isForeignCurrency } from '../../../lib/presentation/presentationPrimitives'

/**
 * Revenue at strip width: ONE decimal, not two.
 *
 * The panel's `fmtSales` gives "$41.46B", which is right for a table row and
 * ~6px too wide for a cell here — it pushed the value into an ellipsis
 * ("$41.4…") at every width. The second decimal carries nothing at a glance,
 * and losing it is what lets the value column be fixed instead of clipped.
 */
const STRIP_SALES_TIERS = [
  { at: 1e12, suffix: 'T', decimals: 1 },
  { at: 1e9, suffix: 'B', decimals: 1 },
  // Under $100M, one decimal as billions get here ("$11.2M", never a bare "$11M" that hides change).
  { at: 1e6, suffix: 'M', decimals: m => (m < 99_950_000 ? 1 : 'round') },
  { at: 1e3, suffix: 'K', decimals: 'round' },
]
export function stripSales(v) {
  if (v == null || Number.isNaN(Number(v))) return '—'
  const n = Number(v)
  const a = Math.abs(n)
  const sign = n < 0 ? '−' : ''
  // TERM-066: the K/M/B/T decision lives in lib/presentation (formatCompact) on this strip's
  // own ladder (M and K are Math.round, passed as 'round'); the U+2212 sign stays this file's.
  return `${sign}${formatCompact(a, { tiers: STRIP_SALES_TIERS, prefix: '$' })}`
}

/**
 * A growth cell at strip width.
 *
 * `growthCell` answers a swing through zero with words rather than a
 * fabricated percentage — correct, and "Profitable" is twice the width of any
 * number beside it, so it broke the horizontal rhythm and squeezed the value.
 * Shortened here for the strip only; the full wording stays as the title, and
 * the panel's table is untouched. The TONE is never re-derived.
 */
const COMPACT = { Profitable: 'PROFIT', 'To loss': 'TO LOSS' }

export function stripGrowth(cell) {
  if (!cell) return null
  const short = COMPACT[cell.text]
  return short
    ? { ...cell, text: short, title: cell.text, semantic: true }
    : { ...cell, title: null }
}

/**
 * The quarter label, at strip width.
 *
 * ⛔ It MUST keep the "FY" marker. This used to render "FY2027 Q2" as "Q2 '27",
 * which reads as CALENDAR 2027 — a date in the future — when it is NVDA's
 * fiscal 2027 Q2: period ending 2026-07-31, reported 2026-08-26. NVDA's fiscal
 * year ends in late January, so its FY label runs roughly a year ahead of the
 * calendar, and dropping "FY" turned correct data into an apparent bug.
 *
 * Delegates to the panel's own `shortLabel`, which was written for exactly this
 * ("the fiscal year still reads unambiguously; only the century goes") — so the
 * strip and the Earnings tab abbreviate identically instead of twice.
 */
export function stripLabel(label) {
  return shortLabel(String(label ?? '').trim())
}

/** Roughly the width one cell needs before EPS and its YoY start colliding.
 *
 * Raised again 134 -> 160: at 134 the cells sat shoulder to shoulder and the
 * strip read as crammed even though nothing collided. This drops roughly two
 * quarters per width and spends the width on breathing room instead.
 *
 * Originally raised 118 -> 134 to BUY FONT SIZE. At 118 the value had to sit
 * at 10.5px and the percentage at 9.5px to fit, and a figure one step smaller
 * than the figure beside it reads as unsettled — the growth number is not
 * secondary, it is half of what the cell says. At 134 both sit at 12px and
 * match. The cost is roughly one quarter per width, which is the trade the
 * owner asked for: fewer quarters, read more easily. */
export const CELL_PX = 160

/**
 * Reported quarters oldest -> newest, then forward estimates.
 *
 * Chronological left-to-right on purpose: the strip sits directly under a time
 * axis that runs the same way, so reversing it would put the newest quarter
 * above the oldest bars.
 */
// A period's place in time: fiscal year and quarter when the record carries them, else the label
// ("FY2027 Q4", "FY2026 H2"), else the report date. Halves sit where their quarter would.
function periodOrder(e) {
  if (Number.isFinite(e?.fiscal_year) && Number.isFinite(e?.fiscal_quarter)) return e.fiscal_year * 4 + e.fiscal_quarter
  const m = /FY(\d{4})\s*([QH])(\d)/.exec(e?.label || '')
  if (m) return Number(m[1]) * 4 + (m[2] === 'H' ? Number(m[3]) * 2 : Number(m[3]))
  const t = Date.parse(e?.report_date || '')
  return Number.isFinite(t) ? 1e6 + t / 864e5 : Infinity
}

export function stripCells(intel, max) {
  if (!intel) return []
  const ccy = quartersCurrency(intel)
  // A code would not fit a cell this narrow, so a foreign filer's figures go bare.
  const sales = v => isForeignCurrency(ccy) ? stripSales(v).replace('$', '') : stripSales(v)
  const reported = (intel.quarters || [])
    .filter(q => q && q.reported)
    .slice(0, Math.max(0, max))
    .reverse()
    .map(q => ({
      key: `r:${q.label}`,
      label: stripLabel(q.label),
      est: false,
      date: fmtDateShort(q.report_date),
      eps: epsIn(q.eps_actual, ccy),
      epsCell: stripGrowth(growthCell(q.eps_yoy_pct, q.eps_yoy_note)),
      rev: sales(q.revenue_actual),
      revCell: stripGrowth(growthCell(q.rev_yoy_pct, q.rev_yoy_note)),
    }))
  // At most a third of the strip: four quarters ahead must never push out what happened.
  const ahead = Math.max(1, Math.floor(max / 3))
  // ⛔ NEAREST FIRST. earnings-intel lists estimates furthest-out first (reading down to the
  // present), so taking the head showed NVDA's FY29 Q3 and Q2 beside FY27 Q3 and skipped the
  // two quarters a member is waiting on. The panel sorts the same way (earningsRows `at`).
  const nearestFirst = [...(intel.estimates || [])].sort((a, b) => periodOrder(a) - periodOrder(b))
  const estimates = nearestFirst.slice(0, ahead).map(e => ({
    key: `e:${e.label}`,
    label: stripLabel(e.label),
    est: true,
    date: fmtDateShort(e.report_date),
    eps: epsIn(e.eps_estimate, ccy),
    epsCell: stripGrowth(growthCell(e.eps_yoy_pct, e.eps_yoy_note)),
    rev: sales(e.revenue_estimate),
    revCell: stripGrowth(growthCell(e.rev_yoy_pct, e.rev_yoy_note)),
  }))
  // Flag the first forecast so the strip can mark where actuals stop without a
  // separate element or a background fill.
  if (estimates.length) estimates[0].firstEst = true
  const all = [...reported, ...estimates]
  // Trim from the OLD end: the nearest estimates are the most valuable cells here.
  return all.length > max ? all.slice(all.length - max) : all
}
