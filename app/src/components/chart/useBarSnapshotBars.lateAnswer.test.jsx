// (2026-12-30) A CHART DRAWN FROM A COPY SAVED IN THE MIDDLE OF THE CANDLE BEFORE, ITS SERVER ANSWER OVER A SECOND LATE. Such a copy holds
// no 10:00 candle (a forming one is not saved) and is proven to 10:03. The stream's 10:05 candle waited for the answer a second at
// most (data/barStore/liveFeed `_atMost`; 4 s now); then it lands on the copy, and the chart was drawn with 9:55 and 10:05 side by side.
//   LA1 (red before) the chart is never handed the live candle while the one before it is missing; with the answer it has both
//   LA2 CONTROL: a copy that is whole up to the live candle has it a second after the press, no answer needed
//   LA3 (red before) right after 09:30, yesterday's copy: a regular chart has the live candle a second after the press; with the extended
//       hours on, the pre-market is missing before it, and it is not drawn until the answer
// Through the real hook over a real store: a saved copy, a fake live stream, a server that answers when told to.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { createBarStore } from '../../data/barStore/index'
import { ANSWER_FIRST_MS, LATER_FIRST_MS } from '../../data/barStore/liveFeed'
import { __resetLiveSoonForTests } from '../../data/barStore/liveSoonSwitch'
import { META_VERSION } from '../../data/barStore/persist'
import { keyOf, DEV_SRC } from '../../data/barStore/types'
import { fakeCandle, fakePrices, fakeStream } from '../../data/barStore/testing/fakeFeeds'
import { LIVE_ON_COPY_KEY, __resetLiveOnCopyForTests } from './liveOnCopy'

const S = vi.hoisted(() => ({ store: null }))
vi.mock('../../data/barStore/index', async (orig) => {
  const m = await orig()
  return { ...m, getBarStore: () => S.store }
})
const { useBarSnapshotBars } = await import('./useBarSnapshotBars')

const SYM = 'LATX', K = keyOf({ sym: SYM, tf: '5' })
const DAY = 86400
const et = (hh, mm, ss = 0) => Date.UTC(2026, 10, 18, hh + 5, mm, ss) / 1000   // Wed 2026-11-18 (EST)
const px = (t) => { const i = (t / 60) % 31; const o = 50 + i / 8; return { o, h: o + 0.4, l: o - 0.4, c: o + 0.1, v: 100 + i } }
const rows = (from, to) => { const out = []; for (let t = from; t <= to; t += 300) out.push({ t, ...px(t) }); return out }
const yday = () => rows(et(9, 30) - DAY, et(15, 55) - DAY)
const LIVE = { ...px(et(10, 5)), v: 40 }

/** The browser holds the 5m copy {bars, proven}; nothing else does, and the server is silent until `answer()`. */
function world({ bars, proven }) {
  const pending = []
  const saved = { bars, savedAt: proven * 1000, meta: { v: META_VERSION, key: K, cacheKey: `b1:${SYM}:5:eth-clock`, grid: 'eth-clock', historyRev: 1, seriesRev: proven, tailStatus: 'verified', verifiedThrough: proven, spans: [] } }
  const stream = fakeStream()
  const store = createBarStore({
    request: vi.fn((url) => new Promise((resolve) => pending.push({ url, resolve }))), device: null, history: null, candle: fakeCandle(), prices: fakePrices(),
    pushEnabled: () => true, stream, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
    io: { memPeekEntry: (s, tf) => (s === SYM && String(tf) === '5' ? saved : null), idbGet: async () => null, idbGetHistoryEntry: async () => null,
      memPutMonotonic: () => {}, idbPutMonotonic: async () => {}, idbPutHistory: async () => {} },
  })
  S.store = store
  const answer = () => { for (const r of pending.splice(0)) r.resolve({ ticker: SYM, tf: '5', bars: [...yday(), ...rows(et(9, 30), et(10, 0))], contract: 1, grid: 'eth-clock', session: 'rth',
    cache_key: `b1:${SYM}:5:eth-clock`, series_rev: Date.now(), history_rev: 1, verified_through: et(10, 6), complete_through: et(10, 5), tail_status: 'verified', developing: { t: et(10, 5), ...LIVE, rev: 1 } }) }
  return { store, stream, answer }
}
function params(over) {
  const ref = (v = null) => ({ current: v })
  return {
    sym: SYM, resolvedTf: '5', _barsTf: '5', _econId: null, showExtended: false, isIntraday: true,
    breadthSeries: false, replayCutoff: null, compareSymbol: null, backgroundWarm: false, deepWarm: false,
    barsOverride: null, barsOverridePending: false, _liveSane: () => true, _gridQ: '', instFetcher: vi.fn(),
    _pinnedFull: false, _overlayActive: false, barCount: 600, _intradayDeepArmed: false,
    _setIntradayDeepArmed: () => {}, axisWidthRatchetRef: ref(0), barsMutateRef: ref(), _timingIdRef: ref(),
    activeTfRef: ref('5'), _onScreenSrcRef: ref(), tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false),
    _developingBarISO: () => null, _effLivePrice: () => null,
    _intradayDeepBackfillEnabled: () => false, _intradaySmoothSwitchEnabled: () => false,
    _storeDevRef: ref(), _storeDevPaintRef: ref(() => {}), ...over,
  }
}
/** The chart: the times of the candles it draws now (from `from` on), the one the live channel hands it included. */
async function mount(over) {
  const p = params(over)
  const h = renderHook(() => useBarSnapshotBars(p))
  await act(async () => { await vi.advanceTimersByTimeAsync(5) })
  const drawn = (from = et(9, 45)) => { h.rerender(); const t = new Set((h.result.current.bars ?? []).map((b) => b.t)); if (p._storeDevRef.current) t.add(p._storeDevRef.current.t); return [...t].filter((x) => x >= from).sort() }
  return { h, drawn }
}
const wait = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const frame = (w, t = et(10, 5)) => act(async () => { w.stream.emit(SYM, '5', { sym: SYM, tf: '5', t_s: t, rev: Date.now(), bar: { t: t * 1000, ...LIVE } }) })

