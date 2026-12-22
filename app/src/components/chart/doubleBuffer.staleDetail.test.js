// (diagnostics, 2026-12-22: the slow-PC rig's remaining 'stale' refusals named two row counts and whether the first and the
// last bar agree; not WHAT differed, nor what the layer had waiting) A REFUSED PRESS SAYS EXACTLY WHAT DIFFERED.
//   D1 drawnRowsDiff: newer rows, older rows, a volume restated, a price restated, the newest bar moved, a row gone, a row
//      inside; D1b the same rows: nothing differs
//   D2 a regular-hours chart: rows its view hides are not counted (the store's pre-market and after-hours rows)
//   D3 CONTROL an extended chart counts them
//   D4 pendingCurrentDetail: a feed waiting its gap (its path, its wait, later changes folded in), a hidden pass still
//      applying ('work'), nothing waiting
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { drawnRowsDiff } from './doubleBuffer'
import { addPendingCurrent, createBoardVisibility, forwardWhileCurrent, pendingCurrentDetail, HIDDEN_FEED_MIN_GAP_MS, __resetHiddenFeedForTests, __resetKeptCatchUpForTests } from './boardVisibility'

// 2026-12-14 (Mon) and 2026-12-15 (Tue), regular sessions 09:30-16:00 ET = 14:30-21:00 UTC
const open = (d) => Date.UTC(2026, 11, d, 14, 30) / 1000
const bar = (t, c = 10, v = 1000) => Object.freeze({ t, o: c, h: c + 1, l: c - 1, c, v })
const copy = (b) => Object.freeze({ ...b })
const rth = (d, n = 78) => Array.from({ length: n }, (_, i) => bar(open(d) + i * 300))
const pre = (d, n = 6) => Array.from({ length: n }, (_, i) => bar(open(d) - (n - i) * 300, 9))
const post = (d, n = 4) => Array.from({ length: n }, (_, i) => bar(open(d) + (78 + i) * 300, 11))
const drawn = Object.freeze([...rth(14), ...rth(15)])
const rep = (bars = drawn, ext = false) => ({ sym: 'BBB', tf: '5', ext, bars })
const NONE = { older: 0, newer: 0, inside: 0, gone: 0, changed: 0, price: 0, chgNewest: null, chgOldest: null, last: false, vMax: 0 }

describe('drawnRowsDiff: what differs between the rows a hidden chart drew and the store\'s of now', () => {
  it('D1 each kind of difference is counted on its own', () => {
    const a = drawn.map(copy)
    // a newer session joined
    expect(drawnRowsDiff([...a, ...rth(16)], rep())).toEqual({ ...NONE, session: false, n: [156, 234], newer: 78 })
    // older rows joined in front
    expect(drawnRowsDiff([...rth(11), ...a], rep())).toEqual({ ...NONE, session: false, n: [156, 234], older: 78 })
    // one closed bar's volume restated by 2 shares, 10 bars from the newest
    const v = a.slice(); v[145] = Object.freeze({ ...v[145], v: 1002 })
    expect(drawnRowsDiff(v, rep())).toEqual({ ...NONE, session: false, n: [156, 156], changed: 1, chgNewest: 10, chgOldest: 10, vMax: 0.002 })
    // two closed bars restated, one of them in price
    const p = v.slice(); p[100] = Object.freeze({ ...p[100], h: 12 })
    expect(drawnRowsDiff(p, rep())).toEqual({ ...NONE, session: false, n: [156, 156], changed: 2, price: 1, chgNewest: 10, chgOldest: 55, vMax: 0.002 })
    // the newest bar moved (never counted in `changed`)
    const l = a.slice(); l[155] = Object.freeze({ ...l[155], c: 10.5 })
    expect(drawnRowsDiff(l, rep())).toEqual({ ...NONE, session: false, n: [156, 156], last: true })
    // a drawn row the store no longer holds, and a row of the store's the chart did not draw between its first and last
    const g = a.slice(); g.splice(50, 1)
    expect(drawnRowsDiff(g, rep())).toEqual({ ...NONE, session: false, n: [156, 155], gone: 1 })
    expect(drawnRowsDiff(a, rep(g))).toEqual({ ...NONE, session: false, n: [155, 156], inside: 1 })
  })

  it('D1b the same rows in other objects: nothing differs; nothing to compare: null', () => {
    expect(drawnRowsDiff(drawn.map(copy), rep())).toEqual({ ...NONE, session: false, n: [156, 156] })
    expect(drawnRowsDiff(null, rep())).toBe(null)
    expect(drawnRowsDiff(drawn, null)).toBe(null)
    expect(drawnRowsDiff([], rep())).toBe(null)
  })

  it('D2 a regular-hours chart: the rows its view hides are not counted', () => {
    const joined = [...pre(14), ...rth(14).map(copy), ...post(14), ...pre(15), ...rth(15).map(copy), ...post(15)]
    expect(drawnRowsDiff(joined, rep())).toEqual({ ...NONE, session: true, n: [156, 156] })
    // ...and a newer regular session behind them is
    expect(drawnRowsDiff([...joined, ...pre(16), ...rth(16)], rep())).toEqual({ ...NONE, session: true, n: [156, 234], newer: 78 })
  })

  it('D3 CONTROL an extended chart draws them: counted', () => {
    const joined = [...pre(14), ...rth(14).map(copy), ...post(14), ...pre(15), ...rth(15).map(copy), ...post(15)]
    expect(drawnRowsDiff(joined, rep(drawn, true))).toEqual({ ...NONE, session: false, n: [156, 176], older: 6, inside: 10, newer: 4 })
  })
})

