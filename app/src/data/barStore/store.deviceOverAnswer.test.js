// ⭐ (2026-12-08) THE DEVICE COPY OVER A SERVER ANSWER BEHIND THE CLOCK. Measured on production (typed stage): 57 typed
// switches past 60 ms where the device's copy was fine (`why=ok`) but the key was held by a server answer that lacked a
// closed bucket by the clock (`held:rest`, `join=-`): the device copy was never read, and the switch asked the server again
// and waited for that answer (~100 ms). Through the real store (registry + reducer + persist + network) and the real
// prefetch facade, with a fake device source and a server that never answers (the answer is dispatched by the case).
// The clock: Wed 2026-11-18 11:02:30 ET, the session open; the answer was read at 10:58, before the 11:00 roll, so its
// forming bar is 10:55 as it stood then and it lacks the closed 10:55 bucket.
//   V1 (red first) the switch's look (peekDisplayable) asks the device; the fresh copy REPLACES the answer: the key is the
//      device's, paints whole at once, and every closed bar the answer held is the answer's bar, value for value; the
//      answer that lands next replaces the device's rows as on any device copy
//   V2 nothing changes where it must not: a CURRENT answer is never read against (no worker read), and the key press's
//      own prime (urgent, no `over`) still makes no read for a key a server answer holds
//   V3 the refusals (`_answerRefused`), each leaving the answer exactly as it was: a row that differs from the answer's,
//      a chart showing the key, a copy short of the view, a copy that is not fresh, and an answer whose stale forming bar
//      is a bucket the copy does not hold closed
//   V5 (#4315 + #4419 folded) the PREPARE asks with the same judge, once; an answer that caught up meanwhile keeps the key; in
//      market hours a device copy behind the session clock never takes it
//   V4 the reducer's own guards (applyDeviceHit): a copy on ANOTHER price basis, or sharing no row with the answer, never
//      replaces it (the split guard); `over_answer` on an entry no server answered is plain applyLocal
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf, ACTION } from './types'
import { initialState, reduce } from './reducer'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const OPEN = Date.UTC(2026, 10, 18, 14, 30) / 1000               // Wed 2026-11-18 09:30 ET
const T = (etMin) => OPEN + (etMin - 570) * 60
const NOW = (T(662) + 30) * 1000                                  // 11:02:30 ET
const px = (t) => { const i = (t / 300) % 23; const o = 50 + i / 4; return { o, h: o + 0.5, l: o - 0.5, c: o + 0.25, v: 1000 + i } }
const bar = (t) => ({ t, ...px(t) })
/** today's closed 5m rows from 09:30 through `lastM` (ET minutes) */
const today = (lastM) => { const o = []; for (let m = 570; m <= lastM; m += 5) o.push(bar(T(m))); return o }
/** the whole regular session of the day before (Tue 2026-11-17): 78 rows */
const YESTERDAY = Array.from({ length: 78 }, (_, i) => bar(OPEN - 86400 + i * 300))
const NEED = 90                                                   // the rows the switch's view draws (the case's view)
const KEY = keyOf({ sym: 'NEWB', tf: '5' })

/** the device's copy: complete through 11:02 (the minute frames applied), its last row the 11:00 bucket in progress */
function deviceCopy({ rows = [...YESTERDAY, ...today(655), bar(T(660))], through = T(662), formingT = T(660) } = {}) {
  return { rows, n: rows.length, through, savedAt: through * 1000, formingT, lastT: rows[rows.length - 1].t, wholeFrom: null, rthWholeFrom: null }
}
/** the device source: `read` answers after 5 ms, `peek` (the recently-read cache) answers once a read has */
function fakeDevice(copy) {
  let cached = false
  return {
    peek: vi.fn((s, t) => (cached && s === 'NEWB' && t === '5' ? copy : null)),
    read: vi.fn((s, t) => new Promise((resolve) => setTimeout(() => {
      if (s !== 'NEWB' || t !== '5') { resolve(null); return }
      cached = true
      resolve(copy)
    }, 5))),
  }
}
/** the server's answer read at 10:58: closed through 10:50, its forming bar 10:55 as it stood then (no proof past it) */
const BEHIND = {
  ticker: 'NEWB', tf: '5', bars: today(650), contract: 1, grid: 'eth-clock', session: 'rth', cache_key: 'b1:NEWB:5:eth-clock',
  series_rev: 1000, history_rev: 1, verified_through: null, tail_status: null,
  developing: { t: T(655), o: px(T(655)).o, h: px(T(655)).o + 0.2, l: px(T(655)).o - 0.1, c: px(T(655)).o + 0.1, v: 300 },
}

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

