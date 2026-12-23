// ⚡ (2026-12-02, the /charts profile at 4x CPU, C:/uct-runs/tfprep/46714318726: the device bar store's IndexedDB handlers
// were the long tasks of the press window; a warm's read of a stored series up to 190 ms in one task, the save's
// read-merge-write 5,191 ms over four sweeps) A WARM DEVICE READ AND A SAVE WAIT FOR INPUT QUIET (persist.js, inputQuiet.js).
// ⛔ A READ A DISPLAY WAITS ON IS NEVER HELD, and a held warm read goes at once when anything starts waiting on its key.
//
//   the hold
//   R1 CONTROL: the page is quiet: a warm hydrate reads IndexedDB in the task that asked, as with no gate
//   R2 (red first) the member pressed 50 ms ago: a warm hydrate's IndexedDB reads wait out the quiet time, then land
//   R3 (red first) the member keeps pressing: the read lands at the bound, not never
//   R4 (red first) three warm reads held: ONE goes per task once quiet; a press during the drain holds the rest
//   R5 the mem half of a warm hydrate is NOT held (the synchronous readers see the mem record at once)
//   R6 (review of #3721, F3) the next held read is released when the one before it has ANSWERED, not on a timer
//   R7 (F2) a held read pins nothing (registry.refs is 0 through the hold) and tells its caller when it is about to
//      read (`onRead`: at the release for a held read, at once for one that is not held)
//   R9 a warm hydrate whose mem half THROWS after its wait was queued does not stall the reads held behind it
//   R8 a server answer lands during the hold, then the held read lands an OLDER copy: no row regresses
//   never delayed, one case per class of read a display waits on (each with a press 0 ms ago)
//   A1 a hydrate that says nothing (every caller that was not classified warm)
//   A2 an `urgent` hydrate (the switch's own: a chart's subscribe, the two prepares, deviceWarm)
//   A3 a `warm` hydrate of a key a chart SHOWS (onScreen)
//   A4 `urgent` says nothing about waiting: warm + urgent is still a warm read (held), urgent alone is not
//   the wake, one case per door a display comes through (each: a warm read held, then the door, and the read is made
//   with NO timer advanced)
//   W1 (red first) a hydrate that is not warm: the held read JOINS it (the record is read ONCE, both callers settle)
//   W2 hydrateMem (the switch's second look at an entry holding nothing)      W3 refreshDevice (the switch's device read)
//   W4 a subscriber of the key (a chart; prefetch.watch, the handoff's waiter)   W5 a DISPLAY pin (prepareForDisplay)
//   W6 wakeRead (a synchronous look: prefetch peekBars / holdsBars)              W7 flush
//   W8 CONTROL: a plain pin of the key, or a subscriber of ANOTHER key, wakes nothing (the hold is real)
//   W9 (2026-12-22, prefetch.deviceWarm `hold`) refreshDevice with `wake: false` (the device read beside a typed prefix's held
//      hydrate) wakes nothing; the next look without it (the text decided, the layer, Enter) does
//   the save
//   S1 CONTROL: the page is quiet: the IndexedDB write follows the mem write at once
//   S2 (red first) a press just before: the whole save waits for quiet, its encode and mem half too (2026-12-17; was: mem at once)
//   S3 flush ends the hold (the page going away), and a flush's own write is never held
//   S4 a hidden page holds no write
//   S5 the held write is the same write: the same rows and the same `startedAt` reach idbPutMonotonic
//   S6 (red first) the member keeps pressing: the write lands at the bound
//   S7 (F4) a save that also writes the @hist segment is held ONCE for both
// All prices are synthetic.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createPersist } from './persist'
import { INPUT_QUIET_MS, INPUT_QUIET_HOLD_MAX_MS } from './inputQuiet'
import { keyOf, ACTION } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { etUnix } from './__fixtures__/seededSeries'
import { isHolidayISO } from '../../utils/marketSession'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

