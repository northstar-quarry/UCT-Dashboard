// ⛔⛔ (2026-12-10) ONE CLOCK FOR EVERY BAR-CLOSE DECISION: the server's (lib/serverClock serverNow), never the PC's. A bench PC
// 48 s fast, and members' clocks drift too: read off the PC, a bar is called closed while it is still forming, every minute.
//   C1 a page that has heard the server: the market-session rules answer by the server's clock on a PC 48 s fast (and slow)
//   C2 CONTROL a page that has heard nothing yet: the PC's clock, as ever
//   C4 the session a chart shows (pre-market, regular hours) and whether the market is open, at 09:30 on a PC that is off
//   C5 the tail's class is judged at the time its caller names
//   C6 when an answer came, on a fast PC that had not yet heard the time
//   C3 no module that decides a bar's close, or the session, reads the PC's clock (source; with a control)
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { __resetServerClockForTests, noteServerDate, serverNow, steadyNow } from './serverClock'
import { renderHook } from '@testing-library/react'
import { expectedFormingBar, expectedLatestCompletedBar, expectedBarsBehind, isCacheCurrentForView, classifyIntradayTail } from '../utils/marketSession'
import { getExtSession, getExtSessionCached } from '../utils/extSession'
import useMarketOpen, { _resetMarketStateCacheForTests } from '../hooks/useMarketOpen'
import { createRegistry } from '../data/barStore/registry'
import { createNetwork } from '../data/barStore/network'
import { keyOf } from '../data/barStore/types'

const TRUE_NOW = Date.UTC(2026, 11, 10, 15, 30, 20)           // Thu 10:30:20 ET
const min = (h, m) => Date.UTC(2026, 11, 10, h + 5, m) / 1000
/** The PC's clock `err` ms off; `heard`: the server has answered. */
function pc(err, heard = true, t = TRUE_NOW) {
  vi.setSystemTime(t + err)
  __resetServerClockForTests({ wall: () => t + err, mono: () => t + err })
  if (heard) hear(err, t)
}
function hear(err, t = TRUE_NOW) {
  for (let i = 0; i < 3; i++) noteServerDate(new Date(t - 500).toUTCString(), { sentAt: t + err - 20, receivedAt: t + err + 20, cacheControl: 'no-store' })
}
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }) })
afterEach(() => { vi.useRealTimers(); __resetServerClockForTests() })

describe('the market-session rules name the server clock', () => {
  for (const [who, err] of [['48 s fast', 48_000], ['48 s slow', -48_000]]) {
    it(`C1 a PC ${who}`, () => {
      pc(err)
      expect(Math.abs(serverNow() - TRUE_NOW), 'NON-VACUITY: learned').toBeLessThan(1500)
      expect(expectedFormingBar('1')).toBe(min(10, 30))
      expect(expectedLatestCompletedBar('1')).toBe(min(10, 29))
      expect(expectedBarsBehind(min(10, 29), '1')).toBe(0)
      // a copy through 10:28 is one bar short, and one through 10:27 two: the tolerance is one
      const bars = (last) => [min(9, 30), last].map((t) => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 }))
      expect(isCacheCurrentForView(bars(min(10, 28)), min(10, 28), '1')).toBe(true)
      expect(isCacheCurrentForView(bars(min(10, 27)), min(10, 27), '1')).toBe(false)
    })
  }
  it('C2 CONTROL nothing heard yet: the PC clock', () => {
    pc(48_000, false)
    expect(expectedFormingBar('1')).toBe(min(10, 31))
  })
})

describe('C4 the session, and whether the market is open', () => {
  const OPEN = Date.UTC(2026, 11, 10, 14, 30)                  // Thu 09:30 ET
  for (const [who, err] of [['accurate', 0], ['48 s fast', 48_000], ['48 s slow', -48_000]]) {
    for (const [when, t, rth] of [['20 s before the open', OPEN - 20_000, false], ['20 s after it', OPEN + 20_000, true]]) {
      it(`a PC ${who}, ${when}`, () => {
        pc(err, true, t)
        _resetMarketStateCacheForTests()
        expect(getExtSession().session).toBe(rth ? 'rth' : 'pre')
        expect(getExtSessionCached().session).toBe(rth ? 'rth' : 'pre')
        const { result, unmount } = renderHook(() => useMarketOpen())
        expect(result.current.isOpen).toBe(rth)
        unmount()
      })
    }
  }
})