function boot(device, answer = BEHIND) {
  const request = vi.fn(() => new Promise(() => {}))              // the server never answers: the case dispatches it
  const store = createBarStore({
    request, device, history: null,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const gen = store.registry.getSnapshot(KEY).gen
  store.registry.dispatch(KEY, { type: ACTION.REST_FULL, key: KEY, gen, payload: answer })
  const pf = createPrefetch({ store, tickerMeta: () => {}, extended: () => false })
  return { store, pf }
}
const look = (pf, need = NEED) => pf.peekDisplayable('NEWB', '5', { showExtended: false, need })
const ohlcv = (b) => [b.t, b.o, b.h, b.l, b.c, b.v]

describe('the device copy over a server answer behind the clock', () => {
  it('V1 (red first) the switch\'s look reads the device, and the fresh copy replaces the answer: a whole first paint', async () => {
    const device = fakeDevice(deviceCopy())
    const { store, pf } = boot(device)
    const answer = store.peek(KEY)
    expect(answer.restSeen).toBe(true)
    expect(look(pf)).toBe(false)                                   // behind the clock: the switch would ask and wait
    await vi.advanceTimersByTimeAsync(10)
    expect(device.read).toHaveBeenCalledTimes(1)                    // (one worker read, on the urgent lane)
    expect(device.read.mock.calls[0][2]).toMatchObject({ urgent: true })
    const s = store.peek(KEY)
    expect(s.source).toBe('device')
    expect(s.restSeen).toBe(false)
    expect(s.gen).toBe(answer.gen)                                 // the answer in flight still lands
    expect(look(pf)).toBe(true)                                    // shown at once
    expect(pf.heldRows('NEWB', '5', { showExtended: false, upTo: NEED })).toBe(NEED)
    expect(pf.deviceVerdict('NEWB', '5', { showExtended: false })).toMatchObject({ paints: true, held: 'device' })
    // every closed bar the answer held is the answer's bar, value for value
    const at = new Map(s.bars.map((b) => [b.t, b]))
    for (const b of answer.bars) expect(ohlcv(at.get(b.t))).toEqual(ohlcv(b))
    // the closed bucket the answer lacked (10:55, complete by the copy's stamp) and the 11:00 bucket in progress
    expect(ohlcv(at.get(T(655)))).toEqual(ohlcv(bar(T(655))))
    expect(s.developing?.t).toBe(T(660))
    expect(store.persist.joinRefusalOf(KEY)).toBe(null)
    // ...and the answer that lands next replaces the device's rows under the reducer's rules for a device copy
    const next = { ...BEHIND, bars: today(655), developing: { t: T(660), ...px(T(660)) }, verified_through: T(662) }
    store.registry.dispatch(KEY, { type: ACTION.REST_FULL, key: KEY, gen: s.gen, payload: next })
    const r = store.peek(KEY)
    expect(r.restSeen).toBe(true)
    expect(r.source).toBe('rest')
    const rat = new Map(r.bars.map((b) => [b.t, b]))
    for (const b of today(655)) expect(ohlcv(rat.get(b.t))).toEqual(ohlcv(b))
    store.dispose()
  })

  it('V2 a current answer is never read against, and the key press\'s prime (no `over`) makes no read', async () => {
    // current: closed through 10:55, its forming bar 11:00
    const cur = fakeDevice(deviceCopy())
    const a = boot(cur, { ...BEHIND, bars: today(655), developing: { t: T(660), ...px(T(660)), rev: NOW + 1 } })
    expect(look(a.pf)).toBe(true)
    await vi.advanceTimersByTimeAsync(10)
    expect(cur.read).not.toHaveBeenCalled()
    expect(a.store.peek(KEY).source).toBe('rest')
    a.store.dispose()
    // behind, but only the press's own prime asks (deviceWarm: urgent, no `over`): nothing is read, as before
    const behind = fakeDevice(deviceCopy())
    const b = boot(behind)
    b.pf.deviceWarm('NEWB', '5')
    b.store.persist.refreshDevice(KEY, { urgent: true })
    await vi.advanceTimersByTimeAsync(10)
    expect(behind.read).not.toHaveBeenCalled()
    expect(b.store.peek(KEY).source).toBe('rest')
    b.store.dispose()
  })

  describe('V3 the refusals leave the answer exactly as it was', () => {
    async function refused(copy, why, { need = NEED } = {}) {
      const device = fakeDevice(copy)
      const { store, pf } = boot(device)
      await vi.advanceTimersByTimeAsync(1)
      const before = store.peek(KEY)
      expect(look(pf, need)).toBe(false)
      await vi.advanceTimersByTimeAsync(10)
      expect(device.read).toHaveBeenCalled()                       // asked...
      expect(store.peek(KEY)).toBe(before)                         // ...and nothing changed
      expect(store.persist.joinRefusalOf(KEY)).toBe(why)
      expect(look(pf, need)).toBe(false)
      store.dispose()
    }
    it('V3a a row the answer holds differs from the copy\'s (a revised close): refused', async () => {
      const rows = [...YESTERDAY, ...today(655), bar(T(660))].map((b) => (b.t === T(600) ? { ...b, c: b.c + 0.01 } : b))
      await refused(deviceCopy({ rows }), 'differs')
    })
    it('V3b a chart shows the key: not even read; one that subscribes while the read is out: refused on landing', async () => {
      const device = fakeDevice(deviceCopy())
      const a = boot(device)
      const offA = a.store.subscribe(KEY, () => {})
      await vi.advanceTimersByTimeAsync(1)
      device.read.mockClear()                                     // (the chart's own hydrate)
      const was = a.store.peek(KEY)
      expect(look(a.pf)).toBe(false)
      await vi.advanceTimersByTimeAsync(10)
      expect(device.read).not.toHaveBeenCalled()
      expect(a.store.peek(KEY)).toBe(was)
      offA()
      a.store.dispose()
      const late = fakeDevice(deviceCopy())
      const b = boot(late)
      const before = b.store.peek(KEY)
      expect(look(b.pf)).toBe(false)
      await Promise.resolve()
      expect(late.read, 'NON-VACUITY: the read is out').toHaveBeenCalled()
      const offB = b.store.subscribe(KEY, () => {})
      await vi.advanceTimersByTimeAsync(10)
      expect(b.store.peek(KEY)).toBe(before)
      expect(b.store.persist.joinRefusalOf(KEY)).toBe('shown')
      offB()
      b.store.dispose()
    })
    it('V3c the copy is short of the view (and not the whole series): refused', async () => {
      await refused(deviceCopy(), 'view', { need: 200 })
    })
    it('V3d the copy is not fresh (complete through 10:58 only): refused', async () => {
      await refused(deviceCopy({ rows: [...YESTERDAY, ...today(650), bar(T(655))], through: T(658), formingT: T(655) }), 'not-fresh')
    })
    // (review of #4315) a forming bar a LIVE print touched (`push`: the stream's bar) is never replaced, even once its bucket
    // has ENDED and the copy holds that bucket closed, value for value. Driven at persist's own rule (`_answerRefused`) with
    // the switch's two looks granted (behind, paints): after a print the switch does not see the answer behind at all, so
    // this rule is the second line, and it alone is what this pins. Control: the same case without the print is replaced.
    it('V3h the answer\'s forming bar was touched by a live print (push), its bucket ended: refused', async () => {
      const at = T(655)
      const over = { behind: () => true, paints: () => true }
      const run = async (print) => {
        const device = fakeDevice(deviceCopy())
        const { store } = boot(device)
        if (print) store.registry.dispatch(KEY, { type: ACTION.PUSH_BAR, key: KEY, event: { sym: 'NEWB', tf: '5', t: at, ...px(at), rev: NOW - 60_000 } })
        const before = store.peek(KEY)
        const dev = before.developing
        store.persist.refreshDevice(KEY, { urgent: true, over })
        await vi.advanceTimersByTimeAsync(10)
        expect(device.read, 'NON-VACUITY: the copy was read').toHaveBeenCalled()
        const out = { dev, before, after: store.peek(KEY), why: store.persist.joinRefusalOf(KEY) }
        store.dispose()
        return out
      }
      const live = await run(true)
      expect(live.dev, 'NON-VACUITY: the forming bar is the stream\'s, its bucket ended').toMatchObject({ t: at, src: 'push' })
      expect(live.after).toBe(live.before)
      expect(live.why).toBe('forming')
      const plain = await run(false)
      expect(plain.dev?.src, 'control: the server\'s own forming bar').not.toBe('push')
      expect(plain.after.source, 'control: replaced').toBe('device')
    })
    it('V3e the answer\'s stale forming bar (10:55, with trades) is a bucket the copy does not hold closed: refused', async () => {
      await refused(deviceCopy({ rows: [...YESTERDAY, ...today(650), bar(T(660))] }), 'forming')
    })
  })
})

describe('V5 the prepare asks with the same judge (#4315 + #4419 folded: one read, one paint)', () => {
  const prepare = (pf) => {
    const ctl = new AbortController()
    let out = 'pending'
    pf.prepareForDisplay('NEWB', '5', { need: NEED, showExtended: false, signal: ctl.signal }).then((r) => { out = r })
    return { ctl, out: () => out }
  }
  it('V5a one refreshDevice call, one worker read; the copy replaces the answer and the prepare reports on it, no answer in', async () => {
    const device = fakeDevice(deviceCopy())
    const { store, pf } = boot(device)
    const asks = vi.spyOn(store.persist, 'refreshDevice')
    const run = prepare(pf)
    await vi.advanceTimersByTimeAsync(40)
    expect(asks.mock.calls).toEqual([[KEY, { urgent: true, over: { behind: expect.any(Function), paints: expect.any(Function) } }]])
    expect(device.read).toHaveBeenCalledTimes(1)
    expect(store.peek(KEY).source).toBe('device')
    expect(run.out()).toBe('current')
    expect(look(pf)).toBe(true)
    run.ctl.abort()
    store.dispose()
  })

  it('V5b an answer that caught up while the read was out keeps the key (refused: answered)', async () => {
    const device = fakeDevice(deviceCopy())
    const { store, pf } = boot(device)
    expect(look(pf)).toBe(false)
    await Promise.resolve()
    expect(device.read, 'NON-VACUITY: the read is out').toHaveBeenCalled()
    store.registry.dispatch(KEY, { type: ACTION.REST_FULL, key: KEY, gen: store.peek(KEY).gen,
      payload: { ...BEHIND, bars: today(655), developing: { t: T(660), ...px(T(660)) }, verified_through: T(662), series_rev: 1001 } })
    const caught = store.peek(KEY)
    expect(caught.source).toBe('rest')
    await vi.advanceTimersByTimeAsync(10)
    expect(store.peek(KEY)).toBe(caught)
    expect(store.persist.joinRefusalOf(KEY)).toBe('answered')
    store.dispose()
  })

  it('V5c IN SESSION, a device copy behind the session clock never takes the key (fresh by its 120 s, short of the bucket)', async () => {
    vi.setSystemTime((T(660) + 40) * 1000)                         // 11:00:40: the 11:00 bucket just opened
    const device = fakeDevice(deviceCopy({ rows: [...YESTERDAY, ...today(655)], through: T(659), formingT: T(655) }))
    const { store, pf } = boot(device)
    const before = store.peek(KEY)
    expect(look(pf)).toBe(false)
    await vi.advanceTimersByTimeAsync(10)
    expect(device.read, 'NON-VACUITY: the copy was read').toHaveBeenCalled()
    expect(store.peek(KEY)).toBe(before)
    expect(store.persist.joinRefusalOf(KEY)).toBe('view')
    expect(look(pf)).toBe(false)
    store.dispose()
  })
})

describe('V4 the reducer\'s own guards (applyDeviceHit)', () => {
  const ctx = { nowMs: NOW }
  const answered = () => {
    const s0 = initialState(KEY, ctx)
    return reduce(s0, { type: ACTION.REST_FULL, key: KEY, gen: s0.gen, payload: BEHIND }, ctx)
  }
  const hit = (rows, extra = {}) => ({ type: ACTION.DEVICE_HIT, key: KEY, payload: { sym: 'NEWB', bars: rows, through: T(662), saved_at: T(662) * 1000, forming_t: T(660), over_answer: true, ...extra } })
  it('V4a the same rows: replaced, the generation and the depth floor kept', () => {
    const a = answered()
    const s = reduce(a, hit([...YESTERDAY, ...today(655), bar(T(660))]), ctx)
    expect(s.source).toBe('device')
    expect(s.restSeen).toBe(false)
    expect(s.deviceRows).toBe(true)
    expect(s.gen).toBe(a.gen)
    expect(s.depthFloor).toBe(a.depthFloor)
  })
  it('V4b a copy on ANOTHER price basis (every price x2), or one sharing no row with the answer, never replaces it', () => {
    const a = answered()
    const x2 = [...YESTERDAY, ...today(655), bar(T(660))].map((b) => ({ ...b, o: b.o * 2, h: b.h * 2, l: b.l * 2, c: b.c * 2 }))
    expect(reduce(a, hit(x2), ctx)).toBe(a)
    expect(reduce(a, hit(YESTERDAY, { forming_t: null }), ctx)).toBe(a)
  })
  it('V4c `over_answer` on an entry no server answered is plain applyLocal', () => {
    const s0 = initialState(KEY, ctx)
    const rows = [...YESTERDAY, ...today(655), bar(T(660))]
    expect(reduce(s0, hit(rows), ctx)).toEqual(reduce(s0, hit(rows, { over_answer: undefined }), ctx))
  })
})
