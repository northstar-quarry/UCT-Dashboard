import { beforeEach, describe, it, expect, vi, afterEach } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'

const drawn = vi.hoisted(() => ({ option: null }))
vi.mock('echarts-for-react', () => ({ default: ({ option }) => { drawn.option = option; return <div data-testid="echart" /> } }))
let selected
vi.mock('../../hooks/useJ2SelectedAccount', () => ({ default: () => selected }))
let positions = []
vi.mock('../../hooks/useJ2Positions', () => ({ default: () => ({ positions }) }))
let strategies = []
const asked = vi.hoisted(() => [])
vi.mock('../../hooks/useJ2OptionStrategies', () => ({ default: (opts) => { asked.push(opts); return { strategies: opts.enabled ? strategies : [] } } }))
vi.mock('../../hooks/useJ2OptionMarks', () => ({ default: ({ enabled }) => ({ marks: enabled ? { o1: { currentValue: 650 } } : null }) }))
vi.mock('../../../../hooks/useRealtimePrices', () => ({ default: (symbols) => ({ prices: Object.fromEntries(symbols.map((x) => [x, quote])) }) }))
let quote = { price: 110 }
let spy = { closes: null, isError: false }
vi.mock('../../hooks/useSpyBenchmark', async (importOriginal) => ({ ...(await importOriginal()), default: (on) => (on ? spy : { closes: null, isError: false }) }))
let broker
vi.mock('../../../../hooks/useMobileSWR', () => ({ default: () => broker }))
vi.mock('../PerformancePanel', () => ({ default: ({ accountId, menu }) => <div>Balance of {accountId}{menu}</div> }))
vi.mock('../../lib/calendar', async (importOriginal) => ({ ...(await importOriginal()), todayET: () => '2026-08-05' }))
import EquityChart from './EquityChart'

// The running year is left out of a date in words, and the dates here are of 2026.
beforeEach(() => { vi.setSystemTime(new Date('2026-12-28T17:00:00Z')) })
afterEach(() => { vi.useRealTimers() })

const EQUITY = {
  kpis: { peakPnl: 1500, maxDrawdown: -400, maxDrawdownPct: -0.04, currentDrawdown: 0, longestUnderwaterDays: 9 },
  curve: [{ date: '2026-08-03', equity: 10000, drawdown: 0 }, { date: '2026-08-04', equity: 9600, drawdown: -400 }],
}
const PERF = { byDay: [{ date: '2026-08-03', pnl: 500 }, { date: '2026-08-04', pnl: -400 }] }
const MANUAL = { id: 'm', balanceSource: 'manual' }
const BROKER = { id: 'b', balanceSource: 'broker' }
const open = (equity = EQUITY) => render(<EquityChart equity={equity} performance={PERF} tradeCount={12} />)
const figures = () => Object.fromEntries([...document.querySelectorAll('dl > div')].map((d) => [d.querySelector('dt').textContent, d.querySelector('dd').textContent]))
const line = () => screen.queryByRole('button', { name: /^Equity line: / })
const pick = (name) => { fireEvent.click(line()); fireEvent.click(screen.getByRole('option', { name })) }
const flip = (name) => { fireEvent.click(screen.getByRole('button', { name: 'Options for the equity chart' })); fireEvent.click(screen.getByRole('menuitemcheckbox', { name })) }
const legend = () => [...document.querySelectorAll('ul:not([role]) li')].map((li) => li.textContent)

beforeEach(() => {
  localStorage.clear()
  positions = []
  strategies = []
  quote = { price: 110 }
  asked.length = 0
  spy = { closes: null, isError: false }
  selected = { accountId: 'm', account: MANUAL, accounts: [MANUAL] }
  broker = { data: { points: [{ date: '2026-08-03', equity: 100, cash: 40, marketValue: 60 }, { date: '2026-08-04', equity: 120, cash: 40, marketValue: 80 }] }, error: null, isLoading: false, mutate: vi.fn() }
})

