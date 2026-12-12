// ⛔⛔ (follow-up of #3381, F1) A DEEP HISTORY THAT FAILED IS NOT ONE THAT SETTLED. deepPending reads false when the split-off
// key's full read fails, when it is shed, and when a partial answer is the last word (its retry due): "nothing more is
// coming NOW", not "nothing more exists". A chart short of its view must tell the two apart (network.deepUnavailable) and
// must be woken when it flips (the settle's subscribers), or a still-short chart reads as complete.
//   U1 the full read FAILS: deepPending false, deepUnavailable true, the settle's subscribers woken
//   U2 a full read is SHED (a best-effort warm, a chart now subscribed): the same
//   U3 a PARTIAL answer is the last word, its retry due: the same; the sealed retry then joins and clears it
//   U4 CONTROL: the history joins (nothing more exists): deepUnavailable false
//   U5 (re-review of #3381) a view-cover ask cut to the edge tail whose full read fails: released (paints) and unavailable
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork, PARTIAL_RETRY_MS, LINE_GUARD_KEY, STALE_ASK_MS } from './network'
import { keyOf } from './types'
import { fullBarsFor } from '../../utils/barsBackfill'

const T0 = Date.UTC(2026, 10, 10, 15, 0)   // Tue 2026-11-10 10:00 ET
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0); localStorage.setItem('uct.barsHistory.enabled', '1') })
afterEach(() => { vi.useRealTimers(); localStorage.removeItem('uct.barsHistory.enabled') })

function weekdays(n, last) {
  const out = []
  const d = new Date(`${last}T00:00:00Z`)
  while (out.length < n) {
    const wd = d.getUTCDay()
    if (wd !== 0 && wd !== 6) out.push(d.toISOString().slice(0, 10))
    d.setUTCDate(d.getUTCDate() - 1)
  }
  return out.reverse()
}
const bar = (t, c = 100) => ({ t, o: c, h: c + 1, l: c - 1, c, v: 10 })
/** `history(i)`: the i-th history answer (or a throw); `tail(i, url)`: a hook before the i-th tail answers */
function world({ history, tail = null }) {
  let tails = 0, hists = 0
  const request = vi.fn(async (url) => {
    if (url.startsWith('/api/bars-history/')) return history(hists++)
    const i = tails++
    if (tail) await tail(i, url)
    const n = Number(/[?&]bars=(\d+)/.exec(url)[1])
    return { ticker: 'SIM', tf: 'D', bars: weekdays(Math.min(n, 3001), '2026-11-10').map((t) => bar(t)) }
  })
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const net = createNetwork({ registry, request, isHidden: () => false, onVisible: () => () => {} })
  const key = keyOf({ sym: 'SIM', tf: 'D' })
  registry.acquire(key)
  const settled = vi.fn()
  net.subscribeSettled(key, settled)
  return { net, registry, key, settled, request }
}
const edgeDown = () => { throw Object.assign(new Error('edge down'), { status: 502 }) }
const sealed = () => ({ ticker: 'SIM', tf: 'D', sealed: true, last_sealed: '2026-11-09', bars: weekdays(3000, '2026-11-09').map((t) => bar(t)) })
const partial = () => ({ ticker: 'SIM', tf: 'D', sealed: true, partial: true, last_sealed: '2026-11-09', bars: weekdays(400, '2026-11-09').map((t) => bar(t)) })

