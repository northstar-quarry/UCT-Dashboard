// ⚡ (2026-12-06, the device-hit counter on /charts: 3,604 of 21,524 `_deviceHit` calls in one 166-press run dispatched a
// device copy the reducer answered with the SAME entry, each one building every row of the copy and ingesting it, up to
// 113 ms in one task beside a press) THE SAME COPY ON THE SAME ENTRY IN THE SAME MINUTE IS NOT DISPATCHED AGAIN
// (persist._deviceHit, `_sameAnswer`; the copy's identity is its frozen columns, deviceStore/source.js `of`).
//   S1 (red first) a copy the reducer answers with the same entry: its rows are built ONCE, however often the store looks
//   S2 CONTROL: a copy that does not name its columns (`of` absent) is dispatched every time, as before (fail closed)
//   S3 ANOTHER copy (other columns) is dispatched: nothing is remembered across copies
//   S4 the next MINUTE: dispatched again (the reducer reads the clock at a bucket's end)
//   S5 the ENTRY changed (another state object): dispatched again, and a copy that now adds rows lands
//   S6 the entry changed UNDER the same copy (another action moved it): that copy is dispatched again
//   S7 (red first, 2026-12-11 production sweep: JBHT D / UGI D answered 'same' on an EMPTY entry six times and waited for
//      the saved copy) a read begun before its key was evicted lands on the key's NEW life, empty, and is refused for its
//      old generation: that refusal is never remembered for the entry's own generation, whose copy then lands at once
// All prices are synthetic.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createPersist } from './persist'
import { keyOf, ACTION } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { etUnix } from './__fixtures__/seededSeries'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const DAY = '2026-11-10'
const T = (m) => etUnix(DAY, m)
const bar = (m, c = 50) => ({ t: T(m), o: c, h: c + 0.05, l: c - 0.05, c, v: 100 })
const closedTo = (lastM, fromM = 570) => { const o = []; for (let m = fromM; m <= lastM; m += 5) o.push(bar(m)); return o }
/** the same candles on another price basis (a split since): a copy the reducer refuses, whatever its stamp */
const split = (rows) => rows.map((b) => ({ ...b, o: b.o * 2, h: b.h * 2, l: b.l * 2, c: b.c * 2 }))
const NOW = T(960 + 120) * 1000                              // 18:00 ET: every bucket of the day has ended
const K = keyOf({ sym: 'AAA', tf: '5' })

/** a device hit as deviceStore/source.js makes one: lazy `rows`, the copy's frozen columns as `of`; `built` counts row builds */
function copy(rows, through, { named = true } = {}) {
  const cols = Object.freeze({ id: Symbol('cols') })
  const c = { built: 0 }
  c.hit = () => ({
    n: rows.length, through, savedAt: through * 1000, formingT: null, lastT: rows[rows.length - 1].t, wholeFrom: null,
    ...(named ? { of: cols } : {}),
    get rows() { c.built += 1; return rows },
  })
  return c
}

function rig(regOpts = undefined) {
  const registry = createRegistry(regOpts)
  const cur = { copy: null }
  const device = { peek: vi.fn(() => cur.copy?.hit() ?? null), read: vi.fn(async () => cur.copy?.hit() ?? null) }
  const io = { memPeekEntry: () => null, memPutMonotonic: () => {}, idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => null, idbPutHistory: async () => null }
  const persist = createPersist({ registry, io, device, idle: (fn) => fn(), lastInput: () => 0 })
  const look = async () => { const r = await persist.refreshDevice(K, { urgent: true }); for (let i = 0; i < 20; i++) await Promise.resolve(); return r }
  return { registry, persist, cur, look, device }
}

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

/** an entry holding copy A (through 11:26), then a NEWER copy the reducer refuses: it answers with the same entry. (2026-12-10:
 *  it was a newer copy of the SAME rows, which now lands: its stamp says they are complete further on, prefetch.deviceQuietName) */
async function held(opts) {
  const r = rig()
  r.cur.copy = copy(closedTo(685), T(686))
  expect(await r.look(), 'the first copy lands').toBe(true)
  expect(r.registry.peek(K).source).toBe('device')
  const B = copy(split(closedTo(685)), T(700), opts)
  r.cur.copy = B
  return { ...r, B, entry: r.registry.peek(K) }
}

