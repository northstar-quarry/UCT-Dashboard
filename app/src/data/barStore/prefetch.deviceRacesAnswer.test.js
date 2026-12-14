// (2026-12-09, typed intraday `prepare`) THE SWITCH'S OWN DEVICE READ RACES THE SERVER'S ANSWER (prefetch _deviceFirst).
// Production records, typed stage: `rest|held:rest|why=ext:ok` — the device held a copy that paints, the prepare's urgent
// device read landed after the hydrate's DEVICE_HYDRATE_WAIT_MS (8 ms), and the switch waited for the server (~100 ms).
// Through the real store and the real prefetch facade, a device whose read answers after DEVICE_MS and a server that
// answers only when the case releases it:
//   R1 a copy that covers the view lands first: the prepare reports on it, the server still unanswered
//   R2 the same copy SHORT of the view (and its series not proved whole): never reported on it; the answer decides
//   R3 control: an answer that lands before the device read: the answer's report, as before
//   R4 (review of #4402, F1) R2's wait, across a bucket ROLL: the answer that lands lacking the bar that just closed is judged
//      EXACTLY as the answer path judges the same answer (_wholeUntilClosed: marked UPDATING while it lacks the bar; a
//      delta answer's full re-ask and a pushed row's roll hold are firstFrameClosedBar's rails), never as it came
//   R5 (review of #4402, F2) a device copy the rule REFUSES (stale in session; an extended view): the answer wins, and
//      nothing was reported on the device copy before it
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const OPEN = Date.UTC(2026, 10, 18, 14, 30) / 1000        // Wed 2026-11-18 09:30 ET
const DAY = 86400
const T = (etMin) => OPEN + (etMin - 570) * 60
const bar = (t, i) => { const o = Math.round((50 + ((i * 7) % 13) / 4) * 100) / 100; return { t, o, h: o + 0.5, l: o - 0.5, c: o + 0.25, v: 1000 + i } }
const session = (open, upto) => { const out = []; for (let i = 0; i < 78 && open + i * 300 <= upto; i++) out.push(bar(open + i * 300, i)); return out }
const YESTERDAY = session(OPEN - DAY, Infinity)
/** the device copy at 11:31: yesterday's session + today's to the 11:25 bucket, all complete (102 rows) */
const DEVICE = [...YESTERDAY, ...session(OPEN, T(685))]
const THROUGH = T(691)
const DEVICE_MS = 40

function answer() {
  return {
    ticker: 'NEWB', tf: '5', bars: [...YESTERDAY, ...session(OPEN, T(685))], contract: 1, grid: 'eth-clock', session: 'rth',
    cache_key: 'b1:NEWB:5:eth-clock', series_rev: 9000, history_rev: 1, verified_through: THROUGH, complete_through: T(690),
    tail_status: 'verified', developing: { ...bar(T(690), 24), rev: 9001 },
  }
}
/** the answer at the roll: rows to the 11:25 bucket, no developing bar, proved only through 11:31 (the 11:30 bucket missing) */
function behindAnswer() {
  return { ...answer(), developing: null, complete_through: T(685), verified_through: THROUGH }
}
function slowDevice(ms = DEVICE_MS, through = THROUGH) {
  const hit = { rows: DEVICE, through, savedAt: through * 1000, formingT: null }
  return {
    peek: vi.fn(() => null),
    read: vi.fn((s, t) => new Promise((resolve) => setTimeout(() => resolve(s === 'NEWB' && t === '5' ? hit : null), ms))),
  }
}

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(THROUGH * 1000) })
afterEach(() => { vi.useRealTimers() })

