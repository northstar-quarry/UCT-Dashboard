// AN OLD SAVED WEEKLY OR MONTHLY COPY IS NEVER A FIRST PAINT (2026-12-10): a timeframe press and a page load, where the chart has
// the key before any copy lands and nothing but its own rule can refuse one (the symbol switch: prefetch.dailyCopyRefused).
// Through the real hook over a real store; every render's bars are watched.
//   T1 a press onto W / M, 2W / 3M (a symbol switch or a load onto 2W / 3M: at once, as before) (an old copy in memory or in IndexedDB): the timeframe on screen is held, then the device's
//      copy paints, once; the old candles never
//   T2 the same for a ticker the device does not hold: held, then the server's answer
//   T3 a page load: nothing, then the device's copy
//   T4 a copy saved since the close paints at once, all weekend; no saved time, or one from before the close: refused
//   T5 never a blank: a chart showing a copy that then ages keeps it; one showing the daily's resample keeps that
//   T6 W / M reads off, a breadth series, a replay it covers, a browser without the device store or its packs: as before
//   T7 no answer never means no chart: the request fails, or 4 s pass: the saved copy shows
//   T8 a device copy that aged while held: a newer one is read on the press, with no answer
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { createBarStore } from '../../data/barStore/index'
import { keyOf } from '../../data/barStore/types'
import { fakeCandle, fakePrices } from '../../data/barStore/testing/fakeFeeds'
import { setDeviceWmNamed } from '../../data/deviceStore/tfs'
vi.hoisted(() => { vi.stubGlobal('localStorage', { getItem: (k) => (k === 'uct.deviceWM' ? '0' : null), setItem() {}, removeItem() {} }) })
vi.unstubAllGlobals()

const S = vi.hoisted(() => ({ store: null }))
vi.mock('../../data/barStore/index', async (orig) => {
  const m = await orig()
  return { ...m, getBarStore: () => S.store }
})
const { useBarSnapshotBars, TF_SWITCH_EMPTY_HOLD_MS } = await import('./useBarSnapshotBars')

const SYM = 'WMSV'
const DAY = 86400
const N = 700
const WED = Date.UTC(2026, 11, 10, 2, 0)                        // Wednesday 2026-12-09, 21:00 ET
const CLOSE = Date.UTC(2026, 11, 9, 21, 0)
const OLD = 41, GOOD = 57                                       // the close of the third newest bar, by copy
const times = (tf) => Array.from({ length: N }, (_, i) => (tf === 'W'
  ? Date.UTC(2026, 11, 11) / 1000 - (N - 1 - i) * 7 * DAY
  : tf === 'D' ? Date.UTC(2026, 11, 9) / 1000 - (N - 1 - i) * DAY : Date.UTC(2026, 11 - (N - 1 - i), 1) / 1000))
const rows = (tf, c) => times(tf).map((t, i) => ({ t, o: 50, h: 60, l: 40, c: i === N - 3 ? c : 50, v: 100 }))
const wait = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

