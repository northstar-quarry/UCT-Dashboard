// (2027-01-02, `uct.press.replayDay`) THE HOOK IN A DATE REPLAY. The front chart holds the step bar and says so (StockChart replayMeta: `mode`);
// the hidden one never does. Both are cut at the day the step bar shows, which moves while the day the bars were loaded to stands.
//   Q1 a standing replay: the press shows the prepared chart
//   Q2 the step bar moved on, the hidden chart not yet: 'cutoff', the full redraw; once it has drawn that day: shown
//   Q3 playing, or the key at '0': the full redraw
//   Q4 in a replay the whole array proves the bars: 700 newest rows drawn and 1,300 older ones joined since is no proof (the day shown
//      may lie in them). CONTROL: outside a replay it is, as before
//   Q5 what is asked ahead of the press (chart/flipReady) answers the same, and no swap in the press's own task
//   Q6 a step left the hidden chart's newest candle nearer the edge: framed at the pin right after its report, and then shown
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { __setPressSamePictureForTests, __setPressSamePictureWideForTests, __setPressReplayDayForTests } from './pressSwitch'

// (the rules by whole array alone: what chart/samePicture says after them is in its own tests)
__setPressSamePictureForTests(false); __setPressSamePictureWideForTests(false)

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { fn(); return () => false } }))
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: () => 0, deepPending: () => true, lakePending: () => true }))

const { useDoubleBuffer, __setDoubleBufferBarsSourceForTests } = await import('./useDoubleBuffer')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')
const fr = await import('./flipReady')

const DAY = 86_400
const bar = (i) => Object.freeze({ t: 1_500_000_000 + i * DAY, o: 10 + (i % 7), h: 12 + (i % 7), l: 9 + (i % 7), c: 11 + (i % 7), v: 100 + i })
const rows = (from, to) => Object.freeze(Array.from({ length: to - from }, (_, i) => bar(from + i)))
const LOAD = '2026-03-20', A = '2026-03-02', B = '2026-03-03'
const store = {}
const settings = { look: 1 }
const MEMBER = {}, SCOPE = {}
const meta = (replay, toRight = -8, width = 160) => ({ frame: { fromRight: toRight + width, toRight, locked: false, lock: null }, activeRange: null, priceAuto: true, replay,
  plotWidthPx: 1000, pinReserve: 0, rows: 5000, replayLock: null })
const STANDS = { can: true, mode: true, playing: false }
const NONE = { can: false, mode: false, playing: false }
let panes, writes
const base = (o = {}) => ({ eligible: true, sym: 'AAA', tf: 'D', settings, cutoff: LOAD, shown: A, scope: SCOPE, member: MEMBER, parentVis: null, panes: () => panes, layerEls: () => [], ...o })
const rep = (h, i, sym, o = {}) => act(() => { h.result.current.reporters[i]({ sym, tf: 'D', ext: false, bars: store[sym], cutoff: LOAD, shown: A, ...o }) })
const idle = async (ms = 400) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const why = () => db.doubleBufferStats().why

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('requestIdleCallback', undefined)
  for (const s of ['AAA', 'BBB', 'CCC']) store[s] = rows(0, 2000)
  const byKey = new Map(['AAA', 'BBB', 'CCC'].map((s) => [chartKeyFor({ sym: s, resolvedTf: 'D', showExtended: false, replayCutoff: LOAD, hasOverride: false }), s]))
  __setDoubleBufferBarsSourceForTests((k) => (byKey.has(k) ? store[byKey.get(k)] : null))
  writes = []
  panes = [0, 1].map((i) => {
    const p = { m: meta(i ? NONE : STANDS), focus: () => {} }
    p.getDateMeta = () => p.m
    p.viewDo = (op, f) => { if (op === 'restoreView') { writes.push(i); p.m = { ...p.m, frame: { ...p.m.frame, fromRight: f.fromRight, toRight: f.toRight } } } }
    return p
  })
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__resetDoubleBufferStatsForTests(); db.__resetRetargetLaneForTests()
  nf.publishScanNeighbors('AAA', ['BBB', 'CCC'], [])
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null); __setPressReplayDayForTests(null) })

/** AAA shown, BBB prepared and reported (`o`: what the props and both reports say). */
async function ready(o = {}, r = {}) {
  const h = renderHook((p) => useDoubleBuffer(p), { initialProps: base(o) })
  rep(h, 0, 'AAA', r)
  await idle()
  expect(h.result.current.syms, 'NON-VACUITY: the next row is prepared in a replay too').toEqual(['AAA', 'BBB'])
  rep(h, 1, 'BBB', r)
  await idle(1500)
  return h
}

