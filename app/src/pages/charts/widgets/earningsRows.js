/**
 * earningsRows — the Earnings tab's row model and value language.
 *
 * Pure functions, no React: the table's correctness (which rows exist, in what
 * order, what each cell says and what colour it earns) is testable without
 * mounting anything, and the component below it only has to render.
 *
 * ONE ROW SHAPE for quarterly and annual, reported and estimated. That is what
 * makes Quarterly ↔ Annual a change of resolution rather than a second screen,
 * and what keeps estimates and history on one column geometry.
 *
 * VALUE LANGUAGE (the approved colour decision — deliberately simple):
 *   negative growth      → red
 *   positive growth      → green
 *   ≥ +100% growth       → restrained gold, on the value itself, no badge
 *   loss → profit        → the words "Profitable"
 *   profit → loss        → the words "To loss"
 *   unavailable          → an em dash
 * Gold is the whole triple-digit signal. Two gold values in a row already say
 * "EPS and sales both tripled" without a badge repeating it.
 */

import { formatCompact, isForeignCurrency, relabelDollarText } from '../../../lib/presentation/presentationPrimitives'

// ── formatting ──────────────────────────────────────────────────────────────
export function fmtEps(v) {
  if (v == null || Number.isNaN(Number(v))) return '—'
  const n = Number(v)
  return `${n < 0 ? '-' : ''}$${Math.abs(n).toFixed(2)}`
}

// TERM-066: the K/M/B/T decision lives in lib/presentation (formatCompact). Each formatter
// passes the ladder it already had and keeps its own sign rule (the sign is written by this
// file, formatCompact only sees the magnitude), so what a member reads does not move.
const SALES_TIERS = [
  { at: 1e12, suffix: 'T', decimals: 2 },
  { at: 1e9, suffix: 'B', decimals: 2 },
  // Under $100M a whole-million figure hides real change ($11M and $11.4M read the same) and
  // disagrees with the release it sits beside ("$9.85M"): two decimals, as billions get. The
  // cut is where two decimals would print "100.00M".
  { at: 1e6, suffix: 'M', decimals: m => (m < 99_995_000 ? 2 : 0) },
  { at: 1e3, suffix: 'K', decimals: 0 },
]
const GROWTH_TIERS = [{ at: 1000, suffix: 'K', decimals: 1 }]

export function fmtSales(v) {
  if (v == null || Number.isNaN(Number(v))) return '—'
  const n = Number(v)
  const a = Math.abs(n)
  const s = n < 0 ? '-' : ''
  if (a < 1e3) return `${s}$${a.toFixed(0)}`
  return `${s}${formatCompact(a, { tiers: SALES_TIERS, prefix: '$' })}`
}

/**
 * The currency a payload's QUARTERLY figures are in. The annual ones are in
 * `currency` (what the company reports in); a foreign filer's quarters can be
 * quoted in US dollars, and the server says when they are.
 */
export const quartersCurrency = intel => intel?.quarters_currency ?? intel?.currency ?? null

// A filer that does not report in dollars gets its own code on revenue, and NO
// symbol on EPS: EPS sources do not all state a currency, so a "$" would be a guess.
export const epsIn = (v, ccy) => isForeignCurrency(ccy) ? fmtEps(v).replace('$', '') : fmtEps(v)
export const salesIn = (v, ccy) => relabelDollarText(fmtSales(v), ccy)
// Sales to the nearest $10K at any size ("$320.94M", "$391.03512B"), where a rounded figure
// would hide the difference (a revision). Through the shared formatter: one unit grammar.
const EXACT_SALES_TIERS = [
  { at: 1e12, suffix: 'T', decimals: 8 },
  { at: 1e9, suffix: 'B', decimals: 5 },
  { at: 1e6, suffix: 'M', decimals: 2 },
]
export const exactSalesIn = (v, ccy) => relabelDollarText(
  formatCompact(v, { tiers: EXACT_SALES_TIERS, prefix: '$', trim: true, fixedUnit: true, promote: false }), ccy)

/** A growth percentage. Four figures and up compress to "+1.4K%" so the column
 *  never has to widen for a hypergrowth quarter. */
export function fmtPct(v, decimals = 0) {
  if (v == null || Number.isNaN(Number(v))) return '—'
  const n = Number(Number(v).toFixed(decimals))     // the sign of what is PRINTED: never "−0%"
  const sign = n > 0 ? '+' : n < 0 ? '−' : ''
  const a = Math.abs(Number(v))
  if (a >= 1000) return `${sign}${formatCompact(a, { tiers: GROWTH_TIERS })}%`
  return `${sign}${a.toFixed(decimals)}%`
}

