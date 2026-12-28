// ⛔ (review of #6538, F4) A SAVED COPY DECODED FOR ONE SESSION IS NEVER APPLIED FOR THE OTHER. decodeEntry's band look
// depends on the asking chart's session (extHours.askerExtended): an unmarked copy carrying the band is cut for an extended
// view and kept for a regular one. The hydrate decodes, then builds the rows ahead over several tasks (`_buildAhead`); a
// chart that changed session meanwhile got the copy decoded for the other one (an extended chart painted the band). The
// payload names the session it was decoded for (`decoded_ext`), and a stale one is decoded again.
//   ES1 the IndexedDB tail: decoded for a regular-hours view, the view turns extended while the rows build: the band is cut
//   ES2 the mem record (a warm's decode ahead): the same
//   ES3 CONTROL: the view stays regular: the copy is applied whole (the band is a regular chart's rows)
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest'
import { createRegistry } from './registry'
import { createPersist, encodeMeta, toCacheRows } from './persist'
import { reduce, initialState } from './reducer'
import { keyOf, ACTION } from './types'
import { etUnix } from './__fixtures__/seededSeries'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { isRthBar } from '../../components/chart/barTime'
import { setViewShowExtended } from '../../utils/viewSession'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
beforeAll(() => { installFakeIndexedDB() })
afterEach(() => { setViewShowExtended(false) })

const DAYS = (() => {
  const out = []
  for (let d = new Date(Date.UTC(2026, 9, 12)); d <= new Date(Date.UTC(2026, 10, 20)); d.setUTCDate(d.getUTCDate() + 1)) {
    const w = d.getUTCDay()
    if (w !== 0 && w !== 6) out.push(d.toISOString().slice(0, 10))
  }
  return out
})()
const LAST = DAYS.length - 1
const ctx = { nowMs: etUnix(DAYS[LAST], 1230) * 1000 }
const row = (t) => ({ t, o: 100, h: 101, l: 99, c: 100.5, v: 1000 })
const both = (a, b) => { const o = []; for (let i = a; i <= b; i++) for (let m = 240; m < 1200; m += 5) o.push(row(etUnix(DAYS[i], m))); return o }
const K = keyOf({ sym: 'SESS', tf: '5' })
const ANS = both(LAST - 4, LAST)
const DEV = both(LAST - 12, LAST).filter((r) => isRthBar(r.t))
/** A copy a regular-hours chart saved: the lake's depth, the device's regular rows below the answer, the answer. Unmarked. */
function record() {
  let s = reduce(initialState(K, ctx), { type: ACTION.REST_FULL, payload: { bars: ANS, contract: 1, grid: 'eth-clock', session: 'rth',
    cache_key: 'b1:SESS:5:eth-clock', series_rev: 1, history_rev: 5, developing: null } }, ctx)
  s = reduce(s, { type: ACTION.DEVICE_HIT, payload: { sym: 'SESS', bars: DEV, through: ANS.at(-1).t + 300 } }, ctx)
  const meta = encodeMeta(s)
  expect(meta.extWhole).toBeUndefined()
  return { bars: [...both(LAST - 25, LAST - 13), ...toCacheRows(s)], meta, savedAt: ctx.nowMs }
}
function rig(io) {
  const registry = createRegistry()
  let flip = null
  const yieldTask = () => { if (flip) { flip(); flip = null } return Promise.resolve() }
  const fullIo = { memPeekEntry: () => null, memPutMonotonic: () => {}, idbGet: async () => null, idbGetHistoryEntry: async () => null,
    idbPutMonotonic: async () => null, idbPutHistory: async () => null, ...io }
  const persist = createPersist({ registry, io: fullIo, idle: (fn) => fn(), lastInput: () => 0, yieldTask })
  return { registry, persist, flipOnYield: (fn) => { flip = fn } }
}
const bandRows = (s) => s.bars.filter((b) => b.t < ANS[0].t && b.t >= DEV[0].t)

describe('a saved copy decoded ahead keeps to its session', () => {
  it('ES1 the IndexedDB tail: the view turns extended while its rows build: the band is cut', async () => {
    const rec = record()
    expect(rec.bars.length).toBeGreaterThan(2000)                       // (NON-VACUITY: built ahead, over tasks)
    const r = rig({ idbGet: async () => rec })
    r.registry.getSnapshot(K)
    let flipped = false
    r.flipOnYield(() => { flipped = true; setViewShowExtended(true) })
    await r.persist.hydrate(K, { urgent: true })
    expect(flipped).toBe(true)
    const s = r.registry.peek(K)
    expect(bandRows(s)).toEqual([])
    expect(s.bars[0].t).toBe(ANS[0].t)
  })

  it('ES2 the mem record decoded ahead by a warm: the same', async () => {
    const rec = record()
    const r = rig({ memPeekEntry: () => rec })
    r.registry.getSnapshot(K)
    let flipped = false
    r.flipOnYield(() => { flipped = true; setViewShowExtended(true) })
    await r.persist.hydrate(K, { warm: true })
    expect(flipped).toBe(true)
    expect(bandRows(r.registry.peek(K))).toEqual([])
  })

  it('ES3 CONTROL: the view stays regular: the copy lands whole', async () => {
    const rec = record()
    const r = rig({ idbGet: async () => rec })
    r.registry.getSnapshot(K)
    await r.persist.hydrate(K, { urgent: true })
    expect(bandRows(r.registry.peek(K)).length).toBeGreaterThan(0)
  })
})
