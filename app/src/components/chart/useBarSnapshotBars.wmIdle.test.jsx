// A DAILY CHART ON SCREEN READS ITS TICKER'S W AND M FROM THE DEVICE, IN IDLE TIME (2026-12-10), so a press onto them paints the
// right bars at once, never the weeks of the held daily first.
//   I1 W, then M, one at a time, only in idle time; a press onto W then paints the device's bars in its first render
//   I2 any switch drops what is left: another symbol, another timeframe, the chart gone, before the rest or between the two
//   I3 nothing: no device store or its packs not here, W / M reads off, a grid cell, a breadth series, a replay, another
//      timeframe, a hidden layer (until it is shown), no idle signal, no bars yet, a copy already held
//   I4 no request is sent for it, and the entries it made leave the store first (a dwell's)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { createElement } from 'react'
import { createBarStore } from '../../data/barStore/index'
import { keyOf } from '../../data/barStore/types'
import { fakeCandle, fakePrices } from '../../data/barStore/testing/fakeFeeds'
import { setDeviceWmNamed } from '../../data/deviceStore/tfs'
import { BoardVisibilityContext, createBoardVisibility } from './boardVisibility'
vi.hoisted(() => { vi.stubGlobal('localStorage', { getItem: (k) => (k === 'uct.deviceWM' ? '0' : null), setItem() {}, removeItem() {} }) })
vi.unstubAllGlobals()

const S = vi.hoisted(() => ({ store: null }))
vi.mock('../../data/barStore/index', async (orig) => {
  const m = await orig()
  return { ...m, getBarStore: () => S.store }
})
const { useBarSnapshotBars, WM_IDLE_READ_MS } = await import('./useBarSnapshotBars')

const DAY = 86400
const N = 700
const NOW = Date.UTC(2026, 11, 10, 2, 0)                        // Wednesday 2026-12-09, 21:00 ET
const times = (tf) => Array.from({ length: N }, (_, i) => (tf === 'W'
  ? Date.UTC(2026, 11, 11) / 1000 - (N - 1 - i) * 7 * DAY
  : tf === 'D' ? Date.UTC(2026, 11, 9) / 1000 - (N - 1 - i) * DAY : Date.UTC(2026, 11 - (N - 1 - i), 1) / 1000))
const rows = (tf, c) => times(tf).map((t) => ({ t, o: 50, h: 60, l: 40, c, v: 100 }))
const wait = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

let idles = []
/** the browser is idle now: the callbacks waiting run */
const idleNow = async () => { const run = idles.splice(0); await act(async () => { for (const f of run) f.cb({ timeRemaining: () => 50, didTimeout: false }); await vi.advanceTimersByTimeAsync(10) }) }

function world({ on = true, packs = true, daily = true } = {}) {
  const THROUGH = Date.UTC(2026, 11, 10) / 1000
  const hit = (tf) => { const r = rows(tf, 57); return { n: N, rows: r, through: THROUGH, savedAt: THROUGH * 1000, formingT: r[N - 1].t, lastT: r[N - 1].t, wholeFrom: r[0].t, historyRev: 5 } }
  const dev = { packsHere: () => packs, peek: vi.fn(() => null), read: vi.fn((s, tf) => new Promise((r) => setTimeout(() => r(tf === 'W' || tf === 'M' ? hit(tf) : null), 5))) }
  const request = vi.fn(() => new Promise(() => {}))
  const store = createBarStore({
    request, device: on ? dev : null, history: null, candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => false,
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
    io: { memPeekEntry: () => null, idbGet: async () => null, idbGetHistoryEntry: async () => null, memPutMonotonic: () => {}, idbPutMonotonic: async () => {}, idbPutHistory: async () => {} },
  })
  S.store = store
  const answerD = (sym) => { const K = keyOf({ sym, tf: 'D' }); store.registry.dispatch(K, { key: K, gen: store.getSnapshot(K).gen, type: 'rest-full', payload: { ticker: sym, tf: 'D', bars: rows('D', 50) } }) }
  if (daily) for (const s of ['AAA', 'BBB']) answerD(s)
  return { store, dev, request, answerD, asked: () => dev.read.mock.calls.filter((c) => c[1] === 'W' || c[1] === 'M').map((c) => `${c[0]} ${c[1]}`).filter((x, i, a) => a.indexOf(x) === i) }
}
const ref = (v = null) => ({ current: v })
const params = (tf = 'D', over = {}) => ({
  sym: 'AAA', resolvedTf: tf, _barsTf: tf, _econId: null, showExtended: false, isIntraday: /^\d/.test(tf), breadthSeries: false, replayCutoff: null,
  compareSymbol: null, backgroundWarm: true, deepWarm: false, barsOverride: null, barsOverridePending: false, _liveSane: () => true, _gridQ: '',
  instFetcher: vi.fn(), _pinnedFull: false, _overlayActive: false, barCount: 600, axisWidthRatchetRef: ref(0), barsMutateRef: ref(),
  _timingIdRef: ref(), activeTfRef: ref(tf), _onScreenSrcRef: ref(), _shownTfRef: ref(null), tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false),
  _developingBarISO: () => null, _effLivePrice: () => null, _intradayDeepBackfillEnabled: () => false, _intradaySmoothSwitchEnabled: () => true,
  _storeDevRef: ref(), _storeDevPaintRef: ref(() => {}), ...over,
})
const chart = (p, o) => renderHook((q) => useBarSnapshotBars(q), { initialProps: p, ...o })
// (the chart's own background warm of every timeframe starts at 1,600 ms: every look below is before it)
const REST = WM_IDLE_READ_MS + 20

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(NOW); setDeviceWmNamed(true); idles = []
  let n = 0
  vi.stubGlobal('requestIdleCallback', (cb) => { const id = ++n; idles.push({ id, cb }); return id })
  vi.stubGlobal('cancelIdleCallback', (id) => { idles = idles.filter((f) => f.id !== id) })
})
afterEach(() => { S.store?.dispose(); vi.useRealTimers(); vi.unstubAllGlobals(); setDeviceWmNamed(false) })