describe('EquityChart: one chart', () => {
  it('draws the closed trades with their figures, blurred in privacy mode', () => {
    open()
    expect(screen.getAllByTestId('echart')).toHaveLength(1)
    expect(figures()).toEqual({ 'Net P&L': '+$100.00', 'Peak P&L': '+$1,500.00', 'Max drawdown': '-$400.00', 'Drawdown now': '$0', 'Longest drawdown': '9 days' })
    for (const words of ['+$100.00', '+$1,500.00', '-$400.00']) expect(screen.getByText(words)).toHaveAttribute('data-private')
    expect(screen.getByRole('img', { name: 'Balance after each closed trade' })).toHaveAttribute('data-private-chart')
    expect(drawn.option.series.map((x) => x.name)).toEqual(['Balance'])
    expect(legend()).toEqual([])                                   // one line needs no legend
  })

  it('says which days the longest drawdown was, and that it still goes on', () => {
    const kpis = { ...EQUITY.kpis, longestUnderwaterDays: 9, longestUnderwaterFrom: '2026-07-27', longestUnderwaterTo: '2026-08-05' }
    const { unmount } = open({ ...EQUITY, kpis })
    expect(screen.getByText('Jul 27 to Aug 5')).toBeInTheDocument()
    unmount()
    open({ ...EQUITY, kpis: { ...kpis, longestUnderwaterTo: null } })
    expect(screen.getByText('Jul 27 to your last trade')).toBeInTheDocument()
  })

  it('before the first closed trade a connected account has its own lines and nothing else; without one there is no chart', () => {
    selected = { accountId: 'b', account: BROKER, accounts: [MANUAL, BROKER] }
    const before = () => render(<EquityChart equity={null} performance={null} tradeCount={0} />)
    const { unmount } = before()
    expect(screen.getByText('Balance of b')).toBeInTheDocument()
    fireEvent.click(line())
    expect(screen.getAllByRole('option').map((o) => o.textContent.replace('✓', ''))).toEqual(['Account balance', 'Account value'])
    unmount()
    selected = { accountId: 'm', account: MANUAL, accounts: [MANUAL] }
    expect(before().container.innerHTML).toBe('')
  })

  it('has no choice of a line for a member without a connected account', () => {
    open()
    expect(line()).toBeNull()
  })

  it('offers the account’s balance and value where they exist, and remembers the choice', () => {
    selected = { accountId: 'b', account: BROKER, accounts: [MANUAL, BROKER] }
    const { unmount } = open()
    fireEvent.click(line())
    expect(screen.getAllByRole('option').map((o) => o.textContent.replace('✓', ''))).toEqual(['Closed trades', 'Account balance', 'Account value'])
    fireEvent.click(screen.getByRole('option', { name: 'Account balance' }))
    expect(screen.getByText(/^Balance of b/)).toBeInTheDocument()
    expect(screen.queryByTestId('echart')).toBeNull()             // in place of the first one, not under it
    unmount()
    open()
    expect(screen.getByText(/^Balance of b/)).toBeInTheDocument()
  })

  it('the balance belongs to one connected account: over all accounts only the value is offered', () => {
    selected = { accountId: null, account: null, accounts: [MANUAL, BROKER] }
    localStorage.setItem('uct.j2.insights.equityLine', 'balance')
    open()
    expect(line()).toHaveAccessibleName('Equity line: Closed trades')
    fireEvent.click(line())
    expect(screen.getAllByRole('option')).toHaveLength(2)
  })

  it('one day only: the figures, and no chart of a single point', () => {
    open({ ...EQUITY, curve: EQUITY.curve.slice(0, 1) })
    expect(screen.queryByTestId('echart')).toBeNull()
    expect(figures()['Net P&L']).toBe('+$100.00')
  })
})

