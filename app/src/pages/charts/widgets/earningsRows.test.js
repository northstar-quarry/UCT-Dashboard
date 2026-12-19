/**
 * The Earnings row model — the table's correctness, without mounting anything.
 *
 * What these pin down: the value language (which cell gets gold, green, red or a
 * word), the row/section ordering, the estimate-vs-reported distinction, history
 * depth, the summary strip's refusal to invent placeholders, and the expansion's
 * actual-vs-estimate comparison.
 */
import { describe, it, expect } from 'vitest'
import {
  fmtEps, fmtSales, fmtPct, shortLabel,
  growthCell, surpriseCell,
  barsModel, buildRows, headline, hiddenCount, nextReportNote, qualityFacts, expansionModel, tableExport,
  EXTRA_COLUMNS, chosenColumns, extraTracks, halfYearNote, periodWord,
  reactionNamed,
} from './earningsRows'

// ── fixtures ────────────────────────────────────────────────────────────────
const quarter = (fy, fq, over = {}) => ({
  fiscal_year: fy, fiscal_quarter: fq, label: `FY${fy} Q${fq}`,
  reported: true, period_end: '2026-05-28', report_date: '2026-06-25',
  eps_actual: 2.5, eps_estimate: 2.3, revenue_actual: 1.0e10, revenue_estimate: 9.5e9,
  eps_yoy_pct: 40, rev_yoy_pct: 30,
  eps_surprise_pct: 8.7, rev_surprise_pct: 5.3,
  net_margin_pct: 24.4, eps_basis: 'consensus_comparable',
  ...over,
})
const estimate = (fy, fq, over = {}) => ({
  fiscal_year: fy, fiscal_quarter: fq, label: `FY${fy} Q${fq}`,
  reported: false, eps_estimate: 3.1, revenue_estimate: 1.2e10,
  eps_yoy_pct: 24, rev_yoy_pct: 20, report_date: '2026-09-24',
  ...over,
})
const intel = (over = {}) => ({
  quarters: [quarter(2026, 3), quarter(2026, 2), quarter(2026, 1)],
  estimates: [estimate(2027, 1), estimate(2026, 4)],
  annual: { reported: [], estimates: [] },
  summary: {},
  meta: {},
  ...over,
})


describe('formatting', () => {
  it('formats EPS with a sign inside the dollar', () => {
    expect(fmtEps(24.67)).toBe('$24.67')
    expect(fmtEps(-0.4)).toBe('-$0.40')
    expect(fmtEps(null)).toBe('—')
  })

  it('scales sales to the right magnitude', () => {
    expect(fmtSales(4.146e10)).toBe('$41.46B')
    expect(fmtSales(9.3e9)).toBe('$9.30B')
    expect(fmtSales(5.21e7)).toBe('$52.10M')       // under $100M: two decimals (SFHG read "$11M")
    expect(fmtSales(11_238_150)).toBe('$11.24M')
    expect(fmtSales(99_999_999)).toBe('$100M')     // rounds into the next band, never "$100.00M"
    expect(fmtSales(8.68e8)).toBe('$868M')
    expect(fmtSales(null)).toBe('—')
  })

  it('compresses four-figure growth so the column never has to widen', () => {
    expect(fmtPct(1400)).toBe('+1.4K%')
    expect(fmtPct(346)).toBe('+346%')
    expect(fmtPct(-9)).toBe('−9%')
    expect(fmtPct(0)).toBe('0%')
    expect(fmtPct(-0.03, 1)).toBe('0.0%')       // never a signed zero
  })

  it('drops the century for the narrow period form', () => {
    expect(shortLabel('FY2026 Q3')).toBe('FY26 Q3')
    expect(shortLabel('FY2026')).toBe('FY26')
  })
})


describe('growth cells — the approved colour language', () => {
  it('is green above zero and red below', () => {
    expect(growthCell(40, null)).toMatchObject({ text: '+40%', tone: 'up' })
    expect(growthCell(-9, null)).toMatchObject({ text: '−9%', tone: 'down' })
  })

  it('turns gold at 100% and stays gold above it', () => {
    expect(growthCell(100, null).tone).toBe('gold')
    expect(growthCell(346, null).tone).toBe('gold')
    expect(growthCell(1400, null)).toMatchObject({ text: '+1.4K%', tone: 'gold' })
  })

  it('is not gold just below the threshold', () => {
    expect(growthCell(99.9, null).tone).toBe('up')
  })

  it('renders a swing through zero as a state, not a percentage', () => {
    expect(growthCell(null, 'turned_profitable'))
      .toMatchObject({ text: 'Profitable', tone: 'up', semantic: true })
    expect(growthCell(null, 'turned_negative'))
      .toMatchObject({ text: 'To loss', tone: 'down', semantic: true })
  })

  it('a state wins even when the backend also sent a percentage', () => {
    expect(growthCell(430, 'turned_profitable').text).toBe('Profitable')
  })

  it('never golds a loss that merely narrowed', () => {
    // Both periods lost money. +100% "growth" here is a shrinking loss, not a
    // business that tripled, so it must not wear the triple-digit signal.
    const cell = growthCell(100, 'loss_narrowing')
    expect(cell.tone).toBe('up')
    expect(cell.fromLoss).toBe(true)
  })

  it('returns nothing when there is no comparison to make', () => {
    expect(growthCell(null, null)).toBeNull()
    expect(growthCell(undefined, undefined)).toBeNull()
  })
})


describe('surprise cells', () => {
  it('labels a beat and a miss in plain language', () => {
    expect(surpriseCell(8.7, 0.2, true)).toMatchObject({ text: 'Beat by 8.7%', tone: 'up' })
    expect(surpriseCell(-4.1, -0.1, true)).toMatchObject({ text: 'Missed by 4.1%', tone: 'down' })
  })

  it('calls a sub-half-percent difference in line', () => {
    expect(surpriseCell(0.2, 0.01, true).text).toBe('In line')
  })

  it('falls back to an absolute amount when the estimate was near zero', () => {
    expect(surpriseCell(null, 0.02, true)).toMatchObject({ text: 'Beat by $0.02', tone: 'up' })
    expect(surpriseCell(null, 4.0e8, false)).toMatchObject({ text: 'Beat by $400M', tone: 'up' })
  })

  it('returns nothing without a comparable consensus', () => {
    expect(surpriseCell(null, null, true)).toBeNull()
  })
})


