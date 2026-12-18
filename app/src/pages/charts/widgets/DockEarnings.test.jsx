/**
 * DockEarnings — the rendered table.
 *
 * The load-bearing test here is COLUMN PARITY. The previous implementation chose
 * a grid width per row, from the panel width AND from whether the row was an
 * estimate, so estimate rows emitted three cells into a five-column grid and did
 * not line up with the reported ones. Every row must now emit exactly the cells
 * the header names, whatever kind of row it is — that property, not any
 * particular pixel, is what makes this a table.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, within, waitFor, fireEvent } from '@testing-library/react'
import DockEarnings, { filedClock, filedFigures } from './DockEarnings'
import { reportViewEnd } from './earningsRows'

// ── payload builders ────────────────────────────────────────────────────────
const quarter = (fy, fq, over = {}) => ({
  fiscal_year: fy, fiscal_quarter: fq, label: `FY${fy} Q${fq}`,
  reported: true, period_end: '2026-05-28', report_date: '2026-06-25',
  eps_actual: 2.5, eps_estimate: 2.3, revenue_actual: 1.0e10, revenue_estimate: 9.5e9,
  eps_yoy_pct: 40, rev_yoy_pct: 30, eps_surprise_pct: 8.7, rev_surprise_pct: 5.3,
  net_margin_pct: 24.4, eps_basis: 'consensus_comparable', ...over,
})
const estimate = (fy, fq, over = {}) => ({
  fiscal_year: fy, fiscal_quarter: fq, label: `FY${fy} Q${fq}`,
  reported: false, eps_estimate: 3.1, revenue_estimate: 1.2e10,
  eps_yoy_pct: 24, rev_yoy_pct: 20, report_date: '2026-11-19', ...over,
})

const payload = (over = {}) => ({
  ticker: 'MU',
  quarters: [quarter(2026, 3), quarter(2026, 2), quarter(2026, 1)],
  estimates: [estimate(2027, 1), estimate(2026, 4)],
  annual: { reported: [], estimates: [] },
  summary: { next_report_date: '2026-11-19', next_eps_estimate: 3.1 },
  meta: {
    actuals_source: 'fmp/finnhub', estimates_available: true,
    eps_basis: 'consensus-comparable (provider adjusted)',
    fiscal_calendar: { known: true, quarter_basis: '13-week blocks', fiscal_year_end: '2025-08-28', anchors_observed: 3 },
    fiscal_method: 'Fiscal periods are placed on the company\'s own filed fiscal-year-end dates.',
    yoy_method: 'same fiscal quarter one year earlier',
    surprise_method: '(actual − estimate) ÷ |estimate|',
  },
  ...over,
})

function mockApi({ intel = payload(), filings = { filings: [] } } = {}) {
  global.fetch = vi.fn((url) => {
    const body = String(url).includes('/api/filings/') ? filings : intel
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) })
  })
}

const rows = () => document.querySelectorAll('[class*="etRow"]')
const headCells = () => document.querySelector('[class*="etHead"]')?.children ?? []
const headLabels = () => [...headCells()].map(c => c.textContent)
// The dropdowns are the house ChoiceMenu: open it, then pick.
const choose = (menu, option) => {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${menu}:`) }))
  fireEvent.click(within(screen.getByRole('listbox')).getByText(option))
}

afterEach(() => { delete global.fetch; vi.restoreAllMocks() })


describe('column parity — the property that makes this a table', () => {
  beforeEach(() => mockApi())

  it('every row emits exactly the cells the header names', async () => {
    render(<DockEarnings sym="MU" />)
    await screen.findByText('FY2026 Q3')
    const expected = headCells().length
    expect(expected).toBe(6)
    expect(rows().length).toBeGreaterThan(0)
    for (const row of rows()) {
      expect(row.children).toHaveLength(expected)
    }
  })

  it('estimate rows and reported rows have identical cell counts', async () => {
    // The exact regression: forward rows used to drop three children into a
    // five-column grid, so their values sat under the wrong headings.
    render(<DockEarnings sym="MU" />)
    await screen.findByText('FY2026 Q3')
    const est = [...rows()].filter(r => within(r).queryByText('EST'))
    const rep = [...rows()].filter(r => !within(r).queryByText('EST'))
    expect(est.length).toBeGreaterThan(0)
    expect(rep.length).toBeGreaterThan(0)
    expect(est[0].children.length).toBe(rep[0].children.length)
  })

  it('names the columns', async () => {
    render(<DockEarnings sym="MU" />)
    await screen.findByText('FY2026 Q3')
    expect(headLabels()).toEqual(['Quarter', 'EPS', 'YoY', 'Sales', 'YoY', 'Reaction'])
  })

  it('every row and the header give a column the same width tier', async () => {
    // A cell hidden in the header but not in a row shifts every column after it.
    render(<DockEarnings sym="MU" />)
    await screen.findByText('FY2026 Q3')
    const tiers = el => [...el.children].map(c => /etWide|etMid/.exec(c.className)?.[0])
    const head = tiers(document.querySelector('[class*="etHead_"]'))
    expect(head.slice(5)).toEqual(['etMid'])
    for (const row of rows()) expect(tiers(row)).toEqual(head)
  })

  it('a year has five columns: surprise and reaction belong to a quarter', async () => {
    mockApi({ intel: payload({ annual: { estimates: [], reported: [
      { fiscal_year: 2025, label: 'FY2025', eps: 8.2, revenue: 3.7e10 }] } }) })
    render(<DockEarnings sym="MU" />)
    await screen.findByText('FY2026 Q3')
    choose('Periods', 'Annual')
    await screen.findByText('FY2025')
    expect(headCells()).toHaveLength(5)
    expect(rows()[0].children).toHaveLength(5)
  })
})


describe('the timeline', () => {
  beforeEach(() => mockApi())

  it('leads with the latest result, and what is expected follows, nearest first', async () => {
    render(<DockEarnings sym="MU" />)
    await screen.findByText('FY2026 Q3')
    const labels = [...rows()].map(r => r.querySelector('[class*="etPeriodFull"]').textContent)
    expect(labels).toEqual(['FY2026 Q3', 'FY2026 Q2', 'FY2026 Q1', 'FY2026 Q4', 'FY2027 Q1'])
  })

  it('heads the estimates', async () => {
    render(<DockEarnings sym="MU" />)
    expect(await screen.findByText('Estimates')).toBeInTheDocument()
  })

  it('marks estimates without dimming their values', async () => {
    render(<DockEarnings sym="MU" />)
    await screen.findByText('FY2026 Q4')
    const est = [...rows()].find(r => within(r).queryByText('EST'))
    // The consensus figures are present and readable, not hidden behind a lock.
    expect(within(est).getByText('$3.10')).toBeInTheDocument()
    expect(within(est).getByText('$12.00B')).toBeInTheDocument()
  })

  it('renders both period forms so the container query can pick one', async () => {
    render(<DockEarnings sym="MU" />)
    await screen.findByText('FY2026 Q3')
    const row = rows()[0]
    expect(row.querySelector('[class*="etPeriodFull"]').textContent).toBe('FY2026 Q3')
    expect(row.querySelector('[class*="etPeriodShort"]').textContent).toBe('FY26 Q3')
  })
})


describe('a fund or an index', () => {
  it('says why in words and draws no empty table', async () => {
    mockApi({ intel: { ticker: 'QQQ', not_applicable: 'fund', reason: 'QQQ is a fund; a fund does not report company earnings',
      quarters: [], estimates: [], annual: { reported: [], estimates: [] }, summary: {} } })
    render(<DockEarnings sym="QQQ" />)
    expect(await screen.findByText('QQQ is a fund; a fund does not report company earnings')).toBeInTheDocument()
    expect(screen.queryByText('EPS surp.')).toBeNull()
    expect(screen.queryByText(/No earnings history/)).toBeNull()
  })

  it('a foreign filer with nothing tabulated links the results it filed', async () => {
    mockApi({ intel: { ticker: 'TGE', not_applicable: 'foreign_filer', reason: 'TGE is a foreign company.',
      release: { period_end: '2026-06-30', filed: '2026-09-30', url: 'https://www.sec.gov/x.htm' },
      quarters: [], estimates: [], annual: { reported: [], estimates: [] }, summary: {} } })
    render(<DockEarnings sym="TGE" />)
    const link = await screen.findByTestId('earnings-release-link')
    expect(link.getAttribute('href')).toBe('https://www.sec.gov/x.htm')
    expect(screen.getByTestId('earnings-not-applicable').textContent).toMatch(/^TGE is a foreign company\. Read the results$/)
  })
  it('a company that stopped reporting keeps its table and says why above it', async () => {
    mockApi({ intel: payload({ not_applicable: 'deregistered', estimates: [], next_report_date: null,
      reason: 'AVB has stopped reporting: AVALONBAY COMMUNITIES INC filed to end its SEC reporting on Sep 16, 2026 (Form 15-15D), most often after a buyout. The table ends with its last results.',
      quarters: [quarter(2026, 2, { eps_actual: 2.9 })] }) })
    render(<DockEarnings sym="AVB" />)
    expect((await screen.findByTestId('earnings-stopped')).textContent).toMatch(/^AVB has stopped reporting: .*Form 15-15D/)
    expect(screen.getByText('FY2026 Q2')).toBeTruthy()
    expect(screen.queryByTestId('earnings-not-applicable')).toBeNull()
  })
  it('a company that reports once a year: its periods are years, and growth is year over year', async () => {
    mockApi({ intel: payload({ period_months: 12, estimates: [],
      quarters: [quarter(2025, 4, { label: 'FY2025', period_months: 12, eps_actual: 0.4 }),
                 quarter(2024, 4, { label: 'FY2024', period_months: 12, eps_actual: 0.3 })] }) })
    render(<DockEarnings sym="KMRK" />)
    expect(await screen.findByText('FY2025')).toBeTruthy()
    expect(headLabels()).toContain('Year')
    choose('Growth', 'QoQ')                       // the period before is the year before: still year over year
    expect(headLabels().filter(l => l === 'QoQ')).toHaveLength(0)
    expect(headLabels().filter(l => l === 'YoY')).toHaveLength(2)
  })
  it('a company that reports shows no such note', async () => {
    mockApi({ intel: payload({ quarters: [quarter(2026, 3, { eps_actual: 2.68 })] }) })
    render(<DockEarnings sym="NVDA" />)
    await screen.findByText('FY2026 Q3')
    expect(screen.queryByTestId('earnings-stopped')).toBeNull()
  })
})


describe('estimates and surprises on every result', () => {
  it('shows the surprise and estimate under each result, at any width', async () => {
    mockApi({ intel: payload({ estimates: [], quarters: [quarter(2026, 3, {
      eps_actual: 2.68, eps_estimate: 2.49, eps_surprise_pct: 7.63, revenue_actual: 115.84e9, revenue_estimate: 109.3e9, rev_surprise_pct: -1.2 })] }) })
    render(<DockEarnings sym="NVDA" />)
    const row = (await screen.findByText('FY2026 Q3')).closest('[class*="etRow_"]')
    const subs = [...row.querySelectorAll('[class*="etSub_"]')].map(s => s.textContent)
    expect(subs).toEqual(['+7.6%$2.49 est.', '−1.2%$109.30B est.'])
    expect(within(row).getByText('+7.6%').className).toMatch(/pos/)
    expect(within(row).getByText('−1.2%').className).toMatch(/neg/)
    expect(screen.getByTestId('earnings-key').textContent).toContain('Under each result: the surprise, then the estimate')
  })
  it('an estimate row carries no line under it, and a missing consensus shows nothing invented', async () => {
    mockApi({ intel: payload({ quarters: [quarter(2026, 3, { eps_estimate: null, eps_surprise_pct: null, revenue_estimate: 50e9, rev_surprise_pct: null })] }) })
    render(<DockEarnings sym="MU" />)
    const row = (await screen.findByText('FY2026 Q3')).closest('[class*="etRow_"]')
    expect([...row.querySelectorAll('[class*="etSub_"]')].map(s => s.textContent)).toEqual(['$50.00B est.'])
    for (const est of document.querySelectorAll('[class*="etRowEst_"]')) expect(est.querySelector('[class*="etSub_"]')).toBeNull()
  })
})


describe('a company that reports every six months', () => {
  it('names its periods halves in the menus and the growth column', async () => {
    mockApi({ intel: payload({ period_months: 6 }) })
    render(<DockEarnings sym="RIO" />)
    expect(await screen.findByRole('button', { name: /Half-yearly/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Quarterly/ })).toBeNull()
    expect(screen.getAllByText('Half')[0]).toBeInTheDocument()
  })
  it('a quarterly reporter keeps Quarterly', async () => {
    mockApi({ intel: payload({}) })
    render(<DockEarnings sym="MU" />)
    expect(await screen.findByRole('button', { name: /Quarterly/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Half-yearly/ })).toBeNull()
  })
})


describe('the SEC has the release', () => {
  const at = Date.parse('2026-12-11T21:36:26Z') / 1000
  it('says so at the top, with the release one tap away', async () => {
    mockApi({ intel: payload({ filed: { at, url: 'https://www.sec.gov/Archives/x/ex99-1.htm' } }) })
    render(<DockEarnings sym="AXR" />)
    const line = await screen.findByTestId('earnings-filed')
    expect(line.textContent).toMatch(/^Earnings release filed with the SEC at 4:36 PM ET/)
    const link = within(line).getByRole('link', { name: 'Read the release' })
    expect(link.getAttribute('href')).toBe('https://www.sec.gov/Archives/x/ex99-1.htm')
    expect(link.getAttribute('target')).toBe('_blank')
  })
  it('says nothing when the SEC has no release waiting', async () => {
    mockApi({ intel: payload({}) })
    render(<DockEarnings sym="AXR" />)
    await screen.findByText('Quarter')
    expect(screen.queryByTestId('earnings-filed')).toBeNull()
  })
  it('shows the figures the release proves, sales against the estimate and GAAP EPS', async () => {
    mockApi({ intel: payload({ filed: { at, url: 'u', quarter: { label: 'FY2027 Q2' },
      revenue_actual: 115844000000, revenue_estimate: 112400000000, eps_gaap: 2.7 } }) })
    render(<DockEarnings sym="NVDA" />)
    const line = await screen.findByTestId('earnings-filed')
    expect(line.textContent).toContain('FY2027 Q2 sales $115.84B vs $112.40B est.')
    expect(line.textContent).toContain('GAAP EPS $2.70')
  })
  it('shows only what is proven', () => {
    expect(filedFigures({ at: 1 })).toEqual([])
    expect(filedFigures({ eps_gaap: -0.4 })).toEqual([{ k: 'GAAP EPS', v: '-$0.40' }])
    expect(filedFigures({ revenue_actual: 9850000 })[0]).toEqual({ k: 'sales', v: '$9.85M', after: '' })
  })
  it('names the day when it was not today', () => {
    expect(filedClock(at, Date.parse('2026-12-11T23:00:00Z'))).toBe('4:36 PM ET')
    expect(filedClock(at, Date.parse('2026-12-12T15:00:00Z'))).toBe('4:36 PM ET Dec 11')
  })
})


describe('the value language', () => {
  it('golds triple-digit growth and reds a decline', async () => {
    mockApi({ intel: payload({
      estimates: [],
      quarters: [quarter(2026, 3, { eps_yoy_pct: 346, rev_yoy_pct: -9 })],
    }) })
    render(<DockEarnings sym="MU" />)
    const gold = await screen.findByText('+346%')
    expect(gold.className).toMatch(/etGold/)
    expect(screen.getByText('−9%').className).toMatch(/neg/)
  })

  it('says in words what gold means, when gold is on screen', async () => {
    mockApi({ intel: payload({
      estimates: [],
      quarters: [quarter(2026, 3, { eps_yoy_pct: 346 })],
    }) })
    render(<DockEarnings sym="MU" />)
    const key = await screen.findByTestId('earnings-key')
    expect(key.textContent).toMatch(/Gold growth of 100% or more/)
    expect(key.textContent).not.toMatch(/sped up/)
  })

  it('says in words what the green row bar means, when one is on screen', async () => {
    mockApi({ intel: payload({
      estimates: [],
      quarters: [quarter(2026, 3, { eps_yoy_pct: 60 }), quarter(2026, 2, { eps_yoy_pct: 40 }),
                 quarter(2026, 1, { eps_yoy_pct: 20 })],
    }) })
    render(<DockEarnings sym="MU" />)
    const key = await screen.findByTestId('earnings-key')
    expect(key.textContent).toMatch(/EPS growth sped up two quarters in a row/)
    expect(key.textContent).not.toMatch(/Gold/)
  })

  it('shows no key when nothing it explains is on screen', async () => {
    const bare = { eps_estimate: null, revenue_estimate: null, eps_surprise_pct: null, rev_surprise_pct: null }
    mockApi({ intel: payload({ quarters: [quarter(2026, 3, bare), quarter(2026, 2, bare), quarter(2026, 1, bare)] }) })
    render(<DockEarnings sym="MU" />)
    await screen.findAllByText('+40%')
    expect(screen.queryByTestId('earnings-key')).toBeNull()
  })

  it('renders a swing through zero as words, never a percentage', async () => {
    mockApi({ intel: payload({
      estimates: [],
      quarters: [
        quarter(2026, 3, { eps_yoy_pct: null, eps_yoy_note: 'turned_profitable' }),
        quarter(2026, 2, { eps_yoy_pct: null, eps_yoy_note: 'turned_negative' }),
      ],
    }) })
    render(<DockEarnings sym="MU" />)
    expect(await screen.findByText('Profitable')).toBeInTheDocument()
    expect(screen.getByText('To loss')).toBeInTheDocument()
  })

  it('shows an em dash where there is no comparison, not a zero', async () => {
    mockApi({ intel: payload({
      estimates: [],
      quarters: [quarter(2026, 3, { eps_yoy_pct: null, rev_yoy_pct: null })],
    }) })
    render(<DockEarnings sym="MU" />)
    await screen.findByText('FY2026 Q3')
    expect(within(rows()[0]).getAllByText('—')).toHaveLength(3)      // both growths, and no reaction
  })
})


describe('the line above the table', () => {
  it('says when the next report is and how this company usually does', async () => {
    mockApi({ intel: payload({
      summary: { next_report_date: '2026-09-30', eps_beats: 4, eps_beats_of: 5 },
      reaction: { avg_abs_move_pct: 3.84, events: [{ quarter: 'FY2026 Q3', reaction_pct: -2.94 }] },
    }) })
    render(<DockEarnings sym="MU" />)
    await screen.findByText('FY2026 Q3')
    const line = document.querySelector('[class*="etFactsLine"]')
    for (const fact of ['Sep 30', '4 of 5', '±3.8%']) expect(within(line).getByText(fact)).toBeInTheDocument()
    expect(within(rows()[0]).getByText('−2.9%').className).toMatch(/neg/)
  })

  it('compares with the quarter before when asked to', async () => {
    mockApi({ intel: payload({ estimates: [], quarters: [
      quarter(2026, 3, { eps_actual: 3, revenue_actual: 9e9 }), quarter(2026, 2, { eps_actual: 2 })] }) })
    render(<DockEarnings sym="MU" />)
    await screen.findByText('FY2026 Q3')
    choose('Growth', 'QoQ')
    expect(within(rows()[0]).getByText('+50%')).toBeInTheDocument()
    expect(within(rows()[0]).getByText('−10%')).toBeInTheDocument()
    expect(headLabels().filter(l => l === 'QoQ')).toHaveLength(2)
  })

  it('does not repeat the EPS and Sales estimates above the table', async () => {
    // They are already the next row down; saying them twice was the duplication
    // this pass removed.
    mockApi({ intel: payload({
      estimates: [estimate(2026, 4, { eps_estimate: 31.28, revenue_estimate: 5.078e10 })],
      summary: { next_report_date: '2026-09-30', next_eps_estimate: 31.28,
        next_revenue_estimate: 5.078e10 },
    }) })
    render(<DockEarnings sym="MU" />)
    await screen.findByText('FY2026 Q3')
    expect(screen.getAllByText('$31.28')).toHaveLength(1)
    expect(screen.getAllByText('$50.78B')).toHaveLength(1)
  })
})


describe('Earnings Quality', () => {
  const quality = (over = {}) => payload({ summary: {
    eps_accel_quarters: 3, eps_trend: 'accelerating',
    rev_accel_quarters: 2, rev_trend: 'accelerating',
    eps_beats: 4, eps_beats_of: 5, rev_beats: 4, rev_beats_of: 5,
    double_beat_streak: 3, net_margin_pct: 68.1, net_margin_delta_pp: 12.4,
    ...over,
  } })

  it('renders the retrospective block below the table', async () => {
    mockApi({ intel: quality() })
    render(<DockEarnings sym="MU" />)
    expect(await screen.findByText('Earnings quality')).toBeInTheDocument()
    expect(screen.getByText('EPS acceleration')).toBeInTheDocument()
    expect(screen.getByText('Sales acceleration')).toBeInTheDocument()
    // EPS and Sales beat rates both read '4 of 5' here, and so does the line above the table.
    expect(screen.getAllByText('4 of 5')).toHaveLength(3)
    expect(screen.getByText('EPS beat rate')).toBeInTheDocument()
    expect(screen.getByText('Sales beat rate')).toBeInTheDocument()
    expect(screen.getByText('68.1%')).toBeInTheDocument()
    expect(screen.getByText('+12.4 pts')).toBeInTheDocument()
  })

  it('draws a margin sparkline only when there is a series', async () => {
    mockApi({ intel: quality({ net_margin_series: [20, 24, 28, 33, 41, 68] }) })
    render(<DockEarnings sym="MU" />)
    await screen.findByText('Earnings quality')
    expect(document.querySelector('[class*="etQSpark"] svg')).toBeTruthy()
  })

  it('is absent in Annual mode — every fact in it is a QUARTERLY signal', async () => {
    mockApi({ intel: quality() })
    render(<DockEarnings sym="MU" />)
    await screen.findByText('Earnings quality')
    choose('Periods', 'Annual')
    await waitFor(() => expect(screen.queryByText('Earnings quality')).toBeNull())
  })

  it('is absent entirely when consensus and margin are unavailable', async () => {
    mockApi({ intel: payload({ summary: {} }) })
    render(<DockEarnings sym="MU" />)
    await screen.findByText('FY2026 Q3')
    expect(screen.queryByText('Earnings quality')).toBeNull()
  })
})


describe('deeper history is a toggle', () => {
  const twelve = () => payload({
    estimates: [],
    quarters: Array.from({ length: 12 }, (_, i) => quarter(2026 - Math.floor(i / 4), 4 - (i % 4))),
  })

  it('opens to twelve and closes back to eight', async () => {
    mockApi({ intel: twelve() })
    render(<DockEarnings sym="MU" />)
    await screen.findByText('FY2026 Q4')
    expect(rows()).toHaveLength(8)
    fireEvent.click(screen.getByText('Show 4 more'))
    await waitFor(() => expect(rows()).toHaveLength(12))
    fireEvent.click(screen.getByText('Show less'))
    await waitFor(() => expect(rows()).toHaveLength(8))
  })

  it('closes a quarter that was opened among the extra four', async () => {
    mockApi({ intel: twelve() })
    render(<DockEarnings sym="MU" />)
    await screen.findByText('FY2026 Q4')
    fireEvent.click(screen.getByText('Show 4 more'))
    await waitFor(() => expect(rows()).toHaveLength(12))
    fireEvent.click(rows()[10])                     // an extra-four row
    await waitFor(() => expect(document.querySelector('[class*="etDetail"]')).toBeTruthy())
    fireEvent.click(screen.getByText('Show less'))
    // It must not stay open invisibly.
    await waitFor(() => expect(document.querySelector('[class*="etDetail"]')).toBeNull())
  })

  it('leaves a quarter open when it survives the collapse', async () => {
    mockApi({ intel: twelve() })
    render(<DockEarnings sym="MU" />)
    await screen.findByText('FY2026 Q4')
    fireEvent.click(screen.getByText('Show 4 more'))
    await waitFor(() => expect(rows()).toHaveLength(12))
    fireEvent.click(rows()[1])                      // inside the first eight
    await waitFor(() => expect(document.querySelector('[class*="etDetail"]')).toBeTruthy())
    fireEvent.click(screen.getByText('Show less'))
    await waitFor(() => expect(rows()).toHaveLength(8))
    expect(document.querySelector('[class*="etDetail"]')).toBeTruthy()
  })

  it('offers no control when there is nothing deeper', async () => {
    mockApi()
    render(<DockEarnings sym="MU" />)
    await screen.findByText('FY2026 Q3')
    expect(screen.queryByText(/Show \d+ more/)).toBeNull()
    expect(screen.queryByText('Show less')).toBeNull()
  })

  it('resets to eight when the mode changes', async () => {
    mockApi({ intel: twelve() })
    render(<DockEarnings sym="MU" />)
    await screen.findByText('FY2026 Q4')
    fireEvent.click(screen.getByText('Show 4 more'))
    await waitFor(() => expect(rows()).toHaveLength(12))
    choose('Periods', 'Annual')
    choose('Periods', 'Quarterly')
    await waitFor(() => expect(rows()).toHaveLength(8))
  })
})


describe('degradation', () => {
  it('says so when a security has no earnings, without implying a failure', async () => {
    mockApi({ intel: payload({
      quarters: [], estimates: [], annual: { reported: [], estimates: [] },
      summary: {}, meta: { fiscal_calendar: { known: false } },
    }) })
    render(<DockEarnings sym="SPY" />)
    expect(await screen.findByText(/does not publish company earnings/)).toBeInTheDocument()
  })

  it('runs in actuals-only mode without inventing a surprise', async () => {
    mockApi({ intel: payload({
      estimates: [],
      quarters: [quarter(2026, 3, {
        eps_estimate: null, revenue_estimate: null,
        eps_surprise_pct: null, rev_surprise_pct: null,
        eps_surprise_note: 'no_comparable_estimate', eps_basis: 'gaap_diluted',
      })],
      meta: { ...payload().meta, estimates_available: false },
    }) })
    render(<DockEarnings sym="MU" />)
    fireEvent.click((await screen.findByText('FY2026 Q3')).closest('[class*="etRow"]'))
    await waitFor(() => expect(screen.getAllByText('Actual').length).toBeGreaterThan(0))
    expect(screen.queryByText(/Beat by/)).toBeNull()
    expect(screen.getByText(/No consensus on a comparable basis/)).toBeInTheDocument()
  })

  it('reports the fiscal calendar it used', async () => {
    mockApi()
    render(<DockEarnings sym="MU" />)
    await screen.findByText('FY2026 Q3')
    fireEvent.click(screen.getByText('Data & methodology'))
    await waitFor(() => expect(
      screen.getByText(/Year ends 2025-08-28 .* placed on 3 filed year-end dates/)).toBeInTheDocument())
  })

  // TERM-033: a failed read used to render "No earnings history is available for X", the
  // NVDA-shaped lie (a claim about the company made out of a 502).
  it('a FAILED read is an error with a Retry, never "no earnings history"', async () => {
    global.fetch = vi.fn(() => Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({}) }))
    render(<DockEarnings sym="FAILX" />)
    expect((await screen.findByRole('alert')).textContent).toMatch(/could not be loaded for FAILX/)
    expect(screen.queryByText(/No earnings history/)).toBeNull()
    mockApi()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(rows().length).toBeGreaterThan(0))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('renders nothing but a notice without a symbol', () => {
    mockApi()
    render(<DockEarnings sym={null} />)
    expect(screen.getByText('No symbol.')).toBeInTheDocument()
  })
})


describe('copy and download', () => {
  beforeEach(() => mockApi())

  it('Copy puts every period on the clipboard as a table and says so', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    render(<DockEarnings sym="MU" />)
    await screen.findByText('FY2026 Q3')
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
    await screen.findByRole('button', { name: 'Copied' })
    const text = writeText.mock.calls[0][0]
    expect(text.split('\n')[0].startsWith('Quarter\tType')).toBe(true)
    expect(text.split('\n')).toHaveLength(1 + 3 + 2)
  })

  it('a clipboard that refuses reads as a failure, never as copied', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('no')) }, configurable: true })
    render(<DockEarnings sym="MU" />)
    await screen.findByText('FY2026 Q3')
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
    await screen.findByRole('button', { name: 'Copy failed' })
  })

  it('CSV downloads a file named for the symbol', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:x')
    URL.revokeObjectURL = vi.fn()
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () {
      expect(this.download).toBe('MU-earnings-quarterly.csv')
    })
    render(<DockEarnings sym="MU" />)
    await screen.findByText('FY2026 Q3')
    fireEvent.click(screen.getByRole('button', { name: 'CSV' }))
    expect(click).toHaveBeenCalledTimes(1)
    const blob = URL.createObjectURL.mock.calls[0][0]
    expect((await blob.text()).split('\n')[0].endsWith(',Currency')).toBe(true)
  })
})


describe("this quarter's own press release", () => {
  const open = async () => {
    render(<DockEarnings sym="MU" />)
    fireEvent.click(await screen.findByText('FY2026 Q3'))
  }

  it('links the release found for the quarter, in place of the latest 8-K', async () => {
    mockApi({
      intel: payload({ quarters: [quarter(2026, 3, { press_release_url: 'https://www.sec.gov/Archives/x/ex991.htm' })] }),
      filings: { filings: [{ form: '8-K', url: 'https://www.sec.gov/latest.htm' }] },
    })
    await open()
    const a = await screen.findByRole('link', { name: /this quarter.s press release/ })
    expect(a.getAttribute('href')).toBe('https://www.sec.gov/Archives/x/ex991.htm')
    await waitFor(() => expect(global.fetch.mock.calls.some(([u]) => String(u).includes('/api/filings/'))).toBe(true))
    expect(screen.queryByRole('link', { name: /Open earnings report/ })).toBeNull()
  })

  it('links nothing it cannot vouch for', async () => {
    mockApi({
      intel: payload({ quarters: [quarter(2026, 3, { press_release_url: 'https://example.com/x.htm' })] }),
      filings: { filings: [{ form: '8-K', url: 'https://www.sec.gov/latest.htm' }] },
    })
    await open()
    await screen.findByRole('link', { name: /Open earnings report/ })
    expect(screen.queryByRole('link', { name: /this quarter.s press release/ })).toBeNull()
  })
})


describe('show a report on the chart', () => {
  it('moves the chart so the report and the month after it are in view', async () => {
    mockApi()
    const go = vi.fn()
    render(<DockEarnings sym="MU" onGoToDate={go} />)
    fireEvent.click(await screen.findByText('FY2026 Q3'))
    fireEvent.click(await screen.findByRole('button', { name: 'Show this report on the chart' }))
    expect(go).toHaveBeenCalledWith(reportViewEnd('2026-06-25'))
  })

  it('a month after the report, or today when that is sooner', () => {
    const day = Date.parse('2026-06-25T12:00:00Z')
    expect(reportViewEnd('2026-06-25', day + 365 * 86400000)).toBe(day + 30 * 86400000)
    expect(reportViewEnd('2026-06-25', day + 86400000)).toBe(day + 86400000)
    expect(reportViewEnd(null)).toBeNull()
    expect(reportViewEnd('soon')).toBeNull()
  })

  it('is offered only where there is a chart and a reported quarter', async () => {
    mockApi()
    render(<DockEarnings sym="MU" />)
    fireEvent.click(await screen.findByText('FY2026 Q3'))
    await screen.findAllByText(/Beat|In line|Missed/)
    expect(screen.queryByRole('button', { name: 'Show this report on the chart' })).toBeNull()
  })
})


describe('the column chooser', () => {
  beforeEach(() => { localStorage.removeItem('uct.earnings.columns'); mockApi() })
  afterEach(() => localStorage.removeItem('uct.earnings.columns'))

  it('adds a chosen column to the header and every row alike, and remembers it', async () => {
    render(<DockEarnings sym="MU" />)
    await screen.findByText('FY2026 Q3')
    fireEvent.click(screen.getByRole('button', { name: 'Columns' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Net margin' }))
    expect(headLabels()).toContain('Net mgn')
    expect(screen.getByRole('button', { name: 'Columns (1)' })).toBeTruthy()
    const n = headCells().length
    expect(n).toBe(7)
    for (const row of rows()) expect(row.children).toHaveLength(n)
    expect(JSON.parse(localStorage.getItem('uct.earnings.columns'))).toEqual(['net_margin'])
    const table = document.querySelector('[class*="etTable"]')
    expect(table.className).toMatch(/etHasExtra/)
    expect(table.style.getPropertyValue('--et-extra')).toBe('60px')
  })

  it('a saved choice is there on the next open, and unticking removes it', async () => {
    localStorage.setItem('uct.earnings.columns', JSON.stringify(['analysts']))
    render(<DockEarnings sym="MU" />)
    await screen.findByText('FY2026 Q3')
    expect(headLabels()).toContain('Analysts')
    fireEvent.click(screen.getByRole('button', { name: 'Columns (1)' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Analysts (estimates)' }))
    expect(headLabels()).not.toContain('Analysts')
    expect(document.querySelector('[class*="etTable"]').className).not.toMatch(/etHasExtra/)
  })

  it('the annual view has no chooser and no added columns', async () => {
    localStorage.setItem('uct.earnings.columns', JSON.stringify(['net_margin']))
    render(<DockEarnings sym="MU" />)
    await screen.findByText('FY2026 Q3')
    choose('Periods', 'Annual')
    expect(screen.queryByRole('button', { name: /^Columns/ })).toBeNull()
    expect(headLabels()).not.toContain('Net mgn')
  })

  it('a broken saved choice is no choice', async () => {
    localStorage.setItem('uct.earnings.columns', '{not json')
    render(<DockEarnings sym="MU" />)
    await screen.findByText('FY2026 Q3')
    expect(headCells().length).toBe(6)
  })

  it('Escape closes the list', async () => {
    render(<DockEarnings sym="MU" />)
    await screen.findByText('FY2026 Q3')
    fireEvent.click(screen.getByRole('button', { name: 'Columns' }))
    expect(screen.getByRole('group', { name: 'Optional columns' })).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('checkbox', { name: 'Net margin' }), { key: 'Escape' })
    expect(screen.queryByRole('group', { name: 'Optional columns' })).toBeNull()
  })
})