export function fmtDateShort(iso) {
  if (!iso) return null
  const d = new Date(`${String(iso).slice(0, 10)}T00:00:00`)
  return Number.isNaN(d.getTime()) ? null
    : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

export function fmtDateLong(iso) {
  if (!iso) return null
  const d = new Date(`${String(iso).slice(0, 10)}T00:00:00`)
  return Number.isNaN(d.getTime()) ? null
    : d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
}

/**
 * A twice-a-year reporter's latest half, from its own release, when it is newer than the table
 * (`intel.half_year`, earnings_half.py): one line under the reported rows, never a row of its own,
 * because six months are not a quarter. Figures are US dollars as the release prints them; a
 * release read without a figure we could take is still named, by its date and address.
 */
export function halfYearNote(intel) {
  const h = intel?.half_year
  if (!h?.period_end) return null
  const parts = []
  if (h.revenue != null) parts.push(`sales ${exactSalesIn(h.revenue, 'USD')}`)
  if (h.eps != null) parts.push(`EPS ${fmtEps(h.eps)}`)
  const filed = fmtDateShort(h.filed)
  const head = `Six months to ${fmtDateLong(h.period_end)}`
  return {
    text: parts.length
      ? `${head}: ${parts.join(', ')}, from the company's own release${filed ? ` (${filed})` : ''}.`
      : `${head}: reported in the company's release${filed ? ` of ${filed}` : ''}, which prints its figures only in tables.`,
    url: h.url || null,
  }
}

/** The name of one period in the table's first column: a twice-a-year reporter's are halves, and a
 *  company that reports once a year (a foreign filer's 20-F) has years. */
export const periodWord = intel => (intel?.period_months === 6 ? 'Half'
  : intel?.period_months === 12 ? 'Year' : 'Quarter')

/** "FY2026 Q3" → "FY26 Q3" — the narrow-panel form. The fiscal year still reads
 *  unambiguously; only the century goes. */
export function shortLabel(label) {
  return typeof label === 'string' ? label.replace(/^FY(\d{2})(\d{2})/, 'FY$2') : label
}

// ── growth cells ────────────────────────────────────────────────────────────
export const GOLD_THRESHOLD = 100
export const STRONG_THRESHOLD = 25      // CAN SLIM's own line for current-quarter growth

/**
 * A growth cell: { text, tone, semantic }.
 *
 * `tone` is one of 'gold' | 'up' | 'down' | 'none'. `semantic` marks the two
 * cases that are a STATE rather than a rate, so the renderer can drop the
 * tabular-figure treatment a percentage wants.
 *
 * A swing through zero has no meaningful percentage, and inventing one is the
 * classic earnings-table lie ("+430%" when the year-ago quarter was a loss).
 * The backend hands us a note instead; we render the note.
 */
export function growthCell(pct, note) {
  if (note === 'turned_profitable') return { text: 'Profitable', tone: 'up', semantic: true }
  if (note === 'turned_negative') return { text: 'To loss', tone: 'down', semantic: true }
  if (pct == null || Number.isNaN(Number(pct))) return null
  const n = Number(pct)
  // A loss narrowing from -$2.00 to -$0.50 is a real +75% improvement, but the
  // company lost money in both periods — so it never earns the gold that means
  // "this business tripled". The expansion explains the basis.
  const fromLoss = note === 'loss_narrowing' || note === 'loss_widening'
  const tone = (!fromLoss && n >= GOLD_THRESHOLD) ? 'gold'
    : Math.round(n) === 0 ? 'none' : n < 0 ? 'down' : 'up'
  return { text: fmtPct(n), tone, semantic: false, fromLoss, strong: !fromLoss && n >= STRONG_THRESHOLD }
}

// ── surprise (row expansion only) ───────────────────────────────────────────
/**
 * A surprise cell, or null when no comparable consensus existed.
 *
 * Never manufactured: the backend only supplies a surprise when the actual and
 * the estimate share an accounting basis, and reports an ABSOLUTE surprise when
 * the estimate sits near zero (a $0.01 estimate beaten by two cents is not
 * "+200%"). Both of those decisions survive here untouched.
 */
export function surpriseCell(pct, abs, isEps, ccy = null) {
  if (pct == null && abs == null) return null
  const basis = pct != null ? pct : abs
  const positive = basis > 0
  if (pct != null && Math.abs(pct) < 0.5) return { text: 'In line', tone: 'none' }
  const magnitude = pct != null
    ? fmtPct(Math.abs(pct), 1).replace('+', '')
    : (isEps ? epsIn(Math.abs(abs), ccy) : salesIn(Math.abs(abs), ccy))
  return { text: `${positive ? 'Beat' : 'Missed'} by ${magnitude}`, tone: positive ? 'up' : 'down' }
}

/** A signed percentage in a column of its own: how far it beat, how far the price moved. */
export function moveCell(pct) {
  if (pct == null || Number.isNaN(Number(pct))) return null
  const n = Number(Number(pct).toFixed(1))
  return { text: fmtPct(pct, 1), tone: n > 0 ? 'up' : n < 0 ? 'down' : 'none' }
}

// ── growth over the quarter before ──────────────────────────────────────────
const at = q => q.fiscal_year * 4 + q.fiscal_quarter
const epsOf = (q, estimate) => estimate ? q.eps_estimate : q.eps_actual
const salesOf = (q, estimate) => estimate ? q.revenue_estimate : q.revenue_actual
const isGaap = q => String(q.eps_basis || '').startsWith('gaap')

/** Growth from `b` to `a`, in the server's own year-over-year language. */
function change(a, b) {
  if (a == null || b == null || b === 0) return null
  if (b < 0 && a > 0) return growthCell(null, 'turned_profitable')
  if (b > 0 && a < 0) return growthCell(null, 'turned_negative')
  return growthCell((a - b) / Math.abs(b) * 100, b < 0 ? (a >= b ? 'loss_narrowing' : 'loss_widening') : null)
}

/** Every quarter's place: { reported, estimate } by fiscal quarter, so "the one before" is found
 *  by the calendar and a missing quarter is a gap, never the next row down. */
function timeline(intel) {
  const t = new Map()
  for (const q of intel.estimates || []) t.set(at(q), { q, estimate: true })
  for (const q of intel.quarters || []) t.set(at(q), { q, estimate: false })
  return t
}

function overPriorQuarter(q, estimate, t) {
  const p = t.get(at(q) - 1)
  if (!p) return [null, null]
  // A GAAP figure over an adjusted one is not growth.
  const comparable = isGaap(q) === isGaap(p.q)
  return [comparable ? change(epsOf(q, estimate), epsOf(p.q, p.estimate)) : null,
          change(salesOf(q, estimate), salesOf(p.q, p.estimate))]
}

/** EPS growth rose in this quarter and in the one before it. */
function accelerating(q, t) {
  const g = [0, 1, 2].map(back => {
    const p = t.get(at(q) - back)
    return p && !p.estimate && !p.q.eps_yoy_note ? p.q.eps_yoy_pct : null
  })
  return g.every(v => v != null) && g[0] > g[1] && g[1] > g[2]
}

/** Is there a spread of estimates behind this consensus, not one analyst's number? */
const hasRange = q => q.eps_analysts > 1 || q.revenue_analysts > 1 || q.guide_eps != null || q.guide_revenue != null

const SHARES_TIERS = [{ at: 1e9, suffix: 'B', decimals: 2 }, { at: 1e6, suffix: 'M', decimals: 1 }]

/** What the filing for a period says beyond EPS and sales. */
function profitFacts(q, ccy) {
  const out = []
  if (q.eps_gaap != null && q.eps_gaap !== q.eps && q.eps_gaap !== q.eps_actual) out.push({ k: 'GAAP EPS', v: epsIn(q.eps_gaap, ccy) })
  for (const [k, field] of [['Gross margin', 'gross_margin_pct'], ['Operating margin', 'operating_margin_pct'],
    ['Net margin', 'net_margin_pct'], ['Return on equity', 'roe_pct']]) {
    if (q[field] != null) out.push({ k, v: `${Number(q[field]).toFixed(1)}%` })
  }
  if (q.free_cash_flow != null) out.push({ k: 'Free cash flow', v: salesIn(q.free_cash_flow, ccy) })
  if (q.shares_diluted >= 1e6) out.push({ k: 'Diluted shares', v: formatCompact(q.shares_diluted, { tiers: SHARES_TIERS }) })
  return out
}

// ── row + section model ─────────────────────────────────────────────────────
function quarterRow(q, { estimate, ccy, growth, t, moves }) {
  const eps = epsOf(q, estimate)
  const sales = salesOf(q, estimate)
  const [epsGrowth, salesGrowth] = growth === 'qoq' ? overPriorQuarter(q, estimate, t)
    : [growthCell(q.eps_yoy_pct, q.eps_yoy_note), growthCell(q.rev_yoy_pct, q.rev_yoy_note)]
  return {
    kind: 'row',
    key: `${estimate ? 'e' : 'q'}-${q.fiscal_year}-${q.fiscal_quarter}`,
    label: q.label || '—',
    estimate,
    preliminary: !!q.preliminary,
    preliminarySource: q.preliminary ? (q.preliminary_source || 'newswire') : null,
    eps: epsIn(eps, ccy),
    epsNegative: typeof eps === 'number' && eps < 0,
    epsGrowth,
    sales: salesIn(sales, ccy),
    // Sales the company filed under no matching revenue line: flagged on the cell, with the filed figure.
    salesFlag: !estimate && q.sales_filed != null && q.revenue_actual != null
      ? `The SEC filing's revenue line is ${exactSalesIn(q.sales_filed, ccy)}: a different definition of sales`
      : null,
    salesGrowth,
    reportedOn: estimate ? null : fmtDateShort(q.report_date),
    epsSurprise: estimate ? null : moveCell(q.eps_surprise_pct),
    salesSurprise: estimate ? null : moveCell(q.rev_surprise_pct),
    // What was expected going into the report, shown under the result beside its surprise.
    epsEst: estimate || q.eps_estimate == null ? null : epsIn(q.eps_estimate, ccy),
    salesEst: estimate || q.revenue_estimate == null ? null : salesIn(q.revenue_estimate, ccy),
    reaction: estimate ? null : moveCell(moves.get(q.label)),
    accelerating: !estimate && !q.preliminary && growth !== 'qoq' && accelerating(q, t),
    // A result opens into actual against estimate; an estimate into who expects what.
    expandable: !estimate || hasRange(q),
    source: q,
    ccy,
  }
}

function annualRow(a, ccy) {
  return {
    kind: 'row',
    key: `a-${a.fiscal_year}-${a.estimate ? 'e' : 'r'}`,
    label: a.label || `FY${a.fiscal_year}`,
    estimate: !!a.estimate,
    eps: epsIn(a.eps, ccy),
    epsNegative: typeof a.eps === 'number' && a.eps < 0,
    epsGrowth: growthCell(a.eps_yoy_pct, a.eps_yoy_note),
    sales: salesIn(a.revenue, ccy),
    salesGrowth: growthCell(a.rev_yoy_pct, a.rev_yoy_note),
    // An estimate whose growth is measured against another estimate is a
    // projection of a projection. The EST badge says the ROW is a forecast; this
    // says its GROWTH has no measured figure underneath it either, which the
    // section note and the cell tooltip both spell out.
    projectedGrowth: a.yoy_basis === 'vs_estimate',
    expandable: a.estimate ? hasRange(a) : profitFacts(a, ccy).length > 0,
    source: a,
    ccy,
  }
}

const section = (title, { note = null } = {}) =>
  ({ kind: 'section', key: `s-${title}`, title, note })

/**
 * The next report date.
 *
 * ⚠️ No confirmed/estimated marker. FMP's future `stable/earnings` rows and the
 * Finnhub calendar both hand us a bare date with no scheduling status, so any
 * "confirmed" or "EST" tag would be a confidence signal we invented. A plain
 * date claims nothing; the methodology panel names the source.
 */
export function nextReportNote(intel) {
  const s = intel?.summary || {}
  const when = fmtDateShort(s.next_report_date)
  if (when) return { label: 'Next report', value: when }
  // A forward quarter with consensus but no scheduled date is a real state.
  if ((intel?.estimates || []).length) return { label: 'Next report', value: 'Date TBD' }
  return null
}

/**
 * Build the ordered row list for the table.
 *
 * The latest result is the first row, because it is the number a member opened the
 * table for; history reads down from it. What is expected follows under its own head,
 * the next quarter first.
 *
 * @param intel  the /api/earnings-intel payload
 * @param mode   'quarterly' | 'annual'
 * @param limit  how many REPORTED periods to show (estimates are never capped)
 * @param growth 'yoy' | 'qoq': what the quarterly growth columns compare with
 */
export function buildRows(intel, mode = 'quarterly', limit = 8, growth = 'yoy') {
  const rows = []
  if (!intel) return rows

  if (mode === 'annual') {
    const est = [...(intel.annual?.estimates || [])].sort((a, b) => a.fiscal_year - b.fiscal_year)
    const rep = (intel.annual?.reported) || []
    // NOT capped. The Annual tab is the long-term view; truncating the fiscal
    // history here would leave the product with nowhere that shows it whole.
    rep.forEach(a => rows.push(annualRow(a, intel.currency)))
    if (est.length) {
      const projected = est.filter(a => a.yoy_basis === 'vs_estimate')
      rows.push(section('Estimates', { note: projected.length
        ? `Growth for ${projected.map(a => a.label).join(' and ')} compares one consensus estimate with another, not with a reported result.`
        : null }))
      est.forEach(a => rows.push(annualRow(a, intel.currency)))
    }
    return rows
  }

  const { flash } = intel
  // The newswire's quarter is the latest result until the record has it, so it is no longer expected.
  const est = [...(intel.estimates || [])].sort((a, b) => at(a) - at(b)).filter(q => !flash || at(q) !== at(flash))
  const rep = intel.quarters || []
  const ctx = {
    ccy: quartersCurrency(intel), growth, t: timeline(intel),
    moves: new Map((reactionNamed(intel)?.events || []).map(e => [e.quarter, e.reaction_pct])),
  }
  if (flash) rows.push(quarterRow(flash, { ...ctx, estimate: false }))
  rep.slice(0, limit).forEach(q => rows.push(quarterRow(q, { ...ctx, estimate: false })))
  if (est.length) {
    rows.push(section('Estimates'))
    est.forEach(q => rows.push(quarterRow(q, { ...ctx, estimate: true })))
  }
  return rows
}

/**
 * The share-price reactions, each named as the table names its period.
 *
 * An event carries the label its period had when the reaction was read. A company that
 * reports twice a year has its periods renamed after that ("FY2026 Q2" becomes "FY2026 H1"),
 * so a record built before the server renamed its events too holds the old label. The
 * report date is the same on both, so the row with that date names the event.
 */
export function reactionNamed(intel) {
  const r = intel?.reaction
  if (!r) return r
  const day = d => String(d || '').slice(0, 10)
  const named = new Map((intel.quarters || []).filter(q => q?.report_date && q.label).map(q => [day(q.report_date), q.label]))
  return { ...r, events: (r.events || []).filter(Boolean).map(e => ({ ...e, quarter: named.get(day(e.report_date)) || e.quarter })) }
}

/** The line above the table: what is next, and how this company usually does. */
export function headline(intel, today = new Date()) {
  const s = intel?.summary || {}
  const out = []
  const next = nextReportNote(intel)
  if (next) {
    const iso = s.next_report_date
    const day = iso && new Date(`${String(iso).slice(0, 10)}T00:00:00`)
    const days = day && Math.round((day - new Date(today.getFullYear(), today.getMonth(), today.getDate())) / 864e5)
    out.push({ ...next, after: !day || days < 0 ? '' : days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days` })
  }
  if (s.eps_beats_of >= MIN_BEAT_SAMPLE) {
    out.push({ label: 'Beat', value: `${s.eps_beats} of ${s.eps_beats_of}`, after: '' })
  }
  const usual = intel?.reaction?.avg_abs_move_pct
  if (usual != null) out.push({ label: 'Usual move', value: `±${Number(usual).toFixed(1)}%`, after: '' })
  return out
}

/** The last eight results and the next two estimates, oldest first, as bars: `h` is -1..1 of the
 *  tallest. Null below four results, where a picture would claim a trend. */
export function barsModel(intel, field) {
  const rep = (intel?.quarters || []).slice(0, 8).reverse()
  if (rep.length < 4) return null
  const est = [...(intel.estimates || [])].sort((a, b) => at(a) - at(b)).slice(0, 2)
  const of = field === 'eps' ? epsOf : salesOf
  const ccy = quartersCurrency(intel)
  const bars = [...rep.map(q => [q, false]), ...est.map(q => [q, true])].map(([q, estimate], i) => {
    const v = of(q, estimate)
    const text = v == null ? '—' : field === 'eps' ? epsIn(v, ccy) : salesIn(v, ccy)
    return { v, estimate, latest: i === rep.length - 1, label: `${q.label}${estimate ? ' estimate' : ''}: ${text}` }
  })
  const top = Math.max(...bars.map(b => Math.abs(b.v || 0)))
  if (!top) return null
  return bars.map(b => ({ ...b, h: (b.v || 0) / top }))
}

// ── export ──────────────────────────────────────────────────────────────────
const cellText = c => (c ? c.text : '')
const asNumber = text => {
  if (!text) return ''
  const n = Number(String(text).replace('\u2212', '-').replace('%', '').replace('+', ''))
  return Number.isFinite(n) ? n : ''
}
const round = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(d)) : '')

/**
 * The whole table as text, every period on record (not only the rows on screen).
 *
 * `tsv`: what the table shows, cell for cell, tab-separated, so it pastes into a spreadsheet as a
 * table. `csv`: the same rows as plain numbers (EPS and sales unrounded, growth and surprises in
 * percent), for working with; a growth that is a state rather than a rate (turned profitable) is
 * its words. Estimates are marked in their own column; nothing is left for the reader to infer.
 */
export function tableExport(intel, mode = 'quarterly', growth = 'yoy') {
  const annual = mode === 'annual'
  const rows = buildRows(intel, mode, 1000, growth).filter(r => r.kind === 'row')
  const g = growth === 'qoq' && !annual && periodWord(intel) !== 'Year' ? 'QoQ' : 'YoY'
  const head = annual
    ? ['Year', 'Type', 'EPS', `EPS ${g}`, 'Sales', `Sales ${g}`]
    : [periodWord(intel), 'Type', 'Reported', 'EPS', `EPS ${g}`, 'Sales', `Sales ${g}`,
       'EPS estimate', 'EPS surprise', 'Sales estimate', 'Sales surprise', 'Reaction']
  const type = r => (r.estimate ? 'Estimate' : r.preliminary ? 'Preliminary' : 'Reported')
  const shown = rows.map(r => annual
    ? [r.label, type(r), r.eps, cellText(r.epsGrowth), r.sales, cellText(r.salesGrowth)]
    : [r.label, type(r), r.source?.report_date || '', r.eps, cellText(r.epsGrowth), r.sales,
       cellText(r.salesGrowth), r.epsEst || '', cellText(r.epsSurprise), r.salesEst || '', cellText(r.salesSurprise),
       cellText(r.reaction)])
  const growthNum = c => (c && c.semantic ? c.text : asNumber(cellText(c)))
  const raw = rows.map(r => {
    const q = r.source || {}
    const eps = annual ? q.eps : r.estimate ? q.eps_estimate : q.eps_actual
    const sales = annual ? q.revenue : r.estimate ? q.revenue_estimate : q.revenue_actual
    // Growth from the record itself where the view is year over year (unrounded), else the cell.
    const yoy = !annual && g === 'YoY'
    const eg = yoy ? (q.eps_yoy_pct != null ? round(q.eps_yoy_pct, 2) : growthNum(r.epsGrowth)) : growthNum(r.epsGrowth)
    const sg = yoy ? (q.rev_yoy_pct != null ? round(q.rev_yoy_pct, 2) : growthNum(r.salesGrowth)) : growthNum(r.salesGrowth)
    return annual
      ? [r.label, type(r), eps ?? '', eg, sales ?? '', sg]
      : [r.label, type(r), q.report_date || '', eps ?? '', eg, sales ?? '', sg,
         r.estimate ? '' : q.eps_estimate ?? '', r.estimate ? '' : round(q.eps_surprise_pct, 2),
         r.estimate ? '' : q.revenue_estimate ?? '', r.estimate ? '' : round(q.rev_surprise_pct, 2),
         asNumber(cellText(r.reaction))]
  })
  const csvCell = v => {
    const t = String(v ?? '')
    return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t
  }
  const currency = (annual ? intel?.currency : quartersCurrency(intel)) || ''
  return {
    tsv: [head, ...shown].map(r => r.map(v => String(v ?? '').replace(/[\t\n]/g, ' ')).join('\t')).join('\n'),
    csv: [[...head, 'Currency'], ...raw.map(r => [...r, currency])].map(r => r.map(csvCell).join(',')).join('\n'),
  }
}

/** How many reported quarters exist beyond the current limit. Quarterly only —
 *  the annual history is never truncated. */
export function hiddenCount(intel, mode, limit) {
  if (mode === 'annual') return 0
  return Math.max(0, (intel?.quarters || []).length - limit)
}

// ── Earnings Quality: how good has this run been ────────────────────────────
const MIN_BEAT_SAMPLE = 3        // two quarters is an anecdote, not a rate

/**
 * The retrospective assessment block.
 *
 * Every entry is gated on the data being MEANINGFUL, not merely present:
 * a beat rate needs a real sample, an acceleration count needs a genuine run,
 * and a margin delta needs a year-ago quarter to compare with. The block itself
 * is suppressed below two facts, because a section heading over one number is
 * chrome pretending to be research.
 */
export function qualityFacts(intel) {
  const s = intel?.summary || {}
  const out = []

  const accel = (n, trend, label) => {
    if (!(n > 0) || !trend) return null
    return {
      key: label, label,
      value: `${n} ${n === 1 ? 'quarter' : 'quarters'}`,
      arrow: trend === 'accelerating' ? '↑' : '↓',
      tone: trend === 'accelerating' ? 'up' : 'down',
      hint: trend === 'accelerating'
        ? 'Consecutive quarters in which the year-over-year growth RATE rose.'
        : 'Consecutive quarters in which the year-over-year growth RATE fell.',
    }
  }
  const e = accel(s.eps_accel_quarters, s.eps_trend, 'EPS acceleration')
  const r = accel(s.rev_accel_quarters, s.rev_trend, 'Sales acceleration')
  if (e) out.push(e)
  if (r) out.push(r)

  for (const [n, what] of [[s.eps_25_quarters, 'EPS'], [s.rev_25_quarters, 'Sales']]) {
    if (n >= 2) out.push({ key: `25-${what}`, label: `${what} up 25% or more`, value: `${n} straight`, tone: 'up',
      hint: `Latest quarters in a row in which ${what === 'EPS' ? 'EPS' : 'sales'} grew at least 25% on the year before.` })
  }

  if (s.eps_beats_of >= MIN_BEAT_SAMPLE) {
    out.push({
      key: 'epsbeat', label: 'EPS beat rate',
      value: `${s.eps_beats} of ${s.eps_beats_of}`,
      tone: s.eps_beats * 2 >= s.eps_beats_of ? 'up' : 'down',
      hint: 'Quarters that beat the EPS consensus, out of those where a comparable consensus existed.',
    })
  }
  if (s.rev_beats_of >= MIN_BEAT_SAMPLE) {
    out.push({
      key: 'revbeat', label: 'Sales beat rate',
      value: `${s.rev_beats} of ${s.rev_beats_of}`,
      tone: s.rev_beats * 2 >= s.rev_beats_of ? 'up' : 'down',
      hint: 'Quarters that beat the revenue consensus, out of those where a comparable consensus existed.',
    })
  }
  if (s.double_beat_streak > 0) {
    out.push({
      key: 'double', label: 'Beat both',
      value: `${s.double_beat_streak} straight`,
      tone: 'up',
      hint: 'Consecutive most-recent quarters beating BOTH the EPS and the revenue consensus. A quarter that cannot be scored ends the run rather than counting as a miss.',
    })
  }
  if (s.net_margin_pct != null) {
    out.push({
      key: 'margin', label: 'Net margin',
      value: `${Number(s.net_margin_pct).toFixed(1)}%`,
      series: s.net_margin_series || null,
      hint: 'Net income as a share of revenue in the latest reported quarter.',
    })
  }
  if (s.net_margin_delta_pp != null) {
    const d = Number(s.net_margin_delta_pp)
    out.push({
      key: 'marginyoy', label: 'Margin vs year ago',
      // Percentage POINTS: 60% to 68% is +8pp, and "+13%" would be a different
      // and misleading claim.
      value: `${d > 0 ? '+' : d < 0 ? '−' : ''}${Math.abs(d).toFixed(1)} pts`,
      tone: d > 0 ? 'up' : d < 0 ? 'down' : 'none',
      hint: 'Change in net margin against the same fiscal quarter one year earlier, in percentage points.',
    })
  }
  if (s.roe_pct != null) {
    out.push({ key: 'roe', label: 'Return on equity', value: `${Number(s.roe_pct).toFixed(1)}%`,
      tone: s.roe_pct >= 17 ? 'up' : s.roe_pct < 0 ? 'down' : 'none',
      hint: 'Net income in the latest fiscal year over the average shareholder equity. 17% or more is the mark of a leader.' })
  }
  for (const [label, three, five] of [['EPS growth', s.eps_cagr_3y_pct, s.eps_cagr_5y_pct],
    ['Sales growth', s.sales_cagr_3y_pct, s.sales_cagr_5y_pct]]) {
    const n = five != null ? 5 : 3
    const v = five ?? three
    if (v == null) continue
    const { text, tone } = moveCell(v)
    out.push({ key: `cagr-${label}`, label: `${label}, ${n} years`, value: `${text} a year`, tone,
      hint: `Compound yearly growth over the last ${n} reported fiscal years.` })
  }
  // One fact under its own heading is chrome, not research.
  return out.length >= 2 ? out : []
}

// ── row expansion ───────────────────────────────────────────────────────────
/**
 * The detail behind a reported quarter — an actual-vs-estimate COMPARISON
 * rather than a restatement of the row above it.
 *
 * Every entry is omitted when its data is absent, so the block never pads
 * itself with em dashes to look complete.
 */
export function expansionModel(q, ccy = null) {
  if (!q) return null
  const epsSurprise = surpriseCell(q.eps_surprise_pct, q.eps_surprise_abs, true, ccy)
  const revSurprise = surpriseCell(q.rev_surprise_pct, q.rev_surprise_abs, false, ccy)
  const noConsensus = q.eps_surprise_note === 'no_comparable_estimate'

  const groups = []
  const spread = (key, title, low, high, n, fmt) => {
    if (n > 1 && low != null && high != null) {
      groups.push({ key, title, range: `${fmt(low, ccy)} to ${fmt(high, ccy)}`, analysts: String(n) })
    }
  }
  if (q.reported === false || q.estimate === true) {
    spread('eps', 'EPS', q.eps_low, q.eps_high, q.eps_analysts, epsIn)
    spread('rev', 'Revenue', q.revenue_low, q.revenue_high, q.revenue_analysts, salesIn)
    const ends = fmtDateLong(q.period_end)
    const facts = ends ? [{ k: 'Period ends', v: ends }] : []
    const span = (g, fmt) => g[0] === g[1] ? fmt(g[0], ccy) : `${fmt(g[0], ccy)} to ${fmt(g[1], ccy)}`
    for (const [k, g, was, fmt] of [['Company guides EPS', q.guide_eps, q.guide_eps_was, epsIn],
      ['Company guides revenue', q.guide_revenue, q.guide_revenue_was, salesIn]]) {
      if (!Array.isArray(g)) continue
      const moved = Array.isArray(was) ? ` (${(g[0] + g[1]) > (was[0] + was[1]) ? 'raised' : 'lowered'} from ${span(was, fmt)})` : ''
      facts.push({ k, v: span(g, fmt) + moved })
    }
    if (q.ebitda_estimate != null) facts.push({ k: 'EBITDA estimate', v: salesIn(q.ebitda_estimate, ccy) })
    if (q.net_income_estimate != null) facts.push({ k: 'Net income estimate', v: salesIn(q.net_income_estimate, ccy) })
    for (const [k, was] of [['EPS estimate 30 days ago', q.eps_30d], ['EPS estimate 90 days ago', q.eps_90d]]) {
      if (was == null) continue
      const pct = was ? (q.eps_estimate - was) / Math.abs(was) * 100 : null
      facts.push({ k, v: `${epsIn(was, ccy)}${pct == null ? '' : ` (${Math.abs(pct) < 0.5 ? 'unchanged' : `${moveCell(pct).text} since`})`}` })
    }
    return { groups, facts, notes: [] }
  }
  if (q.eps_actual != null || q.eps_estimate != null) {
    groups.push({
      key: 'eps',
      title: 'EPS',
      actual: q.eps_actual != null ? epsIn(q.eps_actual, ccy) : null,
      estimate: q.eps_estimate != null ? epsIn(q.eps_estimate, ccy) : null,
      surprise: epsSurprise,
    })
  }
  if (q.revenue_actual != null || q.revenue_estimate != null) {
    groups.push({
      key: 'rev',
      title: 'Revenue',
      actual: q.revenue_actual != null ? salesIn(q.revenue_actual, ccy) : null,
      estimate: q.revenue_estimate != null ? salesIn(q.revenue_estimate, ccy) : null,
      surprise: revSurprise,
    })
  }

  const facts = profitFacts(q, ccy)
  const ended = fmtDateLong(q.period_end)
  if (ended) facts.push({ k: 'Period ended', v: ended })
  const reported = fmtDateLong(q.report_date)
  if (reported) facts.push({ k: 'Reported', v: reported })
  if (q.sales_checked === 'sec') facts.push({ k: 'Sales', v: 'Match the SEC filing' })
  else if (q.sales_filed != null) {
    facts.push({ k: 'Sales', v: `The SEC filing's revenue line is ${exactSalesIn(q.sales_filed, ccy)}, a different definition of sales` })
  }
  if (q.sales_checked === 'press_release') facts.push({ k: 'Sales', v: "Match the company's press release" })
  if (q.eps_checked === 'press_release') facts.push({ k: 'EPS', v: "Matches the company's press release" })
  else if (q.eps_gaap_checked === 'press_release') facts.push({ k: 'GAAP EPS', v: "Matches the company's press release" })
  if (q.eps_filed_checked === 'sec') facts.push({ k: 'GAAP EPS', v: 'Matches the SEC filing' })

  const notes = []
  const rv = q.revised
  if (rv && typeof rv === 'object') {
    const on = fmtDateLong(rv.on)
    const was = [
      rv.eps != null && `EPS ${epsIn(rv.eps, ccy)}`,
      rv.eps_gaap != null && `GAAP EPS ${epsIn(rv.eps_gaap, ccy)}`,
      rv.rev != null && `sales ${exactSalesIn(rv.rev, ccy)}`,
    ].filter(Boolean)
    if (was.length) {
      notes.push(`Revised since it was first shown here${on ? ` on ${on}` : ''}: it was ${was.join(', ')}. `
        + 'A company restating, the data feed correcting itself, or a check against the filing can each do this.')
    }
  }
  if (q.preliminary) {
    notes.push(q.preliminary_source === 'sec'
      ? 'Preliminary, from the company\'s release on the SEC\'s feed minutes after it was filed: sales as filed, EPS when the verified figures arrive.'
      : 'Preliminary, from the newswire moments after the release. The verified figures replace it as soon as they arrive.')
  }
  if (q.eps_yoy_note === 'gaap_basis') {
    notes.push('The year-ago EPS is GAAP only, so growth is GAAP EPS against GAAP EPS.')
  }
  if (q.eps_yoy_note === 'basis_differs') {
    notes.push('The year-ago EPS is on a different basis (GAAP against adjusted), so no growth rate is shown.')
  }
  if (noConsensus) {
    notes.push(
      String(q.eps_basis || '').startsWith('gaap')
        ? 'No consensus on a comparable basis for this quarter, so no surprise is shown. The figures above are GAAP diluted EPS as reported.'
        : 'No consensus on a comparable basis for this quarter, so no surprise is shown.')
  }
  if (q.eps_surprise_note === 'near_zero_estimate') {
    notes.push('The EPS consensus was close to zero, so the surprise is shown as an absolute amount — a percentage would overstate a few cents.')
  }
  if (q.rev_surprise_note === 'definition_differs') {
    notes.push('Sales and the sales estimate are too far apart to measure the same thing (fee revenue against total revenue, or a half year against a quarter), so no sales surprise is shown or counted.')
  }
  if (q.revenue_note === 'half_year_figure' || q.eps_note === 'half_year_figure') {
    notes.push('The data feed gave this quarter the figure for the whole half year it closes (the company files its statements every six months), so it is not shown as the quarter\'s.')
  }
  if (q.revenue_note === 'feed_repeat') {
    notes.push('The data feed gave this quarter the same sales, to the dollar, as the quarter beside it, a copy rather than a result, so no sales figure is shown.')
  }
  if (q.revenue_note === 'feed_unit_slip') {
    notes.push('The data feed gave sales a hundred times the quarters on either side, a unit error, so no sales figure is shown.')
  }
  if (q.revenue_note === 'negative_sales') {
    notes.push('The data feed gave sales below zero (a fund\'s or a lender\'s income net of its investment losses), which is not a sales figure, so none is shown.')
  }
  if (q.eps_estimate_note === 'feed_unit_slip') {
    notes.push('The EPS estimate was the result moved by a power of ten, to the last digit, a unit or share-count error in the data feed, so no estimate or surprise is shown.')
  }
  if (q.revenue_estimate_note === 'feed_unit_slip') {
    notes.push('The sales estimate was the result moved by a power of ten, to the last digit, a unit error in the data feed, so no estimate or surprise is shown.')
  }
  if (q.eps_yoy_note === 'loss_narrowing' || q.eps_yoy_note === 'loss_widening') {
    notes.push('EPS was negative in both this quarter and the year-ago quarter, so the change compares the size of the losses.')
  }
  return { groups, facts, notes }
}

// ── the chart ───────────────────────────────────────────────────────────────
const REACTION_DAYS = 30           // the view's right edge after a report: the lead-up and the move after it

/** Where "Show on chart" puts the view's right edge for a report on `day`: a month on, or today. */
export function reportViewEnd(day, now = Date.now()) {
  const t = Date.parse(`${String(day || '').slice(0, 10)}T12:00:00Z`)
  if (!Number.isFinite(t)) return null
  return Math.min(t + REACTION_DAYS * 86400000, now)
}

// ── optional columns (the column chooser) ──────────────────────────────────
const textCell = text => (text == null ? null : { text })
const pct1 = v => (typeof v === 'number' && Number.isFinite(v) ? `${v.toFixed(1)}%` : null)

/**
 * The columns a member may add to the quarterly table, in the order they appear. Each `cell` reads
 * one row (a result or an estimate) and answers { text, tone? } or null for an empty cell. A
 * column that means nothing for a kind of row (a range on a result) answers null there; nothing is
 * filled in to make a column look complete.
 */
export const EXTRA_COLUMNS = [
  { key: 'gross_margin', name: 'Gross margin', label: 'Gross mgn', title: 'Gross margin: gross profit as a share of sales.', px: 64,
    cell: r => (r.estimate ? null : textCell(pct1(r.source?.gross_margin_pct))) },
  { key: 'operating_margin', name: 'Operating margin', label: 'Op. mgn', title: 'Operating margin: operating income as a share of sales.', px: 60,
    cell: r => (r.estimate ? null : textCell(pct1(r.source?.operating_margin_pct))) },
  { key: 'net_margin', name: 'Net margin', label: 'Net mgn', title: 'Net margin: net income as a share of sales.', px: 60,
    cell: r => (r.estimate ? null : textCell(pct1(r.source?.net_margin_pct))) },
  { key: 'free_cash_flow', name: 'Free cash flow', label: 'FCF', title: 'Free cash flow for the quarter.', px: 66,
    cell: r => (r.estimate || r.source?.free_cash_flow == null ? null
      : { text: salesIn(r.source.free_cash_flow, r.ccy), tone: r.source.free_cash_flow < 0 ? 'down' : null }) },
  { key: 'range', name: 'EPS range (estimates)', label: 'EPS range', title: 'The lowest and highest EPS estimate among the analysts.', px: 96,
    cell: r => (!r.estimate || r.source?.eps_low == null || r.source?.eps_high == null ? null
      : textCell(`${epsIn(r.source.eps_low, r.ccy)}–${epsIn(r.source.eps_high, r.ccy)}`)) },
  { key: 'analysts', name: 'Analysts (estimates)', label: 'Analysts', title: 'How many analysts the EPS estimate is drawn from.', px: 58,
    cell: r => (!r.estimate || r.source?.eps_analysts == null ? null : textCell(String(Math.round(r.source.eps_analysts)))) },
  { key: 'revision', name: 'Estimate change, 30 days (estimates)', label: 'Est. 30d', title: 'How far the EPS estimate has moved in the last 30 days.', px: 62,
    cell: r => {
      const now = r.source?.eps_estimate
      const was = r.source?.eps_30d
      if (!r.estimate || now == null || was == null || Math.abs(was) < 0.01) return null
      const move = (now - was) / Math.abs(was) * 100
      return { text: fmtPct(move, 1), tone: Math.abs(move) < 0.05 ? 'none' : move > 0 ? 'up' : 'down' }
    } },
]

/** The chosen keys a member's saved choice still names, in the table's own order. */
export function chosenColumns(saved) {
  const want = new Set(Array.isArray(saved) ? saved : [])
  return EXTRA_COLUMNS.filter(c => want.has(c.key))
}

/** The grid tracks and the width the chosen columns add, for the table's --et-extra / --et-extra-w. */
export function extraTracks(cols) {
  // px is the columns' own width; the gap before each one is the table's --et-gap, which the
  // CSS adds per column (n), because it changes with the panel's width.
  return { tracks: cols.map(c => `${c.px}px`).join(' '), px: cols.reduce((n, c) => n + c.px, 0), n: cols.length }
}
