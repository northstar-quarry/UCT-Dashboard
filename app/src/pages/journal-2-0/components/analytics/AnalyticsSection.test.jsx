import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'

vi.mock('../../hooks/useJ2SelectedAccount', () => ({ default: () => ({ accountId: 'a-1', setAccount: () => {} }) }))
vi.mock('../../hooks/useJ2Settings', () => ({ default: () => ({ settings: { emotionTags: ['calm'] } }) }))
const drawn = vi.hoisted(() => ({ charts: [] }))
vi.mock('echarts-for-react', () => ({ default: ({ option }) => { drawn.charts.push(option); return <div data-testid="echart" /> } }))
vi.mock('./EquityChart', () => ({ default: ({ tradeCount }) => <div>Equity of {tradeCount}</div> }))
vi.mock('./TaxCenterSection', () => ({ default: () => <div>Tax mounted</div> }))
vi.mock('./TrackRecordShareCard', () => ({ default: () => <div>Track record mounted</div> }))
import AnalyticsSection from './AnalyticsSection'

const JOURNAL = join(process.cwd(), 'src/pages/journal-2-0')

const HOURS = Array.from({ length: 24 }, (_, hour) => ({ hour, pnl: hour === 10 ? 200 : hour === 15 ? -50 : 0, tradeCount: hour === 10 ? 4 : hour === 15 ? 1 : 0 }))
const A = {
  tradeCount: 5, strategyCount: 0, equity: {},
  performance: {
    byDay: [{ date: '2026-08-03', pnl: 10 }], byWeek: [{ weekStart: '2026-08-03', pnl: 10 }],
    byMonth: [{ month: '2025-12', pnl: -20 }, { month: '2026-01', pnl: 10500 }, { month: '2026-02', pnl: 30 }], byYear: [{ year: 2026, pnl: 10540 }],
    dayOfWeek: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].map((day, i) => ({ day, pnl: i * 10, tradeCount: i })), hourly: HOURS,
  },
  distribution: {
    longVsShort: { long: { tradeCount: 30, winRate: 0.6, winCount: 18, lossCount: 12, totalPnl: 900, avgPnl: 30 }, short: { tradeCount: 4, winRate: 0.5, winCount: 2, lossCount: 2, totalPnl: -80, avgPnl: -20 } },
    pnlBuckets: [{ bucket: '$-1542-$-500', count: 3 }, { bucket: '$-500-$120', count: 9 }, { bucket: '$120-$2300', count: 7 }],
    winLossStreaks: [{ type: 'win', length: 1 }, { type: 'win', length: 3 }, { type: 'loss', length: 1 }, { type: 'loss', length: 1 }],
  },
  attribution: { rollingWinRate: { windows: { 10: [], 20: [{ tradeIndex: 20, winRate: 0.5 }, { tradeIndex: 21, winRate: 0.55 }], 50: [{ tradeIndex: 50, winRate: 0.6 }, { tradeIndex: 51, winRate: 0.6 }] } } },
}
const OPTIONS = {
  strategyCount: 12,
  options: {
    headline: { count: 12, totalPnl: 1200, winRate: 0.75, winCount: 9, lossCount: 3, avgR: 0.4, profitFactor: 2 },
    byAssetType: { equity: { count: 42, totalPnl: 820, winRate: 0.6, winCount: 24, lossCount: 16, avgR: 0.3 }, options: { count: 12, totalPnl: 1200, winRate: 0.75, winCount: 9, lossCount: 3, avgR: 0.4 } },
    byStrategyType: [{ strategyType: 'vertical_credit_put', count: 9, totalPnl: 1300, winRate: 0.8889, winCount: 8, lossCount: 1, avgR: 0.5 }, { strategyType: 'some_new_kind', count: 3, totalPnl: -100, winRate: 0.3333, winCount: 1, lossCount: 2, avgR: -0.2 }],
    creditVsDebit: { credit: { count: 9, totalPnl: 1300, winRate: 0.8889, winCount: 8, lossCount: 1, avgR: 0.5 }, debit: { count: 3, totalPnl: -100, winRate: 0.3333, winCount: 1, lossCount: 2, avgR: -0.2 } },
    dteScatter: [{ underlying: 'SPY', strategyType: 'vertical_credit_put', daysHeld: 12, rMultiple: 0.5, pnlDollar: 150 }],
  },
}

