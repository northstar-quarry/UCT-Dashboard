// Two holdings, one of which trades for the first time at 11:00 on Monday; and a page that stays open while the day goes on.
import { act, fireEvent, render, waitFor, cleanup } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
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

const AAA = stock({
  '2026-12-16': { pre: null, open: 90, close: 90, post: null },
  '2026-12-17': { pre: null, open: 92, close: 95, post: 95 },
  '2026-12-18': { pre: { from: 240, price: 96 }, open: 100, close: 102, post: 102 },
  '2026-12-21': { pre: { from: 420, price: 103 }, open: 104, close: 110, post: 110 },
})
// No trade before 11:00 on Monday.
const quietDays = { '2026-12-16': { pre: null, open: 40, close: 40, post: null }, '2026-12-17': { pre: null, open: 41, close: 42, post: null }, '2026-12-18': { pre: null, open: 43, close: 50, post: null } }
const BBB0 = stock(quietDays)
const late = []
for (let m = 660; m < 960; m += 5) late.push({ t: (at('2026-12-21', 0) + m * 60_000) / 1000, c: 50 + (m - 655) / 100 })
const BBB = {
  barsAt: (now) => [...BBB0.barsAt(now), ...late.filter((b) => b.t * 1000 <= now)].slice(-160),
  rowAt: (now) => {
    const done = late.filter((b) => b.t * 1000 <= now)
    if (!done.length) return BBB0.rowAt(now)
    const px = done.at(-1).c
    return { price: px, prev_close: 50, change_pct: ((px - 50) / 50) * 100, day_close: px, ext_price: null, ext_session: null, market_session: 'regular' }
  },
}
const OF = { AAA, BBB }
const text = (el) => (el?.textContent || '').replace(/\s+/g, ' ')
const calendarDay = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' })

async function scene({ Hero: H, summary, day }, times, { fresh }) {
  _resetMarketStateCacheForTests()
  const positions = [
    { id: 'a', symbol: 'AAA', side: 'Long', shares: 10, source: 'broker', entryDate: '2026-12-01', entryPrice: 80, brokerPrice: 102, brokerPricePrev: 95, brokerPriceSession: '2026-12-18', brokerPrevSession: '2026-12-17' },
    { id: 'b', symbol: 'BBB', side: 'Long', shares: 10, source: 'broker', entryDate: '2026-12-01', entryPrice: 30, brokerPrice: 50, brokerPricePrev: 42, brokerPriceSession: '2026-12-18', brokerPrevSession: '2026-12-17' },
  ]
  const account = { id: 'b', balanceSource: 'broker', brokerTotalEquity: 2520, brokerCash: 1000, brokerBalanceSyncedAt: new Date(at('2026-12-18', 17, 30)).toISOString() }
  let asked = 0
  vi.stubGlobal('fetch', vi.fn(async (url) => { asked += 1; const sym = /bars\/(\w+)/.exec(url)[1]; return { ok: true, json: async () => ({ bars: OF[sym].barsAt(Date.now()) }) } }))
  let prices = {}, view = null
  const out = []
  for (const [label, now] of times) {
    vi.setSystemTime(new Date(now))
    const next = {}
    for (const s of ['AAA', 'BBB']) { const r = OF[s].rowAt(now); if (r) next[s] = r; else if (!fresh && prices[s]) next[s] = prices[s] }   // (from 9:30 the page keeps the row it had)
    prices = next
    const m = sessionState(new Date(now))
    const prefer = preferBrokerMarks(account, !m.isOpen && !m.isPremarket && !m.isExtended, expectedLatestDailySessionET())
    const live = summary(account, positions, [], prices, day(), undefined, prefer)
    const ui = <H full account={account} liveSummary={live} positions={positions} prices={prices} preferBrokerMarks={prefer} />
    if (view && !fresh) view.rerender(ui)
    else { cleanup(); _resetMarketStateCacheForTests(); view = render(ui) }
    await act(async () => { window.dispatchEvent(new Event('focus')); await new Promise((r) => setTimeout(r, 40)) })
    await waitFor(() => expect(view.container.querySelector('[class*="chartWrap"]') || /line (starts|is drawn)/.test(view.container.textContent)).toBeTruthy())
    const said = text(view.container.querySelector('[class*="changes"]'))
    const wrap = view.container.querySelector('[class*="chartWrap"]')
    let end = 'no line', start = ''
    if (wrap) {
      wrap.getBoundingClientRect = () => ({ left: 0, width: 300, top: 0, height: 170, right: 300, bottom: 170 })
      fireEvent.pointerMove(wrap, { clientX: 300, pointerType: 'mouse' })
      end = text(view.container.querySelector('[class*="changes"]'))
      fireEvent.pointerMove(wrap, { clientX: 0.001, pointerType: 'mouse' })
      start = text(view.container.querySelector('[class*="changes"]'))
      fireEvent.pointerLeave(wrap)
    }
    out.push(`${label}: says "${said}"  end "${end}"  start "${start}"  asked ${asked}`)
  }
  return out
}

const DAY = [['Mon 05:00', at('2026-12-21', 5)], ['Mon 07:30', at('2026-12-21', 7, 30)], ['Mon 09:45', at('2026-12-21', 9, 45)], ['Mon 11:10', at('2026-12-21', 11, 10)], ['Mon 15:55', at('2026-12-21', 15, 55)]]
const NOW = { Hero, summary: brokerLiveSummary, day: shownSessionET }, WAS = { Hero: OldHero, summary: oldSummary, day: calendarDay }

it.each([['opened anew at each hour', true], ['left open since 5:00', false]])('%s', async (name, fresh) => {
  vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true }); vi.setSystemTime(new Date(DAY[0][1]))
  const n = await scene(NOW, DAY, { fresh })
  const o = await scene(WAS, DAY, { fresh })
  console.log(`\n### ${name}\nNOW\n${n.join('\n')}\nWAS\n${o.join('\n')}`)
})

it('left open from Friday 10:00 to the evening', async () => {
  const times = [['Fri 10:00', at('2026-12-18', 10)], ['Fri 12:00', at('2026-12-18', 12)], ['Fri 15:55', at('2026-12-18', 15, 55)], ['Fri 21:00', at('2026-12-18', 21)], ['Sat 12:00', at('2026-12-19', 12)], ['Mon 03:59', at('2026-12-21', 3, 59)], ['Mon 04:00', at('2026-12-21', 4)], ['Mon 07:10', at('2026-12-21', 7, 10)], ['Mon 12:00', at('2026-12-21', 12)]]
  vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true }); vi.setSystemTime(new Date(times[0][1]))
  const n = await scene(NOW, times, { fresh: false })
  const o = await scene(WAS, times, { fresh: false })
  console.log(`\n### left open from Friday 10:00\nNOW\n${n.join('\n')}\nWAS\n${o.join('\n')}`)
})
