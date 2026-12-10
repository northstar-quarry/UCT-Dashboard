// (2026-12-10, review of #4678) THE CLOCKS A MEMBER READS, to the second. They tell the market's time, not the PC's; but what is
// known of it moves by a fraction of a second with every answer, and a clock reading it as it is shows a second twice, or
// skips one, several times a minute, on an accurate PC too.
//   F1 (red first) 60 ticks on an accurate PC, with answers half a second apart: no second repeated or skipped
//   F2 a PC 48 s off, either way: the true time, and from then on 60 ticks without one repeated or skipped
//   F3 (red first) the Morning Wire's clock, the Terminal's and the charts' show one time; and when the market opens next is
//      told by it too: 09:29:40, on a PC that already reads 09:30:28, is before today's open
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, act } from '@testing-library/react'

vi.mock('../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false, isPremarket: true, isExtended: true }) }))
vi.mock('../hooks/useMobileSWR', () => ({ default: () => ({ data: null }) }))
vi.mock('../components/AlertBell', () => ({ default: () => null }))

import { __resetServerClockForTests, noteServerDate, serverStampNow } from './serverClock'
import { serverFaceNow, __resetClockFaceForTests } from './clockFace'
import ChartMarketClock from '../pages/charts/widgets/ChartMarketClock'
import MarketClock from '../components/tiles/MarketClock'
import L0Strip from '../pages/terminal/L0Strip'
import CountdownTimer from '../components/chart/CountdownTimer'
import { nextOpenHint } from '../components/dashboard/sessionModel'

const TRUE = Date.UTC(2026, 11, 10, 14, 10, 0, 200)           // Thu 09:10:00.2 ET
/** An answer from a server whose clock reads `ms`. */
const answer = (ms) => noteServerDate(new Date(ms).toUTCString(), { sentAt: Date.now() - 20, receivedAt: Date.now() + 20, cacheControl: 'no-store' })
/** The PC's clock reads `err` ms more than the true time `t`. */
function pc(err, t = TRUE) {
  vi.setSystemTime(t + err)
  __resetServerClockForTests({ wall: () => Date.now() })
  __resetClockFaceForTests()
}
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); __resetServerClockForTests() })

const seconds = (text) => { const m = /(\d+):(\d\d)(?::(\d\d))?/.exec(text); return m[3] == null ? Number(m[1]) * 60 + Number(m[2]) : Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) }
/** 60 ticks of a clock, an answer before each, half a second early and late by turns: how many seconds each tick moved it. */
function ticks(read, err) {
  const steps = []
  let last = read()
  for (let i = 0; i < 60; i++) {
    act(() => { answer(Date.now() - err + (i % 2 ? 500 : -500)); vi.advanceTimersByTime(1000) })
    const s = read()
    steps.push(Math.abs(s - last))
    last = s
  }
  return steps
}
const EVEN = new Array(60).fill(1)
const FACES = {
  'the charts\' clock': () => <ChartMarketClock />,
  'the bar countdown': () => <CountdownTimer barStartTime={Date.UTC(2026, 11, 10, 14, 0) / 1000} tfSeconds={3600} />,
  'the Morning Wire\'s clock': () => <MarketClock />,
  'the Terminal\'s clock': () => <L0Strip layout={{ panels: [{}], focus: 0, count: 1, channels: [], activeChannel: 'A' }} />,
}

describe('a clock on the screen', () => {
  it('CONTROL what is known of the time does move across seconds', () => {
    pc(0)
    const steps = ticks(() => Math.floor(serverStampNow() / 1000), 0)
    expect(steps.filter((n) => n !== 1).length).toBeGreaterThan(3)
  })

  for (const [name, face] of Object.entries(FACES)) {
    it(`F1 ${name}: an accurate PC, no second repeated or skipped`, () => {
      pc(0)
      const { container } = render(face())
      expect(ticks(() => seconds(container.textContent), 0)).toEqual(EVEN)
    })
    it(`F2 ${name}: a PC 48 s off`, () => {
      for (const err of [48_000, -48_000]) {
        pc(err)
        for (let i = 0; i < 3; i++) answer(Date.now() - err)
        const { container, unmount } = render(face())
        expect(Math.abs(serverFaceNow() - (Date.now() - err)), 'the true time').toBeLessThan(1000)
        expect(ticks(() => seconds(container.textContent), err)).toEqual(EVEN)
        unmount()
      }
    })
  }

  it('F3 the clocks agree on a PC 48 s fast, and on when the market opens', () => {
    const t = Date.UTC(2026, 11, 10, 14, 29, 40, 200)          // 09:29:40.2 ET
    pc(48_000, t)
    expect(nextOpenHint(), 'NON-VACUITY: by the PC\'s clock the open is past').not.toBe('Opens 9:30 AM ET')
    for (let i = 0; i < 3; i++) answer(t)
    const shown = ['the charts\' clock', 'the Morning Wire\'s clock', 'the Terminal\'s clock'].map((n) => { const r = render(FACES[n]()); const s = seconds(r.container.textContent); r.unmount(); return s })
    expect(shown.map((s) => Math.abs(s - (9 * 3600 + 29 * 60 + 40)) <= 1)).toEqual([true, true, true])
    expect(new Set(shown).size).toBe(1)
    expect(nextOpenHint()).toBe('Opens 9:30 AM ET')
  })
})