/** `mem` / `idb`: the saved copy's {at} (idb lands after `idbMs`); `device`: the copy lands after `devMs`, or never. */
function world({ mem = null, idb = null, idbMs = 5, device = true, devMs = 40, through = Date.UTC(2026, 11, 10) / 1000, store: on = true, packs = true } = {}) {
  const pending = []
  const request = vi.fn((url) => new Promise((resolve, reject) => pending.push({ url, resolve, reject })))
  const rec = (tf, at) => ({ bars: rows(tf, OLD), savedAt: at, meta: { v: 1, key: keyOf({ sym: SYM, tf }), cacheKey: `b1:${SYM}:${tf}`, historyRev: 5 } })
  const WM = (tf) => tf === 'W' || tf === 'M'
  const clock = { through }
  const hit = (tf) => { const r = rows(tf, GOOD); return { n: N, rows: r, through: clock.through, savedAt: clock.through * 1000, formingT: r[N - 1].t, lastT: r[N - 1].t, wholeFrom: r[0].t, historyRev: 5 } }
  const dev = { packsHere: () => packs, peek: vi.fn(() => null), read: vi.fn((s, tf) => new Promise((r) => setTimeout(() => r(device && WM(tf) ? hit(tf) : null), devMs))) }
  const store = createBarStore({
    request, device: on ? dev : null, history: null, candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => false,
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
    io: {
      memPeekEntry: (s, tf) => (mem && WM(tf) ? rec(tf, mem.at) : null), idbGet: (s, tf) => new Promise((r) => setTimeout(() => r(idb && WM(tf) ? rec(tf, idb.at) : null), idbMs)),
      idbGetHistoryEntry: async () => null, memPutMonotonic: () => {}, idbPutMonotonic: async () => {}, idbPutHistory: async () => {},
    },
  })
  S.store = store
  const answer = (tf) => act(async () => {
    const bars = rows(tf, GOOD)
    for (const r of pending.splice(0)) r.resolve({ ticker: SYM, tf, bars, contract: 1, cache_key: `b1:${SYM}:${tf}`, series_rev: 9, history_rev: 5, tail_status: 'verified', developing: null })
    await vi.advanceTimersByTimeAsync(50)
  })
  const fail = () => act(async () => { for (const r of pending.splice(0)) r.reject(new TypeError('Failed to fetch')); await vi.advanceTimersByTimeAsync(20) })
  return { store, dev, answer, request, fail, clock }
}
const ref = (v = null) => ({ current: v })
const params = (tf, over = {}) => ({
  sym: SYM, resolvedTf: tf, _barsTf: tf, _econId: null, showExtended: false, isIntraday: false, breadthSeries: false, replayCutoff: null,
  compareSymbol: null, backgroundWarm: false, deepWarm: false, barsOverride: null, barsOverridePending: false, _liveSane: () => true, _gridQ: '',
  instFetcher: vi.fn(), _pinnedFull: false, _overlayActive: false, barCount: 600, axisWidthRatchetRef: ref(0), barsMutateRef: ref(),
  _timingIdRef: ref(), activeTfRef: ref(tf), _onScreenSrcRef: ref(), _shownTfRef: ref(null), tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false),
  _developingBarISO: () => null, _effLivePrice: () => null, _intradayDeepBackfillEnabled: () => false, _intradaySmoothSwitchEnabled: () => false,
  _storeDevRef: ref(), _storeDevPaintRef: ref(() => {}), ...over,
})
/** the chart was showing 1h of the same symbol: this mount is the press */
const press = (tf, over = {}) => params(tf, { _shownTfRef: ref({ sym: SYM, tf: '60' }), ...over })
function chart(p) {
  const seen = []
  const h = renderHook((q) => { const r = useBarSnapshotBars(q); seen.push(r.bars); return r }, { initialProps: p })
  const closes = (b) => (b || []).map((x) => x.c)
  return {
    ...h, get bars() { return h.result.current.bars }, get hold() { return h.result.current._tfSwitchHold },
    sawOld: () => seen.some((b) => closes(b).includes(OLD)), sawGood: () => seen.some((b) => closes(b).includes(GOOD)),
    /** the distinct sets handed to the chart, blanks after a paint included */
    paints: () => { const out = []; for (const b of seen) { const k = b?.length ? closes(b).find((c) => c === OLD || c === GOOD) ?? 'other' : null; if (out.at(-1) !== k && (k != null || out.length)) out.push(k) } return out },
  }
}
const STALE = { at: CLOSE - 3600e3 }                              // saved at 15:00 ET: today's close is not in it

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(WED); setDeviceWmNamed(true) })
afterEach(() => { S.store?.dispose(); vi.useRealTimers(); setDeviceWmNamed(false) })