describe('EquityChart: what can be laid over the line', () => {
  it('the drawdown is a strip under the line on a scale of its own', () => {
    open()
    flip('Drawdown under the line')
    expect(drawn.option.grid).toHaveLength(2)
    expect(drawn.option.series.map((x) => [x.name, x.yAxisIndex ?? 0])).toEqual([['Balance', 0], ['Drawdown', 1]])
    expect(legend()).toEqual(['Balance', 'Drawdown'])
    flip('Drawdown under the line')
    expect(drawn.option.series).toHaveLength(1)
  })

  it('the two charts start at the same place, and leave room for amounts in the millions', () => {
    const { rerender } = open()
    flip('Drawdown under the line')
    const left = () => { const at = drawn.option.grid.map((g) => g.left); expect(at[0]).toBe(at[1]); return at[0] }
    const small = left()
    const curve = EQUITY.curve.map((d) => ({ ...d, equity: d.equity * 2000, drawdown: d.drawdown * 2000 }))
    rerender(<EquityChart equity={{ ...EQUITY, curve }} performance={PERF} tradeCount={12} />)
    // "$20,000,000" is about 65 px wide, and stands 8 px from the chart.
    expect(small).toBeLessThan(70)
    expect(left()).toBeGreaterThan(73)
  })

  it('SPY starts at the balance of the first day; without its prices there is no line, no name of one, and it is said', () => {
    spy = { closes: [['2026-08-03', 500], ['2026-08-04', 550]], isError: false }
    const { unmount } = open()
    flip('Compare with SPY')
    expect(drawn.option.series[1].data).toEqual([10000, 11000])
    expect(legend()).toEqual(['Balance', 'The same money in SPY'])
    unmount()
    spy = { closes: null, isError: true }
    open()
    flip('Compare with SPY')
    expect(drawn.option.series).toHaveLength(1)
    expect(legend()).toEqual([])
    expect(screen.getByText("Couldn't load the prices of SPY.")).toBeInTheDocument()
  })

  it('open positions add today’s point, a short counted the other way round', () => {
    positions = [{ symbol: 'AAA', side: 'Long', entryPrice: 100, shares: 10 }, { symbol: 'BBB', side: 'Short', entryPrice: 100, shares: 4 }]
    open()
    flip('Open positions now')
    expect(figures()['Open positions']).toBe('+$60.00')            // +100 and -40
    expect(drawn.option.xAxis.data.at(-1)).toBe('2026-08-05')
    expect(drawn.option.series[1].data).toEqual([null, 9600, 9660])
  })

  // It took the close in the evening, and our own price where its row had the broker's: two sums of one book.
  it('each stands at the price its row has: the evening’s, and at night the broker’s own once it was read', () => {
    quote = { price: 110, ext_price: 113, ext_session: 'post_market' }
    positions = [{ symbol: 'AAA', side: 'Long', entryPrice: 100, shares: 10, source: 'broker', brokerPrice: 111, brokerPriceSession: '2026-12-28' }]
    const said = (now, account) => {
      vi.setSystemTime(new Date(now))
      selected = { accountId: account.id, account, accounts: [account] }
      const { unmount } = open()
      flip('Open positions now')
      const sum = figures()['Open positions']
      unmount()
      return sum
    }
    const read = { ...BROKER, brokerBalanceSyncedAt: '2026-12-28T22:10:00Z' }
    expect([said('2026-12-28T23:00:00Z', read), said('2026-12-29T02:00:00Z', read), said('2026-12-29T02:00:00Z', BROKER)]).toEqual(['+$130.00', '+$110.00', '+$130.00'])
  })

  // The line holds option trades (2026-12-30), so what is open now does too: at the live price, else at the broker's last one.
  it('open option trades are in it, and are asked for only when it is switched on', () => {
    const option = (id, brokerCurrentValue) => ({ id, underlying: 'SPY', status: 'open', strategyType: 'long_call', netEntry: 500, brokerCurrentValue, legs: [{ legIndex: 0, side: 'buy', contractType: 'call', expiration: '2027-01-15', strike: 600, qty: 1, entryPrice: 5 }] })
    positions = [{ symbol: 'AAA', side: 'Long', entryPrice: 100, shares: 10 }]
    strategies = [option('o1', 400), option('o2', 470), option('o3', null)]
    open()
    expect(asked.every((o) => o.status === 'open' && o.enabled === false)).toBe(true)
    flip('Open positions now')
    expect(figures()['Open positions']).toBe('+$220.00')            // +100 in shares, +150 at the live price, -30 at the broker's, the third unknown
    expect(screen.getByText('4 positions, 1 without a price')).toBeInTheDocument()
    expect(drawn.option.series[1].data).toEqual([null, 9600, 9820])
  })

  // An option logged by hand has no price of its own. It was counted as $0.
  it('when none of them has a price there is no figure, and no point for today', () => {
    strategies = [{ id: 'no-price', underlying: 'XYZ', status: 'open', strategyType: 'long_call', netEntry: 500, brokerCurrentValue: null, legs: [] }]
    positions = []
    open()
    flip('Open positions now')
    expect(figures()['Open positions']).toBe('—')
    expect(screen.getByText('1 position without a price')).toBeInTheDocument()
    expect(drawn.option.xAxis.data.at(-1)).not.toBe('2026-08-05')
  })

  it('over all accounts the open positions cannot be added, and the menu says why', () => {
    selected = { accountId: null, account: null, accounts: [MANUAL] }
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Options for the equity chart' }))
    expect(screen.getByRole('menuitemcheckbox', { name: 'Open positions now (choose one account)' })).toBeDisabled()
  })
})

describe('EquityChart: the account value', () => {
  const value = () => { selected = { accountId: 'b', account: BROKER, accounts: [BROKER] }; open(); pick('Account value') }
  it('draws what the broker reported', () => {
    value()
    expect(drawn.option.series[0].data).toEqual([100, 120])
    expect(drawn.option.tooltip.formatter([{ dataIndex: 1 }])).toBe('<b>Aug 4</b><br/>Account value $120.00<br/>Cash $40.00<br/>Positions $80.00')
  })
  it('what the broker did not say is left out of the box, not called nothing', () => {
    broker = { ...broker, data: { points: [{ date: '2026-08-03', equity: 100 }, { date: '2026-08-04', equity: 120 }] } }
    value()
    expect(drawn.option.tooltip.formatter([{ dataIndex: 1 }])).toBe('<b>Aug 4</b><br/>Account value $120.00')
  })
  it('a failed read says so with Try again, and the other lines can still be chosen', () => {
    broker = { data: undefined, error: new Error('500'), isLoading: false, mutate: vi.fn() }
    value()
    expect(screen.getByText(/^Couldn't load /)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(broker.mutate).toHaveBeenCalledTimes(1)
    pick('Closed trades')
    expect(figures()['Net P&L']).toBe('+$100.00')
  })
})
