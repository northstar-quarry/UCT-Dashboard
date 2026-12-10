// ⛔⛔ (2026-12-10) ONE CLOCK FOR EVERY BAR-CLOSE DECISION: the server's (lib/serverClock serverNow), never the PC's. A bench PC
// 48 s fast, and members' clocks drift too: read off the PC, a bar is called closed while it is still forming, every minute.
//   C1 a page that has heard the server: the market-session rules answer by the server's clock on a PC 48 s fast (and slow)
//   C2 CONTROL a page that has heard nothing yet: the PC's clock, as ever
//   C3 no module that decides a bar's close, or the session, reads the PC's clock (source; with a control)
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { __resetServerClockForTests, noteServerDate, serverNow } from './serverClock'
import { expectedFormingBar, expectedLatestCompletedBar, expectedBarsBehind, isCacheCurrentForView } from '../utils/marketSession'

const TRUE_NOW = Date.UTC(2026, 11, 10, 15, 30, 20)           // Thu 10:30:20 ET
const min = (h, m) => Date.UTC(2026, 11, 10, h + 5, m) / 1000
/** The PC's clock `err` ms off; `heard`: the server has answered. */
function pc(err, heard = true) {
  vi.setSystemTime(TRUE_NOW + err)
  __resetServerClockForTests({ wall: () => TRUE_NOW + err, mono: () => TRUE_NOW + err })
  if (heard) for (let i = 0; i < 3; i++) noteServerDate(new Date(TRUE_NOW - 500).toUTCString(), { sentAt: TRUE_NOW + err - 20, receivedAt: TRUE_NOW + err + 20, cacheControl: 'no-store' })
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

// what each module may still read the PC's clock for: a lapse of time, a file name, a local bookkeeping stamp
const MODULES = {
  'utils/marketSession.js': [],
  'hooks/useMarketOpen.js': [],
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
    expect(src.match(/serverNow\(\)/g).length).toBeGreaterThan(3)
  })
  it('CONTROL the read is found where there is one', () => { expect(pcClock('  const t = Date.now()\n', [])).toHaveLength(1) })
})