function sessions(days) {
  const dates = []
  for (let d = new Date(Date.UTC(2026, 10, 10)); dates.length < days; d = new Date(d.getTime() - 86400000)) {
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6 && !isHolidayISO(d.toISOString().slice(0, 10))) dates.unshift(d.toISOString().slice(0, 10))
  }
  const out = []
  for (const iso of dates) for (let m = 570; m < 960; m += 5) { const i = out.length; const c = 50 + (i % 37) * 0.01; out.push({ t: etUnix(iso, m), o: c, h: c + 0.05, l: c - 0.05, c, v: 100 + i }) }
  return out
}
const NOW = Date.UTC(2026, 10, 10, 23, 0)                    // Tue 18:00 ET
const ROWS = sessions(4)
const full = (key, sym, bars) => ({ type: ACTION.REST_FULL, key, payload: { ticker: sym, tf: '5', bars } })
const K = keyOf({ sym: 'AAA', tf: '5' })
const K2 = keyOf({ sym: 'BBB', tf: '5' })
const K3 = keyOf({ sym: 'CCC', tf: '5' })
/** every promise reaction that can run without a timer */
const settle = async () => { for (let i = 0; i < 40; i++) await Promise.resolve() }

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW) })
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

function rig({ onScreen = null, mem = null } = {}) {
  const clock = { input: -Infinity }
  const registry = createRegistry({ ctx: () => ({ nowMs: NOW }) })
  const io = {
    memPeekEntry: vi.fn(() => mem),
    memPutMonotonic: vi.fn(() => {}),
    idbGet: vi.fn(async () => null),
    idbGetHistoryEntry: vi.fn(async () => null),
    idbPutMonotonic: vi.fn(async () => null),
    idbPutHistory: vi.fn(async () => null),
  }
  const idleQ = []
  const persist = createPersist({
    registry, io, device: null, idle: (fn) => { idleQ.push(fn) }, lastInput: () => clock.input,
    ...(onScreen ? { onScreen } : {}),
  })
  const press = (agoMs = 0) => { clock.input = Date.now() - agoMs }
  const readsOf = (sym) => io.idbGet.mock.calls.filter(([s]) => s === sym).length
  return { clock, registry, io, persist, press, readsOf }
}

describe('a warm device read waits for input quiet', () => {
  it('R1 CONTROL: a quiet page: the warm hydrate reads in the task that asked', async () => {
    const r = rig()
    const p = r.persist.hydrate(K, { warm: true })
    expect(r.io.idbGet, 'read started synchronously: the gate added nothing').toHaveBeenCalledTimes(1)
    await p
    expect(r.io.idbGetHistoryEntry).toHaveBeenCalledTimes(1)
    expect(r.persist.quietStats().held).toBe(0)
  })

  it('R2 a press 50 ms ago: the warm read waits out the quiet time, then lands', async () => {
    const r = rig()
    r.press(50)
    let done = false
    r.persist.hydrate(K, { warm: true }).then(() => { done = true })
    await settle()
    expect(r.io.idbGet, 'the read is held').not.toHaveBeenCalled()
    expect(r.io.idbGetHistoryEntry).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(INPUT_QUIET_MS - 50 - 1)
    expect(r.io.idbGet).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(r.io.idbGet).toHaveBeenCalledTimes(1)
    expect(r.io.idbGet).toHaveBeenCalledWith('AAA', '5')
    await settle()
    expect(r.io.idbGetHistoryEntry, 'the @hist segment is read after it').toHaveBeenCalledTimes(1)
    expect(done).toBe(true)
  })

  it('R3 the member keeps pressing: the read lands at the bound', async () => {
    const r = rig()
    r.press()
    r.persist.hydrate(K, { warm: true })
    for (let ms = 0; ms < INPUT_QUIET_HOLD_MAX_MS - 100; ms += 100) { await vi.advanceTimersByTimeAsync(100); r.press() }
    await vi.advanceTimersByTimeAsync(99)
    expect(r.io.idbGet, 'still held 1 ms before the bound').not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(r.io.idbGet).toHaveBeenCalledTimes(1)
    expect(r.persist.quietStats().bound).toBe(1)
  })

  it('R4 held reads go one per task; a press during the drain holds the rest', async () => {
    const r = rig()
    // each record answers when the test says so (a read's work is over when its IndexedDB requests have answered)
    const answer = {}
    r.io.idbGet.mockImplementation((sym) => new Promise((resolve) => { answer[sym] = () => resolve(null) }))
    r.press(50)
    r.persist.hydrate(K, { warm: true }); r.persist.hydrate(K2, { warm: true }); r.persist.hydrate(K3, { warm: true })
    await vi.advanceTimersByTimeAsync(INPUT_QUIET_MS - 50 - 1)
    expect(r.io.idbGet).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(r.io.idbGet, 'quiet: ONE read, not the three together').toHaveBeenCalledTimes(1)
    answer.AAA()
    await settle()
    expect(r.io.idbGet, 'the next read is not started in the task that finished the first').toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(r.io.idbGet).toHaveBeenCalledTimes(2)
    r.press()
    answer.BBB()
    await settle()
    await vi.advanceTimersByTimeAsync(INPUT_QUIET_MS - 1)
    expect(r.io.idbGet, 'a press during the drain holds the third').toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(r.io.idbGet).toHaveBeenCalledTimes(3)
    expect([r.readsOf('AAA'), r.readsOf('BBB'), r.readsOf('CCC')]).toEqual([1, 1, 1])
  })

  it('R5 the mem half of a warm hydrate is not held', async () => {
    const r = rig({ mem: { bars: ROWS.slice(-100), savedAt: NOW - 5000 } })
    r.press()
    r.persist.hydrate(K, { warm: true })
    expect(r.io.memPeekEntry, 'the mem record is read in the call').toHaveBeenCalledTimes(1)
    expect(r.io.idbGet).not.toHaveBeenCalled()
  })
})

