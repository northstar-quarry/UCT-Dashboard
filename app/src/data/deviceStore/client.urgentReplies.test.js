// @vitest-environment node
// (2026-12-19, perf/typed-stale-prefix) THE DEVICE CLIENT COUNTS THE MEMBER'S OWN READS UNTIL THEIR REPLIES LAND (lib/urgentReplies),
// and work told to wait behind them (`afterUrgentReplies`: the hidden layer's re-target of an undecided typed name) runs after.
//   C1 an urgent read is counted from its send to its answer; a background read is never counted
//   C2 a read that never answers is counted out by its timeout, and by dispose
//   C3 afterUrgentReplies: at once when none waits; else in a task of its own after the last reply; at the bound at the latest;
//      cancelled, never; the release is idempotent
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createDeviceClient, READ_TIMEOUT_MS } from './client'
import { urgentRepliesWaiting, urgentReplySent, afterUrgentReplies, URGENT_REPLY_WAIT_MAX_MS, _resetUrgentReplies } from '../../lib/urgentReplies'

const COLS = () => ({ t: new Float64Array([1, 2, 3]), o: new Float64Array([1, 1, 1]), h: new Float64Array([1, 1, 1]),
  l: new Float64Array([1, 1, 1]), c: new Float64Array([1, 1, 1]), v: new Float64Array([9, 9, 9]), build: 'b' })
function manualWorker() {
  const w = { onmessage: null, onerror: null, posted: [], terminate: vi.fn() }
  w.postMessage = (m) => { w.posted.push(m) }
  w.answer = (sym, tf = 'D') => {
    const m = w.posted.find((x) => x.op === 'read' && x.sym === sym && x.tf === tf && !x.answered)
    m.answered = true
    w.onmessage({ data: { id: m.id, ok: true, res: COLS() } })
  }
  return w
}
const boot = () => { const w = manualWorker(); return { w, c: createDeviceClient({ makeWorker: () => w, afterPaint: () => {}, idle: () => {} }) } }

beforeEach(() => { _resetUrgentReplies(); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('the device client counts the member\'s own reads until their replies land', () => {
  it('C1 from send to answer; a background read is never counted', async () => {
    const { w, c } = boot()
    c.getBars('BG', 'D')
    expect(urgentRepliesWaiting(), 'a background read').toBe(0)
    const p = c.getBars('AAA', '5', { urgent: true })
    const q = c.getBars('BBB', '5', { urgent: true })
    expect(urgentRepliesWaiting()).toBe(2)
    w.answer('AAA', '5')
    expect(urgentRepliesWaiting(), 'BBB still waits').toBe(1)
    w.answer('BBB', '5')
    expect(urgentRepliesWaiting()).toBe(0)
    expect(await p).toBeTruthy()
    await q
  })

  it('C2 a read that never answers is counted out by its timeout, and by dispose', async () => {
    const { c } = boot()
    c.getBars('AAA', '5', { urgent: true })
    expect(urgentRepliesWaiting()).toBe(1)
    await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS + 1)
    expect(urgentRepliesWaiting(), 'timed out').toBe(0)
    c.getBars('CCC', '5', { urgent: true })
    expect(urgentRepliesWaiting()).toBe(1)
    c.dispose()
    expect(urgentRepliesWaiting(), 'disposed').toBe(0)
  })

  it('C3 afterUrgentReplies: at once, after the replies in a task of its own, at the bound, or never once cancelled', async () => {
    const fn = vi.fn()
    expect(afterUrgentReplies(fn), 'none waits: ran in the caller\'s task').toBe(null)
    expect(fn).toHaveBeenCalledTimes(1)
    const { w, c } = boot()
    c.getBars('AAA', '5', { urgent: true })
    const g = vi.fn()
    afterUrgentReplies(g)
    expect(g).not.toHaveBeenCalled()
    w.answer('AAA', '5')
    expect(g, 'not inside the reply\'s own task').not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(0)
    expect(g, 'the task after the reply').toHaveBeenCalledTimes(1)
    const release = urgentReplySent()
    const b = vi.fn()
    const timers = []                                           // (manual timers: { fn, ms })
    afterUrgentReplies(b, { setTimer: (f, ms) => { const t = { fn: f, ms }; timers.push(t); return t }, clearTimer: (t) => { t.fn = null } })
    expect(timers.map((t) => t.ms), 'one bound timer').toEqual([URGENT_REPLY_WAIT_MAX_MS])
    timers[0].fn()                                              // the bound
    expect(b, 'not in the bound\'s task').not.toHaveBeenCalled()
    expect(timers[1]?.ms, 'its own task').toBe(0)
    timers[1].fn()
    expect(b, 'the bound').toHaveBeenCalledTimes(1)
    const x = vi.fn()
    const cancel = afterUrgentReplies(x)
    cancel()
    release()
    release()                                                   // (idempotent)
    await vi.advanceTimersByTimeAsync(URGENT_REPLY_WAIT_MAX_MS + 1)
    expect(x, 'cancelled').not.toHaveBeenCalled()
    expect(urgentRepliesWaiting()).toBe(0)
    const again = urgentReplySent()
    expect(urgentRepliesWaiting(), 'a second release never counted another read out').toBe(1)
    again()
  })
})
