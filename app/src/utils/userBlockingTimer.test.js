// @vitest-environment node
/* userBlockingTimer(fn, ms): a USER-BLOCKING task where the browser has `scheduler.postTask`, a plain timer elsewhere.
 *   U1 with a scheduler: posted once, priority 'user-blocking', the delay asked; runs `fn`; the cancel aborts it
 *   U2 without one (or one that throws): a plain setTimeout, cancelled by the cancel
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { userBlockingTimer } from './userBlockingTimer'

/** A scheduler whose tasks run on the (faked) setTimeout clock; `posted` records each call. */
export function fakeScheduler() {
  const posted = []
  return {
    posted,
    postTask(fn, { priority, delay = 0, signal } = {}) {
      const rec = { priority, delay, ran: false, aborted: false }
      posted.push(rec)
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => { rec.ran = true; resolve(fn()) }, delay)
        signal?.addEventListener('abort', () => { clearTimeout(t); rec.aborted = true; reject(new Error('aborted')) })
      })
    },
  }
}

afterEach(() => { vi.useRealTimers() })

describe('userBlockingTimer', () => {
  it('U1 a user-blocking task with the delay asked; the cancel aborts it', async () => {
    vi.useFakeTimers()
    const sched = fakeScheduler()
    const fn = vi.fn()
    userBlockingTimer(fn, 25, { sched })
    expect(sched.posted).toEqual([{ priority: 'user-blocking', delay: 25, ran: false, aborted: false }])
    await vi.advanceTimersByTimeAsync(24)
    expect(fn).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(fn).toHaveBeenCalledTimes(1)
    const g = vi.fn()
    const cancel = userBlockingTimer(g, -5, { sched })
    expect(sched.posted[1].delay, 'never a negative delay').toBe(0)
    cancel()
    await vi.advanceTimersByTimeAsync(10)
    expect(g).not.toHaveBeenCalled()
    expect(sched.posted[1].aborted).toBe(true)
  })

  it('U2 no scheduler, or one that throws: a plain timer, and its cancel', async () => {
    vi.useFakeTimers()
    for (const sched of [null, { postTask: () => { throw new Error('no') } }]) {
      const fn = vi.fn()
      userBlockingTimer(fn, 30, { sched })
      vi.advanceTimersByTime(29)
      expect(fn).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(fn).toHaveBeenCalledTimes(1)
      const g = vi.fn()
      userBlockingTimer(g, 30, { sched })()
      vi.advanceTimersByTime(60)
      expect(g).not.toHaveBeenCalled()
    }
  })
})
