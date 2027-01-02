// (2026-12-31, the live page, NVDA 60m after hours: the stream's 134.85 came 7 ms before the click, and the chart stood at 134.8597 until the
// next trade was told, 0.8 s later) A PRICE A RENDER ONLY READ IS NOT DRAWN. The hook notes in render which forming candle it holds, and an
// effect draws it. React also runs a render it then throws away with its effects (a state set to what it was: "may render once more before
// bailing out"). The candle noted there was never drawn, and the channel said of it from then on: that one I have.
//   RD1 (red before) such a render between the stream's first candle and the swap: the first picture has the price
//   RD2 (red before) on a chart on screen, between the candle and the frame its drawing waits for: drawn in that frame
//   RD3 (red before) a render React has put aside (a hidden chart's, for a press) is no drawing either
//   RD4 CONTROL what is drawn is drawn once: by a render that is kept, or by the channel; a swap with nothing new draws nothing again
//   RD5 another ticker in the same chart starts afresh
// The real hook, store and React; the paint is a log. All prices are synthetic.
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import { startTransition, use, useEffect, useState } from 'react'
import { renderHook, act } from '@testing-library/react'
import { pinWallClock } from '../../testing/pinnedWallClock'
import { getBarStore, _resetBarStoreForTests } from '../../data/barStore/index'
import { keyOf } from '../../data/barStore/types'
import { memClear } from '../../utils/barsMemCache'
import { BoardVisibilityContext, createBoardVisibility } from './boardVisibility'
import { __resetLiveSoonForTests } from '../../data/barStore/liveSoonSwitch'

const { useBarSnapshotBars } = await import('./useBarSnapshotBars')

const clock = pinWallClock('2026-09-22T17:22:30Z')   // Tue 13:22:30 ET: the 13:20 candle is forming
afterAll(() => clock.restore())
const et = (h, m) => Math.floor(Date.UTC(2026, 8, 22, h + 4, m) / 1000)
const NOW = et(13, 22) * 1000 + 30_000
const CLOSED = []
for (let t = et(9, 30); t <= et(13, 15); t += 300) CLOSED.push({ t, o: 10, h: 11, l: 9, c: 10.5, v: 100 })
const dispatch = (sym, action) => { const st = getBarStore(), key = keyOf({ sym, tf: '5' }); st.registry.dispatch(key, { key, gen: st.getSnapshot(key).gen, ...action }) }
const answer = ({ c, v }, sym = 'SIMX') => dispatch(sym, { type: 'rest-full', payload: {
  ticker: sym, tf: '5', contract: 1, grid: 'session', session: 'rth', cache_key: `b1:${sym}:5:session`, series_rev: 1, history_rev: 7,
  tail_status: 'verified', verified_through: et(13, 21), bars: CLOSED.map((b) => ({ ...b })), developing: { t: et(13, 20), o: 10, h: 11, l: 9, c, v, rev: NOW - 10_000 } } })
const push = ({ c, v }, rev = NOW, sym = 'SIMX') => dispatch(sym, { type: 'push-bar', event: { sym, bar: { t: et(13, 20) * 1000, o: 10, h: 11.5, l: 9, c, v }, rev } })
const ref = (v = null) => ({ current: v }), NEVER = new Promise(() => {})

beforeEach(() => {
  _resetBarStoreForTests(); memClear(); localStorage.clear(); __resetLiveSoonForTests()
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame'] })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear(); __resetLiveSoonForTests() })

/** A chart (in a double buffer's layer) that has drawn the first answer (10.5). `n`: its renders and its commits. */
function chart() {
  const vis = createBoardVisibility({ layer: true, current: true }), painted = [], devRef = ref(), n = { renders: 0, commits: 0 }, api = {}
  const p = {
    sym: 'SIMX', resolvedTf: '5', _barsTf: '5', _econId: null, showExtended: false, isIntraday: true, breadthSeries: false, replayCutoff: null,
    compareSymbol: null, backgroundWarm: false, deepWarm: false, barsOverride: null, barsOverridePending: false, _liveSane: () => true, _gridQ: '',
    instFetcher: vi.fn(), _pinnedFull: false, _overlayActive: false, barCount: 600, _intradayDeepArmed: false, _setIntradayDeepArmed: () => {},
    axisWidthRatchetRef: ref(0), barsMutateRef: ref(), _timingIdRef: ref(), activeTfRef: ref('5'), _onScreenSrcRef: ref(), tfSwitchHoldRef: ref(false),
    provisionalStaleRef: ref(false), _developingBarISO: () => null, _effLivePrice: () => null, _intradayDeepBackfillEnabled: () => false,
    _intradaySmoothSwitchEnabled: () => false, _storeDevRef: devRef, _storeDevPaintRef: ref(() => painted.push(devRef.current)),
  }
  answer({ c: 10.5, v: 100 })
  const view = renderHook(() => {
    n.renders++
    const [s, set] = useState(0)
    useEffect(() => { n.commits++ })
    api.set = set
    const out = useBarSnapshotBars(p)
    if (s === 'waits') use(NEVER)
    return out
  }, { wrapper: ({ children }) => <BoardVisibilityContext.Provider value={vis}>{children}</BoardVisibilityContext.Provider> })
  expect(painted.at(-1), 'NON-VACUITY: it has painted its forming candle').toMatchObject({ c: 10.5 })
  return { vis, view, painted, n, api, p }
}
/** A render React runs and throws away: the chart's own state is set to what it already is, right after a real change of it. */
function thrownAway(x) {
  const { renders, commits } = x.n
  act(() => { x.api.set(1) })
  expect([x.n.renders - renders, x.n.commits - commits], 'NON-VACUITY: it rendered, and nothing of it was kept').toEqual([1, 0])
}
const real = (x) => act(() => { x.api.set(1) })
const hide = (x) => act(() => { x.vis.set('hidden') })
function show(x, proof) {
  let at = null
  act(() => { x.vis.showsCurrent = proof; try { x.vis.set('visible') } finally { x.vis.showsCurrent = false } at = x.painted.at(-1) })
  return at
}
const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve() })