describe('C5 a tail is judged at the time its caller names', () => {
  it('yesterday close, before and after today first 5-minute bar ended', () => {
    pc(0, true, Date.UTC(2026, 11, 10, 14, 31))                // 09:31 ET
    const yesterday = Date.UTC(2026, 11, 9, 20, 55) / 1000      // its 15:55 bar
    expect(classifyIntradayTail(yesterday, '5')).toBe('fresh')
    expect(classifyIntradayTail(yesterday, '5', Date.UTC(2026, 11, 10, 14, 36))).toBe('behind')
  })
})

describe('C6 when an answer came, from before the time was known', () => {
  for (const [who, err] of [['accurate', 0], ['48 s fast', 48_000], ['48 s slow', -48_000]]) {
    it(`a PC ${who}: the true time of it, once the time is known, and one value however often it is asked`, async () => {
      pc(err, false)
      serverNow()
      const registry = createRegistry({ ctx: () => ({ nowMs: serverNow() }) })
      const request = async () => ({ ticker: 'SIM', tf: '5', bars: [{ t: min(10, 25), o: 1, h: 1, l: 1, c: 1, v: 1 }] })
      const net = createNetwork({ registry, request, now: serverNow, steady: steadyNow, isHidden: () => false, onVisible: () => () => {} })
      const key = keyOf({ sym: 'SIM', tf: '5' })
      const stop = net.start(key, {})
      for (let i = 0; i < 100 && net.answeredAt(key) == null; i++) await new Promise((r) => setTimeout(r, 5))
      const stamp = net.answeredAt(key)
      expect(stamp, 'NON-VACUITY: answered').not.toBe(null)
      hear(err)
      expect(Math.abs(serverNow() - TRUE_NOW), 'NON-VACUITY: learned').toBeLessThan(1500)
      expect(Math.abs(net.answeredTime(key) - TRUE_NOW)).toBeLessThan(1500)
      expect(Math.abs(net.lastAnsweredAt(key) - TRUE_NOW), 'and as the flip reads it').toBeLessThan(1500)
      expect(net.answeredAt(key)).toBe(stamp)
      stop()
    })
  }
})

// what each module may still read the PC's clock for: a lapse of time, a file name, a local bookkeeping stamp
const MODULES = {
  'utils/marketSession.js': [],
  'hooks/useMarketOpen.js': [],
  'utils/extSession.js': [],
  'components/chart/tradingTodayMemo.js': [],
  'components/chart/CountdownTimer.jsx': [],
  'components/chart/useLegacyChartBars.js': [],
  'pages/charts/widgets/ChartMarketClock.jsx': [],
  'components/tiles/MarketClock.jsx': [],
  'pages/terminal/L0Strip.jsx': [],
  'components/dashboard/sessionModel.js': [],
  'data/barStore/status.js': [/ctx\.nowMs \?\? Date\.now\(\)/],
  'data/barStore/reducer.js': [/ctx\??\.nowMs \?\? Date\.now\(\)/],
  'data/deviceStore/fresh.js': [],
  'components/chart/liveBuckets.js': [],
  'components/chart/barTime.js': [],
}
const code = (f) => readFileSync(join(process.cwd(), 'src', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
const pcClock = (src, allow) => src.split('\n').filter((l) => /Date\.now\(\)|new Date\(\)/.test(l) && !allow.some((re) => re.test(l)))
describe('C3 no bar-close module reads the PC clock', () => {
  for (const [f, allow] of Object.entries(MODULES)) it(f, () => { expect(pcClock(code(f), allow)).toEqual([]) })
  it('the store names the server clock for every snapshot', () => { expect(code('data/barStore/index.js')).toMatch(/const now = o\.timers\?\.now \?\? serverNow/) })
  it('StockChart: the developing bar, the session and the day it names are the server clock\'s', () => {
    const src = code('components/StockChart.jsx')
    expect(src).not.toMatch(/(computeBarTime|isRthBar|adjustTime)\([^\n]*Date\.now\(\)/)
    expect(src).not.toMatch(/new Date\(\)\.toLocaleString/)
    expect(src.match(/serverNow\(\)/g).length).toBeGreaterThan(3)
  })
  it('CONTROL the read is found where there is one', () => { expect(pcClock('  const t = Date.now()\n', [])).toHaveLength(1) })
})
