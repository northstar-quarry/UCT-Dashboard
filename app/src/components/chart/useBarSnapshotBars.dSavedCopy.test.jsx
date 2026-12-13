// ⭐ (2026-12-12, the extended-hours sweep: SF's daily chart drew a copy saved in this browser, then the device's copy joined
// and changed 77 candles by half-cents) A SAVED DAILY COPY WAITS FOR THE DEVICE'S ANSWER (persist.dWaits), the D twin of the
// W / M rule (useBarSnapshotBars.wmSavedCopy). Through the real hook over a real store; every render's bars are watched.
//   D1 a page load and a timeframe press onto D, a copy saved since the close (painted at once before): nothing, then the
//      device's copy, once; the saved candles never
//   D2 the device holds no copy of the symbol: the saved copy paints as soon as the device has answered
//   D3 no device store in this browser: the saved copy paints at once, as before
//   D4 no answer never means no chart: a device that never answers, the saved copy shows at the press's bound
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

const SYM = 'DSVD'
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
  const rec = (tf, at) => ({ bars: rows(tf, OLD), savedAt: at })   // a copy with no claim (a legacy writer's save): the device is asked beside it
  const WM = (tf) => tf === 'D'
  const clock = { through }
  const hit = (tf) => { const r = rows(tf, GOOD); return { n: N, rows: r, through: clock.through, savedAt: clock.through * 1000, lastT: r[N - 1].t } }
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

const SINCE_CLOSE = { at: CLOSE + 3600e3 }                      // saved at 17:00 ET: today's close is in it (the daily rule passes it)

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(WED) })
afterEach(() => { try { S.store?.dispose?.() } catch { /* */ } S.store = null; vi.useRealTimers() })

describe('a saved daily copy and the device copy', () => {
  it('D1 a page load and a press onto D: nothing, then the device copy; the saved candles never', async () => {
    for (const p of [params('D'), press('D')]) {
      const w = world({ mem: SINCE_CLOSE })
      const c = chart(p)
      await wait(100)
      expect(w.dev.read, 'NON-VACUITY: the device was asked').toHaveBeenCalled()
      expect(c.sawOld(), 'the saved copy was never drawn').toBe(false)
      expect(c.paints(), 'one paint: the device copy').toEqual([GOOD])
      c.unmount()
    }
  })
  it('D2 the device holds no copy: the saved copy paints once the device has answered', async () => {
    const w = world({ mem: SINCE_CLOSE, device: false, devMs: 10 })
    const c = chart(params('D'))
    await wait(40)
    expect(w.dev.read).toHaveBeenCalled()
    expect(c.paints()).toEqual([OLD])
    c.unmount()
  })
  it('D3 no device store: the saved copy paints at once, as before', async () => {
    world({ mem: SINCE_CLOSE, store: false })
    const c = chart(params('D'))
    expect(c.paints(), 'in the first render').toEqual([OLD])
    c.unmount()
  })
  it('D4 a device that never answers: the saved copy shows at the press bound', async () => {
    world({ mem: SINCE_CLOSE, devMs: 1e9 })
    const c = chart(params('D'))
    await wait(50)
    expect(c.paints(), 'held').toEqual([])
    await wait(TF_SWITCH_EMPTY_HOLD_MS + 50)
    expect(c.paints(), 'then shown').toEqual([OLD])
    c.unmount()
  })
})