const fresh = () => { try { localStorage.removeItem(LIVE_ON_COPY_KEY); localStorage.removeItem('uct.liveSoon') } catch { /* none */ } __resetLiveOnCopyForTests(); __resetLiveSoonForTests() }
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(et(10, 6) * 1000); fresh() })
afterEach(() => { S.store?.dispose(); vi.useRealTimers(); fresh() })

describe('a chart drawn from a copy saved in the middle of the candle before, its answer over a second late', () => {
  it('LA1 (red before) is never drawn with the live candle and without the one before it', async () => {
    const w = world({ bars: [...yday(), ...rows(et(9, 30), et(9, 55))], proven: et(10, 3) })
    const c = await mount()
    expect(c.drawn().length, 'NON-VACUITY: the copy is drawn').toBeGreaterThan(0)
    await frame(w)
    const seen = []
    for (let ms = 0; ms < LATER_FIRST_MS + 1500; ms += 100) {
      await wait(100)
      const t = c.drawn()
      if (t.includes(et(10, 5)) && !t.includes(et(10, 0))) seen.push(ms + 100)
    }
    expect(w.store.peek(K).developing, 'NON-VACUITY: the live candle did land').toMatchObject({ t: et(10, 5), src: DEV_SRC.PUSH })
    expect(w.store.peek(K).restSeen, 'NON-VACUITY: no answer yet').toBe(false)
    expect(seen, 'drawn without the 10:00 candle').toEqual([])
    await act(async () => { w.answer(); await vi.advanceTimersByTimeAsync(50) })
    expect(c.drawn().slice(-3)).toEqual([et(9, 55), et(10, 0), et(10, 5)])
  })

  it('LA2 CONTROL a copy that is whole up to it: drawn with it, no answer needed', async () => {
    const w = world({ bars: [...yday(), ...rows(et(9, 30), et(10, 0))], proven: et(10, 5, 1) })
    const c = await mount()
    await frame(w)
    await wait(ANSWER_FIRST_MS + 100)
    expect(w.store.peek(K).restSeen).toBe(false)
    expect(c.drawn().slice(-2)).toEqual([et(10, 0), et(10, 5)])
  })

  it('LA3 (red before) right after 09:30, over yesterday\'s copy: a regular chart has it, one with the extended hours on waits for the pre-market', async () => {
    for (const showExtended of [false, true]) {
      vi.setSystemTime(et(9, 33) * 1000)
      const w = world({ bars: yday(), proven: et(16, 1) - DAY })
      const c = await mount({ showExtended })
      await frame(w, et(9, 30))
      await wait(ANSWER_FIRST_MS + 100)
      expect(w.store.peek(K).restSeen, 'NON-VACUITY: no answer').toBe(false)
      const last = c.drawn(et(15, 50) - DAY)
      if (showExtended) expect(last, 'extended').not.toContain(et(9, 30))
      else expect(last, 'regular').toEqual([et(15, 50) - DAY, et(15, 55) - DAY, et(9, 30)])
      c.h.unmount(); w.store.dispose()
    }
  })
})
