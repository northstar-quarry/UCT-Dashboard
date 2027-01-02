// The far end of a public track-record link: what a visitor reads, and what they read when there is nothing to show.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

vi.mock('echarts-for-react', () => ({ default: () => <div data-testid="line" /> }))

import TrackRecordPage from './TrackRecordPage'
import { TRACK_RECORD_ROUTE, trackRecordPath } from './lib/trackRecordLink'

const RECORD = {
  displayName: 'Sam Rivera',
  stats: {
    tradeCount: 236, brokerTradeCount: 180, totalPnl: 84335.54, winRate: 0.547, payoff: 2.06, avgWin: 1122.42, avgLoss: 544, sharpe: 5.23,
    annualizedReturn: 1.178, maxDrawdownPct: -0.06, profitableDayPct: 0.57, tradingDays: 198,
  },
  curve: [{ date: '2024-03-01', equity: 100000 }, { date: '2024-06-03', equity: 184335.54 }],
  recentTrades: [
    { symbol: 'NVDA', side: 'Long', date: '2024-06-03', netPnl: 661, result: 'Win', rMultiple: 1.4 },
    { symbol: 'META', side: 'Short', date: '2024-06-03', netPnl: -476, result: 'Loss', rMultiple: null },
  ],
}
let answer
const realFetch = globalThis.fetch
beforeEach(() => {
  answer = { ok: true, status: 200, json: async () => RECORD }
  globalThis.fetch = vi.fn(async () => { if (answer instanceof Error) throw answer; return answer })
})
afterEach(() => { globalThis.fetch = realFetch })
const open = () => render(
  <MemoryRouter initialEntries={[trackRecordPath('tok1')]}><Routes><Route path={TRACK_RECORD_ROUTE} element={<TrackRecordPage />} /></Routes></MemoryRouter>,
)
const figure = (name) => screen.getByText(name, { selector: 'dt' }).parentElement

