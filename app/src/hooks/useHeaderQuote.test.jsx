// (2026-12-28, press design B, item 6, switch `uct.press.afterPaint`) A press changes the ticker a chart and its header read:
// what the move costs (the page's union of tickers rebuilt in both price stores, the poll) leaves the press's task, and a layer
// shown by a flip costs the header nothing unless ITS quote moved.
//   Q1 (red first) a new symbol: the commit reads its quote and registers nothing; the frame after it does, new before old
//   Q2 the same for the chart's own reader (useQuietRealtimePrices); with the switch off it registers in the commit
//   Q3 a publish while the move waits reaches the new symbol's reader; a store that moved meanwhile is told once at the move,
//      one that did not is not
//   Q4 back to the old symbol before the frame: nothing is registered or released
//   Q5 an unmount ends everything at once, a waiting move included; a hidden document moves in the commit
//   Q6 (red first) a layer hidden and shown: no ticker leaves or enters the union, and with only OTHER symbols published
//      meanwhile the header does not render (the ordinary hook does both: the control)
//   Q7 its own quote moved while hidden: no render while hidden, and the show renders it in its own task
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

vi.hoisted(() => { localStorage.setItem('uct.press.afterPaint', '1') })   // (useHeaderQuote picks its hook when the module loads)
const reg = vi.hoisted(() => ({ live: new Map(), stream: new Map(), snap: {}, subs: new Set(), ssnap: null, ssubs: new Set(), log: [], minLive: Infinity }))
const bump = (m, name, list, d) => {
  for (const t of list) { const n = (m.get(t) || 0) + d; if (n > 0) m.set(t, n); else m.delete(t); reg.log.push(`${name}${d > 0 ? '+' : '-'}${t}`) }
  if (name === 'live') reg.minLive = Math.min(reg.minLive, m.size)
}
vi.mock('./livePriceStore', () => ({
  registerTickers: (list) => { bump(reg.live, 'live', list, 1); return () => bump(reg.live, 'live', list, -1) },
  subscribe: (fn) => { reg.subs.add(fn); return () => reg.subs.delete(fn) },
  getSnapshot: () => reg.snap,
  pollNow: () => {},
}))
vi.mock('../lib/priceStreamManager', () => ({
  subscribe: (list, fn) => { bump(reg.stream, 'stream', list, 1); reg.ssubs.add(fn); return () => { bump(reg.stream, 'stream', list, -1); reg.ssubs.delete(fn) } },
  getSnapshot: () => reg.ssnap,
}))

import useHeaderQuote, { useQuietHeaderQuote } from './useHeaderQuote'
import useQuietRealtimePrices from './useQuietRealtimePrices'
import useRealtimePrices from './useRealtimePrices'
import { BoardVisibilityContext, createBoardVisibility } from '../components/chart/boardVisibility'
import { __setPressSwitchForTests } from '../components/chart/pressSwitch'
import { __resetLiveQuoteForTests } from '../lib/liveQuote'

let frames = []
const runFrames = () => act(async () => { const q = frames; frames = []; for (const cb of q) if (cb) cb(0); await new Promise((r) => setTimeout(r, 0)) })
const setHidden = (v) => Object.defineProperty(document, 'hidden', { configurable: true, get: () => v })
const rest = (rows) => { reg.snap = { ...reg.snap, ...rows }; for (const f of [...reg.subs]) f() }
const stream = (rows) => { reg.ssnap = { ...reg.ssnap, prices: { ...reg.ssnap.prices, ...rows } }; for (const f of [...reg.ssubs]) f() }

beforeEach(() => {
  __setPressSwitchForTests('afterPaint', true)
  __resetLiveQuoteForTests()
  reg.live.clear(); reg.stream.clear(); reg.subs.clear(); reg.ssubs.clear()
  reg.snap = { AAA: { price: 1, change_pct: 1 }, BBB: { price: 2, change_pct: 2 }, CCC: { price: 3, change_pct: 3 } }
  reg.ssnap = { prices: {}, staleSymbols: new Set(), connected: true }
  reg.log.length = 0; reg.minLive = Infinity
  setHidden(false)
  frames = []
  vi.stubGlobal('requestAnimationFrame', (cb) => { frames.push(cb); return frames.length })
  vi.stubGlobal('cancelAnimationFrame', (id) => { frames[id - 1] = null })
})
afterEach(() => { vi.unstubAllGlobals(); delete document.hidden; __setPressSwitchForTests('afterPaint', null) })

const header = (sym) => renderHook(({ s }) => useHeaderQuote(s), { initialProps: { s: sym } })