describe('a daily chart on screen and its ticker\'s W and M', () => {
  it('I1 + I4 W, then M, in idle time; the press paints the device\'s bars at once', async () => {
    const w = world()
    const h = chart(params())
    await wait(REST)
    expect([h.result.current.bars?.length, w.asked()], 'rested, the browser busy').toEqual([N, []])
    const sent = w.request.mock.calls.length
    await idleNow()
    expect(w.asked()).toEqual(['AAA W'])
    await idleNow()
    expect(w.asked()).toEqual(['AAA W', 'AAA M'])
    await idleNow()
    expect(w.asked()).toHaveLength(2)
    expect(w.request.mock.calls.length, 'no request').toBe(sent)
    for (const tf of ['W', 'M']) expect(w.store.registry.isDwell(keyOf({ sym: 'AAA', tf })), tf).toBe(true)
    h.unmount()
    const seen = []
    renderHook((q) => { const r = useBarSnapshotBars(q); seen.push(r.bars?.at(-1)?.c ?? null); return r }, { initialProps: params('W', { _shownTfRef: ref({ sym: 'AAA', tf: 'D' }) }) })
    expect([...new Set(seen)], 'the first render, and every one').toEqual([57])
  })
  it('I1 CONTROL: not read, the press draws the daily\'s weeks first', async () => {
    world()
    const seen = []
    renderHook((q) => { const r = useBarSnapshotBars(q); seen.push(r.bars?.at(-1)?.c ?? null); return r }, { initialProps: params('W', { _shownTfRef: ref({ sym: 'AAA', tf: 'D' }) }) })
    await wait(30)
    expect([...new Set(seen)]).toEqual([50, 57])
  })
  it('I2 a switch drops what is left', async () => {
    for (const [name, leave] of [['symbol', (h) => h.rerender(params('D', { sym: 'BBB' }))], ['timeframe', (h) => h.rerender(params('60'))], ['gone', (h) => h.unmount()]]) {
      for (const when of ['resting', 'idle asked', 'between']) {
        const w = world()
        const h = chart(params())
        await wait(when === 'resting' ? 50 : REST)
        if (when === 'between') { await idleNow(); expect(w.asked()).toEqual(['AAA W']) }
        leave(h)
        await wait(100)                                           // (short of the next symbol's own rest)
        await idleNow(); await idleNow()
        expect(w.asked(), `${name}, ${when}`).toEqual(when === 'between' ? ['AAA W'] : [])
        h.unmount(); S.store.dispose(); idles = []
      }
    }
  })
  it('I3 nothing where there is nothing to read, or nobody to read it for', async () => {
    const go = async (name, p, w = {}, setup = null) => {
      const x = world(w)
      setup?.(x)
      const h = chart(p)
      await wait(REST); await idleNow(); await idleNow()
      const out = x.asked()
      h.unmount(); S.store.dispose(); idles = []
      return [name, out]
    }
    for (const a of [['no device store', params(), { on: false }], ['no packs', params(), { packs: false }], ['a grid cell', params('D', { backgroundWarm: false })],
      ['a breadth series', params('D', { breadthSeries: true })], ['a replay', params('D', { replayCutoff: '2026-06-01' })], ['5m', params('5')], ['no bars yet', params(), { daily: false }]]) {
      expect(await go(...a)).toEqual([a[0], []])
    }
    expect(await go('W held', params(), {}, (x) => { const K = keyOf({ sym: 'AAA', tf: 'W' }); x.store.registry.dispatch(K, { key: K, gen: x.store.getSnapshot(K).gen, type: 'rest-full', payload: { ticker: 'AAA', tf: 'W', bars: rows('W', 50) } }) })).toEqual(['W held', ['AAA M']])
    setDeviceWmNamed(false)
    expect(await go('reads off', params())).toEqual(['reads off', []])
    setDeviceWmNamed(true)
    vi.stubGlobal('requestIdleCallback', undefined)
    expect(await go('no idle signal', params())).toEqual(['no idle signal', []])
  })
  it('I3 a hidden layer: only once it is shown', async () => {
    const w = world()
    const board = createBoardVisibility({ layer: true })
    board.state = 'hidden'
    chart(params(), { wrapper: ({ children }) => createElement(BoardVisibilityContext.Provider, { value: board }, children) })
    await wait(REST); await idleNow()
    expect(w.asked()).toEqual([])
    await act(async () => { board.set('visible') })
    await wait(REST); await idleNow()
    expect(w.asked()).toEqual(['AAA W'])
  })
})