describe('a public track record', () => {
  it('names the trader, says what the figures stand on, and claims for a broker only what a broker reported', async () => {
    open()
    expect(await screen.findByRole('heading', { level: 1, name: 'Sam Rivera' })).toBeInTheDocument()
    expect(screen.getByText('Track record. 236 closed share trades on 198 days. 180 of them came from a connected broker.')).toBeInTheDocument()
    expect(screen.getByTestId('track-record').textContent).not.toMatch(/verified/i)
    expect(document.title).toMatch(/^Sam Rivera, track record/)
  })

  it.each([
    [{ brokerTradeCount: 236 }, 'Track record. 236 closed share trades on 198 days. All of them came from a connected broker.'],
    [{ brokerTradeCount: 0 }, 'Track record. 236 closed share trades on 198 days.'],
    [{ brokerTradeCount: undefined }, 'Track record. 236 closed share trades on 198 days.'],
    [{ tradeCount: 0, brokerTradeCount: 0, tradingDays: null }, 'Track record. 0 closed share trades.'],
  ])('%o: %s', async (stats, words) => {
    answer = { ok: true, status: 200, json: async () => ({ ...RECORD, stats: { ...RECORD.stats, ...stats } }) }
    open()
    expect(await screen.findByText(words)).toBeInTheDocument()
  })

  // The owner's decision of 2027-01-01: a page counts finished option trades too, unless its member shared it as one of share trades.
  it.each([
    [{ tradeCount: 248, optionTradeCount: 12 }, 'Track record. 248 closed trades on 198 days, 12 of them option trades. 180 of the 248 came from a connected broker.'],
    [{ tradeCount: 248, optionTradeCount: 1, brokerTradeCount: 248 }, 'Track record. 248 closed trades on 198 days, 1 of them an option trade. All of them came from a connected broker.'],
    [{ optionTradeCount: 0 }, 'Track record. 236 closed trades on 198 days. 180 of them came from a connected broker.'],
    [{ tradeCount: 9, optionTradeCount: 9, brokerTradeCount: 0, tradingDays: 4 }, 'Track record. 9 closed trades on 4 days, all of them option trades.'],
    [{ tradeCount: 1, optionTradeCount: 1, brokerTradeCount: 1, tradingDays: 1 }, 'Track record. 1 closed trade on 1 day, an option trade. It came from a connected broker.'],
  ])('a page that counts option trades, %o: %s', async (stats, words) => {
    answer = { ok: true, status: 200, json: async () => ({ ...RECORD, optionsCounted: true, stats: { ...RECORD.stats, ...stats } }) }
    open()
    expect(await screen.findByText(words)).toBeInTheDocument()
  })

  it('an option trade stands in the list under its own name; one without a result shows a dash', async () => {
    const recentTrades = [
      { symbol: 'NVDA Jan 15 $135C', side: 'Long call', date: '2024-06-04', netPnl: 259.35, result: 'Win', rMultiple: 0.43 },
      { symbol: 'SPY Jun 7 $520P', side: 'Long put', date: '2024-06-03', netPnl: null, result: null, rMultiple: null },
    ]
    answer = { ok: true, status: 200, json: async () => ({ ...RECORD, optionsCounted: true, recentTrades }) }
    open()
    const rows = within(await screen.findByRole('table', { name: 'Recent trades' })).getAllByRole('row').slice(1).map((r) => r.textContent)
    expect(rows[0]).toMatch(/^NVDA Jan 15 \$135C\+\$259\.35Long callJun 4, 2024\+0\.4R$/)
    expect(rows[1]).toMatch(/^SPY Jun 7 \$520P—Long putJun 3, 2024—$/)
  })

  it('the figures under the names the Journal gives them, a missing one as a dash', async () => {
    answer = { ok: true, status: 200, json: async () => ({ ...RECORD, stats: { ...RECORD.stats, sharpe: null } }) }
    open()
    await screen.findByRole('heading', { level: 1 })
    expect(figure('Net P&L')).toHaveTextContent('+$84,335.54')
    expect(figure('Win rate')).toHaveTextContent('54.7%')
    expect(figure('Average loss')).toHaveTextContent('-$544.00')
    expect(figure('Return in a year')).toHaveTextContent('+117.8%')
    expect(figure('Max drawdown')).toHaveTextContent('-6.0%')
    expect(figure('Sharpe')).toHaveTextContent('—')
    expect(figure('Payoff ratio')).toHaveTextContent('2.06')
    expect(figure('Profitable days')).toHaveTextContent('57')
  })

  it('the last trades with their day in words; an R that is not there is a dash', async () => {
    open()
    const table = await screen.findByRole('table', { name: 'Recent trades' })
    const rows = within(table).getAllByRole('row').slice(1).map((r) => r.textContent)
    expect(rows[0]).toMatch(/^NVDA\+\$661\.00LongJun 3, 2024\+1\.4R$/)
    expect(rows[1]).toMatch(/^META-\$476\.00ShortJun 3, 2024—$/)
  })

  it('a link that no longer works says so', async () => {
    answer = { ok: false, status: 404 }
    open()
    expect(await screen.findByTestId('track-record-gone')).toHaveTextContent('This link is no longer available.')
    expect(screen.queryByRole('button')).toBeNull()
  })

  it.each([['the server is restarting', () => ({ ok: false, status: 502 })], ['offline', () => new TypeError('Failed to fetch')]])(
    '%s: the link is not called gone, and asking again shows the page', async (_, broken) => {
      answer = broken()
      open()
      const again = await screen.findByRole('button', { name: 'Try again' })
      expect(screen.queryByTestId('track-record-gone')).toBeNull()
      expect(document.body.textContent).not.toMatch(/no longer available/)
      answer = { ok: true, status: 200, json: async () => RECORD }
      fireEvent.click(again)
      expect(await screen.findByRole('heading', { level: 1, name: 'Sam Rivera' })).toBeInTheDocument()
    },
  )
})
