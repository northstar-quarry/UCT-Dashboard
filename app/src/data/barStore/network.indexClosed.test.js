// (2026-12-30) A candle that closes while its chart is open, at the store, for a series answered without a `series_rev` (index
// names, breadth): its rows have no revision, while its open candle has one (the time of the answer), so the candle that closed
// on the page outranked the finished one of every later answer. SPX's real minutes of 2026-12-29, 10:02 to 12:32: every candle
// that closed on screen stayed half-made. A stock and a coin close as they did before.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork } from './network'
import { keyOf } from './types'

const et = (h, m, s = 0) => Date.UTC(2026, 11, 29, h + 5, m, s) / 1000       // Tuesday 2026-12-29, New York time
const DAY = Date.UTC(2026, 11, 29) / 1000
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** The chart of `sym` from `at` on. Each answer: the closed rows `st.rows`, the open candle `st.dev` (null: none), and
 *  `st.rev` as its `series_rev` (null: an index, a breadth series, a coin). */
function chart(sym, tf, at, st) {
  vi.setSystemTime(at * 1000)
  const key = keyOf({ sym, tf })
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  let answers = 0
  const net = createNetwork({
    registry, isHidden: () => false, onVisible: () => () => {},
    request: async () => {
      answers++
      return {
        ticker: sym, tf, contract: 1, grid: tf === 'D' ? 'plain' : tf === '60' ? 'rth-tv' : 'eth-clock', session: tf === 'D' ? null : 'rth',
        series_rev: st.rev ?? null, history_rev: null, verified_through: null, sealed_through: null, complete_through: null,
        bars: [...st.rows, ...(st.dev ? [st.dev] : [])], newest_bar_is_forming: !!st.dev,
        developing: st.dev ? { ...st.dev, rev: st.devRev ?? Date.now() } : null,
      }
    },
  })
  net.start(key)
  const held = () => registry.getSnapshot(key)
  const shown = (t) => {
    const b = held().developing?.t === t ? held().developing : held().bars.find((x) => x.t === t)
    return b && [b.o, b.h, b.l, b.c]
  }
  /** the time goes on until the page has taken one more answer than now (its own polling) */
  const answered = async () => {
    const n = answers + 1
    for (let s = 0; s < 1200 && answers < n; s++) await vi.advanceTimersByTimeAsync(1000)
    expect(answers, 'the page asked again').toBeGreaterThanOrEqual(n)
    await vi.advanceTimersByTimeAsync(50)
  }
  return { st, stop: () => net.stop(key), held, shown, answered }
}

const HALF = { o: 100, h: 110, l: 95, c: 105, v: 50 }, DONE = { o: 100, h: 111, l: 94, c: 107.5, v: 70 }
const NEXT = { o: 107, h: 108, l: 107, c: 108, v: 1 }, LATER = { ...DONE, h: 112 }
const list = (b) => [b.o, b.h, b.l, b.c]

describe('a candle that closed while its chart was open, answered without a `series_rev`', () => {
  it.each(['1', '5', '15', '30', '60'])('SPX %sm: the finished candle, in the very answer that closed it, and what the vendor says after', async (tf) => {
    const t = tf === '60' ? et(10, 30) : et(10, 0), end = t + Number(tf) * 60
    const w = chart('SPX', tf, end - 20, { rows: [], dev: { t, ...HALF } })
    await w.answered()
    expect(w.shown(t), 'NON-VACUITY: the open candle').toEqual(list(HALF))
    vi.setSystemTime((end + 5) * 1000)
    Object.assign(w.st, { rows: [{ t, ...DONE }], dev: { t: end, ...NEXT } })
    await w.answered()
    expect([w.shown(t), w.shown(end)]).toEqual([list(DONE), list(NEXT)])
    w.st.rows = [{ t, ...LATER }]
    await w.answered()
    expect(w.shown(t)).toEqual(list(LATER))
    w.stop()
  })

  it.each([['SPX', DAY], ['UCTA50', '2026-12-29']])('%s, the day: its close, once the session is over', async (sym, day) => {
    const w = chart(sym, 'D', et(15, 58), { rows: [], dev: { t: day, ...HALF } })
    await w.answered()
    expect(w.shown(DAY), 'NON-VACUITY: the open day').toEqual(list(HALF))
    vi.setSystemTime(et(16, 6) * 1000)
    Object.assign(w.st, { rows: [{ t: day, ...DONE }], dev: null })
    await w.answered()
    expect(w.shown(DAY)).toEqual(list(DONE))
    w.stop()
  })
})

describe('a stock and a coin close as they did before', () => {
  const open = (t, b, rev) => ({ t, ...b, rev, src: 'server', authHigh: b.h, authLow: b.l })
  const shut = (t, b, rev) => ({ t, ...b, rev, fin: false, src: 'rest' })
  it.each([['QQ', true], ['BTCUSD', false]])('%s: every field of every row, after every answer', async (sym, stored) => {
    const t = et(10, 0), end = t + 900, rev = (sec) => (stored ? sec * 1000 : null)
    const w = chart(sym, '15', end - 20, { rows: [], dev: { t, ...HALF }, rev: rev(end - 20), devRev: (end - 20) * 1000 })
    const rows = async () => { await w.answered(); return [...w.held().bars, w.held().developing] }
    expect(await rows()).toStrictEqual([open(t, HALF, (end - 20) * 1000)])
    vi.setSystemTime((end + 5) * 1000)
    Object.assign(w.st, { rows: [{ t, ...DONE }], dev: { t: end, ...NEXT }, rev: rev(end), devRev: (end + 5) * 1000 })
    expect(await rows()).toStrictEqual([shut(t, DONE, rev(end)), open(end, NEXT, (end + 5) * 1000)])
    Object.assign(w.st, { rows: [{ t, ...LATER }], rev: rev(end + 10) })
    expect(await rows()).toStrictEqual([shut(t, LATER, rev(end + 10)), open(end, NEXT, (end + 5) * 1000)])
    w.stop()
  })

  it('a stock whose open candle was newer than the answer that closed it keeps it until a newer answer', async () => {
    const t = et(10, 0), end = t + 900, at = (end - 20) * 1000
    const w = chart('QQ', '15', end - 20, { rows: [], dev: { t, ...HALF }, rev: at, devRev: at + 5000 })
    await w.answered()
    expect(w.shown(t), 'NON-VACUITY: the open candle').toEqual(list(HALF))
    vi.setSystemTime((end + 5) * 1000)
    Object.assign(w.st, { rows: [{ t, ...DONE }], dev: { t: end, ...NEXT }, rev: at + 2000, devRev: undefined })
    await w.answered()
    expect([w.shown(t), w.shown(end)]).toEqual([list(HALF), list(NEXT)])
    w.st.rev = (end + 10) * 1000
    await w.answered()
    expect(w.shown(t)).toEqual(list(DONE))
    w.stop()
  })
})
