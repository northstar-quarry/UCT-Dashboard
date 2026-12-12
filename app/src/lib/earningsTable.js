// The earnings record (`/api/earnings-intel`) in the older table shape the Fundamentals widget, its
// Notebook captures, the dock strip, Profile and the position page draw. One source of numbers:
// nothing here computes one the record already carries.

const BACK = 8
const AHEAD = 4
const DAY = 86400000

const place = q => q.fiscal_year * 4 + q.fiscal_quarter
// A twice-a-year reporter's periods are halves (the record's `period_months`): its Q2 and Q4 are H1, H2.
const label = q => (q.period_months === 6 && (q.fiscal_quarter === 2 || q.fiscal_quarter === 4)
  ? `${q.fiscal_year} H${q.fiscal_quarter / 2}` : `${q.fiscal_year} Q${q.fiscal_quarter}`)
const to = (v, places) => (v == null ? null : Number(Number(v).toFixed(places)))

/** Quarters behind a typical filer, which has reported by 60 days after its quarter ends. */
function quartersBehind(last, now) {
  const end = Date.parse(`${last?.period_end}T12:00:00Z`)
  return Number.isFinite(end) ? Math.max(0, Math.floor(((now - end) / DAY - 60) / 91)) : 0
}

/** null when there is no record; `quarterly` and `annual` both read oldest first. */
export function earningsTable(intel, now = Date.now()) {
  if (!intel?.quarters && !intel?.annual) return null
  const reported = [...(intel.quarters || [])].sort((a, b) => place(a) - place(b))
  const ahead = [...(intel.estimates || [])].sort((a, b) => place(a) - place(b)).slice(0, AHEAD)
  const last = reported[reported.length - 1]
  const years = [...(intel.annual?.reported || []), ...(intel.annual?.estimates || [])]
    .sort((a, b) => a.fiscal_year - b.fiscal_year)
  return {
    ticker: intel.ticker,
    currency: intel.currency ?? null,
    quarters_currency: intel.quarters_currency ?? intel.currency ?? null,
    reported_through: last ? label(last) : null,
    stale_quarters: quartersBehind(last, now),
    quarterly: [
      ...reported.slice(-BACK).map(q => ({
        label: label(q),
        reported: true,
        eps_actual: q.eps_actual ?? null,
        eps_estimate: q.eps_estimate ?? null,
        eps_surprise_pct: to(q.eps_surprise_pct, 1),
        rev_actual: q.revenue_actual ?? null,
        rev_estimate: q.revenue_estimate ?? null,
        rev_surprise_pct: to(q.rev_surprise_pct, 1),
      })),
      ...ahead.map(q => ({
        label: label(q),
        reported: false,
        report_date: q.report_date ?? null,
        period_end: q.period_end ?? null,
        eps_estimate: q.eps_estimate ?? null,
        rev_estimate: q.revenue_estimate ?? null,
        eps_est_chg_pct: to(q.eps_yoy_pct, 1),
        rev_est_chg_pct: to(q.rev_yoy_pct, 1),
      })),
    ],
    annual: years.map(y => ({
      year: y.fiscal_year,
      estimate: !!y.estimate,
      eps: y.eps ?? null,
      sales: y.revenue ?? null,
      eps_chg_pct: to(y.eps_yoy_pct, 0),
      sales_chg_pct: to(y.rev_yoy_pct, 0),
      eps_revision: y.eps_revision ?? null,
      sales_revision: y.sales_revision ?? null,
    })),
  }
}
