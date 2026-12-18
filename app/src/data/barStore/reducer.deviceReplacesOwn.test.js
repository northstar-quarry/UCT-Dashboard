// THE DEVICE MOVING ITS OWN COPY FORWARD REPLACES IT (2026-12-17, PACK_RECONCILE_ABSENT). The worker drops a bar the vendor
// lacks; the next build no longer holds it and the device store replaces the slot (a new build, or a delta's `replace`
// window: deviceStore delta.test.js HOLE). The bar store's entry seeded by the earlier copy must not keep it:
//   D1 a newer device copy lacking a held bar inside its span: the bar is gone, every other row stays
//   D2 held rows OLDER than the new copy's first row (a lake's depth) stay
//   D3 (control) a LAKE copy lacking the bar does not remove it: only the device's own copy replaces the device's rows
//   D4 an extended-hours copy lacking a pre-market bar drops it; a regular-hours copy, which never carries one, does not
// Synthetic prices only.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { reduce, initialState } from './reducer'
import { keyOf, ACTION } from './types'
import { etUnix } from './__fixtures__/seededSeries'

const TODAY = '2026-11-10'
const T = (d, m) => etUnix(d, m)
const NOW = T(TODAY, 17 * 60) * 1000                     // 17:00 ET, after the close
const ctx = { nowMs: NOW, streamLive: true }
const K = keyOf({ sym: 'SIM', tf: '5' })
const bar = (t) => ({ t, o: 100, h: 101, l: 99, c: 100.5, v: 10 })
const day = (d) => { const o = []; for (let m = 570; m < 960; m += 5) o.push(bar(T(d, m))); return o }
const B = T('2026-11-09', 700)                           // the bar the vendor lacks (11:40 ET)
const device = (bars, through, eth = false) => ({ type: ACTION.DEVICE_HIT, payload: { sym: 'SIM', bars, through, ...(eth ? { eth: true } : {}) } })
const lake = (bars) => ({ type: ACTION.LAKE_HIT, payload: { sym: 'SIM', bars } })
const ts = (s) => s.bars.map((b) => b.t)

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

describe('a newer device copy over the device copy the entry holds', () => {
  const build1 = [...day('2026-11-09'), ...day(TODAY)]
  const build2 = build1.filter((b) => b.t !== B)

  it('D1 replaces it over its span: the dropped bar is gone, every other row stays', () => {
    const s0 = reduce(initialState(K, ctx), device(build1, T(TODAY, 955)), ctx)
    expect(ts(s0)).toContain(B)
    expect(s0.deviceRows).toBe(true)
    const s = reduce(s0, device(build2, T(TODAY, 960)), ctx)
    expect(ts(s)).not.toContain(B)
    expect(ts(s)).toEqual(build2.map((b) => b.t))
    expect(s.restSeen).toBe(false)
  })

  it('D2 held rows older than the new copy keep their place', () => {
    const s0 = reduce(initialState(K, ctx), device(build1, T(TODAY, 955)), ctx)
    const deep = reduce(s0, lake([...day('2026-11-06'), ...build1]), ctx)
    expect(deep.bars[0].t).toBe(T('2026-11-06', 570))
    const s = reduce(deep, device(build2.filter((b) => b.t >= T('2026-11-09', 600)), T(TODAY, 960)), ctx)
    expect(s.bars[0].t).toBe(T('2026-11-06', 570))         // the lake's depth, before the copy's first row
    expect(ts(s)).toContain(T('2026-11-09', 570))           // held rows before the new copy's first row stay
    expect(ts(s)).not.toContain(B)
  })

  it('D3 (control) a lake copy lacking the bar does not remove it', () => {
    const s0 = reduce(initialState(K, ctx), device(build1, T(TODAY, 955)), ctx)
    const s = reduce(s0, lake(build2), ctx)
    expect(ts(s)).toContain(B)
  })

  it('D4 a pre-market bar goes only with a copy of the session that carries it', () => {
    const E = T('2026-11-09', 420)                          // 07:00 ET, pre-market
    const P = T('2026-11-09', 240)                          // 04:00 ET, the extended copy's first row
    const s0 = reduce(initialState(K, ctx), device([bar(P), bar(E), ...build1], T(TODAY, 955), true), ctx)
    expect(ts(s0)).toContain(E)
    // a regular copy whose span covers the pre-market bar (it starts days earlier) says nothing of it
    const regular = reduce(s0, device([...day('2026-11-06'), ...build1], T(TODAY, 960)), ctx)
    expect(ts(regular)).toContain(E)
    const extended = reduce(s0, device([bar(P), ...build1], T(TODAY, 960), true), ctx)
    expect(ts(extended)).not.toContain(E)                   // the extended copy dropped it
    expect(ts(extended)).toContain(P)
  })
})
