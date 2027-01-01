// (2026-12-31, swapFlushTakes) A CHART THAT A SWAP SHOWS HAS THE LIVE PRICE IN ITS FIRST FRAME. The hidden chart draws; the server's
// answer lands (another base, its newest bar as of the last closed minute); the stream's candle goes on from there; the press swaps on
// the drawn rows, proved the store's but for that bar, and the re-render that brings it runs after the paint. The channel that paints
// the forming candle refused it too, for its base was not the drawn one: the first frame showed the older price.
//   SW1 (red before) the live candle is painted in the call that shows the layer, whatever the swap proved
//   SW2 (red before) the answer's own newer candle too: no frame of the stream was missed there, so nothing said there was one
//   SW3 CONTROL a layer shown without a proof, and the live candle's switch off: left to the re-render, as before
//   SW4 (red before) every frame between the swap and its catch-up is painted
//   SW5 a candle that opened since the draw is left to the re-render, which moves the view with it
//   SW6 what the proof covers: these two snapshots, this key, this bar
//   SW7 a chart that is gone paints nothing
//   SW9 (red before) a candle that waits for the page's own pace is in it as well (the real stream manager)
// The real hook and store; the paint is a log. All prices are synthetic.
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { pinWallClock } from '../../testing/pinnedWallClock'
import { getBarStore, _resetBarStoreForTests } from '../../data/barStore/index'
import { keyOf } from '../../data/barStore/types'
import { memClear } from '../../utils/barsMemCache'
import { BoardVisibilityContext, createBoardVisibility } from './boardVisibility'
import { __resetLiveSoonForTests } from '../../data/barStore/liveSoonSwitch'
import * as stream from '../../lib/barsStreamManager'

const { useBarSnapshotBars, swapFlushTakes, devFlushTakes } = await import('./useBarSnapshotBars')

const clock = pinWallClock('2026-09-22T17:22:30Z')   // Tue 13:22:30 ET: the 13:20 candle is forming
afterAll(() => clock.restore())
const et = (h, m) => Math.floor(Date.UTC(2026, 8, 22, h + 4, m) / 1000)
const NOW = et(13, 22) * 1000 + 30_000
const CLOSED = []
for (let t = et(9, 30); t <= et(13, 15); t += 300) CLOSED.push({ t, o: 10, h: 11, l: 9, c: 10.5, v: 100 })
const K = keyOf({ sym: 'SIMX', tf: '5' })
const dispatch = (action) => { const st = getBarStore(); st.registry.dispatch(K, { key: K, gen: st.getSnapshot(K).gen, ...action }) }
/** The server's answer: the closed rows, and the forming candle as of the minute it is sure of. */
const answer = (n, { c, v }, closed = CLOSED) => dispatch({ type: 'rest-full', payload: {
  ticker: 'SIMX', tf: '5', contract: 1, grid: 'session', session: 'rth', cache_key: 'b1:SIMX:5:session', series_rev: n, history_rev: 7,
  tail_status: 'verified', verified_through: et(13, 20 + n), bars: closed.map((b) => ({ ...b })), developing: { t: et(13, 20), o: 10, h: 11, l: 9, c, v, rev: NOW - 10_000 + n } } })
const push = ({ t = et(13, 20), h = 11.5, l = 9, c, v }, rev = NOW) => dispatch({ type: 'push-bar', event: { sym: 'SIMX', bar: { t: t * 1000, o: 10, h, l, c, v }, rev } })
const ref = (v = null) => ({ current: v })