describe('buildRows — quarterly', () => {
  it('leads with the latest result; the estimates follow under their own head', () => {
    const rows = buildRows(intel(), 'quarterly', 8)
    expect(rows.map(r => r.kind === 'section' ? r.title : r.label)).toEqual([
      'FY2026 Q3', 'FY2026 Q2', 'FY2026 Q1',
      'Estimates', 'FY2026 Q4', 'FY2027 Q1',
    ])
  })

  it('reads estimate rows off the estimate fields, reported off the actuals', () => {
    const rows = buildRows(intel(), 'quarterly', 8).filter(r => r.kind === 'row')
    const est = rows.find(r => r.label === 'FY2026 Q4')
    const rep = rows.find(r => r.label === 'FY2026 Q3')
    expect(est.estimate).toBe(true)
    expect(est.eps).toBe('$3.10')            // eps_estimate
    expect(rep.estimate).toBe(false)
    expect(rep.eps).toBe('$2.50')            // eps_actual
  })

  it('only reported rows can expand — an estimate has no actual to compare', () => {
    const rows = buildRows(intel(), 'quarterly', 8).filter(r => r.kind === 'row')
    expect(rows.find(r => r.label === 'FY2026 Q4').expandable).toBe(false)
    expect(rows.find(r => r.label === 'FY2026 Q3').expandable).toBe(true)
  })

  it('caps reported history at the limit but never caps estimates', () => {
    const many = intel({
      quarters: Array.from({ length: 12 }, (_, i) => quarter(2026, 3, { label: `Q${i}` })),
    })
    const rows = buildRows(many, 'quarterly', 8).filter(r => r.kind === 'row')
    expect(rows.filter(r => r.estimate)).toHaveLength(2)
    expect(rows.filter(r => !r.estimate)).toHaveLength(8)
  })

  it('marks a negative EPS so the level can take the down colour', () => {
    const rows = buildRows(intel({ quarters: [quarter(2026, 3, { eps_actual: -0.4 })] }),
      'quarterly', 8).filter(r => r.kind === 'row' && !r.estimate)
    expect(rows[0].epsNegative).toBe(true)
    expect(rows[0].eps).toBe('-$0.40')
  })

  it('omits a section that has no rows', () => {
    const rows = buildRows(intel({ estimates: [] }), 'quarterly', 8)
    expect(rows.some(r => r.kind === 'section' && r.title === 'Estimates')).toBe(false)
  })

  it('returns nothing for an empty payload', () => {
    expect(buildRows(null, 'quarterly', 8)).toEqual([])
    expect(buildRows({}, 'quarterly', 8)).toEqual([])
  })
})


describe('buildRows — annual uses the same architecture', () => {
  const annualIntel = intel({
    annual: {
      estimates: [
        { fiscal_year: 2027, label: 'FY2027', estimate: true, eps: 12, revenue: 5e10, eps_yoy_pct: 20, yoy_basis: 'vs_estimate' },
        { fiscal_year: 2026, label: 'FY2026', estimate: true, eps: 10, revenue: 4e10, eps_yoy_pct: 150, yoy_basis: 'vs_actual' },
      ],
      reported: [
        { fiscal_year: 2025, label: 'FY2025', estimate: false, eps: 4, revenue: 3e10, eps_yoy_pct: 100 },
        { fiscal_year: 2024, label: 'FY2024', estimate: false, eps: 2, revenue: 2e10, eps_yoy_pct: -20 },
      ],
    },
  })

  it('produces the same row shape as quarterly', () => {
    const rows = buildRows(annualIntel, 'annual', 8).filter(r => r.kind === 'row')
    const r = rows[0]
    expect(Object.keys(r)).toEqual(expect.arrayContaining(
      ['label', 'estimate', 'eps', 'epsGrowth', 'sales', 'salesGrowth', 'expandable']))
    expect(r.label).toBe('FY2025')
    expect(r.sales).toBe('$30.00B')
  })

  it('keeps the reported-then-estimates order', () => {
    const rows = buildRows(annualIntel, 'annual', 8)
    expect(rows.map(r => r.kind === 'section' ? r.title : r.label)).toEqual([
      'FY2025', 'FY2024', 'Estimates', 'FY2026', 'FY2027',
    ])
  })

  it('flags an estimate whose growth is measured against another estimate', () => {
    const rows = buildRows(annualIntel, 'annual', 8).filter(r => r.kind === 'row')
    expect(rows.find(r => r.label === 'FY2027').projectedGrowth).toBe(true)
    expect(rows.find(r => r.label === 'FY2026').projectedGrowth).toBe(false)
  })

  it('warns once, on the section, when growth is estimate-over-estimate', () => {
    // FY2027's growth is measured against the FY2026 ESTIMATE, so there is no
    // reported figure underneath it. Said once on the section head rather than
    // repeated on every row it applies to.
    const rows = buildRows(annualIntel, 'annual', 8)
    const est = rows.find(r => r.kind === 'section' && r.title === 'Estimates')
    expect(est.note).toMatch(/FY2027 compares one consensus estimate with another/)
  })

  it('carries no caveat when every estimate is measured against an actual', () => {
    const clean = intel({ annual: {
      estimates: [{ fiscal_year: 2026, label: 'FY2026', estimate: true, eps: 10, revenue: 4e10, eps_yoy_pct: 20, yoy_basis: 'vs_actual' }],
      reported: [{ fiscal_year: 2025, label: 'FY2025', estimate: false, eps: 8, revenue: 3e10 }],
    } })
    const est = buildRows(clean, 'annual', 8).find(r => r.kind === 'section' && r.title === 'Estimates')
    expect(est.note).toBeNull()
  })

  it('applies the same gold threshold', () => {
    const rows = buildRows(annualIntel, 'annual', 8).filter(r => r.kind === 'row')
    expect(rows.find(r => r.label === 'FY2025').epsGrowth.tone).toBe('gold')
    expect(rows.find(r => r.label === 'FY2024').epsGrowth.tone).toBe('down')
  })
})