describe('a held read: pacing, pins, and an answer landing meanwhile', () => {
  it('R6 the next held read waits for the one before it to answer', async () => {
    const r = rig()
    let answer
    r.io.idbGet.mockImplementation((sym) => (sym === 'AAA' ? new Promise((resolve) => { answer = resolve }) : Promise.resolve(null)))
    r.press(50)
    r.persist.hydrate(K, { warm: true }); r.persist.hydrate(K2, { warm: true })
    await vi.advanceTimersByTimeAsync(INPUT_QUIET_MS - 50)
    expect(r.readsOf('AAA')).toBe(1)
    await vi.advanceTimersByTimeAsync(600)                       // AAA's record is slow to answer
    expect(r.readsOf('BBB'), 'BBB is not read on a timer while AAA is still being read').toBe(0)
    answer(null)
    await vi.advanceTimersByTimeAsync(1)
    expect(r.readsOf('BBB')).toBe(1)
  })

  it('R7 a held read pins nothing, and says when it is about to read', async () => {
    const r = rig()
    const told = []
    r.io.idbGet.mockImplementation(async (sym) => { told.push(`read:${sym}`); return null })
    r.press(50)
    r.persist.hydrate(K, { warm: true, onRead: () => told.push('onRead:AAA') })
    await settle()
    expect(told, 'held: not told yet').toEqual([])
    expect(r.registry.refs(K), 'and the key is not pinned through the hold').toBe(0)
    await vi.advanceTimersByTimeAsync(INPUT_QUIET_MS - 50)
    expect(told).toEqual(['onRead:AAA', 'read:AAA'])
    // not held: told in the call itself, before the read
    r.persist.hydrate(K2, { onRead: () => told.push('onRead:BBB') })
    expect(told.slice(2)).toEqual(['onRead:BBB', 'read:BBB'])
    r.persist.hydrate(K3, { warm: true, onRead: () => told.push('onRead:CCC') })   // quiet page: a warm read is not held
    expect(told.slice(4)).toEqual(['onRead:CCC', 'read:CCC'])
    // a woken read is told too
    r.press()
    r.persist.hydrate(keyOf({ sym: 'DDD', tf: '5' }), { warm: true, onRead: () => told.push('onRead:DDD') })
    await settle()
    expect(told.length).toBe(6)
    r.persist.wakeRead(keyOf({ sym: 'DDD', tf: '5' }))
    await settle()
    expect(told.slice(6)).toEqual(['onRead:DDD', 'read:DDD'])
  })

  it('R9 a warm hydrate whose mem half throws does not stall the reads held behind it', async () => {
    const r = rig()
    r.io.memPeekEntry.mockImplementation((sym) => { if (sym === 'AAA') throw new Error('mem record unreadable'); return null })
    r.press(50)
    let failed = null
    r.persist.hydrate(K, { warm: true }).catch((e) => { failed = e })
    r.persist.hydrate(K2, { warm: true })
    await settle()
    expect(failed?.message, 'the hydrate itself fails, as it did before the gate').toBe('mem record unreadable')
    await vi.advanceTimersByTimeAsync(INPUT_QUIET_MS - 50)        // quiet: the dead wait is released, and hands back at once
    await vi.advanceTimersByTimeAsync(1)
    expect(r.readsOf('BBB'), 'BBB waited for the give-up bound behind a wait nobody consumed').toBe(1)
    expect(r.readsOf('AAA')).toBe(0)
  })

  it('R8 an answer lands during the hold, then the held read lands an older copy: no row regresses', async () => {
    const r = rig()
    // the device's copy: 30 bars short of the answer, and every close it holds is a stale 1.00
    const old = ROWS.slice(0, -30).map((b) => ({ ...b, o: 1, h: 1.05, l: 0.95, c: 1 }))
    r.io.idbGet.mockImplementation(async () => ({ bars: old, lastT: old[old.length - 1].t, savedAt: NOW - 3600_000, v: 7 }))
    r.press()
    const warm = r.persist.hydrate(K, { warm: true })
    await settle()
    r.registry.dispatch(K, full(K, 'AAA', ROWS))                  // the server's answer, while the read is held
    const answered = r.registry.peek(K)
    const rowsOf = (s) => [...s.bars, ...(s.developing ? [s.developing] : [])]
    const before = rowsOf(answered).map((b) => `${b.t}:${b.c}`)
    expect(before.length).toBeGreaterThan(ROWS.length - 2)
    await vi.advanceTimersByTimeAsync(INPUT_QUIET_HOLD_MAX_MS)
    await warm
    expect(r.io.idbGet, 'the held read was made').toHaveBeenCalledTimes(1)
    const after = rowsOf(r.registry.peek(K)).map((b) => `${b.t}:${b.c}`)
    expect(after, "every row is still the answer's").toEqual(before)
    expect(r.registry.peek(K).restSeen).toBe(true)
  })
})