describe('useDoubleBuffer: a ticker press in a date replay', () => {
  it('Q1 the replay stands at the day both charts show: the prepared chart', async () => {
    const h = await ready()
    h.rerender(base({ sym: 'BBB' }))
    expect(why()).toEqual({ flip: 1 })
    expect(h.result.current.front).toBe(1)
  })

  it('Q2 the step bar moved on: not before the hidden chart shows that day too', async () => {
    const h = await ready()
    h.rerender(base({ shown: B }))
    rep(h, 0, 'AAA', { shown: B })                       // the front drew the step; the hidden chart still shows the day before
    h.rerender(base({ shown: B, sym: 'BBB' }))
    expect(why()).toEqual({ cutoff: 1 })
    expect(h.result.current.front).toBe(0)
  })
  it('Q2b ...and it does: shown', async () => {
    const h = await ready()
    h.rerender(base({ shown: B }))
    rep(h, 0, 'AAA', { shown: B })
    rep(h, 1, 'BBB', { shown: B })
    await idle()
    h.rerender(base({ shown: B, sym: 'BBB' }))
    expect(why()).toEqual({ flip: 1 })
    expect(h.result.current.front).toBe(1)
  })

  it.each([
    ['playing', () => { panes[0].m = { ...panes[0].m, replay: { ...STANDS, playing: true } } }],
    ['the key at 0', () => { __setPressReplayDayForTests(false) }],
  ])('Q3 %s: the full redraw', async (_, set) => {
    const h = await ready()
    set()
    h.rerender(base({ sym: 'BBB' }))
    expect(why()).toEqual({ replay: 1 })
    expect(h.result.current.front).toBe(0)
  })

  it('Q4 older rows joined since the hidden chart drew: no proof in a replay; CONTROL without one it is', async () => {
    const joined = async (o, r) => {
      store.BBB = rows(1300, 2000)
      const h = await ready(o, r)
      store.BBB = Object.freeze([...rows(0, 1300), ...rows(1300, 2000)])
      h.rerender(base({ ...o, sym: 'BBB' }))
      return h
    }
    const h = await joined()
    expect(why()).toEqual({ stale: 1 })
    expect(h.result.current.front).toBe(0)
    h.unmount()
    db.__resetDoubleBufferStatsForTests(); db.__resetRetargetLaneForTests(); nf.__resetScanForTests(); nf.publishScanNeighbors('AAA', ['BBB', 'CCC'], [])
    panes[0].m = meta(NONE)
    await joined({ cutoff: null, shown: null }, { cutoff: null, shown: null })
    expect(why()).toEqual({ flip: 1 })
  })

  it('Q5 the questions ahead of the press agree with it', async () => {
    const h = await ready()
    expect(fr.flipReadyFor(MEMBER, 'BBB')).toBe(true)
    expect(fr.flipSwapCan(MEMBER, 'BBB'), 'the step bar moves from one chart to the other: React\'s own commit').toBe(false)
    h.rerender(base({ shown: B }))
    rep(h, 0, 'AAA', { shown: B })
    expect(fr.flipReadyFor(MEMBER, 'BBB')).toBe(false)
    rep(h, 1, 'BBB', { shown: B })
    await idle()
    expect(fr.flipReadyFor(MEMBER, 'BBB')).toBe(true)
  })

  it('Q6 a step leaves the newest candle one nearer the edge: the hidden chart is pinned again after its report, then shown', async () => {
    const h = await ready()
    h.rerender(base({ shown: B }))
    for (const p of panes) p.m = { ...p.m, frame: { ...p.m.frame, fromRight: 153, toRight: -7 } }   // (StockChart keeps the view over a step)
    writes.length = 0
    rep(h, 0, 'AAA', { shown: B })
    rep(h, 1, 'BBB', { shown: B })
    await idle(0)
    expect(writes).toEqual([1])
    expect(panes[1].m.frame.toRight).toBeCloseTo(-8, 6)
    expect(panes[0].m.frame.toRight, 'the chart on screen is never moved').toBe(-7)
    h.rerender(base({ shown: B, sym: 'BBB' }))
    expect(why()).toEqual({ flip: 1 })
  })
})