describe('history depth', () => {
  it('counts what is hidden beyond the limit', () => {
    const many = intel({ quarters: Array.from({ length: 12 }, () => quarter(2026, 3)) })
    expect(hiddenCount(many, 'quarterly', 8)).toBe(4)
    expect(hiddenCount(many, 'quarterly', 12)).toBe(0)
  })

  it('is zero when there is nothing more to show', () => {
    expect(hiddenCount(intel(), 'quarterly', 8)).toBe(0)
    expect(hiddenCount(null, 'quarterly', 8)).toBe(0)
  })
})


describe('next report — the one fact the table does not already state', () => {
  it('reads the scheduled date', () => {
    expect(nextReportNote(intel({ summary: { next_report_date: '2026-09-30' } })))
      .toEqual({ label: 'Next report', value: 'Sep 30' })
  })

  it('says TBD when a forward quarter exists with no scheduled date', () => {
    expect(nextReportNote(intel({ summary: {} })).value).toBe('Date TBD')
  })

  it('returns nothing when there is no forward quarter at all', () => {
    expect(nextReportNote(intel({ estimates: [], summary: {} }))).toBeNull()
    expect(nextReportNote(null)).toBeNull()
  })

  it('adds no confirmed/estimated marker — the source does not provide one', () => {
    // FMP future rows and the Finnhub calendar both hand us a bare date with no
    // scheduling status, so any "EST" or "confirmed" tag would be invented.
    const v = nextReportNote(intel({ summary: { next_report_date: '2026-09-30' } })).value
    expect(v).toBe('Sep 30')
    expect(v).not.toMatch(/est|confirm/i)
  })

  it.each([
    ['2026-12-10', 'today'], ['2026-12-11', 'tomorrow'], ['2027-02-24', 'in 76 days'], ['2026-12-01', ''],
  ])('counts the days to %s, late in the evening too', (date, after) => {
    const [next] = headline(intel({ summary: { next_report_date: date } }), new Date(2026, 11, 10, 23, 30))
    expect(next.after).toBe(after)
  })

  it('says nothing it does not know', () => {
    expect(headline(intel({ estimates: [], summary: { eps_beats: 1, eps_beats_of: 2 } }))).toEqual([])
  })
})


describe('growth over the quarter before', () => {
  const qoq = (quarters, estimates = []) => buildRows(intel({ quarters, estimates }), 'quarterly', 8, 'qoq')
    .filter(r => r.kind === 'row')

  it('compares with the quarter before, and an estimate with the result before it', () => {
    const [q, , e] = qoq([quarter(2026, 4, { eps_actual: 3 }), quarter(2026, 3, { eps_actual: 2 })],
      [estimate(2027, 1, { eps_estimate: 3.3 })])
    expect(q.epsGrowth.text).toBe('+50%')
    expect(e.epsGrowth.text).toBe('+10%')             // across the fiscal year end
  })

  it('never reads a missing quarter as the one before', () => {
    const [q] = qoq([quarter(2026, 4, { eps_actual: 3 }), quarter(2026, 2, { eps_actual: 2 })])
    expect(q.epsGrowth).toBeNull()
    expect(q.salesGrowth).toBeNull()
  })

  it('never compares GAAP with adjusted; sales have no such basis', () => {
    const [q] = qoq([quarter(2026, 4), quarter(2026, 3, { eps_basis: 'gaap', eps_actual: 1 })])
    expect(q.epsGrowth).toBeNull()
    expect(q.salesGrowth).not.toBeNull()
  })

  it('says a swing through zero in words', () => {
    expect(qoq([quarter(2026, 4, { eps_actual: 1 }), quarter(2026, 3, { eps_actual: -1 })])[0].epsGrowth.text).toBe('Profitable')
    expect(qoq([quarter(2026, 4, { eps_actual: -1 }), quarter(2026, 3, { eps_actual: 1 })])[0].epsGrowth.text).toBe('To loss')
    const worse = qoq([quarter(2026, 4, { eps_actual: -2 }), quarter(2026, 3, { eps_actual: -1 })])[0].epsGrowth
    expect(worse).toMatchObject({ text: '−100%', tone: 'down' })
  })
})


describe('the acceleration mark', () => {
  const first = (...growth) => buildRows(intel({ quarters: growth.map((g, i) =>
    quarter(2026, 4 - i, g === null ? { eps_yoy_pct: null } : typeof g === 'number' ? { eps_yoy_pct: g } : g)) }))[0].accelerating

  it('needs the growth rate to rise twice running', () => {
    expect(first(60, 40, 20)).toBe(true)
    expect(first(60, 40, 50)).toBe(false)
    expect(first(60, 40)).toBe(false)
    expect(first(60, null, 20)).toBe(false)
  })

  it('does not count a loss that shrank', () => {
    expect(first(60, { eps_yoy_pct: 40, eps_yoy_note: 'loss_narrowing' }, 20)).toBe(false)
  })
})


describe('the bars', () => {
  const run = (n, f = () => ({})) => intel({ quarters: Array.from({ length: n }, (_, i) =>
    quarter(2026 - Math.floor(i / 4), 4 - i % 4, f(i))) })

  it('shows eight results and two estimates, oldest first, the latest result marked', () => {
    const b = barsModel(run(12), 'eps')
    expect(b).toHaveLength(10)
    expect(b.findIndex(x => x.latest)).toBe(7)
    expect(b.map(x => x.estimate)).toEqual([...Array(8).fill(false), true, true])
    expect(b[9].h).toBe(1)                              // the tallest
  })

  it('a loss points down, and a gap draws nothing', () => {
    const b = barsModel(run(8, i => ({ eps_actual: i === 0 ? -4 : i === 1 ? null : 2 })), 'eps')
    expect(b[7].h).toBe(-1)
    expect(b[6].h).toBe(0)
  })

  it('claims no trend from under four results', () => {
    expect(barsModel(run(3), 'eps')).toBeNull()
  })
})


