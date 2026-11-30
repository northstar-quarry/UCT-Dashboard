// ⛔⛔ (2026-11-29, speed rig 46342483609 and the arrow-flip sweep) A SHOWN SERIES NEVER LOSES HISTORY TO THE DEPTH CAP. The
// reducer trims the oldest rows past the per-timeframe cap on every change (finalize), so a chart on screen lost history:
// a 1m chart dropped 70 of its oldest rows while gaining 80 (live closes, a rolling cap), a 15m chart lost its 730 oldest
// rows with no request in flight. Rule: while a chart subscribes to the key the cap is not applied; the first change after
// the last subscriber leaves trims it (off screen, the budget's business).
//   S1 (red first) a subscribed key past the cap keeps its oldest row through a landing and every closed bar after it
//   S2 the same entry, once unsubscribed: the next change trims it to the cap (the cap still binds what nobody shows)
//   S3 CONTROL: a key nobody subscribes to is capped at once, as before
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRegistry } from './registry'
import { keyOf } from './types'
import { etUnix } from './__fixtures__/seededSeries'

const NOW = etUnix('2026-11-10', 612) * 1000
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

const T0 = etUnix('2026-11-10', 560) - 300 * 40
const rows = (n, from = T0) => Array.from({ length: n }, (_, i) => ({ t: from + 300 * i, o: 10, h: 11, l: 9, c: 10, v: 1 }))
const full = (bars) => ({ type: 'rest-full', payload: { bars } })
const K = keyOf({ sym: 'AAA', tf: '5' })
const CAP = { '5': 10 }

describe('the depth cap never trims a shown series', () => {
  it('S1 a subscribed key past the cap keeps its oldest row through a landing and every closed bar after it', () => {
    const reg = createRegistry({ depthCaps: CAP, ctx: () => ({ nowMs: NOW }) })
    reg.subscribe(K, () => {})
    const s1 = reg.dispatch(K, full(rows(30)))
    expect(s1.bars.length, 'the landing kept every row of the shown key').toBe(30)
    const oldest = s1.bars[0].t
    // later answers append newer closed rows (a rolling cap trimmed one oldest row per new row)
    let s = s1
    for (let i = 1; i <= 5; i++) s = reg.dispatch(K, full(rows(30 + i)))
    expect(s.bars[0].t, 'history vanished from a shown series').toBe(oldest)
    expect(s.bars.length).toBe(35)
  })

  it('S2 once unsubscribed, the next change trims it to the cap', () => {
    const reg = createRegistry({ depthCaps: CAP, ctx: () => ({ nowMs: NOW }) })
    const off = reg.subscribe(K, () => {})
    reg.dispatch(K, full(rows(30)))
    off()
    const s = reg.dispatch(K, full(rows(31)))
    expect(s.bars.length).toBe(10)
    expect(s.bars[s.bars.length - 1].t).toBe(rows(31)[30].t)
  })

  it('S3 CONTROL: a key nobody subscribes to is capped at once', () => {
    const reg = createRegistry({ depthCaps: CAP, ctx: () => ({ nowMs: NOW }) })
    expect(reg.dispatch(K, full(rows(30))).bars.length).toBe(10)
  })
})
