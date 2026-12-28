// ⚡ (2026-12-28) A DATED WINDOW ANSWERED `warming` IS ASKED ONCE MORE AFTER A SECOND (network WARMING_PEEK_MS). A date nobody asked for
// before is fetched by the server while it answers 503 `warming`, Retry-After 3; the chart had nothing but its loading cover until the
// re-ask 3 s later, which was often answered at once (METCI, HEAL, SFTBY, BWEM in the date sweeps: 60-240 ms).
//   P1 the answer is there after a second: rows, or "no bars at this date", shown then; two asks and none after them (red before:
//      the second ask at 3 s)
//   P2 it warms on: one extra ask, the others where they were (3, 6, 12 s from the first)
//   P3 not where the server asks for room (Retry-After over 3 s, a 503 that is not `warming`), nor at the present, nor for a hidden
//      chart, nor over rows already shown
//   P4 the chart reads `warming` the whole time (its loading cover), never an empty answer
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork, WARMING_PEEK_MS } from './network'
import { keyOf, ACTION } from './types'

const T0 = Date.UTC(2026, 10, 10, 15, 0)   // Tue 2026-11-10 10:00 ET
const DATED = keyOf({ sym: 'SIM', tf: '5', window: { to: Date.UTC(2013, 5, 28, 12) / 1000 } })
const NOW = keyOf({ sym: 'SIM', tf: '5' })
const OLD = Array.from({ length: 60 }, (_, i) => ({ t: Date.UTC(2013, 5, 28, 13, 30) / 1000 + i * 300 - 86400, o: 1, h: 2, l: 0.5, c: 1.5, v: 9 }))
const fail = (o = {}) => { throw Object.assign(new Error('HTTP 503'), { status: 503, warming: true, retryAfterMs: 3000 }, o) }

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0) })
afterEach(() => { vi.useRealTimers() })

function world(impl) {
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const at = []
  const net = createNetwork({ registry, isHidden: () => false, onVisible: () => () => {},
    request: async (url) => { at.push(Date.now() - T0); return impl(at.length, url) } })
  return { registry, net, at }
}

describe('a dated window the server is still fetching', () => {
  it('P1 the rows are there a second later: shown then', async () => {
    const w = world((n) => (n === 1 ? fail() : { ticker: 'SIM', tf: '5', bars: OLD }))
    w.net.start(DATED)
    await vi.advanceTimersByTimeAsync(WARMING_PEEK_MS + 100)
    expect(w.registry.getSnapshot(DATED).bars.length, 'not shown after a second').toBe(OLD.length)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(w.at).toEqual([0, WARMING_PEEK_MS])
  })
  it('P1 the server settled it as empty: said then, with no error left', async () => {
    const w = world((n) => (n === 1 ? fail() : { ticker: 'SIM', tf: '5', bars: [], no_data: true, reason: 'no_intraday_history' }))
    w.net.start(DATED)
    await vi.advanceTimersByTimeAsync(WARMING_PEEK_MS + 100)
    expect(w.at).toEqual([0, WARMING_PEEK_MS])
    expect(w.registry.getSnapshot(DATED).error).toBe('no_data')
  })
  it('P2 it warms on: one extra ask, the others where they were', async () => {
    const w = world(() => fail())
    w.net.start(DATED)
    await vi.advanceTimersByTimeAsync(13_000)
    expect(w.at).toEqual([0, 1000, 3000, 6000, 12_000])
  })
  for (const [name, key, o, want] of [
    ['a longer Retry-After', DATED, { retryAfterMs: 5000 }, [0, 5000]],
    ['the slow warming', DATED, { retryAfterMs: 30_000 }, [0]],
    ['a 503 that is not warming', DATED, { warming: false }, [0, 3000, 6000]],
    ['the present', NOW, {}, [0, 3000, 6000]],
  ]) {
    it(`P3 ${name}: as before`, async () => {
      const w = world(() => fail(o))
      w.net.start(key)
      await vi.advanceTimersByTimeAsync(7000)
      expect(w.at).toEqual(want)
    })
  }
  it('P3 a hidden chart: as before', async () => {
    const w = world(() => fail())
    w.net.start(DATED, { hidden: true })
    await vi.advanceTimersByTimeAsync(4000)
    expect(w.at.filter((t) => t > 0 && t < 3000)).toEqual([])
  })
  it('P3 rows already shown: as before', async () => {
    const w = world(() => fail())
    w.registry.dispatch(DATED, { type: ACTION.REST_FULL, key: DATED, gen: w.registry.getSnapshot(DATED).gen, payload: { ticker: 'SIM', tf: '5', bars: OLD } })
    expect(w.registry.getSnapshot(DATED).bars.length, 'NON-VACUITY').toBe(OLD.length)
    w.net.start(DATED)
    await vi.advanceTimersByTimeAsync(2500)
    expect(w.at.filter((t) => t > 0)).toEqual([])
  })
  it('P4 it reads warming throughout, and holds no rows', async () => {
    const w = world(() => fail())
    w.net.start(DATED)
    for (const ms of [50, 1000, 1500, 3000]) {
      await vi.advanceTimersByTimeAsync(ms)
      expect(w.registry.getSnapshot(DATED).error, `at ${Date.now() - T0} ms`).toBe('warming')
      expect(w.registry.getSnapshot(DATED).bars).toEqual([])
    }
  })
})