describe('pendingCurrentDetail: what a hidden current layer has waiting', () => {
  beforeEach(() => { vi.useFakeTimers(); __resetHiddenFeedForTests(); __resetKeptCatchUpForTests() })
  afterEach(() => { vi.useRealTimers() })
  const hiddenCurrent = () => { const v = createBoardVisibility({ layer: true, current: true }); v.set('hidden'); return v }

  it('D4 a feed waiting its gap, a pass still applying, nothing', async () => {
    const v = hiddenCurrent()
    expect(pendingCurrentDetail(v)).toEqual([])
    expect(pendingCurrentDetail(null)).toEqual([])
    const notify = vi.fn()
    const f = forwardWhileCurrent(v, notify)
    f.cb()
    expect(pendingCurrentDetail(v)).toEqual([{ kind: 'feed', age: 0, path: 'slow', wait: 0, more: 0, ran: null }])
    await vi.advanceTimersByTimeAsync(0)
    expect(notify).toHaveBeenCalledTimes(1)
    expect(pendingCurrentDetail(v), 'run: nothing waits').toEqual([])
    // inside the gap: waits for its end; two more changes fold into it
    f.cb()
    await vi.advanceTimersByTimeAsync(300)
    f.cb(); f.cb()
    expect(pendingCurrentDetail(v)).toEqual([{ kind: 'feed', age: 300, path: 'slow', wait: HIDDEN_FEED_MIN_GAP_MS, more: 2, ran: null }])
    // a hidden pass still applying beside it
    const off = addPendingCurrent(v, () => {})
    await vi.advanceTimersByTimeAsync(40)
    expect(pendingCurrentDetail(v)).toEqual([{ kind: 'feed', age: 340, path: 'slow', wait: HIDDEN_FEED_MIN_GAP_MS, more: 2, ran: null }, { kind: 'work', age: 40 }])
    off()
    await vi.advanceTimersByTimeAsync(HIDDEN_FEED_MIN_GAP_MS)
    expect(notify).toHaveBeenCalledTimes(2)
    expect(pendingCurrentDetail(v)).toEqual([])
    f.stop()
  })

  it('D4b a re-render asked of React and not yet committed says how long ago it was asked', async () => {
    const v = hiddenCurrent()
    let done = null
    const f = forwardWhileCurrent(v, vi.fn(), () => {}, { idleNotify: (d) => { done = d } })
    f.cb()
    await vi.advanceTimersByTimeAsync(0)
    expect(typeof done).toBe('function')
    await vi.advanceTimersByTimeAsync(120)
    expect(pendingCurrentDetail(v)).toEqual([{ kind: 'feed', age: 120, path: 'slow', wait: 0, more: 0, ran: 120 }])
    done()
    expect(pendingCurrentDetail(v)).toEqual([])
    f.stop()
  })
})
