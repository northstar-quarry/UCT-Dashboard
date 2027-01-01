// Three last questions, each now and before the change: the word over a holiday's figure with the live server's rows, a stock bought on Friday above
// its price (is the line of a losing day green?), and where a line that was loaded at 10:00 starts at 15:55.
import { fireEvent, render, waitFor, cleanup, act } from '@testing-library/react'
import { afterEach, it, vi } from 'vitest'
vi.mock('../hooks/useJ2BrokerPerformance', () => ({ default: () => ({ data: null, isLoading: false, error: null }) }))
import Hero from '../components/BrokerAccountHero'
import OldHero from './OldHero'
import { brokerLiveSummary, preferBrokerMarks } from '../../../lib/journal-2-0'
import { brokerLiveSummary as oldSummary } from './oldCalc.js'
import { shownSessionET, expectedLatestDailySessionET } from '../../../utils/marketSession'
import { sessionState } from '../../../lib/marketClock/marketClock'
import { _resetMarketStateCacheForTests } from '../../../hooks/useMarketOpen'
import { at, stock } from './world'

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })
const text = (el) => (el?.textContent || '').replace(/\s+/g, ' ')
const calendarDay = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' })
const SIDES = [['NOW', Hero, brokerLiveSummary, shownSessionET], ['WAS', OldHero, oldSummary, calendarDay]]

function read(container) {
  const wrap = container.querySelector('[class*="chartWrap"]')
  const said = text(container.querySelector('[class*="changes"]')), value = text(container.querySelector('[class*="value"]:not([class*="valueBlock"])'))
  if (!wrap) return `value ${value}, says "${said}", no line`
  wrap.getBoundingClientRect = () => ({ left: 0, width: 300, top: 0, height: 170, right: 300, bottom: 170 })
  const under = (x) => { fireEvent.pointerMove(wrap, { clientX: x, pointerType: 'mouse' }); return `${text(container.querySelector('[class*="value"]:not([class*="valueBlock"])'))} ${text(container.querySelector('[class*="changes"]'))}` }
  const end = under(300), start = under(0.001)
  fireEvent.pointerLeave(wrap)
  return `value ${value}, says "${said}", line from "${start}" to "${end}", colour ${wrap.querySelector('path[fill="none"]').getAttribute('stroke')}`
}
const account = (synced) => ({ id: 'b', balanceSource: 'broker', brokerTotalEquity: 2020, brokerCash: 1000, brokerBalanceSyncedAt: new Date(synced).toISOString() })
const draw = (H, summary, day, acc, positions, prices) => {
  const now = new Date(), m = sessionState(now)
  const prefer = preferBrokerMarks(acc, !m.isOpen && !m.isPremarket && !m.isExtended, expectedLatestDailySessionET())
  return <H full account={acc} liveSummary={summary(acc, positions, [], prices, day(), undefined, prefer)} positions={positions} prices={prices} preferBrokerMarks={prefer} />
}
const clock = (now) => { vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true }); vi.setSystemTime(new Date(now)); _resetMarketStateCacheForTests() }
const settled = (c) => waitFor(() => { if (!c.querySelector('[class*="chartWrap"]') && !/line (starts|is drawn)/.test(c.textContent)) throw new Error('not yet') })

it('New Year’s Day with the live server’s rows, the account read on Thursday at 6:00', async () => {
  const of = stock({ '2026-12-29': { pre: null, open: 90, close: 90, post: null }, '2026-12-30': { pre: null, open: 92, close: 95, post: 95 }, '2026-12-31': { pre: { from: 240, price: 96 }, open: 100, close: 102, post: 104 } })
  const day = { prev_close: 95, day_close: 102 }
  for (const [label, now, row] of [
    ['7:00', at('2027-01-01', 7), { ...day, price: 102, change_pct: 7.3684, ext_price: 104, ext_session: 'pre_market', market_session: 'pre_market' }],
    ['12:00', at('2027-01-01', 12), { ...day, price: 104, change_pct: 9.4737, ext_price: null, ext_session: null, market_session: 'regular' }]]) {
    for (const [name, H, summary, d] of SIDES) {
      clock(now)
      vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ bars: of.barsAt(now) }) })))
      const positions = [{ id: 'p', symbol: 'AAA', side: 'Long', shares: 10, source: 'broker', entryDate: '2026-12-01', entryPrice: 80, brokerPrice: 95, brokerPricePrev: 90, brokerPriceSession: '2026-12-30', brokerPrevSession: '2026-12-29' }]
      const { container } = render(draw(H, summary, d, account(at('2026-12-31', 6)), positions, { AAA: row }))
      await settled(container)
      console.log(`holiday ${label} ${name}: ${read(container)}`)
      cleanup()
    }
  }
})

const AAA = stock({
  '2026-12-16': { pre: null, open: 90, close: 90, post: null }, '2026-12-17': { pre: null, open: 92, close: 95, post: 95 },
  '2026-12-18': { pre: { from: 240, price: 96 }, open: 100, close: 102, post: 102 },
})
it('bought on Friday at 104, now 102, the close before 95', async () => {
  for (const [label, now, synced, marks] of [
    ['Friday 15:59', at('2026-12-18', 15, 59), at('2026-12-18', 6), { brokerPrice: 102 }],
    ['Saturday 12:00', at('2026-12-19', 12), at('2026-12-18', 17, 30), { brokerPrice: 102, brokerPricePrev: 95, brokerPriceSession: '2026-12-18', brokerPrevSession: '2026-12-17' }]]) {
    for (const [name, H, summary, d] of SIDES) {
      clock(now)
      vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ bars: AAA.barsAt(now) }) })))
      const positions = [{ id: 'p', symbol: 'AAA', side: 'Long', shares: 10, source: 'broker', entryDate: '2026-12-18T15:00:00Z', entryPrice: 104, ...marks }]
      const { container } = render(draw(H, summary, d, account(synced), positions, { AAA: AAA.rowAt(now) }))
      await settled(container)
      console.log(`bought at 104, ${label} ${name}: ${read(container)}`)
      cleanup()
    }
  }
})

it('opened on Friday at 10:00 and left open', async () => {
  for (const [name, H, summary, d] of SIDES) {
    clock(at('2026-12-18', 10))
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ bars: AAA.barsAt(Date.now()) }) })))
    const positions = [{ id: 'p', symbol: 'AAA', side: 'Long', shares: 10, source: 'broker', entryDate: '2026-12-01', entryPrice: 80, brokerPrice: 95, brokerPricePrev: 90, brokerPriceSession: '2026-12-17', brokerPrevSession: '2026-12-16' }]
    const acc = account(at('2026-12-18', 6))
    const view = render(draw(H, summary, d, acc, positions, { AAA: AAA.rowAt(Date.now()) }))
    await settled(view.container)
    console.log(`left open ${name} 10:00: ${read(view.container)}`)
    for (const [label, now] of [['12:30', at('2026-12-18', 12, 30)], ['15:55', at('2026-12-18', 15, 55)]]) {
      vi.setSystemTime(new Date(now))
      view.rerender(draw(H, summary, d, acc, positions, { AAA: AAA.rowAt(now) }))
      await act(async () => { window.dispatchEvent(new Event('focus')); await new Promise((r) => setTimeout(r, 700)) })
      console.log(`left open ${name} ${label}: ${read(view.container)}`)
    }
    cleanup()
  }
})