describe('Earnings Quality — retrospective, and only when meaningful', () => {
  const rich = (over = {}) => intel({ summary: {
    eps_accel_quarters: 3, eps_trend: 'accelerating',
    rev_accel_quarters: 2, rev_trend: 'accelerating',
    eps_beats: 4, eps_beats_of: 5, rev_beats: 4, rev_beats_of: 5,
    double_beat_streak: 3,
    net_margin_pct: 68.1, net_margin_delta_pp: 12.4,
    ...over,
  } })

  it('reports EPS and Sales acceleration with a direction', () => {
    const f = qualityFacts(rich())
    expect(f[0]).toMatchObject({ label: 'EPS acceleration', value: '3 quarters', arrow: '↑', tone: 'up' })
    expect(f[1]).toMatchObject({ label: 'Sales acceleration', value: '2 quarters', arrow: '↑' })
  })

  it('marks deceleration with a down arrow', () => {
    const f = qualityFacts(rich({ eps_trend: 'decelerating' }))
    expect(f[0]).toMatchObject({ arrow: '↓', tone: 'down' })
  })

  it('singularises one quarter', () => {
    expect(qualityFacts(rich({ eps_accel_quarters: 1 }))[0].value).toBe('1 quarter')
  })

  it('states beat rates as a fraction of what was scoreable', () => {
    const f = qualityFacts(rich())
    expect(f.find(x => x.key === 'epsbeat')).toMatchObject({ value: '4 of 5', tone: 'up' })
    expect(f.find(x => x.key === 'revbeat')).toMatchObject({ value: '4 of 5' })
  })

  it('suppresses a beat rate computed from too small a sample', () => {
    // Two quarters is an anecdote, not a rate.
    const f = qualityFacts(rich({ eps_beats: 2, eps_beats_of: 2, rev_beats_of: 2 }))
    expect(f.some(x => x.key === 'epsbeat')).toBe(false)
    expect(f.some(x => x.key === 'revbeat')).toBe(false)
  })

  it('turns a majority-miss rate red', () => {
    expect(qualityFacts(rich({ eps_beats: 1, eps_beats_of: 5 }))
      .find(x => x.key === 'epsbeat').tone).toBe('down')
  })

  it('reports net margin in percent and its change in POINTS', () => {
    const f = qualityFacts(rich())
    expect(f.find(x => x.key === 'margin').value).toBe('68.1%')
    expect(f.find(x => x.key === 'marginyoy')).toMatchObject({ value: '+12.4 pts', tone: 'up' })
  })

  it('signs a margin contraction', () => {
    expect(qualityFacts(rich({ net_margin_delta_pp: -3.5 }))
      .find(x => x.key === 'marginyoy')).toMatchObject({ value: '−3.5 pts', tone: 'down' })
  })

  it('attaches the margin series for a sparkline when one exists', () => {
    const f = qualityFacts(rich({ net_margin_series: [20, 24, 28, 33, 41, 68] }))
    expect(f.find(x => x.key === 'margin').series).toHaveLength(6)
    expect(qualityFacts(rich()).find(x => x.key === 'margin').series).toBeNull()
  })

  it('omits an acceleration run that does not exist', () => {
    const f = qualityFacts(rich({ eps_accel_quarters: null, eps_trend: null }))
    expect(f.some(x => x.key === 'EPS acceleration')).toBe(false)
  })

  it('suppresses the whole block when only one fact survives', () => {
    // A heading over a single number is chrome, not research.
    expect(qualityFacts(intel({ summary: { net_margin_pct: 68.1 } }))).toEqual([])
  })

  it('renders with just margin and its delta — two real facts', () => {
    const f = qualityFacts(intel({ summary: { net_margin_pct: 68.1, net_margin_delta_pp: 4.2 } }))
    expect(f.map(x => x.key)).toEqual(['margin', 'marginyoy'])
  })

  it('returns nothing for an empty payload', () => {
    expect(qualityFacts(null)).toEqual([])
    expect(qualityFacts(intel({ summary: {} }))).toEqual([])
  })
})


describe('quarterly and annual do not duplicate each other', () => {
  const both = intel({ annual: { estimates: [], reported: Array.from({ length: 9 }, (_, i) => ({
    fiscal_year: 2025 - i, label: `FY${2025 - i}`, estimate: false, eps: 5 - i, revenue: 3e10,
  })) } })

  it('the quarterly page carries NO annual section', () => {
    const titles = buildRows(both, 'quarterly', 8)
      .filter(r => r.kind === 'section').map(r => r.title)
    expect(titles).toEqual(['Estimates'])
  })

  it('the annual page shows the fiscal history WHOLE, never truncated to 8', () => {
    const yrs = buildRows(both, 'annual', 8).filter(r => r.kind === 'row')
    expect(yrs).toHaveLength(9)
  })

  it('offers no deeper-history control on the annual page', () => {
    expect(hiddenCount(both, 'annual', 8)).toBe(0)
  })
})


