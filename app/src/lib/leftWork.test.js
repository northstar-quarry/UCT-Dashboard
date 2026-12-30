// (2026-12-30, lib/leftWork.js) A TICKER'S UNFINISHED BACKGROUND WORK ENDS A WHILE AFTER THE LAST CHART HAS LEFT IT.
//   L1 the signal aborts LEFT_GRACE_MS after the only chart left, not before
//   L2 back within the grace: the same signal, not aborted, and the next leave has a whole grace of its own
//   L3 two charts on the ticker: the first to leave ends nothing
//   L4 leaving twice counts once (an effect's cleanup and an unmount)
//   L5 a stay after the abort has a signal of its own
//   L6 another ticker's signal is another one
//   P1 a pause that never ends is left at the abort; P2 one that ends goes on; P3 no signal: the very same promise; P4 already aborted
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { stayOn, pauseOrLeft, LEFT_GRACE_MS } from './leftWork'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.runAllTimers(); vi.useRealTimers() })

describe('stayOn', () => {
  it('L1 aborts a grace after the only chart left', () => {
    const a = stayOn('AAA')
    vi.advanceTimersByTime(LEFT_GRACE_MS * 3)
    expect(a.signal.aborted, 'ended under a chart that stays').toBe(false)
    a.leave()
    vi.advanceTimersByTime(LEFT_GRACE_MS - 1)
    expect(a.signal.aborted, 'ended before the grace').toBe(false)
    vi.advanceTimersByTime(1)
    expect(a.signal.aborted, 'never ended').toBe(true)
  })
  it('L2 back in time: nothing ends', () => {
    const a = stayOn('AAA')
    a.leave()
    vi.advanceTimersByTime(LEFT_GRACE_MS - 1)
    const b = stayOn('AAA')
    expect(b.signal).toBe(a.signal)
    vi.advanceTimersByTime(LEFT_GRACE_MS * 3)
    expect(b.signal.aborted, 'ended under the chart that came back').toBe(false)
    b.leave()
    vi.advanceTimersByTime(LEFT_GRACE_MS - 1)
    expect(b.signal.aborted).toBe(false)
    vi.advanceTimersByTime(1)
    expect(b.signal.aborted).toBe(true)
  })
  it('L3 L4 two charts: only the last to leave starts the grace, and a second leave of one is no leave of the other', () => {
    const a = stayOn('AAA')
    const b = stayOn('AAA')
    a.leave(); a.leave()
    vi.advanceTimersByTime(LEFT_GRACE_MS * 3)
    expect(b.signal.aborted, 'the other chart is still there').toBe(false)
    b.leave()
    vi.advanceTimersByTime(LEFT_GRACE_MS)
    expect(b.signal.aborted).toBe(true)
  })
  it('L5 L6 a new stay, and another ticker, have a signal of their own', () => {
    const a = stayOn('AAA')
    const other = stayOn('BBB')
    a.leave()
    vi.advanceTimersByTime(LEFT_GRACE_MS)
    expect(a.signal.aborted).toBe(true)
    expect(other.signal.aborted, 'another ticker was ended with it').toBe(false)
    const c = stayOn('AAA')
    expect(c.signal.aborted, 'a new visit got the ended signal').toBe(false)
    c.leave(); other.leave()
  })
})

describe('pauseOrLeft', () => {
  const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }
  it('P1 P2 whichever is first', async () => {
    const ctl = new AbortController()
    let woke = 0
    pauseOrLeft(new Promise(() => {}), ctl.signal).then(() => { woke++ })
    await settle()
    expect(woke, 'CONTROL: the pause still stands').toBe(0)
    ctl.abort()
    await settle()
    expect(woke, 'a load that was given up still waits for its turn').toBe(1)
    const on = new AbortController()
    let turn
    let went = 0
    pauseOrLeft(new Promise((r) => { turn = r }), on.signal).then(() => { went++ })
    turn()
    await settle()
    expect(went).toBe(1)
  })
  it('P3 P4 no signal: the pause itself; one already aborted: at once', async () => {
    const p = new Promise(() => {})
    expect(pauseOrLeft(p, null)).toBe(p)
    expect(pauseOrLeft(null, null)).toBe(null)
    const ctl = new AbortController(); ctl.abort()
    let woke = 0
    pauseOrLeft(p, ctl.signal).then(() => { woke++ })
    await settle()
    expect(woke).toBe(1)
  })
})
