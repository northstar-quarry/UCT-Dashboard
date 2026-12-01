// ⭐ (2026-12-01, the lead's 1W / 1M check, run 46570082558: a W press set off W/M bars-history reads (bars=4000,
// 0.3-1.5 s each) for 8 other watchlist names in the first second, beside the pressed symbol's own) A LIST'S DEEP READ
// WAITS WHILE A SHOWN CHART'S FIRST ANSWER IS OUT (deepPrime at grid / background), at most LIST_DEEP_YIELD_MAX_MS.
//   Y1 (red first) a shown key's first answer out: a list row's deep read is not sent until it lands
//   Y2 the wait is bounded: an answer that never lands holds it LIST_DEEP_YIELD_MAX_MS at most
//   Y3 CONTROL the shown chart's own deep read (visible / urgent) and a display waiting on the join (`want`) go at once
//   Y4 a HIDDEN pane's first answer holds nothing
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork, LIST_DEEP_YIELD_MAX_MS } from './network'
import { keyOf } from './types'

const T0 = Date.UTC(2026, 10, 10, 15, 0)
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0); localStorage.removeItem('uct.barsHistory.enabled'); localStorage.setItem('uct.barsHistory.bucket', '5') })
afterEach(() => { vi.useRealTimers(); localStorage.removeItem('uct.barsHistory.bucket') })
function weekdays(n, last) {
  const out = []
  const d = new Date(`${last}T00:00:00Z`)
  while (out.length < n) { const wd = d.getUTCDay(); if (wd !== 0 && wd !== 6) out.push(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() - 1) }
  return out.reverse()
}
const bar = (t) => ({ t, o: 100, h: 101, l: 99, c: 100, v: 10 })
function world() {
  const calls = []
  let openTail = null
  const request = vi.fn(async (url) => {
    calls.push(url)
    if (url.startsWith('/api/bars-history/')) return { ticker: 'X', tf: 'D', sealed: true, last_sealed: '2026-11-09', bars: weekdays(3000, '2026-11-09').map(bar) }
    const sym = /^\/api\/bars\/([^?]+)/.exec(url)?.[1] || 'X'
    if (sym === 'SHOWN') await new Promise((res) => { openTail = res })   // the shown chart's first answer: held
    return { ticker: sym, tf: 'D', bars: weekdays(300, '2026-11-10').map(bar) }
  })
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const net = createNetwork({ registry, request, isHidden: () => false, onVisible: () => () => {} })
  const row = keyOf({ sym: 'ROW', tf: 'D' })
  registry.acquire(row)
  return { calls, net, row, shown: keyOf({ sym: 'SHOWN', tf: 'D' }), release: () => openTail?.() }
}
const deepAsked = (w, sym) => w.calls.filter((u) => u.startsWith(`/api/bars-history/${sym}`)).length
const ready = async (w) => { await w.net.fetchOnce(w.row); await vi.advanceTimersByTimeAsync(10) }

describe('a list deep read yields to a shown chart first answer', () => {
  it('Y1 (red first) held until the shown answer lands', async () => {
    const w = world()
    await ready(w)
    const stop = w.net.start(w.shown, {})
    await vi.advanceTimersByTimeAsync(10)
    w.net.deepPrime(w.row, { priority: 'grid' })
    await vi.advanceTimersByTimeAsync(100)
    expect(deepAsked(w, 'ROW'), 'a list deep read went beside the shown chart first answer').toBe(0)
    w.release()
    await vi.advanceTimersByTimeAsync(10)
    expect(deepAsked(w, 'ROW')).toBe(1)
    stop()
  })
  it('Y2 bounded: at most LIST_DEEP_YIELD_MAX_MS', async () => {
    const w = world()
    await ready(w)
    const stop = w.net.start(w.shown, {})
    await vi.advanceTimersByTimeAsync(10)
    w.net.deepPrime(w.row, { priority: 'background' })
    await vi.advanceTimersByTimeAsync(LIST_DEEP_YIELD_MAX_MS - 50)
    expect(deepAsked(w, 'ROW')).toBe(0)
    await vi.advanceTimersByTimeAsync(100)
    expect(deepAsked(w, 'ROW')).toBe(1)
    stop()
  })
  it('Y3 CONTROL the shown chart own and a waiting display go at once', async () => {
    const w = world()
    await ready(w)
    const stop = w.net.start(w.shown, {})
    await vi.advanceTimersByTimeAsync(10)
    w.net.deepPrime(w.row, { priority: 'visible' })
    await vi.advanceTimersByTimeAsync(5)
    expect(deepAsked(w, 'ROW')).toBe(1)
    stop()
    const w2 = world()
    await ready(w2)
    const stop2 = w2.net.start(w2.shown, {})
    await vi.advanceTimersByTimeAsync(10)
    w2.net.deepPrime(w2.row, { priority: 'grid', want: true })
    await vi.advanceTimersByTimeAsync(5)
    expect(deepAsked(w2, 'ROW')).toBe(1)
    stop2()
  })
  it('Y4 a hidden pane first answer holds nothing', async () => {
    const w = world()
    await ready(w)
    const stop = w.net.start(w.shown, { hidden: true })
    await vi.advanceTimersByTimeAsync(10)
    w.net.deepPrime(w.row, { priority: 'grid' })
    await vi.advanceTimersByTimeAsync(5)
    expect(deepAsked(w, 'ROW')).toBe(1)
    stop()
  })
})