describe('row expansion — a comparison, not a restatement', () => {
  it('pairs each actual with its estimate and the resulting surprise', () => {
    const m = expansionModel(quarter(2026, 3))
    expect(m.groups.map(g => g.title)).toEqual(['EPS', 'Revenue'])
    expect(m.groups[0]).toMatchObject({ actual: '$2.50', estimate: '$2.30' })
    expect(m.groups[0].surprise.text).toBe('Beat by 8.7%')
    expect(m.groups[1]).toMatchObject({ actual: '$10.00B', estimate: '$9.50B' })
  })

  it('carries margin and the two dates as facts', () => {
    const m = expansionModel(quarter(2026, 3))
    expect(m.facts).toEqual([
      { k: 'Net margin', v: '24.4%' },
      { k: 'Period ended', v: 'May 28, 2026' },
      { k: 'Reported', v: 'June 25, 2026' },
    ])
  })

  it('omits a fact rather than padding with an em dash', () => {
    const m = expansionModel(quarter(2026, 3, { net_margin_pct: null, report_date: null }))
    expect(m.facts.map(f => f.k)).toEqual(['Period ended'])
  })

  it('explains why a surprise is absent on a GAAP-only quarter', () => {
    const m = expansionModel(quarter(2026, 3, {
      eps_estimate: null, revenue_estimate: null,
      eps_surprise_pct: null, rev_surprise_pct: null,
      eps_surprise_note: 'no_comparable_estimate', eps_basis: 'gaap_diluted',
    }))
    expect(m.groups[0].surprise).toBeNull()
    expect(m.notes[0]).toMatch(/GAAP diluted EPS as reported/)
  })

  it('explains a near-zero-estimate surprise', () => {
    const m = expansionModel(quarter(2026, 3, {
      eps_surprise_pct: null, eps_surprise_abs: 0.02,
      eps_surprise_note: 'near_zero_estimate',
    }))
    expect(m.groups[0].surprise.text).toBe('Beat by $0.02')
    expect(m.notes.join(' ')).toMatch(/close to zero/)
  })

  it('explains a loss-to-loss comparison so +75% is not read as profit growth', () => {
    const m = expansionModel(quarter(2026, 3, {
      eps_yoy_pct: 75, eps_yoy_note: 'loss_narrowing',
    }))
    expect(m.notes.join(' ')).toMatch(/negative in both/)
  })

  it('says when a figure has been revised since it was first shown, and what it was', () => {
    const m = expansionModel(quarter(2026, 3, { revised: { eps: 1.73, rev: 320937000, on: '2026-10-22' } }))
    const n = m.notes.join(' ')
    expect(n).toMatch(/Revised since it was first shown here on .*2026/)
    expect(n).toContain('EPS $1.73')
    expect(n).toContain('sales $320.94M')
    const big = expansionModel(quarter(2026, 3, { revised: { rev: 391035120000, on: '2026-10-22' } })).notes.join(' ')
    expect(big).toContain('sales $391.03512B')
    const small = expansionModel(quarter(2026, 3, { revised: { rev: 450000, on: '2026-10-22' } })).notes.join(' ')
    expect(small).toContain('sales $0.45M')
    expect(n).not.toContain('GAAP EPS')
    expect(expansionModel(quarter(2026, 3, { revised: { on: '2026-10-22' } })).notes.join(' ')).not.toMatch(/Revised/)
    expect(expansionModel(quarter(2026, 3, {})).notes.join(' ')).not.toMatch(/Revised/)
  })

  it('says why a sales figure the feed repeated is blank', () => {
    const m = expansionModel(quarter(2026, 3, { revenue_actual: null, revenue_note: 'feed_repeat' }))
    expect(m.notes.join(' ')).toMatch(/same sales, to the dollar/)
    expect(expansionModel(quarter(2026, 3, {})).notes.join(' ')).not.toMatch(/to the dollar/)
  })

  it('says why a sales figure the feed got wrong by a unit is blank', () => {
    const m = expansionModel(quarter(2026, 3, { revenue_actual: null, revenue_note: 'feed_unit_slip' }))
    expect(m.notes.join(' ')).toMatch(/unit error/)
    expect(expansionModel(quarter(2026, 3, {})).notes.join(' ')).not.toMatch(/unit error/)
  })

  it('says why sales below zero and a forecast slipped by a power of ten are blank', () => {
    const neg = expansionModel(quarter(2026, 3, { revenue_actual: null, revenue_note: 'negative_sales' })).notes.join(' ')
    expect(neg).toMatch(/below zero/)
    const eps = expansionModel(quarter(2026, 3, { eps_estimate: null, eps_estimate_note: 'feed_unit_slip' })).notes.join(' ')
    expect(eps).toMatch(/EPS estimate was the result moved by a power of ten/)
    const rev = expansionModel(quarter(2026, 3, { revenue_estimate: null, revenue_estimate_note: 'feed_unit_slip' })).notes.join(' ')
    expect(rev).toMatch(/sales estimate was the result moved by a power of ten/)
    const none = expansionModel(quarter(2026, 3, {})).notes.join(' ')
    expect(none).not.toMatch(/below zero|power of ten/)
  })

  it('handles a quarter with nothing to expand into', () => {
    const m = expansionModel({ fiscal_year: 2026, fiscal_quarter: 3 })
    expect(m.groups).toEqual([])
    expect(m.facts).toEqual([])
  })

  it('returns nothing for a missing quarter', () => {
    expect(expansionModel(null)).toBeNull()
  })
})

describe('currency: the symbol is the one the figures are in', () => {
  const tsm = { eps_actual: 4.6, revenue_actual: 46.06e9 }
  const cell = (over) => buildRows(intel({ quarters: [quarter(2026, 3, tsm)], estimates: [], ...over }))
    .find(r => r.kind === 'row')

  it('a foreign filer quoted in dollars keeps the dollar sign', () => {
    const r = cell({ currency: 'TWD', quarters_currency: 'USD' })
    expect([r.eps, r.sales]).toEqual(['$4.60', '$46.06B'])
  })
  it('a foreign filer quoted in its own currency never gets one', () => {
    const r = cell({ currency: 'TWD', quarters_currency: 'TWD' })
    expect(r.eps).toBe('4.60')
    expect(r.sales).toBe('TWD 46.06B')
  })
  it('an ordinary company is unchanged', () => {
    expect(cell({ currency: 'USD' }).sales).toBe('$46.06B')
    expect(cell({}).sales).toBe('$46.06B')
  })
  it('the row detail uses the same currency as the row', () => {
    const m = expansionModel({ eps_actual: 4.6, revenue_actual: 1e9 }, 'TWD')
    expect(m.groups.map(g => g.actual)).toEqual(['4.60', 'TWD 1.00B'])
  })
})