describe('a deep D/W/M history that failed is not one that settled', () => {
  it('U1 the full read fails: not due, unavailable, and the settle wakes its subscribers', async () => {
    let fail
    const w = world({ history: edgeDown, tail: (i) => (i === 1 ? new Promise((_, rej) => { fail = rej }) : null) })
    w.net.fetchOnce(w.key, { depth: fullBarsFor('D') })
    await vi.advanceTimersByTimeAsync(50)
    expect(w.net.deepPending(w.key), 'the full read is out').toBe(true)
    expect(w.net.deepUnavailable(w.key)).toBe(false)
    w.settled.mockClear()
    fail(Object.assign(new Error('origin down'), { status: 502 }))
    await vi.advanceTimersByTimeAsync(50)
    expect(w.net.deepPending(w.key)).toBe(false)
    expect(w.net.deepUnavailable(w.key), 'a failed full read read as a settled history').toBe(true)
    expect(w.settled, 'nothing woke a chart reading deepPending').toHaveBeenCalled()
  })

  // (2026-12-10, network STALE_ASK_MS) the full read hangs and a second goes out beside it: that one is the full read too
  describe('a full read asked again beside a hung one', () => {
    beforeEach(() => localStorage.setItem(LINE_GUARD_KEY, '1'))
    afterEach(() => localStorage.removeItem(LINE_GUARD_KEY))
    const hung = async (second) => {
      let first
      const w = world({ history: edgeDown, tail: (i) => (i === 1 ? new Promise((res) => { first = res }) : i === 2 ? second() : null) })
      w.net.start(w.key, { depth: fullBarsFor('D') })
      await vi.advanceTimersByTimeAsync(STALE_ASK_MS + 500)
      expect(w.request.mock.calls.filter((c) => !c[0].startsWith('/api/bars-history/')).length, 'NON-VACUITY: the full read is out').toBe(2)
      expect(w.net.deepPending(w.key)).toBe(true)
      w.net.kick(w.key, { again: true })
      await vi.advanceTimersByTimeAsync(50)
      expect(w.request.mock.calls.at(-1)[0]).toMatch(/^\/api\/bars\//)
      return { w, first: () => first() }
    }
    it('U6 the second answers: the depth is here, and nothing is due or unavailable', async () => {
      const { w } = await hung(() => null)
      expect([w.net.deepPending(w.key), w.net.deepUnavailable(w.key)]).toEqual([false, false])
      expect(w.registry.getSnapshot(w.key).depth, 'the whole depth, not a page').toBeGreaterThan(2900)
    })
    it('U7 the second fails: still due (the first is out), not unavailable; and the first answers', async () => {
      const { w, first } = await hung(() => { throw Object.assign(new Error('origin down'), { status: 502 }) })
      expect([w.net.deepPending(w.key), w.net.deepUnavailable(w.key)]).toEqual([true, false])
      first()
      await vi.advanceTimersByTimeAsync(50)
      expect([w.net.deepPending(w.key), w.net.deepUnavailable(w.key)]).toEqual([false, false])
    })
  })

  it('U2 a full read is shed (a warm, a chart subscribed meanwhile): not due, unavailable, woken', async () => {
    let shed = null
    const w = world({ history: edgeDown, tail: (i) => (i === 2 ? new Promise((_, rej) => { shed = rej }) : i >= 3 ? new Promise(() => {}) : null) })   // (the chart's plain re-ask stays out)
    w.registry.release?.(w.key)
    w.net.fetchOnce(w.key, { depth: fullBarsFor('D') })          // the edge fails: split off, its full read answers
    await vi.advanceTimersByTimeAsync(50)
    expect(w.net.deepUnavailable(w.key)).toBe(false)
    w.net.fetchOnce(w.key, { depth: fullBarsFor('D') + 1, warm: true, full: true })   // a best-effort warm of the split-off key: its full read
    await vi.advanceTimersByTimeAsync(10)
    expect(shed, 'the warm full read is out').toBeTypeOf('function')
    expect(w.request.mock.calls.at(-1)[0]).toMatch(/[?&]warm=1/)
    const stop = w.net.start(w.key, { depth: fullBarsFor('D') })  // a chart subscribes: a shed warm is not its error
    w.settled.mockClear()
    shed(Object.assign(new Error('shed'), { status: 503 }))
    await vi.advanceTimersByTimeAsync(10)
    expect(w.net.deepPending(w.key)).toBe(false)
    expect(w.net.deepUnavailable(w.key), 'a shed full read read as a settled history').toBe(true)
    expect(w.settled).toHaveBeenCalled()
    stop()
  })

  it('U3 a partial answer is the last word, its retry due: unavailable and woken; the sealed retry joins and clears it', async () => {
    const answers = [partial, sealed]
    const w = world({ history: (i) => answers[Math.min(i, answers.length - 1)]() })
    w.net.fetchOnce(w.key, { depth: fullBarsFor('D') })
    await vi.advanceTimersByTimeAsync(200)
    expect(w.net.deepPending(w.key)).toBe(false)
    expect(w.net.deepUnavailable(w.key), 'a partial answer read as a settled history').toBe(true)
    expect(w.settled, 'the partial answer woke nobody').toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(PARTIAL_RETRY_MS[0] + 200)
    expect(w.net.deepUnavailable(w.key), 'still unavailable after the sealed retry joined').toBe(false)
    expect(w.registry.getSnapshot(w.key).depth).toBeGreaterThan(400)
  })

  // ⛔ (re-review of #3381, the lead's ruling) A CUT TAIL WHOSE DEEP HISTORY FAILED IS NOT WAITED FOR: cutShort releases it (it
  // paints at once) while deepUnavailable says why it is short (the chart's unavailable note), never silently
  it('U5 a view-cover ask cut to the edge tail, the edge fails and its full read fails: released, and unavailable', async () => {
    const { EDGE_TAIL_BARS } = await import('./network')
    let fail
    const w = world({ history: edgeDown, tail: (i) => (i === 1 ? new Promise((_, rej) => { fail = rej }) : null) })
    w.net.fetchOnce(w.key, { depth: fullBarsFor('D'), cover: 1400 })
    await vi.advanceTimersByTimeAsync(50)
    expect(w.registry.getSnapshot(w.key).bars.length).toBeLessThanOrEqual(EDGE_TAIL_BARS + 1)
    expect(w.net.cutShort(w.key), 'the cut tail while the full read is out').toBe(true)
    fail(Object.assign(new Error('origin down'), { status: 502 }))
    await vi.advanceTimersByTimeAsync(50)
    expect(w.net.deepPending(w.key)).toBe(false)
    expect(w.net.cutShort(w.key), 'the cut tail kept off the screen for a history nothing is expected from').toBe(false)
    expect(w.net.deepUnavailable(w.key), 'the released cut tail would paint silently').toBe(true)
  })

  it('U4 CONTROL: the history joins: nothing more exists, never unavailable', async () => {
    const w = world({ history: sealed })
    w.net.fetchOnce(w.key, { depth: fullBarsFor('D') })
    await vi.advanceTimersByTimeAsync(200)
    expect(w.net.deepPending(w.key)).toBe(false)
    expect(w.net.deepUnavailable(w.key)).toBe(false)
  })
})
