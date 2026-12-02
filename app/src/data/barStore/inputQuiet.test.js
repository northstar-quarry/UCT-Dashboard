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
//   G11 (review of #3721, F3) the next held work is released only when the one before it is DONE (`ticket.done()`),
//       however long that takes, and then in a task of its own
//   G12 work that never says done is given up on after the bound (nothing is held forever)
//   G13 work asked on a quiet page while released work is still running waits for it, then goes at once
//   G14 a woken wait is not paced and does not pace: it goes now, and what it leaves behind is released as before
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
  /** key -> the tickets of work left running (`keep`) */
  const tickets = new Map()
  const r = { clock, gate, done, tickets, keep: false }
  // the work finishes at once, unless `keep`: then the test finishes it (tickets.get(key).done())
  r.hold = (key) => {
    const h = gate.hold(key)
    if (h) h.then((t) => { done.push(`${key}:${t.how}`); if (r.keep) tickets.set(key, t); else t.done() })
    return h
  }
  r.press = (agoMs = 0) => { clock.input = Date.now() - agoMs }
  return r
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
    r.keep = true                                // (the test says when each piece of work is done)
    r.press(50)
    r.hold('a'); r.hold('b'); r.hold('c')
    await vi.advanceTimersByTimeAsync(INPUT_QUIET_MS - 50 - 1)
    expect(r.done).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(r.done, 'the quiet time ran out: ONE goes, not all three').toEqual(['a:released'])
    r.tickets.get('a').done()
    await settle()
    expect(r.done, 'the next one is not released in the task that finished a').toEqual(['a:released'])
    await vi.advanceTimersByTimeAsync(0)
    expect(r.done).toEqual(['a:released', 'b:released'])
    r.press()                                    // the member presses while the queue drains
    r.tickets.get('b').done()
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
    r.keep = true
    r.press(50)
    r.hold('a'); r.hold('b')
    await vi.advanceTimersByTimeAsync(INPUT_QUIET_MS - 50)
    expect(r.done).toEqual(['a:released'])
    expect(r.hold('late'), 'the page is quiet, but b is still held: the newcomer queues').not.toBeNull()
    r.tickets.get('a').done()
    await vi.advanceTimersByTimeAsync(0)
    expect(r.done).toEqual(['a:released', 'b:released'])
    r.tickets.get('b').done()
    await vi.advanceTimersByTimeAsync(0)
    expect(r.done).toEqual(['a:released', 'b:released', 'late:released'])
  })

  it("G9 the bounds are the lake join's", () => {
    expect(INPUT_QUIET_MS).toBe(TYPED_JOIN_QUIET_MS)
    expect(INPUT_QUIET_HOLD_MAX_MS).toBe(TYPED_JOIN_HOLD_MAX_MS)
  })

  it('G11 the next held work waits until the one before it is done', async () => {
    const r = rig()
    r.keep = true
    r.press(50)
    r.hold('a'); r.hold('b'); r.hold('c')
    await vi.advanceTimersByTimeAsync(INPUT_QUIET_MS - 50)
    expect(r.done).toEqual(['a:released'])
    await vi.advanceTimersByTimeAsync(500)                       // a's work is slow: b is NOT released on a timer
    expect(r.done, 'b waits for a to be done').toEqual(['a:released'])
    r.tickets.get('a').done()
    await settle()
    expect(r.done, 'and then goes in a task of its own, not in the task that finished a').toEqual(['a:released'])
    await vi.advanceTimersToNextTimerAsync()
    expect(r.done).toEqual(['a:released', 'b:released'])
    r.tickets.get('a').done()                                    // (idempotent: a second done releases nothing)
    await vi.advanceTimersByTimeAsync(500)
    expect(r.done).toEqual(['a:released', 'b:released'])
    r.tickets.get('b').done()
    await vi.advanceTimersToNextTimerAsync()
    expect(r.done).toEqual(['a:released', 'b:released', 'c:released'])
  })

  it('G12 work that never says done is given up on after the bound', async () => {
    const r = rig()
    r.keep = true
    r.press(INPUT_QUIET_MS - 1)
    r.hold('a'); r.hold('b')
    await vi.advanceTimersByTimeAsync(1)
    expect(r.done).toEqual(['a:released'])
    await vi.advanceTimersByTimeAsync(INPUT_QUIET_HOLD_MAX_MS - 1)
    expect(r.done).toEqual(['a:released'])
    await vi.advanceTimersByTimeAsync(1)
    expect(r.done.length, 'b went, though a never said done').toBe(2)
    expect(r.done[1].startsWith('b:')).toBe(true)
  })

  it('G13 work asked while released work is still running waits for it, then goes at once', async () => {
    const r = rig()
    r.keep = true
    r.press(50)
    r.hold('a')
    await vi.advanceTimersByTimeAsync(INPUT_QUIET_MS - 50)
    expect(r.done).toEqual(['a:released'])
    expect(r.hold('late'), 'quiet page, empty queue, but a is still running').not.toBeNull()
    await vi.advanceTimersByTimeAsync(300)
    expect(r.done).toEqual(['a:released'])
    r.tickets.get('a').done()
    await vi.advanceTimersByTimeAsync(1)
    expect(r.done, 'not after the 2 s give-up timer: right after a').toEqual(['a:released', 'late:released'])
  })

  it('G14 a woken wait is not paced and does not pace', async () => {
    const r = rig()
    r.keep = true
    r.press(50)
    r.hold('a'); r.hold('b'); r.hold('c')
    r.gate.wake('b')
    await settle()
    expect(r.done).toEqual(['b:woken'])                          // b never says done
    await vi.advanceTimersByTimeAsync(INPUT_QUIET_MS - 50)
    expect(r.done, 'a is released at quiet though b is still running').toEqual(['b:woken', 'a:released'])
    r.tickets.get('b').done()                                    // b's done is not a's: c still waits for a
    await vi.advanceTimersByTimeAsync(100)
    expect(r.done).toEqual(['b:woken', 'a:released'])
    r.tickets.get('a').done()
    await vi.advanceTimersToNextTimerAsync()
    expect(r.done).toEqual(['b:woken', 'a:released', 'c:released'])
  })

  it('G10 a clock that throws reads as quiet', () => {
    const gate = createQuietGate({ lastInput: () => { throw new Error('no clock') } })
    expect(gate.hold('a')).toBeNull()
    const nan = createQuietGate({ lastInput: () => NaN })
    expect(nan.hold('a')).toBeNull()
  })
})