describe('what a row opens into', () => {
  const est = { label: 'FY2027 Q1', fiscal_year: 2027, fiscal_quarter: 1, reported: false, eps_estimate: 2, revenue_estimate: 1e9,
    eps_low: 1.8, eps_high: 2.3, eps_analysts: 9, revenue_low: 9e8, revenue_high: 1.1e9, revenue_analysts: 7 }

  it('an estimate opens into its range and how many analysts made it', () => {
    const row = buildRows({ quarters: [], estimates: [est] }).find(r => r.estimate)
    expect(row.expandable).toBe(true)
    const m = expansionModel(row.source, row.ccy)
    expect(m.groups).toEqual([
      { key: 'eps', title: 'EPS', range: '$1.80 to $2.30', analysts: '9' },
      { key: 'rev', title: 'Revenue', range: '$900M to $1.10B', analysts: '7' },
    ])
  })

  it('one analyst is not a range', () => {
    const solo = { ...est, eps_analysts: 1, revenue_analysts: 1 }
    const row = buildRows({ quarters: [], estimates: [solo] }).find(r => r.estimate)
    expect(row.expandable).toBe(false)
    expect(expansionModel(solo).groups).toEqual([])
  })

  it('a quarter and a year show what the filing says, in the filing currency', () => {
    const q = { label: 'x', reported: true, eps_actual: 1, gross_margin_pct: 61.23, operating_margin_pct: 30, net_margin_pct: 20,
      free_cash_flow: -2e9, shares_diluted: 24.5e9 }
    expect(expansionModel(q).facts).toEqual([
      { k: 'Gross margin', v: '61.2%' }, { k: 'Operating margin', v: '30.0%' }, { k: 'Net margin', v: '20.0%' },
      { k: 'Free cash flow', v: '-$2.00B' }, { k: 'Diluted shares', v: '24.50B' }])
    const y = { fiscal_year: 2025, estimate: false, eps: 1, revenue: 1, net_margin_pct: 5 }
    const rows = buildRows({ annual: { reported: [y, { ...y, fiscal_year: 2024, net_margin_pct: null }], estimates: [] } }, 'annual')
    expect(rows.map(r => r.expandable)).toEqual([true, false])
  })

  it('long-run growth reads five years, or three when five is not known', () => {
    const of = s => qualityFacts({ summary: { net_margin_pct: 1, ...s } }).filter(f => f.key.startsWith('cagr')).map(f => [f.label, f.value])
    expect(of({ eps_cagr_3y_pct: 30, eps_cagr_5y_pct: 25.4, sales_cagr_3y_pct: -3 }))
      .toEqual([['EPS growth, 5 years', '+25.4% a year'], ['Sales growth, 3 years', '−3.0% a year']])
  })
})

describe('the facts beside a number', () => {
  it('an estimate says where it was a month and a quarter ago', () => {
    const facts = expansionModel(estimate(2027, 1, { eps_estimate: 2.2, eps_30d: 2.0, eps_90d: 2.205 })).facts
    expect(facts.find(f => f.k.includes('30 days')).v).toBe('$2.00 (+10.0% since)')
    expect(facts.find(f => f.k.includes('90 days')).v).toContain('unchanged')
    expect(expansionModel(estimate(2027, 1)).facts.some(f => f.k.includes('ago'))).toBe(false)
  })
  it('sales that match the SEC filing say so, and EBITDA and net income estimates are listed', () => {
    const v = (q, k) => expansionModel(q).facts.find(f => f.k === k)?.v
    expect(v(quarter(2026, 3, { sales_checked: 'sec' }), 'Sales')).toBe('Match the SEC filing')
    expect(v(quarter(2026, 3, { sales_checked: 'press_release' }), 'Sales')).toBe("Match the company's press release")
    expect(v(quarter(2026, 3, { eps_checked: 'press_release' }), 'EPS')).toBe("Matches the company's press release")
    expect(v(quarter(2026, 3, { eps_gaap_checked: 'press_release' }), 'GAAP EPS')).toBe("Matches the company's press release")
    expect(v(quarter(2026, 3, { eps_checked: 'press_release', eps_gaap_checked: 'press_release' }), 'GAAP EPS')).toBeUndefined()
    expect(v(quarter(2026, 3, { eps_filed_checked: 'sec' }), 'GAAP EPS')).toBe('Matches the SEC filing')
    expect(v(quarter(2026, 3, {}), 'EPS')).toBeUndefined()
    expect(v(quarter(2026, 3), 'Sales')).toBeUndefined()
    const e = estimate(2027, 1, { ebitda_estimate: 2.5e9, net_income_estimate: 1.2e9 })
    expect([v(e, 'EBITDA estimate'), v(e, 'Net income estimate')]).toEqual(['$2.50B', '$1.20B'])
    expect(v(estimate(2027, 1), 'EBITDA estimate')).toBeUndefined()
  })
  it('what the company guided sits beside the consensus, with the range it replaced', () => {
    const v = (q, k) => expansionModel(q).facts.find(f => f.k === k)?.v
    const e = estimate(2026, 4, { guide_eps: [4.4, 4.5], guide_revenue: [10e9, 10e9], guide_eps_was: [4.2, 4.3] })
    expect(v(e, 'Company guides EPS')).toBe('$4.40 to $4.50 (raised from $4.20 to $4.30)')
    expect(v(e, 'Company guides revenue')).toBe('$10.00B')
    expect(v(estimate(2026, 4), 'Company guides EPS')).toBeUndefined()
  })
  it('the filed EPS is named only where it differs from the one shown', () => {
    const gaap = q => expansionModel(q).facts.find(f => f.k === 'GAAP EPS')?.v
    expect(gaap(quarter(2026, 3, { eps_gaap: 1.9 }))).toBe('$1.90')
    expect(gaap(quarter(2026, 3, { eps_gaap: 2.5 }))).toBeUndefined()
    expect(gaap(quarter(2026, 3))).toBeUndefined()
  })
  it('return on equity and a run of 25% quarters are among the quality facts', () => {
    const f = s => qualityFacts({ summary: { eps_beats: 8, eps_beats_of: 8, ...s } })
    expect(f({ roe_pct: 31.25, eps_25_quarters: 4 }).map(x => `${x.label} ${x.value} ${x.tone}`))
      .toEqual(expect.arrayContaining(['Return on equity 31.3% up', 'EPS up 25% or more 4 straight up']))
    expect(f({ roe_pct: -3, eps_25_quarters: 1 }).map(x => x.tone)).toContain('down')
    expect(f({ eps_25_quarters: 1 }).some(x => x.label.includes('25%'))).toBe(false)
  })
})