describe('a press changes the symbol', () => {
  it('Q1 (red first) the commit reads the new quote and registers nothing; the frame after it registers it, before the old one goes', async () => {
    const view = header('AAA')
    expect([...reg.live.keys()], 'the first symbol is registered at once').toEqual(['AAA'])
    expect([...reg.stream.keys()]).toEqual(['AAA'])
    reg.log.length = 0; reg.minLive = Infinity
    view.rerender({ s: 'BBB' })
    expect(view.result.current?.price, 'the press shows the new quote').toBe(2)
    expect(reg.log, 'the press registered or released a ticker').toEqual([])
    await runFrames()
    expect(reg.log).toEqual(['live+BBB', 'stream+BBB', 'stream-AAA', 'live-AAA'])
    expect(reg.minLive, 'the union emptied between the two (the poll store forgets its prices then)').toBeGreaterThan(0)
    view.unmount()
  })

  it('Q2 the same for the chart itself; with the switch off, in the commit as before', async () => {
    const opts = { onTickRef: { current: null }, renderKey: () => '' }
    const on = renderHook(({ s }) => useQuietRealtimePrices([s], opts), { initialProps: { s: 'AAA' } })
    reg.log.length = 0
    on.rerender({ s: 'BBB' })
    expect(on.result.current.prices.BBB?.price).toBe(2)
    expect(reg.log).toEqual([])
    await runFrames()
    expect([...reg.live.keys()]).toEqual(['BBB'])
    on.unmount()
    __setPressSwitchForTests('afterPaint', false)
    const offHook = renderHook(({ s }) => useQuietRealtimePrices([s], opts), { initialProps: { s: 'AAA' } })
    reg.log.length = 0
    offHook.rerender({ s: 'BBB' })
    expect(reg.log).toEqual(['stream-AAA', 'live-AAA', 'live+BBB', 'stream+BBB'])
    offHook.unmount()
  })

  it('Q3 a publish while the move waits reaches the new reader; a store that moved meanwhile is told once at the move', async () => {
    const ticks = []
    const opts = { onTickRef: { current: () => ticks.push(1) }, renderKey: () => '' }
    const view = renderHook(({ s }) => useQuietRealtimePrices([s], opts), { initialProps: { s: 'AAA' } })
    view.rerender({ s: 'BBB' })
    act(() => { stream({ BBB: { price: 2.5 } }) })
    expect(ticks.length, 'the publish was lost while the move waited').toBe(1)
    await runFrames()
    expect(ticks.length, 'the move did not tell a store that moved').toBe(2)
    // nothing moved: the move tells nobody
    view.rerender({ s: 'CCC' })
    await runFrames()
    expect(ticks.length).toBe(2)
    view.unmount()
  })

  it('Q4 back to the old symbol before the frame: nothing is registered or released', async () => {
    const view = header('AAA')
    reg.log.length = 0
    view.rerender({ s: 'BBB' })
    view.rerender({ s: 'AAA' })
    await runFrames()
    expect(reg.log).toEqual([])
    expect(view.result.current?.price).toBe(1)
    act(() => { rest({ AAA: { price: 1.1 } }) })
    expect(view.result.current?.price, 'the reader stopped hearing its symbol').toBe(1.1)
    view.unmount()
  })

  it('Q5 an unmount ends everything at once, a waiting move included; a hidden document moves in the commit', async () => {
    const view = header('AAA')
    view.rerender({ s: 'BBB' })
    view.unmount()
    expect([...reg.live.keys(), ...reg.stream.keys()]).toEqual([])
    await runFrames()
    expect([...reg.live.keys(), ...reg.stream.keys()], 'a move ran after the unmount').toEqual([])
    expect(reg.subs.size + reg.ssubs.size).toBe(0)
    const v2 = header('AAA')
    setHidden(true)
    v2.rerender({ s: 'BBB' })
    expect([...reg.live.keys()]).toEqual(['BBB'])
    v2.unmount()
    expect([...reg.live.keys(), ...reg.stream.keys()]).toEqual([])
  })
})

describe('a layer a flip hides and shows', () => {
  const mount = (hook) => {
    const vis = createBoardVisibility({ layer: true })
    let renders = 0
    const view = renderHook(() => { renders++; return hook() }, {
      wrapper: ({ children }) => <BoardVisibilityContext.Provider value={vis}>{children}</BoardVisibilityContext.Provider>,
    })
    return { vis, view, renders: () => renders }
  }

  it("Q6 (red first) no ticker leaves or enters the union, and another symbol's publish renders nothing at the show", () => {
    const m = mount(() => useQuietHeaderQuote('AAA'))
    reg.log.length = 0
    act(() => { m.vis.set('hidden') })
    const before = m.renders()
    act(() => { stream({ ZZZ: { price: 9 } }) })
    act(() => { m.vis.set('visible') })
    expect(reg.log, 'the flip rebuilt the union').toEqual([])
    expect(m.renders() - before, 'the show rendered the header for another symbol').toBe(0)
    m.view.unmount()
    // CONTROL: the ordinary hook does both
    const c = mount(() => useRealtimePrices(['AAA']))
    reg.log.length = 0
    act(() => { c.vis.set('hidden') })
    const was = c.renders()
    act(() => { stream({ ZZZ: { price: 10 } }) })
    act(() => { c.vis.set('visible') })
    expect(reg.log).toEqual(['live-AAA', 'live+AAA'])
    expect(c.renders() - was).toBeGreaterThan(0)
    c.view.unmount()
  })

  it('Q7 its own quote moved while hidden: nothing rendered until the show, which renders it in its own task', () => {
    const m = mount(() => useQuietHeaderQuote('AAA'))
    act(() => { m.vis.set('hidden') })
    const before = m.renders()
    act(() => { stream({ AAA: { price: 1.5 } }) })
    expect(m.renders() - before, 'a hidden layer was rendered by a publish').toBe(0)
    expect(m.view.result.current?.price).toBe(1)
    act(() => { m.vis.set('visible') })
    expect(m.view.result.current?.price, 'the show was stale').toBe(1.5)
    m.view.unmount()
  })
})
