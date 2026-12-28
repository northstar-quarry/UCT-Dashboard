// (2026-12-28, review of #6669, finding 1; press design B item 6, switch `uct.press.afterPaint`) AFTER A CHART'S SYMBOL CHANGES, ITS
// HEADER AND THE CHART STILL HEAR THE REST PRICE STORE. The watch moves to the new ticker after the frame (lib/liveQuote
// createQuoteWatch), new before old. It handed the store the same function twice, the store keeps a Set, and the old
// registration's release removed it for both: the 2 s poll, the pushed list prices and the boot seed reached neither again. With the
// stream ticking nothing showed it; with the market closed, on a thin name before the open or with the stream down, the header's
// day gain and the chart's Pre / Post tag stayed empty or stood still.
//   R0 control: before any move both hear it
//   R1 (red first) the header's reader, after one move and after two
//   R2 (red first) the chart's reader, told ONCE a publish; after the unmount, not at all
//   R3 control: the switch off
//   R4 (red first) what the member sees: the real day gain in the header fills in from the poll's answer
// ⛔ hooks/livePriceStore is the REAL module here (a mock of its listeners is what let this through); only the stream is a stand-in,
// keyed by id as the real one, and it never publishes.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, render, act } from '@testing-library/react'

const S = vi.hoisted(() => {
  localStorage.setItem('uct.press.afterPaint', '1')   // (useHeaderQuote picks its hook when the module loads)
  return { subs: new Map(), n: 0, snap: { prices: {}, staleSymbols: new Set(), connected: true } }
})
vi.mock('../lib/priceStreamManager', () => ({
  subscribe: (_list, fn) => { const id = ++S.n; S.subs.set(id, fn); return () => { S.subs.delete(id) } },
  getSnapshot: () => S.snap,
}))
vi.mock('./useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: (a, b) => a?.price ?? b?.price ?? null }))
vi.mock('../pages/charts/WorkspaceContext', () => ({ useWorkspace: () => ({ chartsTheme: 'dark' }) }))

import useHeaderQuote, { useQuietHeaderQuote } from './useHeaderQuote'
import useQuietRealtimePrices from './useQuietRealtimePrices'
import ChartDayGain from '../pages/charts/widgets/ChartDayGain'
import * as rest from './livePriceStore'
import { __setPressSwitchForTests } from '../components/chart/pressSwitches'
import { __resetLiveQuoteForTests } from '../lib/liveQuote'

let frames = []
const runFrames = () => act(async () => { const q = frames; frames = []; for (const cb of q) if (cb) cb(0); await new Promise((r) => setTimeout(r, 0)) })
const publish = (rows) => act(() => { rest.seedPrices(rows) })

beforeEach(() => {
  rest.__resetForTest()
  __resetLiveQuoteForTests()
  __setPressSwitchForTests('afterPaint', true)
  S.subs.clear()
  frames = []
  vi.stubGlobal('fetch', () => new Promise(() => {}))   // the poll never answers: the store is published to below
  vi.stubGlobal('requestAnimationFrame', (cb) => { frames.push(cb); return frames.length })
  vi.stubGlobal('cancelAnimationFrame', (id) => { frames[id - 1] = null })
})
afterEach(() => { rest.__resetForTest(); vi.unstubAllGlobals(); __setPressSwitchForTests('afterPaint', null) })

const header = (s) => renderHook(({ s }) => useHeaderQuote(s), { initialProps: { s } })
const chart = (s, ticks) => {
  const opts = { onTickRef: { current: () => ticks.push(1) }, renderKey: () => '' }
  return renderHook(({ s }) => useQuietRealtimePrices([s], opts), { initialProps: { s } })
}

describe('the REST price store after a symbol change', () => {
  it('R0 CONTROL: before any move the header and the chart hear it', () => {
    expect(useHeaderQuote, 'NON-VACUITY: the header runs the hook of the switch').toBe(useQuietHeaderQuote)
    const ticks = []
    const h = header('AAA')
    const c = chart('AAA', ticks)
    publish({ AAA: { price: 1, change_pct: 1 } })
    expect([h.result.current?.price, ticks.length]).toEqual([1, 1])
    h.unmount(); c.unmount()
  })

  it('R1 (red first) the header still hears it, after one symbol change and after two', async () => {
    const h = header('AAA')
    h.rerender({ s: 'BBB' })
    await runFrames()
    publish({ BBB: { price: 2, change_pct: 2 } })
    expect(h.result.current?.price, "the poll's answer for the new symbol never reached the header").toBe(2)
    h.rerender({ s: 'CCC' })
    await runFrames()
    publish({ CCC: { price: 3, change_pct: 3 } })
    expect(h.result.current?.price).toBe(3)
    h.unmount()
  })

  it('R2 (red first) the chart still hears it, once a publish; after the unmount not at all', async () => {
    const ticks = []
    const c = chart('AAA', ticks)
    for (const [i, s] of ['BBB', 'CCC'].entries()) {
      c.rerender({ s })
      await runFrames()
      const was = ticks.length
      publish({ [s]: { price: 2 + i, change_pct: 2 } })
      expect(ticks.length - was, `${s}: a publish of the poll store reaches the chart once`).toBe(1)
    }
    c.unmount()
    const was = ticks.length
    publish({ ZZZ: { price: 9, change_pct: 2 } })   // (any symbol's publish tells every listener)
    expect(ticks.length - was, 'a reader that is gone was told').toBe(0)
  })

  it('R3 CONTROL, the switch off: the chart hears it after a symbol change', async () => {
    __setPressSwitchForTests('afterPaint', false)
    const ticks = []
    const c = chart('AAA', ticks)
    c.rerender({ s: 'BBB' })
    await runFrames()
    publish({ BBB: { price: 2, change_pct: 2 } })
    expect(ticks.length).toBe(1)
    c.unmount()
  })

  it("R4 (red first) the header's day gain fills in from the poll's answer after a symbol change, the stream silent", async () => {
    const view = render(<ChartDayGain sym="AAA" />)
    publish({ AAA: { price: 10, change: 0.25, change_pct: 2.5 } })
    expect(view.container.textContent, 'CONTROL').toContain('+0.25 (+2.50%)')
    view.rerender(<ChartDayGain sym="BBB" />)
    await runFrames()
    expect(view.container.textContent, 'SCENE: nothing is known of the new symbol yet').not.toContain('%')
    publish({ BBB: { price: 20, change: -0.6, change_pct: -2.91 } })
    expect(view.container.textContent, 'the day gain stayed empty').toContain('-0.60 (-2.91%)')
    view.unmount()
  })
})
