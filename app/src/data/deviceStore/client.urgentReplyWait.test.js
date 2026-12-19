// @vitest-environment node
// (2026-12-19, perf/device-read-urgent) A MEMBER'S OWN READ IS MARKED WAITING UNTIL ITS REPLY LANDS. The worker answers in
// under 1 ms; the reply then sat ~100 ms in the page's queue on typed switches (client.opTimes `dl`) behind work resumed with
// `scheduler.yield()`, which runs ahead of it. While an urgent read waits, historyLake/source nextTask takes an ordinary task.
//   U1 an urgent read is waiting from its send until its answer; a background read never marks
//   U2 a read that never answers is let go by its timeout, and by dispose
//   U3 nextTask: scheduler.yield() normally; an ordinary task (not the yield) while an urgent reply is awaited
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createDeviceClient, READ_TIMEOUT_MS } from './client'
import { urgentReplyWaiting, urgentReplySent } from '../../lib/urgentReplyWait'
import { nextTask } from '../historyLake/source'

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

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('an urgent read is marked waiting until its reply lands', () => {
  it('U1 from its send to its answer; a background read never marks', async () => {
    const { w, c } = boot()
    expect(urgentReplyWaiting()).toBe(false)
    c.getBars('BG', 'D')
    expect(urgentReplyWaiting(), 'a background read').toBe(false)
    const p = c.getBars('AAA', '5', { urgent: true })
    const q = c.getBars('BBB', '5', { urgent: true })
    expect(urgentReplyWaiting()).toBe(true)
    w.answer('AAA', '5')
    expect(urgentReplyWaiting(), 'BBB still waits').toBe(true)
    w.answer('BBB', '5')
    expect(urgentReplyWaiting()).toBe(false)
    expect(await p).toBeTruthy()
    await q
    w.answer('BG', 'D')
    expect(urgentReplyWaiting()).toBe(false)
  })

  it('U2 a read that never answers is let go by its timeout, and by dispose', async () => {
    const { c } = boot()
    c.getBars('AAA', '5', { urgent: true })
    expect(urgentReplyWaiting()).toBe(true)
    await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS + 1)
    expect(urgentReplyWaiting(), 'timed out').toBe(false)
    c.getBars('CCC', '5', { urgent: true })
    expect(urgentReplyWaiting()).toBe(true)
    c.dispose()
    expect(urgentReplyWaiting(), 'disposed').toBe(false)
  })

  it('U3 nextTask: the yield normally, an ordinary task while an urgent reply is awaited', async () => {
    vi.useRealTimers()
    const y = vi.fn(() => Promise.resolve())
    vi.stubGlobal('scheduler', { yield: y })
    await nextTask()
    expect(y).toHaveBeenCalledTimes(1)
    const release = urgentReplySent()
    let landed = false
    const t = nextTask().then(() => { landed = true })
    expect(y, 'no prioritized yield while a reply is awaited').toHaveBeenCalledTimes(1)
    await Promise.resolve()
    expect(landed, 'a later task, never this one').toBe(false)
    await t
    expect(landed).toBe(true)
    release()
    release()                                              // (idempotent)
    expect(urgentReplyWaiting()).toBe(false)
    const again = urgentReplySent()
    expect(urgentReplyWaiting(), 'a second release never counted another read out').toBe(true)
    again()
    await nextTask()
    expect(y).toHaveBeenCalledTimes(2)
  })
})