describe('a read a display waits on is never held', () => {
  const cases = {
    'A1 a hydrate that says nothing': (r) => r.persist.hydrate(K),
    'A1b a hydrate that says warm: false': (r) => r.persist.hydrate(K, { warm: false }),
    'A2 an urgent hydrate': (r) => r.persist.hydrate(K, { urgent: true }),
  }
  for (const [name, ask] of Object.entries(cases)) {
    it(name, async () => {
      const r = rig()
      r.press()                                  // pressed in this very millisecond
      const p = ask(r)
      expect(r.io.idbGet, 'the read left in the task that asked').toHaveBeenCalledTimes(1)
      await p                                    // ...and settles with no timer advanced
      expect(r.io.idbGetHistoryEntry).toHaveBeenCalledTimes(1)
      expect(r.persist.quietStats().held).toBe(0)
    })
  }

  it('A3 a warm hydrate of a key a chart shows', async () => {
    const r = rig({ onScreen: (key) => key === K })
    r.press()
    const p = r.persist.hydrate(K, { warm: true })
    expect(r.io.idbGet).toHaveBeenCalledTimes(1)
    await p
    // CONTROL: the same warm read of a key no chart shows is held
    r.persist.hydrate(K2, { warm: true })
    await settle()
    expect(r.readsOf('BBB')).toBe(0)
  })

  it('A4 urgent is the device lane, not "a display waits": warm + urgent is held, urgent alone is not', async () => {
    const r = rig()
    r.press()
    r.persist.hydrate(K, { warm: true, urgent: true })
    await settle()
    expect(r.readsOf('AAA')).toBe(0)
    r.persist.hydrate(K2, { urgent: true })
    expect(r.readsOf('BBB')).toBe(1)
  })
})