describe('an old saved weekly or monthly copy', () => {
  for (const tf of ['W', 'M', '2W', '3M']) {
    for (const where of ['mem', 'idb']) {
      it(`T1 a press onto ${tf}, the copy in ${where}: held, then the device's`, async () => {
        world({ [where]: STALE })
        const h = chart(press(tf))
        await wait(20)
        expect([h.bars, h.hold], 'the copy is held, and refused').toEqual([null, true])
        expect(S.store.peek(keyOf({ sym: SYM, tf: tf.slice(-1) }))?.bars.length, 'NON-VACUITY').toBeGreaterThan(600)
        await wait(100)
        expect([h.hold, h.sawOld(), h.sawGood() || tf.length > 1]).toEqual([false, false, true])
        expect(h.bars.length).toBeGreaterThan(100)
        expect(h.paints(), 'one paint').toHaveLength(1)
      })
    }
  }
  it('T1 2W / 3M on a symbol switch or a load: at once, as before (nothing holds the old chart there)', async () => {
    for (const tf of ['2W', '3M']) {
      for (const was of [null, { sym: 'PREV', tf }]) {
        world({ mem: STALE })
        const h = chart(params(tf, { _shownTfRef: ref(was) }))
        await wait(20)
        expect(h.bars?.length, `${tf} ${was ? 'switch' : 'load'}`).toBeGreaterThan(100)
        h.unmount(); S.store.dispose()
      }
    }
  })
  it('T2 a ticker the device does not hold: held for the answer', async () => {
    const w = world({ mem: STALE, device: false })
    const h = chart(press('W'))
    await wait(150)
    expect([h.bars, h.hold]).toEqual([null, true])
    await w.answer('W')
    expect([h.hold, h.paints()]).toEqual([false, [GOOD]])
  })
  it('T3 a page load: nothing, then the device\'s', async () => {
    for (const where of ['mem', 'idb']) {
      world({ [where]: STALE })
      const h = chart(params('W'))
      await wait(20)
      expect([h.bars, h.hold]).toEqual([null, false])
      await wait(100)
      expect(h.paints(), where).toEqual([GOOD])
      h.unmount(); S.store.dispose()
    }
  })
  it('T4 saved since the close: at once, all weekend; before it, or no saved time: refused', async () => {
    vi.setSystemTime(Date.UTC(2026, 11, 13, 18, 0))               // Sunday
    const FRI17 = Date.UTC(2026, 11, 11, 22, 0)
    for (const [at, shown] of [[FRI17, true], [FRI17 - 2 * 3600e3, false], [null, false]]) {
      world({ mem: { at }, device: false })
      const h = chart(press('W'))
      await wait(20)
      expect([!!h.bars?.length, h.hold], String(at)).toEqual([shown, !shown])
      h.unmount(); S.store.dispose()
    }
  })
  it('T5 never a blank: a shown copy that ages stays until the answer', async () => {
    vi.setSystemTime(Date.UTC(2026, 11, 9, 16, 0))                // Wednesday 11:00 ET
    const w = world({ mem: { at: Date.now() - 30_000 }, device: false })
    const p = press('W')
    const h = chart(p)
    await wait(20)
    expect(h.bars?.length, 'saved 30 s ago').toBe(N)
    await wait(180_000)
    h.rerender(p)
    expect(h.bars?.length).toBe(N)
    await w.answer('W')
    expect(h.paints(), 'no blank between').toEqual([OLD, GOOD])
  })
  it('T5 never a blank: a chart showing the daily\'s weeks keeps them until the device\'s', async () => {
    world({ idb: STALE, idbMs: 20, devMs: 80 })
    const KD = keyOf({ sym: SYM, tf: 'D' })
    S.store.registry.dispatch(KD, { key: KD, gen: S.store.getSnapshot(KD).gen, type: 'rest-full', payload: { ticker: SYM, tf: 'D', bars: rows('D', 50) } })
    const h = chart(press('W'))
    await wait(50)
    expect(S.store.peek(keyOf({ sym: SYM, tf: 'W' }))?.bars.length, 'NON-VACUITY: the old copy has landed').toBeGreaterThan(600)
    expect(h.paints()).toEqual(['other'])
    await wait(100)
    expect(h.paints()).toEqual(['other', GOOD])
  })
  it('T6 the reads off, a breadth series, a replay it covers: at once, as before', async () => {
    for (const [name, over, on, w] of [['off', {}, false], ['breadth', { breadthSeries: true }, true], ['replay', { replayCutoff: '2026-06-01' }, true],
      ['no device store', {}, true, { store: false }], ['no packs', {}, true, { packs: false }], ['CONTROL', {}, true]]) {
      setDeviceWmNamed(on)
      world({ mem: STALE, device: false, ...w })
      const h = chart(press('W', over))
      await wait(20)
      expect(!!h.bars?.length, name).toBe(name !== 'CONTROL')
      h.unmount(); S.store.dispose()
    }
  })
  for (const [name, p, held] of [['a press', () => press('W'), true], ['a 2W press', () => press('2W'), true], ['a page load', () => params('W'), false]]) {
    it(`T7 ${name}: the request fails: the saved copy shows at once`, async () => {
      const w = world({ mem: STALE, device: false })
      const h = chart(p())
      await wait(20)
      expect([h.bars, h.hold]).toEqual([null, held])
      await w.fail()
      expect([h.bars?.length > 100, h.hold]).toEqual([true, false])
    })
    it(`T7 ${name}: no answer at all: the saved copy shows at the bound`, async () => {
      world({ mem: STALE, device: false })
      const h = chart(p())
      await wait(TF_SWITCH_EMPTY_HOLD_MS - 100)
      expect([h.bars, h.hold]).toEqual([null, held])
      await wait(200)
      expect([h.bars?.length > 100, h.hold]).toEqual([true, false])
    })
  }
  it('T8 a device copy that aged while held: the press reads a newer one, and no answer is needed', async () => {
    vi.setSystemTime(Date.UTC(2026, 11, 9, 16, 0, 30))             // Wednesday 11:00:30 ET
    const w = world({ through: Date.UTC(2026, 11, 9, 16, 0) / 1000, devMs: 5 })
    const K = keyOf({ sym: SYM, tf: 'W' })
    await act(async () => { w.store.persist.hydrate(K).catch(() => {}); await vi.advanceTimersByTimeAsync(50) })
    expect(w.store.peek(K).source, 'NON-VACUITY').toBe('device')
    await wait(300_000)
    w.clock.through += 300
    w.dev.read.mockClear()
    const h = chart(press('W'))
    expect([h.bars, h.hold]).toEqual([null, true])
    await wait(30)
    expect([h.bars?.length, h.hold]).toEqual([N, false])
    expect(w.dev.read.mock.calls.some((c) => c[2]?.newerThan != null), 'asked past the copy it holds').toBe(true)
  })
})
