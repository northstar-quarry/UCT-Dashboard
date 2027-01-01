// What should hold, written as it should be: the end of the line of the day less its start is the "Today" beside it. Each failing test here is a fault.
import { fireEvent, render, waitFor, cleanup } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
vi.mock('../hooks/useJ2BrokerPerformance', () => ({ default: () => ({ data: null, isLoading: false, error: null }) }))
import Hero from '../components/BrokerAccountHero'
import { brokerLiveSummary, preferBrokerMarks } from '../../../lib/journal-2-0'
import { shownSessionET, expectedLatestDailySessionET } from '../../../utils/marketSession'
import { sessionState } from '../../../lib/marketClock/marketClock'
import { at, stock } from './world'

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

// Friday: closed at 102 after 95. `post`: the last after-hours trade (19:55).
const aaa = (post) => stock({
  '2026-12-16': { pre: null, open: 90, close: 90, post: null },
  '2026-12-17': { pre: null, open: 92, close: 95, post: 95 },
  '2026-12-18': { pre: { from: 240, price: 96 }, open: 100, close: 102, post },
  '2026-12-21': { pre: { from: 420, price: 103 }, open: 104, close: 105, post: 105 },
})
const text = (el) => (el?.textContent || '').replace(/\s+/g, ' ')
const dollars = (s) => { const m = /([+-])\$([\d,]+\.\d\d)/.exec(s || ''); return m ? (m[1] === '-' ? -1 : 1) * Number(m[2].replace(/,/g, '')) : null }

/** The chart as the Trades page draws it (`full` off), and as the Journal's Today page does (on). */
async function chart({ now, of, position = {}, readAfterClose = true, closedRows = false, full = false }) {
  vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true }); vi.setSystemTime(new Date(now))
  const prices = { AAA: of.rowAt(now, { closedRows }) }
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ bars: of.barsAt(now) }) })))
  const marks = readAfterClose
    ? { brokerPrice: 102, brokerPricePrev: 95, brokerPriceSession: '2026-12-18', brokerPrevSession: '2026-12-17' }
    : { brokerPrice: 95, brokerPricePrev: 90, brokerPriceSession: '2026-12-17', brokerPrevSession: '2026-12-16' }
  const positions = [{ id: 'p', symbol: 'AAA', side: 'Long', shares: 10, source: 'broker', entryDate: '2026-12-01', entryPrice: 80, ...marks, ...position }]
  const account = { id: 'b', balanceSource: 'broker', brokerTotalEquity: readAfterClose ? 2020 : 1950, brokerCash: 1000, brokerBalanceSyncedAt: new Date(readAfterClose ? at('2026-12-18', 17, 30) : at('2026-12-18', 6)).toISOString() }
  const m = sessionState(new Date(now))
  const prefer = preferBrokerMarks(account, !m.isOpen && !m.isPremarket && !m.isExtended, expectedLatestDailySessionET())
  const live = brokerLiveSummary(account, positions, [], prices, shownSessionET(), undefined, prefer)
  const { container } = render(<Hero full={full} account={account} liveSummary={live} positions={positions} prices={prices} preferBrokerMarks={prefer} />)
  await waitFor(() => expect(container.querySelector('[class*="chartWrap"]')).toBeTruthy())
  const changes = () => text(container.querySelector('[class*="changes"]'))
  const said = changes()
  const wrap = container.querySelector('[class*="chartWrap"]')
  wrap.getBoundingClientRect = () => ({ left: 0, width: 300, top: 0, height: 170, right: 300, bottom: 170 })
  const under = (x) => { fireEvent.pointerMove(wrap, { clientX: x, pointerType: 'mouse' }); return changes() }
  const end = under(300)
  let atClose = null
  for (let x = 300; x > 0; x -= 0.5) { const t = under(x); if (/3:55 PM/.test(t)) { atClose = t; break } }
  return { prefer, today: live.today, said, end, atClose, colour: wrap.querySelector('path[fill="none"]').getAttribute('stroke') }
}

describe('the broker has read the account after Friday’s close: "Today" is +$70.00', () => {
  for (const [label, now] of [['Friday 21:00', at('2026-12-18', 21)], ['Saturday 1:00', at('2026-12-19', 1)], ['Saturday 12:00', at('2026-12-19', 12)], ['Monday 3:59', at('2026-12-21', 3, 59)]]) {
    it(`${label}, 120 after hours`, async () => {
      const c = await chart({ now, of: aaa(120) })
      console.log(label, JSON.stringify(c))
      expect(c.today).toBeCloseTo(70, 2)
      expect(dollars(c.end)).toBeCloseTo(70, 2)
    })
  }
  it('Saturday 12:00, 90 after hours: the line of a day of +$70.00 is not red', async () => {
    const c = await chart({ now: at('2026-12-19', 12), of: aaa(90) })
    console.log('falls after hours', JSON.stringify(c))
    expect(c.today).toBeCloseTo(70, 2)
    expect(c.colour).toBe('var(--set-up)')
  })
  it('Saturday 12:00: what the account was worth at 3:55 PM', async () => {
    const c = await chart({ now: at('2026-12-19', 12), of: aaa(120) })
    expect(c.atClose).toMatch(/\$2,020\.00/)
  })
  it('control: nothing happened after hours', async () => {
    const c = await chart({ now: at('2026-12-19', 12), of: aaa(102) })
    console.log('control', JSON.stringify(c))
    expect(dollars(c.end)).toBeCloseTo(70, 2)
  })
})

describe('the broker has not read it since, and the rows are those of a closed market', () => {
  it('Saturday 12:00, 120 after hours', async () => {
    const c = await chart({ now: at('2026-12-19', 12), of: aaa(120), readAfterClose: false, closedRows: true })
    console.log('closed rows', JSON.stringify(c))
    expect(c.prefer).toBe(false)
    expect(c.today).toBeCloseTo(70, 2)
    expect(dollars(c.end)).toBeCloseTo(70, 2)
  })
  it('control: Friday 18:30, the line is today and after hours together', async () => {
    const c = await chart({ now: at('2026-12-18', 18, 30), of: aaa(120), readAfterClose: false, full: true })
    console.log('evening', JSON.stringify(c))
    const both = [...c.said.matchAll(/[+-]\$[\d,]+\.\d\d/g)].map((m) => dollars(m[0])).reduce((a, b) => a + b, 0)
    expect(dollars(c.end)).toBeCloseTo(both, 2)
  })
})

describe('bought on Friday at 100: "Today" is +$20.00', () => {
  for (const [label, now, readAfterClose] of [['Friday 15:59', at('2026-12-18', 15, 59), false], ['Saturday 12:00', at('2026-12-19', 12), true]]) {
    it(label, async () => {
      const c = await chart({ now, of: aaa(102), readAfterClose, position: { entryDate: '2026-12-18T15:00:00Z', entryPrice: 100 } })
      console.log('bought', label, JSON.stringify(c))
      expect(c.today).toBeCloseTo(20, 2)
      expect(dollars(c.end)).toBeCloseTo(20, 2)
    })
  }
})