describe('a price a render only read', () => {
  it.each([['tail'], [true], ['picture'], [false]])('RD1 (red before) read by a hidden chart, then the swap (%s)', async (proof) => {
    const x = chart()
    hide(x)
    real(x)
    push({ c: 11.1, v: 200 })
    await settle()
    expect(x.painted.at(-1), 'NON-VACUITY: a hidden chart paints nothing').toMatchObject({ c: 10.5 })
    thrownAway(x)
    expect(x.painted.at(-1), 'NON-VACUITY: nor does that render').toMatchObject({ c: 10.5 })
    expect(show(x, proof)).toMatchObject({ t: et(13, 20), c: 11.1, v: 200 })
    x.view.unmount()
  })

  it('RD2 (red before) read by a chart on screen, before the frame its drawing waits for', async () => {
    const x = chart()
    real(x)
    push({ c: 11.1, v: 200 })
    await settle()
    expect(x.painted.at(-1), 'NON-VACUITY: the channel draws').toMatchObject({ c: 11.1 })
    push({ c: 11.2, v: 210 }, NOW + 1)                                  // (the same moment: at most one drawing per 8 ms, the next frame has it)
    await settle()
    expect(x.painted.at(-1), 'NON-VACUITY: it waits for the frame').toMatchObject({ c: 11.1 })
    thrownAway(x)
    await act(async () => { await vi.advanceTimersByTimeAsync(20) })
    expect(x.painted.at(-1)).toMatchObject({ c: 11.2, v: 210 })
    x.view.unmount()
  })

  it.each([['tail'], [true], [false]])('RD3 (red before) read by a render React has put aside, then the swap (%s)', async (proof) => {
    const x = chart()
    hide(x)
    push({ c: 11.1, v: 200 })
    await settle()
    const { renders, commits } = x.n
    act(() => { startTransition(() => { x.api.set('waits') }) })
    expect(x.n.renders, 'NON-VACUITY: it rendered').toBeGreaterThan(renders)
    expect(x.n.commits, 'NON-VACUITY: and nothing of it is on the page').toBe(commits)
    expect(show(x, proof)).toMatchObject({ t: et(13, 20), c: 11.1, v: 200 })
    x.view.unmount()
  })

  it.each([['a render that is kept', true], ['the channel', false]])('RD4 CONTROL drawn by %s: once, and not again by a swap with nothing new', async (_, kept) => {
    const x = chart()
    if (kept) hide(x)
    push({ c: 11.1, v: 200 })
    if (kept) real(x)
    await settle()
    expect(x.painted.map((d) => d.c).filter((c) => c === 11.1), 'NON-VACUITY: it is drawn').toHaveLength(1)
    const { commits } = x.n
    if (kept) act(() => { x.api.set(2) })
    else hide(x)
    expect(x.n.commits - commits, 'NON-VACUITY: another render is kept, with the same candle, or none at all').toBe(kept ? 1 : 0)
    const n = x.painted.length
    show(x, true)
    await act(async () => { await vi.advanceTimersByTimeAsync(400) })
    expect(x.painted).toHaveLength(n)
    x.view.unmount()
  })

  it('RD5 another ticker in the same chart starts afresh', async () => {
    const x = chart()
    for (let i = 1; i <= 9; i++) { push({ c: 11 + i / 10, v: 200 + i }, NOW + i); await act(async () => { await vi.advanceTimersByTimeAsync(20) }) }
    expect(x.painted.at(-1), 'NON-VACUITY: many of the first ticker\'s are drawn').toMatchObject({ c: 11.9 })
    answer({ c: 20.5, v: 100 }, 'SIMY')
    x.p.sym = 'SIMY'
    act(() => { x.view.rerender() })
    expect(x.painted.at(-1), 'NON-VACUITY: the second one\'s').toMatchObject({ c: 20.5 })
    real(x)
    hide(x)
    push({ c: 21.1, v: 200 }, NOW, 'SIMY')
    await settle()
    thrownAway(x)
    expect(show(x, 'tail')).toMatchObject({ c: 21.1, v: 200 })
    x.view.unmount()
  })
})