beforeEach(() => {
  _resetBarStoreForTests(); memClear(); localStorage.clear(); __resetLiveSoonForTests()
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame'] })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear(); __resetLiveSoonForTests() })

/** A chart in a double buffer's layer that has drawn the first answer (10.5) and is hidden. */
function hidden(over = {}, drew = { t: et(13, 20), c: 10.5 }) {
  const vis = createBoardVisibility({ layer: true, current: true }), painted = [], devRef = ref()
  const p = {
    sym: 'SIMX', resolvedTf: '5', _barsTf: '5', _econId: null, showExtended: false, isIntraday: true, breadthSeries: false, replayCutoff: null,
    compareSymbol: null, backgroundWarm: false, deepWarm: false, barsOverride: null, barsOverridePending: false, _liveSane: () => true, _gridQ: '',
    instFetcher: vi.fn(), _pinnedFull: false, _overlayActive: false, barCount: 600, _intradayDeepArmed: false, _setIntradayDeepArmed: () => {},
    axisWidthRatchetRef: ref(0), barsMutateRef: ref(), _timingIdRef: ref(), activeTfRef: ref('5'), _onScreenSrcRef: ref(), tfSwitchHoldRef: ref(false),
    provisionalStaleRef: ref(false), _developingBarISO: () => null, _effLivePrice: () => null, _intradayDeepBackfillEnabled: () => false,
    _intradaySmoothSwitchEnabled: () => false, _storeDevRef: devRef, _storeDevPaintRef: ref(() => painted.push(devRef.current)), ...over,
  }
  answer(1, { c: 10.5, v: 100 })
  const view = renderHook(() => useBarSnapshotBars(p), { wrapper: ({ children }) => <BoardVisibilityContext.Provider value={vis}>{children}</BoardVisibilityContext.Provider> })
  act(() => { vis.set('hidden') })
  const drawn = view.result.current.bars, base = getBarStore().getBaseSnapshot(K)
  expect(drawn.at(-1), 'NON-VACUITY: it draws the first answer').toMatchObject(drew)
  expect(painted.at(-1), 'NON-VACUITY: and has painted its forming candle').toMatchObject({ c: 10.5 })
  return { vis, view, painted, drawn, base }
}
/** The double buffer shows the layer (useDoubleBuffer's commit and swap): what is painted when that call returns. */
function show(x, proof) {
  let at = null
  act(() => { x.vis.showsCurrent = proof; try { x.vis.set('visible') } finally { x.vis.showsCurrent = false } at = x.painted.at(-1) })
  return at
}
const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve() })

