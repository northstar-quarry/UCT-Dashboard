// FUND for a company with no quarterly figures in the SEC history (TSM, ASML, SPOT...): its quarterly statements as
// reported, from the read FA already makes, turned into the same shape one SEC company has. No React.
//
//   GET /api/research/financial-history/{SYM}?period=quarter   up to 24 quarters, oldest first: `dates` (quarter ends),
//                                                              `periods` ('Q3 2026'), `series`, `currency`
//
// ⛔ NEVER A VALUATION. The statements are in the company's own currency and do not say which share they count (one US
//    share can stand for several ordinary ones), so a US price against them can be a wrong number: those rows are words.
// ⛔ NEVER A LENDER'S REVENUE. The feed counts a bank's revenue before the interest it pays: against the SEC history on
//    2026-12-23 JPM read $301.9B for $203.2B, and taking the interest off is right for JPM and wrong for GS. So a
//    lender's revenue, its growth and every margin on it are words; its earnings, returns and balance sheet are shown.
//    Ordinary companies agreed on all quarters checked (NVDA, AAPL, COST, PLTR: revenue and EPS).
// ⛔ THEY CARRY NO FILING DATE. Each figure is dated by its quarter's end and never said to be "public" on a day.
// ⛔ NOTHING IS FILLED IN: a trailing figure needs four quarters in a row, growth needs a positive base, and a share
//    count that jumps (a split only part of the history has taken) withholds every per-share row.

export const STATEMENTS_SOURCE = 'Company statements as reported (FMP)'
export const statementsUrl = (sym) => {
  const s = String(sym || '').trim().toUpperCase()
  return s ? `/api/research/financial-history/${encodeURIComponent(s)}?period=quarter` : null
}

const DAY = 86400
const isDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
const dayNo = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400000
const fin = (v) => (Number.isFinite(v) ? v : null)

/** A company files its quarters with the SEC when the newest it holds is recent and the year before it is not bare. */
const STALE_DAYS = 200
const YEAR_DAYS = 400
export function hasQuarterlyFilings(company, nowSec) {
  const ends = [...(company?.quarters?.byBucket?.values() || [])].map((p) => p.pe).sort()
  if (!ends.length) return false
  const newest = dayNo(ends[ends.length - 1])
  if (nowSec / DAY - newest > STALE_DAYS) return false
  if (newest - dayNo(ends[0]) <= YEAR_DAYS) return true        // a new listing: every quarter it has filed
  return ends.filter((e) => newest - dayNo(e) <= YEAR_DAYS).length >= 3
}

const over = (a, b) => (a == null || b == null || b === 0 ? null : a / b)
const pct = (x) => (x == null ? null : x * 100)

/** The statements answer -> `{ series: { id: [[t, v, quarter end, method]] }, currency, withheld }`, the ids and the
 *  meaning of the SEC history's own (fundamentals_pit/catalog.py), or null when it does not hold quarters. */
export function statementSeries(body) {
  const dates = Array.isArray(body?.dates) ? body.dates : []
  const s = body?.series
  if (!s || typeof s !== 'object' || dates.length < 2 || !dates.every(isDay)) return null
  const n = dates.length
  const day = dates.map(dayNo)
  if (day.some((d, i) => i > 0 && d <= day[i - 1])) return null
  const gaps = day.slice(1).map((d, i) => d - day[i]).sort((a, b) => a - b)
  if (gaps[Math.floor(gaps.length / 2)] > 120) return null      // half-years, not quarters
  const col = (k) => dates.map((_, i) => fin(Array.isArray(s[k]) ? s[k][i] : null))
  /** Four quarters in a row ending at i: the first is about nine months before the last. */
  const yearTo = (i) => i >= 3 && Math.abs(day[i] - day[i - 3] - 274) <= 20
  const yearAgo = (i) => (i >= 4 && Math.abs(day[i] - day[i - 4] - 365) <= 20 ? i - 4 : null)
  const ttm = (v) => v.map((_, i) => {
    if (!yearTo(i)) return null
    const w = v.slice(i - 3, i + 1)
    return w.every((x) => x != null) ? w.reduce((a, b) => a + b, 0) : null
  })
  const growth = (v) => v.map((x, i) => {
    const b = yearAgo(i) == null ? null : v[yearAgo(i)]
    return x == null || b == null || b <= 0 ? null : (x / b - 1) * 100
  })
  const share = (a, b) => a.map((x, i) => (b[i] > 0 ? pct(over(x, b[i])) : null))
  const onAverage = (income, base) => income.map((x, i) => {
    const b = yearAgo(i) == null ? null : base[yearAgo(i)]
    const avg = base[i] == null || b == null ? null : (base[i] + b) / 2
    return avg > 0 ? pct(over(x, avg)) : null
  })
  const revenue = col('revenue')
  const income = col('net_income')
  const eps = Array.isArray(s.eps_diluted) ? col('eps_diluted') : col('eps')
  const [revT, incT, epsT, ocfT, fcfT] = [revenue, income, eps, col('operating_cash_flow'), col('free_cash_flow')].map(ttm)
  const assets = col('total_assets')
  const equity = col('total_equity')
  const out = {
    revenue_q: revenue, revenue_ttm: revT, net_income_q: income, net_income_ttm: incT,
    eps_diluted_q: eps, eps_diluted_ttm: epsT, operating_cash_flow_ttm: ocfT, fcf_ttm: fcfT,
    revenue_growth_ttm: growth(revT), revenue_growth_yoy_q: growth(revenue), eps_growth_ttm: growth(epsT), eps_growth_yoy_q: growth(eps),
    gross_margin_ttm: share(ttm(col('gross_profit')), revT), operating_margin_ttm: share(ttm(col('operating_income')), revT),
    net_margin_ttm: share(incT, revT), fcf_margin_ttm: share(fcfT, revT),
    roe_ttm: onAverage(incT, equity), roa_ttm: onAverage(incT, assets),
    cash: col('cash_and_equivalents'), assets, liabilities: col('total_liabilities'), equity,
  }
  const shares = col('shares_diluted')
  const withheld = shares.some((x, i) => i > 0 && x > 0 && shares[i - 1] > 0 && (x / shares[i - 1] >= 1.4 || x / shares[i - 1] <= 0.7))
  const [paid, owed, own] = [ttm(col('interest_expense'))[n - 1], col('total_liabilities')[n - 1], assets[n - 1]]
  const lender = paid != null && revT[n - 1] > 0 && own > 0 && paid / revT[n - 1] >= 0.15 && owed / own >= 0.8
  const labels = Array.isArray(body.periods) ? body.periods : []
  const series = {}
  for (const [id, v] of Object.entries(out)) {
    if (withheld && id.startsWith('eps_')) continue
    if (lender && /^revenue_|_margin_/.test(id)) continue
    const pts = v.map((x, i) => [day[i] * DAY + DAY / 2, x, dates[i], x == null ? 'gap' : /^Q4\b/.test(labels[i] || '') ? 'fiscal_year' : 'reported'])
    if (pts.some((p) => p[1] != null)) series[id] = pts
  }
  if (!series.revenue_q && !series.net_income_q) return null
  const code = typeof body.currency === 'string' && /^[A-Za-z]{3}$/.test(body.currency.trim()) ? body.currency.trim().toUpperCase() : null
  return { series, currency: code, withheld, lender, count: n, newest: dates[n - 1] }
}
