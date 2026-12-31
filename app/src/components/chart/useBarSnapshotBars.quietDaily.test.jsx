// THE QUIET DAILY CHART ALREADY ON SCREEN (2026-12-29; barStore/quietDaily.js, pressSwitch `quietDaily`). The page's proof that a ticker has
// not traded today is two minutes long, and the answer can take longer. A chart that has shown the device's copy by it keeps it
// (useBarSnapshotBars `_quietShownRef`); a chart opened after the proof ran out waits for the server as today. Through the real
// hook over a real store. Thu 2026-12-10 11:00 ET: the copy ends Wednesday, the device says "no row of today", the pack lacks it.
//   H1 shown, then three minutes with no answer: the hook still hands the chart the same rows
//   H2 the answer lands after that: the same candles
//   H3 CONTROL opened when the proof is three minutes old: nothing is handed out before the answer
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { createBarStore } from '../../data/barStore/index'
import { quietDailyPaints, _resetPrefetchForTests } from '../../data/barStore/prefetch'
import { keyOf } from '../../data/barStore/types'
import { fakeCandle, fakePrices } from '../../data/barStore/testing/fakeFeeds'

const S = vi.hoisted(() => ({ store: null }))
vi.mock('../../data/barStore/index', async (orig) => ({ ...(await orig()), getBarStore: () => S.store }))
vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
vi.mock('../../hooks/livePriceStore', async (orig) => ({ ...(await orig()), getSnapshot: () => ({}), leftOutAt: () => null }))
vi.mock('../../lib/todayPackClient', async (orig) => ({ ...(await orig()), todayPackUsable: () => true, todayPackDate: () => '2026-12-10', getTodayBar: () => null }))
const { useBarSnapshotBars } = await import('./useBarSnapshotBars')
const { __setPressQuietDailyForTests: setMode } = await import('./pressSwitch')

const SYM = 'QUIH'
const DAY = 86400
const N = 400
const NOW = Date.UTC(2026, 11, 10, 16, 0)
const WED = Date.UTC(2026, 11, 9) / 1000
const rows = () => Array.from({ length: N }, (_, i) => ({ t: WED - (N - 1 - i) * DAY, o: 50, h: 60, l: 40, c: 50 + (i % 9), v: 100 }))
const wait = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const candles = (bars) => (bars || []).map((b) => [b.t, b.o, b.h, b.l, b.c, b.v])

function world() {
  const pending = []
  const r = rows(), through = NOW / 1000 - 60
  const hit = { rows: r, n: N, through, savedAt: through * 1000, formingT: null, lastT: r[N - 1].t, wholeFrom: r[0].t, noDayRow: '2026-12-10', of: {} }
  const dev = { packsHere: () => true, peek: () => null, read: vi.fn(async (_s, tf) => (tf === 'D' ? hit : null)) }
  const store = createBarStore({
    request: vi.fn((url) => new Promise((resolve) => pending.push({ url, resolve }))), device: dev, history: null, candle: fakeCandle(), prices: fakePrices(),
    pushEnabled: () => false, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
    io: { memPeekEntry: () => null, idbGet: async () => null, idbGetHistoryEntry: async () => null, memPutMonotonic: () => {}, idbPutMonotonic: async () => {}, idbPutHistory: async () => {} },
  })
  S.store = store
  _resetPrefetchForTests()
  const key = keyOf({ sym: SYM, tf: 'D' })
  const answer = () => act(async () => {
    for (const q of pending.splice(0)) q.resolve({ ticker: SYM, tf: 'D', bars: rows(), contract: 1, cache_key: `b1:${SYM}:D`, series_rev: 9, history_rev: 5, tail_status: 'verified', developing: null })
    await vi.advanceTimersByTimeAsync(50)
  })
  return { store, key, answer, asked: () => pending.length }
}
const ref = (v = null) => ({ current: v })
const params = () => ({
  sym: SYM, resolvedTf: 'D', _barsTf: 'D', _econId: null, showExtended: false, isIntraday: false, breadthSeries: false, replayCutoff: null,
  compareSymbol: null, backgroundWarm: false, deepWarm: false, barsOverride: null, barsOverridePending: false, _liveSane: () => true, _gridQ: '',
  instFetcher: vi.fn(), _pinnedFull: false, _overlayActive: false, barCount: 300, axisWidthRatchetRef: ref(0), barsMutateRef: ref(),
  _timingIdRef: ref(), activeTfRef: ref('D'), _onScreenSrcRef: ref(), _shownTfRef: ref(null), tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false),
  _developingBarISO: () => null, _effLivePrice: () => null, _intradayDeepBackfillEnabled: () => false, _intradaySmoothSwitchEnabled: () => false,
  _storeDevRef: ref(), _storeDevPaintRef: ref(() => {}),
})
function chart() {
  const p = params()
  const h = renderHook((q) => useBarSnapshotBars(q), { initialProps: p })
  return { ...h, bars: () => h.result.current.bars, draw: () => act(async () => { h.rerender({ ...p }) }) }
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); setMode('two') })
afterEach(() => { setMode(null); try { S.store?.dispose?.() } catch { /* */ } S.store = null; _resetPrefetchForTests(); vi.useRealTimers() })

describe('a quiet daily chart whose proof runs out before the answer', () => {
  it('H1, H2 keeps the rows it shows, and the answer changes no candle', async () => {
    const w = world()
    const c = chart()
    await wait(40)
    const shown = candles(c.bars())
    expect(shown.length, 'shown by the rule').toBe(N)
    vi.setSystemTime(NOW + 180_000)
    await c.draw()
    expect(quietDailyPaints(SYM), 'NON-VACUITY: the proof has run out').toBe(false)
    expect([w.asked() > 0, w.store.peek(w.key).restSeen], 'NON-VACUITY: the answer is still out').toEqual([true, false])
    expect(candles(c.bars()), 'the chart was left with nothing').toEqual(shown)
    await w.answer()
    expect(w.store.peek(w.key).restSeen, 'NON-VACUITY: the answer landed').toBe(true)
    expect(candles(c.bars())).toEqual(shown)
    c.unmount()
  })

  it('H3 CONTROL opened after the proof ran out: waits for the answer', async () => {
    const w = world()
    vi.setSystemTime(NOW + 180_000)
    const c = chart()
    await wait(40)
    expect(w.store.peek(w.key)?.deviceRows, 'NON-VACUITY: the device copy is held').toBe(true)
    expect(c.bars()?.length || 0).toBe(0)
    await w.answer()
    expect(c.bars()).toHaveLength(N)
    c.unmount()
  })
})