describe('a held warm read goes at once when something starts waiting on its key', () => {
  async function held() {
    const r = rig()
    r.press()
    let done = false
    const warm = r.persist.hydrate(K, { warm: true }).then((s) => { done = true; return s })
    await settle()
    expect(r.io.idbGet, 'precondition: the warm read is held').not.toHaveBeenCalled()
    return { ...r, warm, isDone: () => done }
  }

  it('W1 a hydrate that is not warm: the held read joins it, the record is read once', async () => {
    const r = await held()
    const awaited = r.persist.hydrate(K)
    expect(r.io.idbGet, "the display's read left at once").toHaveBeenCalledTimes(1)
    await awaited
    await settle()
    expect(r.isDone(), 'the warm caller settled with no timer advanced').toBe(true)
    expect(r.io.idbGet, 'ONE read of the record, not two').toHaveBeenCalledTimes(1)
    expect(r.io.idbGetHistoryEntry).toHaveBeenCalledTimes(1)
    expect(r.persist.quietStats().waiting).toBe(0)
  })

  const doors = {
    'W2 hydrateMem': (r) => r.persist.hydrateMem(K),
    'W3 refreshDevice': (r) => r.persist.refreshDevice(K, { urgent: true }),
    'W4 a subscriber of the key': (r) => r.registry.subscribe(K, () => {}),
    'W5 a display pin of the key': (r) => r.registry.acquire(K, { display: true }),
    'W6 wakeRead': (r) => r.persist.wakeRead(K),
    'W7 flush': (r) => r.persist.flush(),
  }
  for (const [name, door] of Object.entries(doors)) {
    it(name, async () => {
      const r = await held()
      door(r)
      await settle()                             // no timer advanced
      expect(r.io.idbGet, 'the held read was made at once').toHaveBeenCalledTimes(1)
      expect(r.io.idbGet).toHaveBeenCalledWith('AAA', '5')
      expect(r.isDone()).toBe(true)
    })
  }

  it('W8 CONTROL: a plain pin, or a subscriber of another key, wakes nothing', async () => {
    const r = await held()
    r.registry.acquire(K)
    r.registry.subscribe(K2, () => {})
    r.registry.acquire(K2, { display: true })
    r.persist.hydrateMem(K2)
    r.persist.wakeRead(K2)
    await settle()
    expect(r.io.idbGet, 'the read of AAA is still held').not.toHaveBeenCalled()
    expect(r.isDone()).toBe(false)
    await vi.advanceTimersByTimeAsync(INPUT_QUIET_MS)
    expect(r.readsOf('AAA')).toBe(1)
  })

  it('W9 refreshDevice with wake: false wakes nothing; CONTROL: the same read without it does', async () => {
    const r = await held()
    r.persist.refreshDevice(K, { urgent: true, wake: false })
    await settle()
    expect(r.io.idbGet, 'the held read of AAA is still held').not.toHaveBeenCalled()
    expect(r.isDone()).toBe(false)
    r.persist.refreshDevice(K, { urgent: true })
    await settle()
    expect(r.io.idbGet, 'the look without `wake: false` made it at once').toHaveBeenCalledTimes(1)
    expect(r.isDone()).toBe(true)
  })
})

