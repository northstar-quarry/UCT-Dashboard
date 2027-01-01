// The whole widget with its own reading hook, at chosen moments: what stands on every tab.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
const box = vi.hoisted(() => ({ reads: {}, prices: {}, accounts: [], perf: {} }))
const answer = vi.hoisted(() => (key) => { const k = Array.isArray(key) ? key[0] : key; return { data: k === '/api/j2/broker/performance' ? box.perf : box.reads[k], error: undefined, isLoading: false, mutate: () => {} } })
vi.mock('swr', async (real) => ({ ...(await real()), default: answer, useSWRConfig: () => ({ mutate: () => {} }) }))
vi.mock('../../../hooks/useMobileSWR', () => ({ default: answer }))
vi.mock('../../../hooks/useRealtimePrices', () => ({ default: (asked) => ({ prices: Object.fromEntries(asked.filter((s) => box.prices[s]).map((s) => [s, box.prices[s]])) }) }))
vi.mock('../../../hooks/useWatchlistThemes', () => ({ default: () => ({ themeData: null }) }))
vi.mock('../../../hooks/useWatchlistFacts', () => ({ default: () => null }))
vi.mock('../hooks/useJ2Accounts', () => ({ default: () => ({ accounts: box.accounts, isLoading: false, failed: false }) }))
vi.mock('../hooks/useJournalDataVersion', () => ({ default: () => {} }))
import PortfolioWidget from '../../charts/widgets/portfolio/PortfolioWidget'
import { ny, out } from './world.js'
afterEach(() => { cleanup(); vi.useRealTimers() })
const words = (el) => el.textContent.replace(/\s+/g, ' ').trim()
function Host({ start }) { const [opts, set] = useState(start || {}); return <PortfolioWidget color="A" opts={opts} onOptsChange={set} /> }
const broker = { id: 'b', name: 'Broker', balanceSource: 'broker', brokerTotalEquity: 21000, brokerCash: 20000, brokerBalanceSyncedAt: null }
const typed = { id: 'm', name: 'Swing', balanceSource: 'manual', startingBalance: 10000 }
function world(now) {
  box.accounts = [typed, broker]
  box.reads = {
    '/api/j2/positions': { positions: [
      { id: 'p1', accountId: 'm', symbol: 'AAA', side: 'Long', shares: 10, entryPrice: 100, entryDate: '2026-12-31T00:00:00Z', source: 'manual', stopPrice: 90 },
      { id: 'p2', accountId: 'b', symbol: 'CCC', side: 'Long', shares: 20, entryPrice: 40, entryDate: '2026-11-02T15:00:00Z', source: 'broker', stopPrice: 40, brokerPrice: 50, brokerPricePrev: 50, brokerPriceSession: '2027-01-01', brokerPrevSession: '2026-12-31' }] },
    '/api/j2/options': { strategies: [] },
    '/api/j2/trades': { trades: [
      { id: 't1', accountId: 'm', symbol: 'BBB', side: 'Long', shares: 10, entryPrice: 50, exitPrice: 60, entryDate: '2026-12-01T00:00:00Z', exitDate: '2026-12-31T00:00:00Z', pnlDollar: 100, pnlDollarNet: 100 },
      { id: 't2', accountId: 'b', symbol: 'DDD', side: 'Long', shares: 10, entryPrice: 20, exitPrice: 22, entryDate: '2026-12-29T15:00:00Z', exitDate: '2026-12-30T15:00:00Z', pnlDollar: 20, pnlDollarNet: 20 }] },
  }
  box.prices = { AAA: { price: 102, prev_close: 95, change_pct: 7.37, day_close: 102 }, BBB: { price: 61, prev_close: 58, change_pct: 5.2, day_close: 61 }, CCC: { price: 50.1, prev_close: 48, change_pct: 4.4, day_close: 50.1 }, DDD: { price: 23, prev_close: 22 } }
  box.perf = { b: { equitySeries: [['2025-12-31', 19000], ['2026-06-30', 20000], ['2026-12-29', 20900], ['2026-12-30', 20960], ['2026-12-31', 21000], ['2027-01-01', 21000]].map(([date, value]) => ({ date, value })), flows: [] } }
  void now
}
describe('over New Year', () => {
  it.each([['2026-12-31', '17:00'], ['2027-01-01', '12:00'], ['2027-01-02', '12:00'], ['2027-01-04', '03:59'], ['2027-01-04', '08:00']])('%s %s', async (day, hm) => {
    const now = ny(day, hm); vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true }); vi.setSystemTime(now); world(now)
    if (day !== '2026-12-31') broker.brokerBalanceSyncedAt = '2027-01-01T20:00:00Z'; else broker.brokerBalanceSyncedAt = null
    if (day === '2027-01-04' && hm === '08:00') for (const s of Object.keys(box.prices)) box.prices[s] = { ...box.prices[s], market_closed: true, day_close: box.prices[s].price, session_close_at: ny('2026-12-31', '16:00').getTime() / 1000 }
    const { container } = render(<MemoryRouter><Host /></MemoryRouter>)
    out('WHOLE', day, hm, '| overview:', words(container).slice(0, 420))
    for (const tab of ['Positions', 'Calendar', 'Activity', 'Risk']) {
      await act(async () => { fireEvent.click(screen.getByRole('tab', { name: tab })) })
      if (tab === 'Calendar') { const c = [...container.querySelectorAll('button')].find((x) => /^31/.test(x.textContent)); if (c) await act(async () => { fireEvent.click(c) }) }
      out('WHOLE   ', tab, words(container).slice(50, 620))
    }
    expect(container.textContent).not.toContain('NaN')
  })
})