describe('a result only the newswire has', () => {
  const flash = quarter(2027, 1, { preliminary: true, eps_actual: 3.3 })
  const intel = { quarters: [quarter(2026, 4)], estimates: [estimate(2027, 1), estimate(2027, 2)], flash }
  it('is the first row, and its estimate is no longer expected', () => {
    const rows = buildRows(intel).filter(r => r.kind === 'row')
    expect(rows.map(r => [r.label, r.estimate, r.preliminary])).toEqual([
      ['FY2027 Q1', false, true], ['FY2026 Q4', false, false], ['FY2027 Q2', true, false]])
    expect(rows[0].eps).toBe('$3.30')
  })
  it('says it is preliminary when opened', () => {
    expect(expansionModel(flash).notes[0]).toMatch(/^Preliminary/)
    expect(expansionModel(quarter(2026, 4)).notes.join()).not.toMatch(/Preliminary/)
  })
})


describe('the table as text', () => {
  const many = intel({ quarters: Array.from({ length: 14 }, (_, i) =>
    quarter(2026 - Math.floor(i / 4), 4 - i % 4, { eps_yoy_pct: 40.123 + i })) })

  it('copies what the table shows, every period on record, estimates marked', () => {
    const lines = tableExport(many).tsv.split('\n')
    expect(lines[0].split('\t')).toEqual(['Quarter', 'Type', 'Reported', 'EPS', 'EPS YoY', 'Sales',
      'Sales YoY', 'EPS estimate', 'EPS surprise', 'Sales estimate', 'Sales surprise', 'Reaction'])
    expect(lines).toHaveLength(1 + 14 + 2)
    const first = lines[1].split('\t')
    expect(first.slice(0, 5)).toEqual(['FY2026 Q4', 'Reported', '2026-06-25', '$2.50', '+40%'])
    expect(first.slice(7, 11)).toEqual(['$2.30', '+8.7%', '$9.50B', '+5.3%'])     // estimate beside its surprise
    expect(lines.filter(l => l.includes('\tEstimate\t'))).toHaveLength(2)
  })

  it('downloads plain numbers, unrounded', () => {
    const lines = tableExport(many).csv.split('\n')
    expect(lines[0].endsWith(',Currency')).toBe(true)
    const first = lines[1].split(',')
    expect(first.slice(0, 11)).toEqual(['FY2026 Q4', 'Reported', '2026-06-25', '2.5', '40.12', '10000000000', '30',
      '2.3', '8.7', '9500000000', '5.3'])
    const est = lines.find(l => l.includes(',Estimate,')).split(',')
    expect(est[3]).toBe('3.1')                       // the estimate, not an actual
    expect(est.slice(7, 11)).toEqual(['', '', '', ''])   // a forecast has no estimate-against or surprise columns
    const odd = tableExport(intel({ estimates: [estimate(2027, 1, { eps_surprise_pct: 9 })] })).csv
    expect(odd.split('\n').find(l => l.includes(',Estimate,')).split(',')[8]).toBe('')
  })

  it('writes a state as words, and quotes a cell with a comma', () => {
    const csv = tableExport(intel({ quarters: [quarter(2026, 3, {
      label: 'FY2026, Q3', eps_yoy_pct: null, eps_yoy_note: 'turned_profitable' })] })).csv
    const row = csv.split('\n')[1]
    expect(row.startsWith('"FY2026, Q3",Reported')).toBe(true)
    expect(row).toContain(',Profitable,')
  })

  it('follows the QoQ choice and the annual view', () => {
    expect(tableExport(many, 'quarterly', 'qoq').tsv.split('\n')[0]).toContain('EPS QoQ')
    const yearly = tableExport(intel({ annual: { reported: [{ fiscal_year: 2025, label: 'FY2025', eps: 9.5,
      revenue: 4e10, eps_yoy_pct: 12 }], estimates: [] } }), 'annual')
    expect(yearly.csv.split('\n')[1].split(',').slice(0, 6)).toEqual(['FY2025', 'Reported', '9.5', '12', '40000000000', ''])
  })

  it('never claims a currency it was not given', () => {
    expect(tableExport(many).csv.split('\n')[1].endsWith(',')).toBe(true)
    expect(tableExport({ ...many, quarters_currency: 'EUR' }).csv.split('\n')[1].endsWith(',EUR')).toBe(true)
  })
})