describe("a save's IndexedDB write waits for input quiet", () => {
  function saved() {
    const r = rig()
    r.registry.dispatch(K, full(K, 'AAA', ROWS))
    expect(r.registry.peek(K).restSeen).toBe(true)
    return r
  }

  it('S1 CONTROL: a quiet page: the IndexedDB write follows the mem write at once', async () => {
    const r = saved()
    await r.persist.writeOnce(K)
    expect(r.io.memPutMonotonic).toHaveBeenCalledTimes(1)
    expect(r.io.idbPutMonotonic).toHaveBeenCalledTimes(1)
    expect(r.persist.quietStats().held).toBe(0)
  })

  // ⭐ (2026-12-17, the slow-PC typed sweeps: the store's encode ran between the keys of a typed ticker) the hold starts BEFORE the
  // encode: a member typing pays none of the save (encode, mem, IndexedDB) until the page is quiet. Was: mem at once.
  it('S2 a press just before: the whole save (its encode, mem, IndexedDB) waits for quiet', async () => {
    const r = saved()
    r.press(50)
    r.persist.writeOnce(K)
    await settle()
    expect(r.io.memPutMonotonic, 'the encode and the mem half are held too').not.toHaveBeenCalled()
    expect(r.io.idbPutMonotonic, 'the IndexedDB half is').not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(INPUT_QUIET_MS - 50 - 1)
    expect(r.io.memPutMonotonic).not.toHaveBeenCalled()
    expect(r.io.idbPutMonotonic).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await settle()
    expect(r.io.memPutMonotonic).toHaveBeenCalledTimes(1)
    expect(r.io.idbPutMonotonic).toHaveBeenCalledTimes(1)
  })

  it('S3 flush ends the hold, and a flush write is never held', async () => {
    const r = saved()
    r.press()
    r.persist.writeOnce(K)
    await settle()
    expect(r.io.idbPutMonotonic).not.toHaveBeenCalled()
    await r.persist.flush()
    await settle()
    expect(r.io.idbPutMonotonic, 'the held write went with the flush, no timer advanced').toHaveBeenCalledTimes(1)
    // a watched key's flush write, right after a press
    const off = r.persist.attach(K)
    r.registry.dispatch(K, full(K, 'AAA', ROWS.slice(0, -1).concat([{ ...ROWS[ROWS.length - 1], c: 51.5, h: 51.6 }])))
    r.press()
    await r.persist.flush()
    await settle()
    expect(r.io.idbPutMonotonic.mock.calls.length, 'the flush wrote the watched key with no wait').toBeGreaterThanOrEqual(2)
    off()
  })

  it('S4 a hidden page holds no write', async () => {
    const r = saved()
    r.press()
    vi.stubGlobal('document', { hidden: true })
    await r.persist.writeOnce(K)
    expect(r.io.idbPutMonotonic).toHaveBeenCalledTimes(1)
  })

  it('S5 the held write is the same write: rows and startedAt unchanged', async () => {
    const quietRig = saved()
    await quietRig.persist.writeOnce(K, { startedAt: 12345 })
    const want = quietRig.io.idbPutMonotonic.mock.calls[0]
    const r = saved()
    r.press()
    r.persist.writeOnce(K, { startedAt: 12345 })
    await vi.advanceTimersByTimeAsync(INPUT_QUIET_MS)
    await settle()
    const got = r.io.idbPutMonotonic.mock.calls[0]
    expect(got[0]).toBe(want[0])
    expect(got[1]).toBe(want[1])
    expect(got[2]).toEqual(want[2])
    expect(got[3].startedAt).toBe(12345)
    expect(got[3].returnRows).toBe(false)
    expect(got[3].meta.sealed).toEqual(want[3].meta.sealed)
  })

  it('S7 a save that also writes the @hist segment is held once for both', async () => {
    const r = rig()
    const deep = sessions(45)                                     // deeper than the capped tail record
    r.registry.dispatch(K, full(K, 'AAA', deep))
    r.press(50)
    r.persist.writeOnce(K)
    await settle()
    expect(r.io.idbPutMonotonic).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(INPUT_QUIET_MS - 50)
    r.press()                                                     // a press right after the release: the segment does not wait again
    await settle()
    expect(r.io.idbPutMonotonic).toHaveBeenCalledTimes(1)
    expect(r.io.idbPutHistory, 'the segment followed the tail with no second hold').toHaveBeenCalledTimes(1)
    expect(r.persist.quietStats().held).toBe(1)
  })

  it('S6 the member keeps pressing: the write lands at the bound', async () => {
    const r = saved()
    r.press()
    r.persist.writeOnce(K)
    await settle()                               // (the hold starts now: before the encode and the mem write)
    for (let ms = 0; ms < INPUT_QUIET_HOLD_MAX_MS - 100; ms += 100) { await vi.advanceTimersByTimeAsync(100); r.press() }
    await vi.advanceTimersByTimeAsync(99)
    expect(r.io.idbPutMonotonic).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await settle()
    expect(r.io.idbPutMonotonic).toHaveBeenCalledTimes(1)
  })
})