const isOlder = (url) => /[?&]to=/.test(String(url))
const asks = (request, older) => request.mock.calls.filter(([u]) => isOlder(u) === older).length
function boot(device, { extended = false } = {}) {
  let release = () => {}
  // (#4627) a prepare short of its view asks for the rows just older than it holds: the server has none
  const request = vi.fn((url) => (isOlder(url) ? Promise.resolve({ ...answer(), bars: [], developing: null }) : new Promise((r) => { release = (a = answer()) => r(a) })))
  const store = createBarStore({
    request, device, history: null,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const pf = createPrefetch({ store, tickerMeta: () => {}, extended: () => extended })
  return { store, pf, request, key: keyOf({ sym: 'NEWB', tf: '5' }), release: (a) => release(a) }
}
const track = (p) => { const s = { v: undefined, done: false }; p.then((v) => { s.v = v; s.done = true }); return s }

describe('the switch\'s own device read races the answer', () => {
  it('R1 a copy that covers the view lands first: the prepare reports on it, the server unanswered', async () => {
    const { store, pf, request, key } = boot(slowDevice())
    const out = track(pf.prepareForDisplay('NEWB', '5', { showExtended: false, need: 90 }))
    await vi.advanceTimersByTimeAsync(DEVICE_MS + 30)
    expect(request).toHaveBeenCalled()                               // the server was asked...
    expect(store.peek(key).restSeen, 'NON-VACUITY: ...and has not answered').toBe(false)
    expect(store.peek(key).bars.length, 'NON-VACUITY: the device copy is in').toBe(DEVICE.length)
    expect(out.done, 'reported on the device copy').toBe(true)
    expect(['current', 'local']).toContain(out.v)
    store.dispose()
  })

  it('R2 the same copy SHORT of the view, its series not proved whole: the answer decides', async () => {
    const { store, pf, key, release, request } = boot(slowDevice())
    const out = track(pf.prepareForDisplay('NEWB', '5', { showExtended: false, need: 200 }))
    await vi.advanceTimersByTimeAsync(DEVICE_MS + 60)
    expect(store.peek(key).bars.length, 'NON-VACUITY: the device copy is in').toBe(DEVICE.length)
    expect(out.done).toBe(false)
    release()
    await vi.advanceTimersByTimeAsync(50)
    expect(out.done).toBe(true)
    expect(store.peek(key).restSeen).toBe(true)
    expect(asks(request, true), 'NON-VACUITY: still short on the answer, so its older rows were asked for (#4627)').toBeGreaterThan(0)
    store.dispose()
  })

  it('R3 control: an answer that lands before the device read: the answer\'s report, as before', async () => {
    const { store, pf, key, release } = boot(slowDevice(500))
    const out = track(pf.prepareForDisplay('NEWB', '5', { showExtended: false, need: 90 }))
    await vi.advanceTimersByTimeAsync(20)
    release()
    await vi.advanceTimersByTimeAsync(30)
    expect(out.done).toBe(true)
    expect(store.peek(key).restSeen).toBe(true)
    store.dispose()
  })

  // the answer path's own report on the same answer (a device that never answers): what R4 must equal
  // ⛔ (2026-12-14) EACH CASE STARTS AT THE SAME CLOCK. beforeEach pins it once per test, and R4 runs two cases: the control
  // began where the first case's roll left it (11:35:03) and the roll below moved it BACK to 11:35:02, so since #5249
  // (OLDER_WAIT_MAX_MS, counted from the prepare's start) the control's prepare was still inside its bound and asked an older
  // window while the device-won case, 4 minutes past its own, asked none: `older` 1 vs 0, the clock and not the judging.
  async function rollCase(device) {
    vi.setSystemTime(THROUGH * 1000)                       // 11:31:00, as beforeEach: the prepare's start, every case
    const { store, pf, request, key, release } = boot(device)
    const out = track(pf.prepareForDisplay('NEWB', '5', { showExtended: false, need: 200 }))
    await vi.advanceTimersByTimeAsync(DEVICE_MS + 60)
    const before = { rows: store.peek(key)?.bars?.length ?? 0, done: out.done, asked: asks(request, false) }
    vi.setSystemTime((T(695) + 2) * 1000)                 // 11:35:02: the 11:30 bucket has closed
    release(behindAnswer())                                // ...and the answer lacks it
    await vi.advanceTimersByTimeAsync(1000)
    const after = { done: out.done, out: out.v, status: store.peek(key).status, restSeen: store.peek(key).restSeen,
      displayable: pf.peekDisplayable('NEWB', '5', { showExtended: false }), asked: asks(request, false), older: asks(request, true) }
    store.dispose()
    return { before, after }
  }
  it("R4 R2's wait across a bucket roll: the answer lacking the closed bar is judged exactly as the answer path judges it", async () => {
    const won = await rollCase(slowDevice())
    expect(won.before, 'NON-VACUITY: the device copy won, short of the view, the answer still out').toEqual({ rows: DEVICE.length, done: false, asked: 1 })
    const path = await rollCase({ peek: vi.fn(() => null), read: vi.fn(() => new Promise(() => {})) })
    expect(path.before.rows, 'CONTROL: no device copy, the answer path').toBe(0)
    expect(path.after.done && path.after.restSeen, 'CONTROL: reported on the answer').toBe(true)
    expect(path.after.status, 'CONTROL: the answer path marks it UPDATING').toBe('updating')
    expect(won.after).toEqual(path.after)
  })

  it('R5a a device copy refused as stale in session: the answer wins, nothing reported on the copy', async () => {
    const { store, pf, key, release } = boot(slowDevice(DEVICE_MS, T(679)))   // through 11:19: the session moved on
    const out = track(pf.prepareForDisplay('NEWB', '5', { showExtended: false, need: 90 }))
    await vi.advanceTimersByTimeAsync(DEVICE_MS + 200)
    expect(store.peek(key).bars.length, 'NON-VACUITY: the device copy is in').toBe(DEVICE.length)
    expect(pf.deviceVerdict('NEWB', '5', { showExtended: false }).paints, 'NON-VACUITY: the rule refuses it').toBe(false)
    expect(out.done, 'nothing reported on the refused copy').toBe(false)
    release()
    await vi.advanceTimersByTimeAsync(50)
    expect(out.done).toBe(true)
    expect(store.peek(key).restSeen).toBe(true)
    store.dispose()
  })

  it('R5b an extended view refuses the device copy: the answer wins, nothing reported on the copy', async () => {
    const { store, pf, key, release } = boot(slowDevice(), { extended: true })
    const out = track(pf.prepareForDisplay('NEWB', '5', { need: 90 }))
    await vi.advanceTimersByTimeAsync(DEVICE_MS + 200)
    expect(store.peek(key)?.bars?.length ?? 0, 'NON-VACUITY: the device copy is in').toBe(DEVICE.length)
    expect(out.done, 'nothing reported on the refused copy').toBe(false)
    release()
    await vi.advanceTimersByTimeAsync(50)
    expect(out.done).toBe(true)
    expect(store.peek(key).restSeen).toBe(true)
    store.dispose()
  })
})