describe('the same device copy on the same entry in the same minute is dispatched once', () => {
  it('S1 a newer copy the reducer refuses: built once over six looks, the entry untouched', async () => {
    const r = await held()
    for (let i = 0; i < 6; i++) expect(await r.look()).toBe(false)
    expect(r.registry.peek(K), 'the entry is the same object').toBe(r.entry)
    expect(r.B.built, 'the copy was dispatched (its rows built) exactly once').toBe(1)
  })

  it('S2 CONTROL: a copy that does not name its columns is dispatched on every look', async () => {
    const r = await held({ named: false })
    for (let i = 0; i < 3; i++) await r.look()
    expect(r.B.built).toBeGreaterThanOrEqual(3)
    expect(r.registry.peek(K)).toBe(r.entry)
  })

  it('S3 another copy (other columns) is dispatched', async () => {
    const r = await held()
    await r.look(); await r.look()
    expect(r.B.built).toBe(1)
    const C = copy(split(closedTo(685)), T(700))
    r.cur.copy = C
    await r.look()
    expect(C.built, 'a different copy is never skipped on what another did').toBeGreaterThanOrEqual(1)
  })

  it('S4 the next minute: dispatched again', async () => {
    const r = await held()
    await r.look(); await r.look()
    expect(r.B.built).toBe(1)
    vi.setSystemTime(NOW + 60_000)
    await r.look()
    expect(r.B.built).toBe(2)
    await r.look()
    expect(r.B.built, 'and once for that minute').toBe(2)
  })

  it('S5 the entry changed: dispatched again, and a copy that adds a row lands', async () => {
    const r = await held()
    await r.look()
    expect(r.B.built).toBe(1)
    const D = copy(closedTo(690), T(701))
    r.cur.copy = D
    expect(await r.look(), 'the copy with one more candle lands').toBe(true)
    expect(r.registry.peek(K)).not.toBe(r.entry)
    expect(r.registry.peek(K).bars.at(-1).t).toBe(T(690))
  })

  it('S6 the entry changed under the same copy: that copy is dispatched again', async () => {
    const r = await held()
    await r.look(); await r.look()
    expect(r.B.built).toBe(1)
    r.registry.dispatch(K, { type: ACTION.DEVICE_KILLED, key: K })
    expect(r.registry.peek(K), 'CONTROL: the action moved the entry').not.toBe(r.entry)
    await r.look()
    expect(r.B.built, 'remembered for the entry it was answered on, not for the key').toBeGreaterThanOrEqual(2)
  })

  it('S7 a refusal for an earlier generation of the key never skips the copy for the entry it now is: it lands', async () => {
    // one idle key at most: any other key's landing evicts K, and K comes back as a new life (registry `_lifeGen`)
    const r = rig({ maxKeys: 1 })
    const A = copy(closedTo(685), T(686))
    let land = null
    r.device.read.mockImplementationOnce(() => new Promise((res) => { land = res }))
    // the read leaves with the generation of K's first life (nothing is held for it on the device yet: no peek hit)
    const first = r.persist.refreshDevice(K, { urgent: true })
    for (let i = 0; i < 5; i++) await Promise.resolve()
    expect(land, 'CONTROL: the read is out').toBeTypeOf('function')
    const gen0 = r.registry.peek(K).gen
    r.registry.dispatch(keyOf({ sym: 'BBB', tf: '5' }), { type: ACTION.DEVICE_KILLED, key: keyOf({ sym: 'BBB', tf: '5' }) })
    expect(r.registry.peek(K), 'CONTROL: K was evicted').toBe(null)
    const life = r.registry.getSnapshot(K)
    expect(life.gen, 'CONTROL: K is a new life, another generation').not.toBe(gen0)
    expect(life.bars.length).toBe(0)
    // the read lands now, on the new life's EMPTY entry, with the old generation: the reducer refuses it (staleReason 'gen')
    r.cur.copy = A
    land(A.hit())
    expect(await first, 'CONTROL: the stale read changed nothing').toBe(false)
    expect(A.built, 'CONTROL: it was dispatched').toBe(1)
    expect(r.registry.peek(K)).toBe(life)
    // the switch looks again, with the entry's own generation: the SAME copy (same columns, same minute) must land
    expect(await r.look(), 'the copy lands on the entry it was never refused for').toBe(true)
    expect(r.registry.peek(K).source).toBe('device')
    expect(r.registry.peek(K).bars.length).toBeGreaterThan(0)
  })
})