beforeEach(() => { localStorage.clear(); drawn.charts.length = 0 })
afterEach(() => { document.documentElement.removeAttribute('data-privacy') })
const Address = () => { const { pathname, search } = useLocation(); return <output data-testid="address">{pathname + search}</output> }
const open = (over = {}) => render(<MemoryRouter initialEntries={['/journal/insights?ins=analytics&sc_from=2026-08-01&sc_v=1']}><Address /><AnalyticsSection analytics={{ ...A, ...over }} /></MemoryRouter>)
const rows = () => screen.getAllByRole('button', { expanded: false }).map((b) => b.textContent)
const show = (name) => fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${name}`) }))
const chart = (label) => screen.getByRole('img', { name: label })
/** The option of the chart with this label (the charts are drawn in the order they stand). */
const optionOf = (label) => drawn.charts.slice(-screen.getAllByRole('img').length)[screen.getAllByRole('img').indexOf(chart(label))]
const table = (name) => within(screen.getByRole('table', { name })).getAllByRole('row').slice(1).map((r) => [...r.children].map((c) => c.textContent))
const headings = (name) => within(screen.getByRole('table', { name })).getAllByRole('columnheader').map((h) => h.textContent)

describe('AnalyticsSection', () => {
  it('the equity line, and each other part behind one row; none of them is mounted before it is opened', () => {
    open()
    expect(screen.getByText('Equity of 5')).toBeInTheDocument()
    expect(rows()).toEqual(['Results over time', 'Long and short, sizes and streaks', 'Win rate over time', 'Tax center', 'Public track record'])
    expect(screen.queryByTestId('echart')).toBeNull()
    expect(document.body.textContent).not.toMatch(/mounted/)
    show('Tax center')
    expect(screen.getByText('Tax mounted')).toBeInTheDocument()
    expect(screen.queryByText('Track record mounted')).toBeNull()
  })

  it('no row repeats a section of its own', () => {
    open(OPTIONS)
    expect(document.body.textContent).not.toMatch(/edge score|risk|exits/i)
  })

  it('results over time: by month first, a year written where it starts, whole amounts with the sign first', () => {
    open()
    show('Results over time')
    const o = optionOf('P&L by month')
    expect(o.xAxis.data).toEqual(['Dec\n2025', 'Jan\n2026', 'Feb'])
    expect(o.yAxis.axisLabel.formatter(-10000)).toBe('-$10,000')
    expect(o.yAxis.axisLabel.formatter(2500)).toBe('$2,500')
    expect(o.tooltip.formatter([{ dataIndex: 1 }])).toBe('<b>Jan 2026</b><br/>+$10,500.00')
    fireEvent.click(screen.getByRole('button', { name: 'Period: By month' }))
    fireEvent.click(screen.getByRole('option', { name: 'By week' }))
    expect(optionOf('P&L by week').tooltip.formatter([{ dataIndex: 0 }])).toContain('Week of Aug 3')
  })

  it('results over time: every weekday is named, and the hours run from the first to the last one with a trade', () => {
    open()
    show('Results over time')
    expect(optionOf('P&L by weekday').xAxis).toMatchObject({ data: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], axisLabel: { interval: 0 } })
    expect(optionOf('P&L by weekday').tooltip.formatter([{ dataIndex: 1 }])).toBe('<b>Tuesday</b><br/>+$10.00<br/>1 trade')
    expect(optionOf('P&L by hour closed').xAxis.data).toEqual(['10 AM', '11 AM', '12 PM', '1 PM', '2 PM', '3 PM'])
  })

  // A board has the results by the hour a trade was opened: two names, so that nobody takes them for one.
  it('the hours are those of closing, by name, and it is said whose clock it is', () => {
    open()
    show('Results over time')
    expect(screen.getByRole('heading', { name: 'By hour closed' }).closest('section')).toHaveTextContent('New York time')
    expect(document.body.textContent).not.toMatch(/hour of the day/i)
  })

  it('long and short beside each other, the one with too few trades said so', () => {
    open()
    show('Long and short, sizes and streaks')
    expect(headings('Long and short')).toEqual(['Side', 'Net P&L', 'Trades', 'Win rate', 'Expectancy'])
    expect(table('Long and short')).toEqual([['Long', '+$900.00', '30', '60%', '+$30.00'], ['ShortToo few to judge', '-$80.00', '4', '2 of 4', '-$20.00']])
  })

  it('the number of trades of a side opens those trades, with the filter this page has', () => {
    open()
    show('Long and short, sizes and streaks')
    fireEvent.click(screen.getByRole('button', { name: 'View 4 short trades in the journal' }))
    expect(screen.getByTestId('address').textContent).toBe('/journal/trades?seg=closed&sc_from=2026-08-01&sc_side=Short&sc_v=1')
  })

  it('sizes: whole ranges in words; one that holds zero has neither the colour of a gain nor of a loss', () => {
    open()
    show('Long and short, sizes and streaks')
    const o = optionOf('Number of trades by size of the result')
    expect(o.xAxis.data).toEqual(['-$1,542', '-$500', '$120'])
    expect([0, 1, 2].map((dataIndex) => o.tooltip.formatter([{ dataIndex }]))).toEqual(['<b>-$1,542 to -$500</b><br/>3 trades', '<b>-$500 to $120</b><br/>9 trades', '<b>$120 to $2,300</b><br/>7 trades'])
    expect(new Set(o.series[0].data.map((d) => d.itemStyle.color)).size).toBe(3)
  })

  it('streaks: how often each length came, wins and losses named beside the chart', () => {
    open()
    show('Long and short, sizes and streaks')
    const o = optionOf('How often each run of wins or losses came')
    expect(o.xAxis.data).toEqual(['1', '2', '3'])
    expect(o.series.map((x) => [x.name, x.data])).toEqual([['Wins', [1, 0, 1]], ['Losses', [2, 0, 0]]])
    expect(chart('How often each run of wins or losses came').parentElement.querySelector('ul').textContent).toBe('WinsLosses')
  })

  it('the win rate as it went offers only the windows that have a line', () => {
    open()
    show('Win rate over time')
    fireEvent.click(screen.getByRole('button', { name: 'Counted over: Last 20 trades' }))
    expect(screen.getAllByRole('option').map((x) => x.textContent.replace('✓', ''))).toEqual(['Last 20 trades', 'Last 50 trades'])
    fireEvent.click(screen.getByRole('option', { name: 'Last 50 trades' }))
    expect(optionOf('Win rate of the last 50 trades, after each trade').series[0].data).toEqual([0.6, 0.6])
  })

  it('too few trades for that line: says what it needs', () => {
    open({ attribution: { rollingWinRate: { windows: { 10: [], 20: [] } } } })
    show('Win rate over time')
    expect(screen.getByText('This line starts after 11 trades.')).toBeInTheDocument()
    expect(screen.queryByTestId('echart')).toBeNull()
  })
})

describe('the hours', () => {
  it.each([[5, null], [6, '1 trade has no time of exit and is not in the hours.'], [7, '2 trades have no time of exit and are not in the hours.']])('a trade whose close is known only by its day is counted beside them, never put at midnight: %i trades, 5 with an hour', (tradeCount, words) => {
    open({ tradeCount })
    show('Results over time')
    expect(chart('P&L by hour closed')).toBeInTheDocument()
    expect(screen.queryByText(/no time of exit/)?.textContent ?? null).toBe(words)
  })
})

describe('the options row', () => {
  it('is there only for a member with option trades, with how many and what they came to', () => {
    open().unmount()
    expect(screen.queryByRole('button', { name: /^Options/ })).toBeNull()
    open(OPTIONS)
    expect(screen.getByRole('button', { name: /^Options/ }).textContent).toBe('Options12 trades · +$1,200.00')
  })

  // Until 2026-12-31 the same two figures stood twice, one over the other, once it was open.
  it('open, its row says no figure that stands right under it; closed again it does', () => {
    open(OPTIONS)
    show('Options')
    expect(screen.getByRole('button', { name: /^Options/ }).textContent).toBe('Options')
    expect(screen.getAllByText('12 trades')).toHaveLength(1)
    expect(screen.getAllByText('+$1,200.00', { selector: 'dd' })).toHaveLength(1)
    show('Options')
    expect(screen.getByRole('button', { name: /^Options/ }).textContent).toBe('Options12 trades · +$1,200.00')
  })

  it('in privacy mode the row has no amount', () => {
    document.documentElement.setAttribute('data-privacy', 'on')
    open(OPTIONS)
    expect(screen.getByRole('button', { name: /^Options/ }).textContent).toBe('Options12 trades')
  })

  it('opens with its figures, the strategies by their names, and what each kind came to', () => {
    open(OPTIONS)
    show('Options')
    expect(screen.getByText('+$1,200.00', { selector: 'dd' })).toHaveAttribute('data-private')
    expect(headings('Options by strategy')).toEqual(['Strategy', 'Net P&L', 'Trades', 'Win rate', 'Average R'])
    expect(table('Options by strategy').map((r) => [r[0], r[3]])).toEqual([['Put credit spread', '8 of 9'], ['Some new kind', '1 of 3']])
    expect(table('Credit and debit structures').map((r) => r[0])).toEqual(['Credit structures', 'Debit structures'])
    expect(table('Stocks and options').map((r) => [r[0], r[3]])).toEqual([['Stocks', '60%'], ['Options', '75%']])
    // Said once for each table in which every row has too few, and not at all for the third.
    expect(screen.getAllByText(/^Too few/).map((el) => el.textContent)).toEqual(Array(2).fill('Too few trades in each to judge yet.'))
    expect(document.body.textContent).not.toMatch(/vertical_credit_put|some_new_kind|strategies/)
  })

  it('days held against the result: whole words at both ends of the axis, and what a dot is', () => {
    open(OPTIONS)
    show('Options')
    const { xAxis, tooltip } = drawn.charts.at(-1)
    expect(xAxis.axisLabel).toMatchObject({ alignMinLabel: 'left', alignMaxLabel: 'right' })
    expect([1, 30].map(xAxis.axisLabel.formatter)).toEqual(['1 day', '30 days'])
    expect(tooltip.formatter({ dataIndex: 0 })).toBe('<b>SPY put credit spread</b><br/>Held 12 days<br/>Result +0.50R<br/>+$150.00')
  })
})

// A chart that draws the member's dollars must be blurred in privacy mode, and one that does not must stay readable.
describe('every chart of the Insights page with a money axis or dollars in its tip is marked `money`', () => {
  const dirs = ['components/analytics', 'components/insights', 'components/metrics', 'components']
  const files = dirs.flatMap((d) => readdirSync(join(JOURNAL, d)).filter((f) => f.endsWith('.jsx') && !f.includes('.test.')).map((f) => join(JOURNAL, d, f)))
  const charts = files.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/<Chart\b[^>]*\/>/g)].map((m) => ({ file: f, tag: m[0] })))

  it('finds them (non-vacuity)', () => { expect(charts.length).toBeGreaterThanOrEqual(12) })
  it('the ones about money say so', () => {
    const about = (t) => /label=(?:"([^"]*)"|\{`([^`]*)`\})/.exec(t).slice(1).find(Boolean)
    const unmarked = charts.filter(({ tag }) => !/\smoney\b/.test(tag)).map(({ tag }) => about(tag))
    expect(unmarked.sort()).toEqual([
      'Edge score over your trades, each point from ${WINDOW} trades', 'How often each run of wins or losses came', 'Number of trades by how much of the move was kept', 'Number of trades by result in R',
      'What you made and what was possible, in R, trade by trade', 'Win rate of the last ${size} trades, after each trade',
    ].sort())
  })
})