describe('the optional columns', () => {
  const col = key => EXTRA_COLUMNS.find(c => c.key === key)
  const rep = (over = {}) => ({ estimate: false, ccy: null, source: { gross_margin_pct: 70.014, operating_margin_pct: 34.87,
    net_margin_pct: -2.5, free_cash_flow: -2.1e8, eps_estimate: 1.68, ...over } })
  const est = (over = {}) => ({ estimate: true, ccy: null, source: { eps_estimate: 3.1, eps_low: 2.9, eps_high: 3.4,
    eps_analysts: 24, eps_30d: 3.0, ...over } })

  it('keeps the table order and drops a key it no longer knows', () => {
    expect(chosenColumns(['analysts', 'gone', 'gross_margin']).map(c => c.key)).toEqual(['gross_margin', 'analysts'])
    expect(chosenColumns(null)).toEqual([])
  })

  it('adds one track per column and its width with the gap', () => {
    expect(extraTracks(chosenColumns(['gross_margin', 'analysts']))).toEqual({ tracks: '64px 58px', px: 64 + 58, n: 2 })
    expect(extraTracks([])).toEqual({ tracks: '', px: 0, n: 0 })
  })

  it('a result shows its margins and cash flow (its consensus sits under the result itself)', () => {
    expect(col('gross_margin').cell(rep())).toEqual({ text: '70.0%' })
    expect(col('net_margin').cell(rep())).toEqual({ text: '-2.5%' })
    expect(col('free_cash_flow').cell(rep()).tone).toBe('down')
    expect(col('consensus')).toBeUndefined()
    expect(col('gross_margin').cell(rep({ gross_margin_pct: null }))).toBeNull()
  })

  it('an estimate shows its range, analysts and 30-day move, and no margins', () => {
    expect(col('range').cell(est())).toEqual({ text: '$2.90–$3.40' })
    expect(col('analysts').cell(est())).toEqual({ text: '24' })
    expect(col('revision').cell(est())).toEqual({ text: '+3.3%', tone: 'up' })
    expect(col('revision').cell(est({ eps_30d: 3.2 })).tone).toBe('down')
    expect(col('revision').cell(est({ eps_30d: null }))).toBeNull()
    expect(col('revision').cell(est({ eps_30d: 0.001 }))).toBeNull()       // no rate off a near-zero base
    expect(col('gross_margin').cell(est({ gross_margin_pct: 50 }))).toBeNull()
  })

  it('a result has no range, analysts or revision', () => {
    for (const k of ['range', 'analysts', 'revision']) expect(col(k).cell(rep({ eps_low: 1, eps_high: 2, eps_analysts: 9, eps_30d: 1 }))).toBeNull()
  })
})

describe('a twice-a-year reporter', () => {
  const half = { period_end: '2026-06-30', months: 6, filed: '2026-09-18', url: 'https://www.sec.gov/x.htm', revenue: 9845018, eps: -1.27 }

  it('names the half, its figures and the release', () => {
    const n = halfYearNote({ half_year: half })
    expect(n.text).toBe('Six months to June 30, 2026: sales $9.85M, EPS -$1.27, from the company\'s own release (Sep 18).')
    expect(n.url).toBe('https://www.sec.gov/x.htm')
  })

  it('names a release read without a figure we could take, never a blank', () => {
    const n = halfYearNote({ half_year: { ...half, revenue: null, eps: null } })
    expect(n.text).toMatch(/^Six months to June 30, 2026: reported in the company's release of Sep 18/)
  })

  it('says nothing without a half', () => {
    expect(halfYearNote({})).toBeNull()
    expect(halfYearNote({ half_year: { none: '2026-12-11' } })).toBeNull()
  })

  it('calls its periods halves, in the column and the CSV', () => {
    expect(periodWord({ period_months: 6 })).toBe('Half')
    expect(periodWord({ period_months: 3 })).toBe('Quarter')
    expect(periodWord({ period_months: 12 })).toBe('Year')
    expect(periodWord({})).toBe('Quarter')
    const intel = { period_months: 6, quarters: [], estimates: [] }
    expect(tableExport(intel).csv.split('\n')[0].startsWith('Half,')).toBe(true)
  })
})

describe('sales the SEC files under another definition', () => {
  it('flag the cell with the filed figure and never replace it', () => {
    const rows = buildRows({ quarters: [quarter(2026, 3, { revenue_actual: 22301e6, sales_filed: 23192e6 })], estimates: [] }, 'quarterly')
    const r = rows.find(x => x.kind === 'row')
    expect(r.sales).toBe('$22.30B')
    expect(r.salesFlag).toBe("The SEC filing's revenue line is $23.192B: a different definition of sales")
    const plain = buildRows({ quarters: [quarter(2026, 3, { revenue_actual: 22301e6 })], estimates: [] }, 'quarterly').find(x => x.kind === 'row')
    expect(plain.salesFlag).toBeNull()
  })
})

describe('a half-year reporter\'s reactions', () => {
  it('finds the reaction by report date when the event still carries the quarter label', () => {
    const intel = {
      period_months: 6,
      quarters: [{ fiscal_year: 2026, fiscal_quarter: 2, label: 'FY2026 H1', reported: true, report_date: '2026-07-28', eps_actual: 4.21 }],
      reaction: { events: [{ quarter: 'FY2026 Q2', report_date: '2026-07-28', reaction_pct: 2.2 }] },
    }
    const row = buildRows(intel).find(r => r.kind === 'row')
    expect(row.reaction).not.toBeNull()
    expect(JSON.stringify(row.reaction)).toContain('2.2')
  })

  it('names the reaction chart\'s events as the table names the rows', () => {
    const intel = {
      quarters: [{ label: 'FY2026 H1', report_date: '2026-07-28T00:00:00' }, { label: 'FY2025 H2', report_date: '2026-02-19' }],
      reaction: { avg_abs_move_pct: 2.6, events: [
        { quarter: 'FY2025 Q4', report_date: '2026-02-19', reaction_pct: -2.6 },
        { quarter: 'FY2026 Q2', report_date: '2026-07-28', reaction_pct: 2.2 },
        { quarter: 'FY2019 Q4', report_date: '2019-02-20', reaction_pct: 1.0 }] },
    }
    const r = reactionNamed(intel)
    expect(r.events.map(e => e.quarter)).toEqual(['FY2025 H2', 'FY2026 H1', 'FY2019 Q4'])
    expect(r.avg_abs_move_pct).toBe(2.6)
    expect(intel.reaction.events[0].quarter).toBe('FY2025 Q4')       // the record itself is left alone
  })
})


describe('sales that measure something else', () => {
  it('says why no sales surprise is shown', () => {
    const notes = expansionModel(quarter(2026, 2, { rev_surprise_pct: null, rev_surprise_note: 'definition_differs' })).notes
    expect(notes.join(' ')).toMatch(/too far apart to measure the same thing/)
    expect(expansionModel(quarter(2026, 2)).notes.join(' ')).not.toMatch(/too far apart/)
  })
})


describe('a half year given as a quarter', () => {
  it('says why the figure is not shown', () => {
    const n = expansionModel(quarter(2026, 2, { revenue_actual: null, revenue_note: 'half_year_figure' })).notes.join(' ')
    expect(n).toMatch(/whole half year it closes/)
  })
})
