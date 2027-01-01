/** "My metrics": the cards and KPIs of the one answer, what is said where a figure cannot be, and changing the choice. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { SWRConfig } from 'swr'
import MetricsDashboard from './MetricsDashboard'

const prefs = vi.hoisted(() => ({ value: null, loading: false, readFailed: false, setPref: null }))
vi.mock('../../../../hooks/usePreferences', () => ({
  __esModule: true,
  default: () => ({ prefs: { j2_custom_dashboard: prefs.value }, setPref: prefs.setPref, loading: prefs.loading, readFailed: prefs.readFailed }),
  parsePref: (raw, fallback) => {
    try { return raw ? JSON.parse(raw) : fallback } catch { return fallback }
  },
}))

const CHOSEN = { cards: ['consistency', 'payoff_kelly'], kpis: [{ name: 'edge', expr: 'net_pnl / trades' }] }
const REGISTRY = [
  { key: 'consistency', title: 'Consistency', description: 'x', category: 'discipline' },
  { key: 'payoff_kelly', title: 'Payoff & Kelly', description: 'x', category: 'risk' },
  { key: 'risk_ratios', title: 'Sharpe / Sortino / Calmar (annualized)', description: 'x', category: 'risk' },
  { key: 'custom', title: 'Custom KPI', description: 'x', category: 'custom', vocabulary: ['net_pnl', 'trades', 'win_rate'] },
]
const METRICS = {
  metrics: {
    consistency: {
      tradingDays: 12, profitableDayPct: 0.75, dailyStdev: 210.5,
      largestDayShare: 0.4, top3DayShare: 0.7,
      bestDay: { date: '2026-08-01', pnl: 900 }, worstDay: { date: '2026-08-04', pnl: -300 },
    },
    payoff_kelly: {
      decisive: 8, minDecisive: 20, winRate: 0.75, avgWin: 200, avgLoss: 100,
      payoff: 2, kelly: null, halfKelly: null,
    },
  },
  custom: [{ name: 'edge', expr: 'net_pnl / trades', value: 42.5, error: null }],
  unknownKeys: [],
  tradeCount: 20,
  rSources: { stop: 5, trueR: 15, none: 0 },
}

let metrics
let asked
beforeEach(() => {
  metrics = METRICS
  asked = []
  Object.assign(prefs, { value: JSON.stringify(CHOSEN), loading: false, readFailed: false, setPref: vi.fn() })
  globalThis.fetch = vi.fn(async (url) => {
    asked.push(String(url))
    if (String(url).includes('/registry')) return { ok: true, json: async () => REGISTRY }
    return metrics ? { ok: true, json: async () => metrics } : { ok: false, status: 500, json: async () => ({}) }
  })
})
afterEach(() => { document.documentElement.removeAttribute('data-privacy') })

const open = (props = { apiParams: { account_id: 'a1', date_from: '2026-08-01' } }) => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><MetricsDashboard {...props} /></SWRConfig>,
)
const card = (name) => screen.getByRole('heading', { name }).closest('section')
const figures = (box) => Object.fromEntries([...box.querySelectorAll('dl > div')].map((d) => [d.querySelector('dt').textContent, d.querySelector('dd').textContent]))
const press = (name) => fireEvent.click(screen.getByRole('button', { name }))
const kept = () => prefs.setPref.mock.calls.at(-1)
const shown = async () => { open(); await screen.findByText('75% (9 of 12)') }

describe('MetricsDashboard', () => {
  it.each([[3, '3 option trades have no share size and are not in it.'], [1, '1 option trade has no share size and is not in it.'], [0, null]])(
    'results by size, with %s option trades: says which trades are not in the table', async (optionTrades, words) => {
      prefs.value = JSON.stringify({ cards: ['size_buckets'], kpis: [] })
      const bucket = (label, pnl) => ({ label, trades: 2, pnl, winRate: 0.5, winCount: 1, lossCount: 1 })
      const buckets = [bucket('< $1,000', 10), bucket('$1,000-$2,000', 20), bucket('$2,000-$3,000', -5), bucket('> $3,000', 40)]
      metrics = { ...METRICS, metrics: { size_buckets: { trades: 8, buckets, optionTrades } }, custom: [] }
      open()
      const table = await screen.findByRole('table', { name: 'Results by size at entry' })
      expect(within(table).getAllByRole('row')).toHaveLength(5)
      expect(within(table).getAllByRole('row').slice(1).map((r) => r.lastElementChild.textContent)).toEqual(Array(4).fill('1 of 2'))
      expect(screen.getAllByText(/^Too few/)).toHaveLength(1)
      if (words) expect(screen.getByText(words)).toBeInTheDocument()
      else expect(screen.queryByText(/no share size/)).toBeNull()
    })

  it('shows the chosen cards and KPIs from one request, with the page’s filters', async () => {
    await shown()
    expect(screen.getAllByRole('heading').map((h) => h.textContent)).toEqual(['Consistency', 'Payoff and Kelly', 'My KPIs'])
    expect(figures(card('Consistency'))).toMatchObject({ 'Profitable days': '75% (9 of 12)', 'Day-to-day swing': '$210.50', 'Best day': '+$900.00', 'Worst day': '-$300.00', 'From your best day': '40%' })
    expect(figures(card('My KPIs'))).toEqual({ edge: '42.5' })
    const reads = asked.filter((u) => !u.includes('/registry'))
    expect(reads).toHaveLength(1)
    const params = new URL(reads[0], 'http://x').searchParams
    expect(Object.fromEntries(params)).toEqual({ account_id: 'a1', date_from: '2026-08-01', keys: 'consistency,payoff_kelly', kpi: 'edge:net_pnl / trades' })
  })

  it('a card has only its results: no name of a setting is in the way before Edit', async () => {
    await shown()
    expect(screen.queryByRole('button', { name: /^(Move|Take|Dates of|Remove|Change) / })).toBeNull()
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label') || b.textContent)).toEqual(['About consistency', 'Add KPI', 'Edit', 'About payoff and Kelly'])
    expect(document.body.textContent).not.toMatch(/net_pnl/)
  })

  it('says what Kelly needs instead of a made-up number, and that a rate stands on too few', async () => {
    await shown()
    expect(screen.getByText('Kelly needs 20 wins and losses. You have 8.')).toBeInTheDocument()
    const box = figures(card('Payoff and Kelly'))
    expect(box).toMatchObject({ 'Win rate': '6 of 8', 'Average win': '+$200.00', 'Average loss': '-$100.00', 'Payoff ratio': '2.00' })
    expect(box).not.toHaveProperty('Kelly')
    expect(within(card('Payoff and Kelly')).getByText('Too few to judge')).toBeInTheDocument()
  })

  it.each([
    [{ stop: 5, trueR: 0, maxRisk: 0, unknown: 0 }, 'From the stop of 5 trades.'],
    [{ stop: 1200, trueR: 3, maxRisk: 1500, unknown: 1 }, 'From the stop of 1,200 trades, the R of 3 trades and the most that 1,500 option trades could lose. 1 trade has no stop and no R.'],
    [{ stop: 0, trueR: 2, maxRisk: 1, unknown: 0 }, 'From the R of 2 trades and the most that 1 option trade could lose.'],
  ])('risk per trade says what it is worked out from: %o', async (sources, words) => {
    prefs.value = JSON.stringify({ cards: ['consistency', 'risk_per_trade'], kpis: [] })
    metrics = { ...METRICS, metrics: { ...METRICS.metrics, risk_per_trade: { median: 300, mean: 320, p90: 500, max: 900, sources } } }
    await shown()
    expect(screen.getByText(words)).toBeInTheDocument()
    expect(figures(card('Risk per trade'))).toMatchObject({ 'Half of your trades risk less than': '$300.00', Largest: '$900.00' })
  })

  it.each([
    [[{ hour: 14, trades: 3, pnl: 90, winRate: 1 }], '2 trades have no time of exit and are not in the hours.'],
    [[], 'No time of exit was logged, so there is nothing by hour of the day.'],
  ])('trades whose close is known only by its day: %o', async (byHour, words) => {
    prefs.value = JSON.stringify({ cards: ['consistency', 'time_intel'], kpis: [] })
    metrics = { ...METRICS, metrics: { ...METRICS.metrics, time_intel: { byHour, byWeekday: [{ weekday: 'Mon', trades: 5, pnl: 90, winRate: 1 }], holdBuckets: [], hourUnknown: 2 } } }
    await shown()
    expect(screen.getByText(words)).toBeInTheDocument()
    expect(screen.getByText('Monday')).toBeInTheDocument()
  })

  const times = (over) => {
    prefs.value = JSON.stringify({ cards: ['consistency', 'time_intel'], kpis: [] })
    metrics = { ...METRICS, metrics: { ...METRICS.metrics, time_intel: {
      byHour: [{ hour: 14, trades: 13, pnl: 90, winRate: 0.5833, winCount: 7, lossCount: 5 }], byWeekday: [{ weekday: 'Mon', trades: 8, pnl: 90, winRate: 0.625, winCount: 5, lossCount: 3 }],
      holdBuckets: [{ bucket: 'same day', trades: 8, pnl: 90, avgR: 0.4 }, { bucket: '>30d', trades: 0, pnl: 0, avgR: null }], hourUnknown: 0, holdUnknown: 0, ...over,
    } } }
  }
  const row = (name) => [...screen.getByRole('rowheader', { name }).closest('tr').children].map((c) => c.textContent)

  it('time of day and week: three lists, each with its name over it also where the other headings are gone', async () => {
    times()
    await shown()
    const tables = ['By hour closed', 'By weekday', 'By time held'].map((name) => screen.getByRole('table', { name }))
    expect(tables.map((t) => [t.querySelector('th').textContent, t.hasAttribute('data-titled')])).toEqual([['Hour closed, New York', true], ['Weekday', true], ['Time held', true]])
    expect(row('2 PM')).toEqual(['2 PM', '+$90.00', '13', '58%'])
    expect(row('Monday')).toEqual(['Monday', '+$90.00', '8', '5 of 8'])      // under ten there is no percent to go by
    expect(screen.queryByText(/not in the hours|under time held|nothing by/)).toBeNull()
  })

  it.each([
    [{ holdUnknown: 1 }, '1 trade has no opening day and is not under time held.'],
    [{ holdUnknown: 1, hourUnknown: 2 }, '2 trades have no time of exit and are not in the hours. 1 trade has no opening day and is not under time held.'],
    [{ holdUnknown: 8, holdBuckets: [] }, 'No opening day was logged, so there is nothing by time held.'],
  ])('a trade in none of the groups of time held is counted out loud: %o', async (over, words) => {
    times(over)
    await shown()
    expect(screen.getByText(words)).toBeInTheDocument()
  })

  it('fees: the result after them has the one name it has everywhere', async () => {
    prefs.value = JSON.stringify({ cards: ['consistency', 'fees_drag'], kpis: [] })
    metrics = { ...METRICS, metrics: { ...METRICS.metrics, fees_drag: { trades: 20, totalFees: 40, feesPerTrade: 2, feesVsGrossProfit: 0.05, netPnl: 760, feeFreePnl: 800 } } }
    await shown()
    expect(figures(screen.getByText('Fees paid').closest('section'))).toMatchObject({ 'Net P&L': '+$760.00', 'P&L without them': '+$800.00' })
  })

  it('masks every amount in privacy mode, a KPI made of dollars too', async () => {
    prefs.value = JSON.stringify({ ...CHOSEN, kpis: [{ name: 'edge', expr: 'net_pnl / trades' }, { name: 'hit rate', expr: 'win_rate * 100' }] })
    metrics = { ...METRICS, custom: [...METRICS.custom, { name: 'hit rate', expr: 'win_rate * 100', value: 55, error: null }] }
    await shown()
    for (const words of ['+$900.00', '-$300.00', '$210.50', '+$200.00', '-$100.00', '42.5']) expect(screen.getByText(words)).toHaveAttribute('data-private')
    for (const words of ['75% (9 of 12)', '2.00', '55']) expect(screen.getByText(words)).not.toHaveAttribute('data-private')
  })

  it('says in words why a formula does not work', async () => {
    metrics = { ...METRICS, custom: [{ name: 'edge', expr: 'pnl / trades', value: null, error: "unknown variable 'pnl'" }] }
    await shown()
    expect(within(card('My KPIs')).getByText('“pnl” is not a name a formula can use.')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('unknown variable')
  })

  it('Edit: the cards can move, go, and have dates of their own; Done puts it away', async () => {
    await shown()
    press('Edit')
    press('Move Payoff and Kelly up')
    expect(kept()).toEqual(['j2_custom_dashboard', expect.objectContaining({ cards: [{ key: 'payoff_kelly', period: '' }, { key: 'consistency', period: '' }], kpis: CHOSEN.kpis })])
    press('Take Consistency away')
    expect(kept()[1].cards).toEqual([{ key: 'payoff_kelly', period: '' }])
    press('Dates of Consistency: Dates of the page')
    fireEvent.click(screen.getByRole('option', { name: 'Last 30 days' }))
    expect(kept()[1].cards[0]).toEqual({ key: 'consistency', period: '30d' })
    expect(screen.getByRole('button', { name: 'Move Consistency up' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Move Payoff and Kelly down' })).toBeDisabled()
    press('Done')
    expect(screen.queryByRole('button', { name: /^Move / })).toBeNull()
  })

  it('"Add a card" offers only what is not there yet, in the Journal’s own words', async () => {
    await shown()
    press('Edit')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add a card' })).toBeInTheDocument())
    press('Add a card')
    expect(within(screen.getByRole('menu')).getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Sharpe, Sortino and Calmar'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Sharpe, Sortino and Calmar' }))
    expect(kept()[1].cards.at(-1)).toEqual({ key: 'risk_ratios', period: '' })
  })

  it('a card with dates of its own asks for them, and says which', async () => {
    prefs.value = JSON.stringify({ cards: [{ key: 'consistency', period: '90d' }], kpis: [] })
    metrics = { ...METRICS, metrics: { 'consistency@90d': METRICS.metrics.consistency } }
    await shown()
    expect(new URL(asked.find((u) => u.includes('keys=')), 'http://x').searchParams.get('keys')).toBe('consistency@90d')
    expect(within(card('Consistency')).getByText('Last 90 days')).toBeInTheDocument()
  })

  it('Add KPI: the names a formula can use go into it when pressed, and the KPI is kept', async () => {
    await shown()
    press('Add KPI')
    const box = screen.getByRole('dialog', { name: 'Add a KPI' })
    expect(within(box).getByRole('button', { name: 'Add' })).toBeDisabled()
    fireEvent.change(within(box).getByRole('textbox', { name: 'Name' }), { target: { value: 'P&L per trade' } })
    fireEvent.click(await within(box).findByRole('button', { name: /^net_pnl/ }))
    expect(within(box).getByRole('textbox', { name: 'Formula' })).toHaveValue('net_pnl')
    fireEvent.click(within(box).getByRole('button', { name: 'Add' }))
    expect(kept()[1].kpis).toEqual([...CHOSEN.kpis, { name: 'P&L per trade', expr: 'net_pnl', period: '' }])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it.each([['a name that is taken', 'edge', 'You have a KPI with this name.'], ['a sign the server reads as something else', 'a:b', 'A name cannot hold “:” or “@”.']])('a KPI with %s cannot be kept, and the window says why', async (_, name, why) => {
    await shown()
    press('Add KPI')
    const box = screen.getByRole('dialog', { name: 'Add a KPI' })
    fireEvent.change(within(box).getByRole('textbox', { name: 'Formula' }), { target: { value: 'trades' } })
    fireEvent.change(within(box).getByRole('textbox', { name: 'Name' }), { target: { value: name } })
    expect(within(box).getByRole('alert')).toHaveTextContent(why)
    expect(within(box).getByRole('button', { name: 'Add' })).toBeDisabled()
    expect(prefs.setPref).not.toHaveBeenCalled()
  })

  it('removing a KPI asks first', async () => {
    await shown()
    press('Edit')
    press('Remove edge')
    expect(prefs.setPref).not.toHaveBeenCalled()
    expect(within(screen.getByRole('dialog')).getByText('Remove “edge”?')).toBeInTheDocument()
    press('Remove the KPI')
    await waitFor(() => expect(kept()[1]).toEqual({ cards: [{ key: 'consistency', period: '' }, { key: 'payoff_kelly', period: '' }], kpis: [] }))
  })

  it('cannot be edited before the choice is read, nor when it could not be read: a save would replace it', async () => {
    prefs.loading = true
    const { unmount } = open()
    expect(screen.getByRole('status')).toHaveTextContent('Loading')
    expect(screen.queryByRole('button')).toBeNull()
    expect(asked.some((u) => u.includes('keys='))).toBe(false)
    unmount()
    Object.assign(prefs, { loading: false, readFailed: true, value: null })
    open()
    expect(await screen.findByText("Couldn't load the cards you chose.")).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add KPI' })).toBeNull()
  })

  it('a failed read says so with Try again and shows no card of dashes', async () => {
    metrics = null
    open()
    expect(await screen.findByText("Couldn't load your metrics.")).toBeInTheDocument()
    expect(screen.queryByRole('heading')).toBeNull()
    expect(document.body.textContent).not.toContain('500')
    metrics = METRICS
    press('Try again')
    expect(await screen.findByText('75% (9 of 12)')).toBeInTheDocument()
  })

  it('no cards: one line and how to get one', async () => {
    prefs.value = JSON.stringify({ cards: [], kpis: [] })
    open()
    expect(screen.getByText('No cards yet.')).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Add a card' })).toBeInTheDocument()
    expect(asked.some((u) => u.includes('keys='))).toBe(false)
  })
})
