// ⚡ (2026-12-02, the /charts profile at 4x CPU) THE INPUT-QUIET GATE (inputQuiet.js): work nothing waits on runs once the
// page has had no press or text input for INPUT_QUIET_MS, INPUT_QUIET_HOLD_MAX_MS at most; held work goes one per task,
// and a wait ends at once when something starts waiting on it.
//   G1 a quiet page holds nothing: `hold` answers null (the caller goes on in its own task, as with no gate)
//   G2 a press 50 ms ago: the work goes when the quiet time has run out, not before
//   G3 the member keeps pressing: the work goes at the bound, not never
//   G4 `wake(key)` ends that key's wait at once, and no other key's
//   G5 `wakeAll` ends every wait
//   G6 held work goes ONE PER TASK, oldest first; a press during the drain holds the rest
//   G7 a hidden page holds nothing
//   G8 work asked on a quiet page while older work is still held goes after it, never before
//   G9 the two bounds are the lake join's (network TYPED_JOIN_*): one rule for "input quiet" on the page
//   G10 a clock that throws reads as quiet (the gate never holds work forever on a broken clock)
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createQuietGate, INPUT_QUIET_MS, INPUT_QUIET_HOLD_MAX_MS } from './inputQuiet'
import { TYPED_JOIN_QUIET_MS, TYPED_JOIN_HOLD_MAX_MS } from './network'

const T0 = Date.UTC(2026, 10, 9, 21, 0)
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0) })
afterEach(() => { vi.useRealTimers() })

function rig(opts = {}) {
  const clock = { input: -Infinity, hidden: false }
  const gate = createQuietGate({ lastInput: () => clock.input, hidden: () => clock.hidden, ...opts })
  const done = []
  const hold = (key) => {
    const h = gate.hold(key)
    if (h) h.then((how) => done.push(`${key}:${how}`))
    return h
  }
  const press = (agoMs = 0) => { clock.input = Date.now() - agoMs }
  return { clock, gate, done, hold, press }
}
const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }

describe('the input-quiet gate', () => {
  it('G1 a quiet page holds nothing', () => {
    const r = rig()
    expect(r.hold('a')).toBeNull()
    r.press(INPUT_QUIET_MS)                     // exactly the quiet time ago: quiet
    expect(r.hold('a')).toBeNull()
    expect(r.gate.size()).toBe(0)
  })

  it('G2 a press 50 ms ago: the work goes when the quiet time has run out', async () => {
    const r = rig()
    r.press(50)
    expect(r.hold('a')).not.toBeNull()
    expect(r.gate.holds('a')).toBe(true)
    await vi.advanceTimersByTimeAsync(INPUT_QUIET_MS - 50 - 1)
    expect(r.done).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(r.done).toEqual(['a:released'])
    expect(r.gate.size()).toBe(0)
  })

  it('G3 the member keeps pressing: the work goes at the bound', async () => {
    const r = rig()
    r.press()
    r.hold('a')
    for (let ms = 0; ms < INPUT_QUIET_HOLD_MAX_MS - 100; ms += 100) { await vi.advanceTimersByTimeAsync(100); r.press() }
    expect(r.done, 'still held just before the bound').toEqual([])
    await vi.advanceTimersByTimeAsync(99)
    expect(r.done).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(r.done).toEqual(['a:bound'])
  })

  it('G4 wake(key) ends that wait at once, and only that one', async () => {
    const r = rig()
    r.press()
    r.hold('a'); r.hold('b'); r.hold('a')
    expect(r.gate.wake('a')).toBe(2)
    await settle()                              // no timer ran
    expect(r.done).toEqual(['a:woken', 'a:woken'])
    expect(r.gate.holds('b')).toBe(true)
    expect(r.gate.wake('zzz')).toBe(0)
    await vi.advanceTimersByTimeAsync(INPUT_QUIET_MS)
    expect(r.done).toEqual(['a:woken', 'a:woken', 'b:released'])
  })

  it('G5 wakeAll ends every wait', async () => {
    const r = rig()
    r.press()
    r.hold('a'); r.hold('b'); r.hold('c')
    expect(r.gate.wakeAll()).toBe(3)
    await settle()
    expect(r.done).toEqual(['a:woken', 'b:woken', 'c:woken'])
    expect(r.gate.size()).toBe(0)
    await vi.advanceTimersByTimeAsync(5000)     // no timer left to fire twice
    expect(r.done.length).toBe(3)
  })

  it('G6 held work goes one per task, oldest first; a press during the drain holds the rest', async () => {
    const r = rig()
    r.press(50)
    r.hold('a'); r.hold('b'); r.hold('c')
    await vi.advanceTimersByTimeAsync(INPUT_QUIET_MS - 50 - 1)
    expect(r.done).toEqual([])
    // (one timer callback = one task: stepped, because a 0 ms timer falls inside any advance-by-time window)
    await vi.advanceTimersToNextTimerAsync()
    expect(r.done, 'the quiet time ran out: ONE goes, not all three').toEqual(['a:released'])
    await vi.advanceTimersToNextTimerAsync()
    expect(r.done).toEqual(['a:released', 'b:released'])
    r.press()                                    // the member presses while the queue drains
    await vi.advanceTimersByTimeAsync(INPUT_QUIET_MS - 1)
    expect(r.done, 'the rest is held again').toEqual(['a:released', 'b:released'])
    await vi.advanceTimersByTimeAsync(1)
    expect(r.done).toEqual(['a:released', 'b:released', 'c:released'])
  })

  it('G7 a hidden page holds nothing', () => {
    const r = rig()
    r.press()
    r.clock.hidden = true
    expect(r.hold('a')).toBeNull()
  })

  it('G8 work asked on a quiet page behind held work goes after it', async () => {
    const r = rig()
    r.press(50)
    r.hold('a'); r.hold('b')
    await vi.advanceTimersByTimeAsync(INPUT_QUIET_MS - 50 - 1)
    await vi.advanceTimersToNextTimerAsync()
    expect(r.done).toEqual(['a:released'])
    expect(r.hold('late'), 'the page is quiet, but b is still held: the newcomer queues').not.toBeNull()
    await vi.advanceTimersToNextTimerAsync()
    expect(r.done).toEqual(['a:released', 'b:released'])
    await vi.advanceTimersToNextTimerAsync()
    expect(r.done).toEqual(['a:released', 'b:released', 'late:released'])
  })

  it("G9 the bounds are the lake join's", () => {
    expect(INPUT_QUIET_MS).toBe(TYPED_JOIN_QUIET_MS)
    expect(INPUT_QUIET_HOLD_MAX_MS).toBe(TYPED_JOIN_HOLD_MAX_MS)
  })

  it('G10 a clock that throws reads as quiet', () => {
    const gate = createQuietGate({ lastInput: () => { throw new Error('no clock') } })
    expect(gate.hold('a')).toBeNull()
    const nan = createQuietGate({ lastInput: () => NaN })
    expect(nan.hold('a')).toBeNull()
  })
})
