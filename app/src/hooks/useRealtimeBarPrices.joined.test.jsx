// ⭐ (2026-12-30: before the open the price in a new chart's header came 0.5-1.1 s after the switch) THE HEADER HAS THE CURRENT PRICE WITH ITS
// CHART: the chart's own pairs, on the live stream before the press, bring the same one (lib/barsStreamManager `onPrice`):
//   H1 (red first) the switch's own render ends with it, and the time it came
//   H2 one that came long ago leaves the word to the quote (pickFreshPrice), as before
//   H3 (red first) it moves with the chart's candle until the header's own pair is on; the closed minutes that pair starts with never
//      roll it back; its running candle always has the word, whatever the minute told
//   H4 a hidden board renders nothing for it, and has it when it is shown
//   H5 `uct.liveSoon` off: as before
//   H6 (red first) the real pool: a typed ticker's header has its price at the switch, with no request of its own
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import * as pool from '../lib/barsStreamManager'
import { LIVE_SOON_KEY, __resetLiveSoonForTests } from '../data/barStore/liveSoonSwitch'

const NOW = Date.UTC(2026, 11, 30, 13, 0, 30), MIN = NOW - 30_000
let subs = [], known = {}, real = false
vi.mock('../lib/barsStreamManager', async (original) => {
  const m = await original()
  return { ...m, subscribe: (sym, tf, cbs) => {
    if (real) return m.subscribe(sym, tf, cbs)
    subs.push({ sym, tf, ...cbs })
    if (known[sym]) cbs.onPrice?.(...known[sym])
    return () => {}
  } }
})
const board = vi.hoisted(() => ({ layer: null }))
vi.mock('../components/chart/boardVisibility', async (original) => ({ ...(await original()), useLayerBoard: () => board.layer, boardHiddenNow: (l) => l?.state === 'hidden' }))
const { default: useRealtimeBarPrices, BAR_TICK_FRESH_MS, pickFreshPrice } = await import('./useRealtimeBarPrices')
beforeEach(() => { subs = []; known = {}; real = false; board.layer = null; localStorage.removeItem(LIVE_SOON_KEY); __resetLiveSoonForTests(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers(); localStorage.removeItem(LIVE_SOON_KEY); __resetLiveSoonForTests() })
const frame = () => act(() => new Promise((r) => requestAnimationFrame(() => r())))

describe('the price in a new chart\'s header', () => {
  it('H1 (red first) is there with the switch', () => {
    const { result, rerender } = renderHook(({ s }) => useRealtimeBarPrices([s]), { initialProps: { s: 'SPY' } })
    known.BA = [{ t: MIN, c: 214.3 }, NOW - 800]
    rerender({ s: 'BA' })
    expect(result.current.BA).toEqual({ price: 214.3, ts: NOW - 800 })
  })
  it('H2 one that came long ago: the quote', () => {
    known.BA = [{ t: MIN, c: 214.3 }, NOW - BAR_TICK_FRESH_MS]
    const { result } = renderHook(() => useRealtimeBarPrices(['BA']))
    expect(pickFreshPrice(result.current.BA, { price: 215 }, NOW)).toBe(215)
  })
  it('H3 (red first) it moves with the chart until its own pair is on, and that pair\'s closed minutes never roll it back', async () => {
    known.BA = [{ t: MIN, c: 214.3 }, NOW - 10]
    const { result } = renderHook(() => useRealtimeBarPrices(['BA'])), price = () => result.current.BA.price
    act(() => subs[0].onPrice({ t: MIN, c: 214.4 }, NOW)); await frame()
    expect(price()).toBe(214.4)
    for (let m = 15; m > 0; m--) subs[0].onBar({ bar: { t: MIN - m * 60_000, c: 210 + m, final: true } })
    await frame()
    expect(price()).toBe(214.4)
    act(() => subs[0].onPrice({ t: MIN + 300_000, c: 214.45 }, NOW)); await frame()      // (a clock five minutes ahead)
    subs[0].onBar({ bar: { t: MIN, c: 214.5 } }); await frame()
    expect(price()).toBe(214.5)
  })
  it('H4 a hidden board: nothing until it is shown', () => {
    let show = null
    board.layer = { state: 'hidden', subscribe: (fn) => { show = fn; return () => {} } }
    known.BA = [{ t: MIN, c: 214.3 }, NOW - 10]
    const { result } = renderHook(() => useRealtimeBarPrices(['BA']))
    expect(result.current).toEqual({})
    act(() => { board.layer.state = 'visible'; show() })
    expect(result.current.BA.price).toBe(214.3)
  })
  it('H5 `uct.liveSoon` off: as before', () => {
    localStorage.setItem(LIVE_SOON_KEY, '0'); __resetLiveSoonForTests()
    known.BA = [{ t: MIN, c: 214.3 }, NOW - 10]
    const { result } = renderHook(() => useRealtimeBarPrices(['BA']))
    expect([subs.map((s) => 'onPrice' in s), result.current]).toEqual([[false], {}])
  })
  it('H6 (red first) the real pool: at the switch, with no request of its own', async () => {
    real = true; vi.useRealTimers()
    const es = [], plain = globalThis.EventSource
    globalThis.EventSource = class { constructor(url) { Object.assign(this, { url, on: {} }); es.push(this) } addEventListener(t, fn) { (this.on[t] ||= []).push(fn) } close() { this.closed = true } }
    try {
      const off = pool.subscribe('BA', '5', { soon: true, early: true })
      await vi.waitFor(() => expect(es.length).toBe(1))
      es[0].onopen()
      const t = Math.floor(Date.now() / 300_000) * 300_000
      es[0].on.bar.forEach((fn) => fn({ data: JSON.stringify({ sym: 'BA', tf: '5', rev: Date.now(), bar: { t, o: 214, h: 215, l: 213, c: 214.3, v: 9 } }) }))
      const { result, unmount } = renderHook(() => useRealtimeBarPrices(['BA']))
      expect([result.current.BA?.price, es.length]).toEqual([214.3, 1])
      unmount(); off()
    } finally { pool._resetForTests(); globalThis.EventSource = plain }
  })
})
