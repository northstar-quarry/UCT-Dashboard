// New Year's Day (a Friday): the account line, its chart, the list and the position page's head, with the live server's rows (a holiday read by the
// clock) and with those of the server change (a holiday read like a weekend). Thursday closed at 102 after 95; 104 was the evening's last trade.
import { fireEvent, render, waitFor, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, it, vi } from 'vitest'
vi.mock('../hooks/useJ2BrokerPerformance', () => ({ default: () => ({ data: null, isLoading: false, error: null }) }))
vi.mock('../hooks/useHoldingsSparklines', () => ({ default: () => ({ closes: {}, loading: false }) }))
vi.mock('../../../components/CompanyLogo', () => ({ default: () => <span /> }))
vi.mock('../hooks/useThesisChips', () => ({ default: () => ({ chips: {} }) }))
import Hero from '../components/BrokerAccountHero'
import HoldingsList from '../components/HoldingsList'
import { brokerLiveSummary, dayPctFor, preferBrokerMarks } from '../../../lib/journal-2-0'
import { shownSessionET, expectedLatestDailySessionET } from '../../../utils/marketSession'
import { sessionState } from '../../../lib/marketClock/marketClock'
import { _resetMarketStateCacheForTests } from '../../../hooks/useMarketOpen'
import { at, stock, wall } from './world'

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })
const AAA = stock({
  '2026-12-29': { pre: null, open: 90, close: 90, post: null }, '2026-12-30': { pre: null, open: 92, close: 95, post: 95 },
  '2026-12-31': { pre: { from: 240, price: 96 }, open: 100, close: 102, post: 104 },
})
const base = { prev_close: 95, day_close: 102 }
const regular = { ...base, price: 102, change_pct: (7 / 95) * 100 }
const live = (now) => {
  const m = wall(now).min
  if (m >= 240 && m < 570) return { ...regular, ext_price: 104, ext_session: 'pre_market', market_session: 'pre_market' }
  if (m >= 570 && m < 960) return { ...base, price: 104, change_pct: (9 / 95) * 100, ext_price: null, ext_session: null, market_session: 'regular' }
  return { ...regular, ext_price: 104, ext_session: 'post_market', market_session: 'post_market' }
}
const changed = () => ({ ...regular, ext_price: 104, ext_session: 'post_market', market_session: 'post_market' })
const text = (el) => (el?.textContent || '').replace(/\s+/g, ' ')

it('the holiday', async () => {
  const out = []
  for (const [label, now] of [['3:00', at('2027-01-01', 3)], ['7:00', at('2027-01-01', 7)], ['12:00', at('2027-01-01', 12)], ['18:00', at('2027-01-01', 18)], ['23:00', at('2027-01-01', 23)]]) {
    for (const [server, rowOf] of [['live server', live], ['changed    ', changed]]) {
      for (const read of ['Thursday 6:00', 'Thursday 17:30', 'Friday 3:00']) {
        vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true }); vi.setSystemTime(new Date(now)); _resetMarketStateCacheForTests()
        const row = rowOf(now)
        vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ bars: AAA.barsAt(now) }) })))
        const synced = { 'Thursday 6:00': at('2026-12-31', 6), 'Thursday 17:30': at('2026-12-31', 17, 30), 'Friday 3:00': at('2027-01-01', 2, 59) }[read]
        // the live server files a reading of the holiday under the holiday
        const marks = { 'Thursday 6:00': { brokerPrice: 95, brokerPricePrev: 90, brokerPriceSession: '2026-12-30', brokerPrevSession: '2026-12-29' },
          'Thursday 17:30': { brokerPrice: 102, brokerPricePrev: 95, brokerPriceSession: '2026-12-31', brokerPrevSession: '2026-12-30' },
          'Friday 3:00': { brokerPrice: 102, brokerPricePrev: 102, brokerPriceSession: '2027-01-01', brokerPrevSession: '2026-12-31' } }[read]
        const positions = [{ id: 'p', symbol: 'AAA', side: 'Long', shares: 10, source: 'broker', entryDate: '2026-12-01', entryPrice: 80, ...marks }]
        const account = { id: 'b', balanceSource: 'broker', brokerTotalEquity: 2020, brokerCash: 1000, brokerBalanceSyncedAt: new Date(synced).toISOString() }
        const m = sessionState(new Date(now))
        const prefer = preferBrokerMarks(account, !m.isOpen && !m.isPremarket && !m.isExtended, expectedLatestDailySessionET())
        const sum = brokerLiveSummary(account, positions, [], { AAA: row }, shownSessionET(), undefined, prefer)
        const { container } = render(<Hero full account={account} liveSummary={sum} positions={positions} prices={{ AAA: row }} preferBrokerMarks={prefer} />)
        await waitFor(() => { if (!container.querySelector('[class*="chartWrap"]')) throw new Error('no line') })
        const said = text(container.querySelector('[class*="changes"]'))
        const wrap = container.querySelector('[class*="chartWrap"]')
        wrap.getBoundingClientRect = () => ({ left: 0, width: 300, top: 0, height: 170, right: 300, bottom: 170 })
        fireEvent.pointerMove(wrap, { clientX: 300, pointerType: 'mouse' })
        const end = text(container.querySelector('[class*="change"]:not([class*="changes"])'))
        cleanup()
        const list = render(<MemoryRouter><HoldingsList positions={positions} prices={{ AAA: row }} preferBrokerMarks={prefer} /></MemoryRouter>)
        const held = text(list.container.querySelector('li')).replace(/^AAA.*shares/, '')
        cleanup()
        out.push(`${label} ${server} read ${read.padEnd(14)} ${prefer ? 'broker' : 'feed  '} | account "${said}" | line's end "${end}" | list "${held}" | position page $${row.price} ${dayPctFor(row, shownSessionET()).toFixed(2)}%`)
      }
    }
  }
  console.log(`\n${out.join('\n')}`)
})
