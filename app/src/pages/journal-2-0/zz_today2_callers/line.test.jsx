// The account chart's line of today beside the "Today" above it, hour by hour, after the change and before it.
import { fireEvent, render, waitFor, cleanup } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('../hooks/useJ2BrokerPerformance', () => ({ default: () => ({ data: null, isLoading: false, error: null }) }))
import NewHero from '../components/BrokerAccountHero'
import OldHero from './OldHero'
import { brokerLiveSummary, preferBrokerMarks } from '../../../lib/journal-2-0'
import { brokerLiveSummary as oldSummary } from './oldCalc.js'
import { shownSessionET, expectedLatestDailySessionET } from '../../../utils/marketSession'
import { sessionState } from '../../../lib/marketClock/marketClock'
import { at, stock } from './world'

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

// Friday December 18: closed at 102 after 95, then 120 after hours. Monday 21: first trade at 7:00 at 121, closes 125.
const AAA = stock({
  '2026-12-16': { pre: { from: 240, price: 90 }, open: 90, close: 90, post: 90 },
  '2026-12-17': { pre: { from: 240, price: 91 }, open: 92, close: 95, post: 95 },
  '2026-12-18': { pre: { from: 240, price: 96 }, open: 100, close: 102, post: 120 },
  '2026-12-21': { pre: { from: 420, price: 121 }, open: 122, close: 125, post: 125 },
})
const TIMES = [
  ['Fri 10:00', at('2026-12-18', 10)], ['Fri 15:55', at('2026-12-18', 15, 55)], ['Fri 18:00', at('2026-12-18', 18)], ['Fri 21:00', at('2026-12-18', 21)],
  ['Sat 01:00', at('2026-12-19', 1)], ['Sat 12:00', at('2026-12-19', 12)], ['Sun 23:00', at('2026-12-20', 23)], ['Mon 03:59', at('2026-12-21', 3, 59)],
  ['Mon 04:01', at('2026-12-21', 4, 1)], ['Mon 07:30', at('2026-12-21', 7, 30)], ['Mon 12:00', at('2026-12-21', 12)], ['Mon 19:00', at('2026-12-21', 19)], ['Tue 02:00', at('2026-12-22', 2)],
]

const calendarDay = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' })
const text = (el) => (el?.textContent || '').replace(/\s+/g, ' ')

async function page(Hero, summary, day, { now, positions, synced, server }) {
  const prices = {}
  for (const p of positions) { const r = p.of.rowAt(now, server); if (r) prices[p.symbol] = r }
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    const sym = /bars\/(\w+)/.exec(url)[1]
    return { ok: true, json: async () => ({ bars: positions.find((p) => p.symbol === sym).of.barsAt(now) }) }
  }))
  const account = { id: 'b', balanceSource: 'broker', brokerTotalEquity: 2000, brokerCash: 1000, brokerBalanceSyncedAt: synced }
  const m = sessionState(new Date(now))
  const prefer = preferBrokerMarks(account, !m.isOpen && !m.isPremarket && !m.isExtended, expectedLatestDailySessionET())
  const live = summary(account, positions, [], prices, day, undefined, prefer)
  const { container } = render(<Hero full account={account} liveSummary={live} positions={positions} prices={prices} preferBrokerMarks={prefer} />)
  await waitFor(() => expect(container.querySelector('[class*="chartWrap"]') || /line (starts|is drawn)/.test(container.textContent)).toBeTruthy())
  const said = text(container.querySelector('[class*="changes"]'))
  const wrap = container.querySelector('[class*="chartWrap"]')
  let end = 'no line', start = ''
  if (wrap) {
    wrap.getBoundingClientRect = () => ({ left: 0, width: 300, top: 0, height: 170, right: 300, bottom: 170 })
    fireEvent.pointerMove(wrap, { clientX: 300, pointerType: 'mouse' })
    end = text(container.querySelector('[class*="changes"]'))
    fireEvent.pointerMove(wrap, { clientX: 0.0001, pointerType: 'mouse' })
    start = text(container.querySelector('[class*="value"]:not([class*="valueBlock"])'))
  }
  const up = wrap?.querySelector('path[fill="none"]')?.getAttribute('stroke')
  cleanup()
  return { prefer, said, end, start, up }
}

const cases = {
  'held for weeks, broker read each morning at 6:00 and each evening at 17:30': { entryDate: '2026-12-01', entryPrice: 80 },
  'bought on Friday at 100': { entryDate: '2026-12-18T15:00:00Z', entryPrice: 100 },
  'short since weeks': { entryDate: '2026-12-01', entryPrice: 80, side: 'Short' },
}
const marksAt = (now) => {
  if (now >= at('2026-12-21', 17, 30)) return { brokerPrice: 125, brokerPricePrev: 102, brokerPriceSession: '2026-12-21', brokerPrevSession: '2026-12-18' }
  if (now >= at('2026-12-18', 17, 30)) return { brokerPrice: 102, brokerPricePrev: 95, brokerPriceSession: '2026-12-18', brokerPrevSession: '2026-12-17' }
  return { brokerPrice: 95, brokerPricePrev: 90, brokerPriceSession: '2026-12-17', brokerPrevSession: '2026-12-16' }
}
const syncedAt = (now) => new Date([at('2026-12-21', 17, 30), at('2026-12-18', 17, 30), at('2026-12-18', 6)].find((t) => t <= now)).toISOString()

for (const [name, over] of Object.entries(cases)) {
  it(name, async () => {
    const out = []
    for (const [label, now] of TIMES) {
      vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true }); vi.setSystemTime(new Date(now))
      const positions = [{ id: 'p', symbol: 'AAA', side: 'Long', shares: 10, source: 'broker', of: AAA, ...marksAt(now), ...over }]
      const input = { now, positions, synced: syncedAt(now) }
      const n = await page(NewHero, brokerLiveSummary, shownSessionET(), input)
      const o = await page(OldHero, oldSummary, calendarDay(), input)
      out.push(`${label} ${n.prefer ? 'broker' : 'feed  '} | NOW says "${n.said}"  end of line "${n.end}" ${n.up?.includes('down') ? 'RED' : n.up ? 'green' : ''} | WAS "${o.said}"  end "${o.end}"`)
    }
    console.log(`\n### ${name}\n${out.join('\n')}`)
  })
}