describe('the first frame of a chart that a swap shows', () => {
  it.each([['tail'], [true], ['picture']])('SW1 (red before) the live candle is painted in the call that shows it (%s)', async (proof) => {
    const x = hidden()
    answer(2, { c: 10.6, v: 150 })
    push({ c: 11.1, v: 200 })
    await settle()
    expect(x.painted.at(-1), 'NON-VACUITY: a hidden chart paints nothing').toMatchObject({ c: 10.5 })
    expect(devFlushTakes(x.base, getBarStore().getSnapshot(K), K, getBarStore()), 'NON-VACUITY: the rule by the drawn base alone refuses it').toBe(false)
    expect(show(x, proof)).toMatchObject({ t: et(13, 20), h: 11.5, c: 11.1, v: 200 })
    if (proof === 'tail') expect(x.view.result.current.bars, 'NON-VACUITY: the rest waits for the paint').toBe(x.drawn)
    x.view.unmount()
  })

  it('SW2 (red before) the newer candle came with the answer itself', async () => {
    const x = hidden()
    answer(2, { c: 10.6, v: 150 })
    await settle()
    expect(show(x, 'tail')).toMatchObject({ t: et(13, 20), c: 10.6, v: 150 })
    expect(x.view.result.current.bars, 'NON-VACUITY: the rest waits for the paint').toBe(x.drawn)
    x.view.unmount()
  })

  it('SW3 CONTROL no proof, or the live candle switched off: left to the re-render', async () => {
    for (const [proof, off] of [[false, false], ['tail', true]]) {
      _resetBarStoreForTests(); localStorage.clear()
      if (off) localStorage.setItem('uct.liveSoon', '0')
      __resetLiveSoonForTests()
      const x = hidden()
      answer(2, { c: 10.6, v: 150 })
      push({ c: 11.1, v: 200 })
      await settle()
      expect(show(x, proof), String(off)).toMatchObject({ c: 10.5 })
      await act(async () => { await vi.advanceTimersByTimeAsync(400) })
      expect(x.view.result.current.bars.at(-1), 'and then it is there').toMatchObject({ t: et(13, 20) })
      expect(x.painted.at(-1), 'and then it is there').toMatchObject({ c: 11.1, v: 200 })
      x.view.unmount()
    }
  })

  it('SW4 (red before) the frames between the swap and its catch-up', async () => {
    const x = hidden()
    answer(2, { c: 10.6, v: 150 })
    await settle()
    show(x, 'tail')
    const n = x.painted.length
    push({ c: 11.2, v: 210 }, NOW + 1); await settle()
    await act(async () => { await vi.advanceTimersByTimeAsync(9) })
    push({ c: 11.3, v: 220 }, NOW + 2); await settle()
    expect(x.view.result.current.bars, 'NON-VACUITY: the catch-up still waits').toBe(x.drawn)
    expect(x.painted.slice(n).map((d) => d.c)).toEqual([11.2, 11.3])
    await act(async () => { await vi.advanceTimersByTimeAsync(400) })
    expect(x.view.result.current.bars, 'NON-VACUITY: and comes').not.toBe(x.drawn)
    expect(x.painted.at(-1)).toMatchObject({ c: 11.3, v: 220 })
    x.view.unmount()
  })

  it('SW5 a candle that opened since the draw comes with the re-render', async () => {
    const x = hidden()
    answer(2, { c: 10.6, v: 150 })
    push({ t: et(13, 25), h: 11.2, l: 10.9, c: 11.1, v: 7 })
    await settle()
    expect(getBarStore().getSnapshot(K).developing, 'NON-VACUITY: a new candle').toMatchObject({ t: et(13, 25) })
    expect(show(x, 'tail')).toMatchObject({ t: et(13, 20), c: 10.5 })
    await act(async () => { await vi.advanceTimersByTimeAsync(400) })
    expect(x.view.result.current.bars.at(-1)).toMatchObject({ t: et(13, 25), c: 11.1 })
    x.view.unmount()
  })

  it('SW6 what the proof covers', () => {
    const b = (t, c = 10.5) => ({ t: et(13, t), o: 10, h: 11, l: 9, c, v: 100 }), dev = (t, more = {}) => ({ ...b(t, 11.1), rev: 1, src: 'push', ...more })
    const s = (o = {}) => Object.freeze({ key: K, sym: 'SIMX', tf: '5', status: 'current', bars: [b(10), b(15)], baseRev: 1, developing: dev(20), restSeen: true, ...o })
    const base = s(), nb = s({ baseRev: 2 }), swap = { base, nb }, store = { getBaseSnapshot: () => nb }, now = (o = {}) => s({ baseRev: 2, devRev: 9, ...o })
    expect(swapFlushTakes(swap, base, now(), K, store)).toBe(true)
    expect(swapFlushTakes(swap, base, now({ restSeen: false }), K, store), 'the stream\'s own candle, before the answer').toBe(true)
    const no = {
      'no swap': [null, base, now()], 'the chart has rendered another base': [swap, s(), now()], 'no candle to paint': [swap, base, now({ developing: null })],
      'a flush of another base': [swap, base, now({ baseRev: 3 })], 'another key': [swap, base, now({ key: `${K}x` })], 'a newer candle': [swap, base, now({ developing: dev(25) })],
      'an older candle': [swap, base, now({ developing: dev(15), bars: [b(10)] })], 'a copy\'s own candle, before the answer': [swap, base, now({ restSeen: false, developing: dev(20, { src: 'local' }) })],
      'nothing drawn': [{ base: s({ bars: [], developing: null }), nb }, null, now()],
    }
    for (const [why, [w, x, y]] of Object.entries(no)) expect(swapFlushTakes(w, x ?? w.base, y, K, store), why).toBe(false)
    expect(swapFlushTakes(swap, base, now(), K, { getBaseSnapshot: () => s({ baseRev: 2 }) }), 'the store has moved on').toBe(false)
  })

  it('SW8 (review of #7063) a made-up timeframe: a closed part the answer has corrected is in the live candle too', async () => {
    // 20 minutes over 5-minute rows: the 13:10 candle is 13:10 and 13:15, both closed, and the forming 13:20
    const x = hidden({ resolvedTf: '20', _barsTf: '20', isIntraday: false, activeTfRef: ref('20') }, { t: et(13, 10), h: 11, l: 9, c: 10.5, v: 300 })
    answer(2, { c: 10.6, v: 150 }, CLOSED.map((b) => (b.t === et(13, 15) ? { ...b, h: 12.5, l: 8, v: 160 } : b)))
    push({ c: 11.1, v: 210 })
    await settle()
    expect(x.view.result.current.bars, 'NON-VACUITY: nothing has rendered').toBe(x.drawn)
    const want = { t: et(13, 10), o: 10, h: 12.5, l: 8, c: 11.1, v: 100 + 160 + 210 }
    expect(show(x, 'tail')).toMatchObject(want)
    await act(async () => { await vi.advanceTimersByTimeAsync(400) })
    expect(x.view.result.current.bars, 'NON-VACUITY: the re-render has come').not.toBe(x.drawn)
    expect(x.painted.at(-1), 'and draws the same candle').toMatchObject(want)
    x.view.unmount()
  })

  it.each([['tail', '0'], ['tail', '1'], [false, '1']])('SW9 (red before) the newest candle of the stream waits for the page\'s pace (%s, push %s)', async (proof, on) => {
    class ES {
      static all = []
      constructor(url) { this.url = url; this.on = {}; ES.all.push(this) }
      addEventListener(type, fn) { (this.on[type] ||= []).push(fn) }
      close() {}
    }
    const real = globalThis.EventSource; globalThis.EventSource = ES; vi.stubEnv('VITE_REALTIME_BARS', on); stream._resetForTests()
    try {
      const x = hidden()
      stream._flushRebuild()
      expect(ES.all.length > 0, 'NON-VACUITY: a connection, with the push feed on').toBe(on === '1')
      const es = ES.all.at(-1); es?.onopen?.()
      const tell = (c, v, n) => (es ? es.on.bar?.forEach((fn) => fn({ data: JSON.stringify({ sym: 'SIMX', tf: '5', bar: { t: et(13, 20) * 1000, o: 10, h: 11.5, l: 9, c, v }, rev: NOW + n }) }))
        : n === 1 && push({ c, v }, NOW + n))
      answer(2, { c: 10.6, v: 150 })
      tell(11.1, 200, 1)
      tell(11.2, 210, 2)                                                // the same instant: it waits for the pair's gap
      await settle()
      expect(getBarStore().getSnapshot(K).developing, 'NON-VACUITY: it waits').toMatchObject({ c: 11.1, v: 200 })
      expect(show(x, proof)).toMatchObject(!proof ? { c: 10.5 } : on === '1' ? { t: et(13, 20), c: 11.2, v: 210 } : { t: et(13, 20), c: 11.1, v: 200 })
      const n = x.painted.length
      await act(async () => { await vi.advanceTimersByTimeAsync(400) })
      expect(x.painted.at(-1), 'and in the end').toMatchObject(on === '1' ? { c: 11.2, v: 210 } : { c: 11.1, v: 200 })
      if (proof && on === '1') expect(x.painted.slice(n).every((d) => d.c === 11.2), 'never back').toBe(true)
      x.view.unmount()
    } finally { stream._resetForTests(); vi.unstubAllEnvs(); globalThis.EventSource = real }
  })

  it('SW7 a chart that is gone paints nothing', async () => {
    const x = hidden(), n = x.painted.length
    answer(2, { c: 10.6, v: 150 })
    x.view.unmount()
    await settle()
    show(x, 'tail')
    expect(x.painted).toHaveLength(n)
  })
})
