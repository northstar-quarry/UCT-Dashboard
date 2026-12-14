// ⭐ (2026-12-14) A TIMEFRAME PRESS COMMITS A COPY THE TAIL ASKED AHEAD PROVED CURRENT (prefetch.tailWarmed). The shown
// symbol's other timeframes have their `since=` tails asked ahead (prefetch.keepTails): one-shot asks, whose network
// record is gone a few seconds after the answer lands. A quiet name's answer holds no row in the forming bucket (nothing
// printed yet), and the press's unanswered rule held such a copy for its own read, the same request again:
//   TW1 answered in this bucket, 7 s before the press: the press paints at once (no hold), the copy's rows
//   TW2 CONTROL (the freshness bound): the same copy answered 12 s before the press (> DEV_STALE_MS) is held, as before
//   TW3 CONTROL (the bucket): answered in the PREVIOUS minute, 7 s before the press: held, as before
// Harness: useBarSnapshotBars.keptCopyHold.test.jsx's (the real hook over a real store, fake server). Synthetic prices.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { createBarStore } from '../../data/barStore/index'
import { DEV_STALE_MS } from '../../data/barStore/prefetch'

const S = vi.hoisted(() => ({ store: null }))
vi.mock('../../data/barStore/index', async (orig) => {
  const m = await orig()
  return { ...m, getBarStore: () => S.store }
})
const { useBarSnapshotBars } = await import('./useBarSnapshotBars')

const SYM = 'SIMW'
const utc = (d, h, m, s = 0) => Date.UTC(2026, 10, d, h, m, s)          // Nov 2026 is EST (UTC-5)
const OPEN = (d) => utc(d, 14, 30) / 1000
const px = (ms) => Math.round((100 + Math.sin(ms / 7000) * 2 + (ms % 997) / 1000) * 100) / 100

function agg(tfMin, b, uptoMs) {
  const end = Math.min(uptoMs, (b + tfMin * 60) * 1000 - 1)
  if (end < b * 1000) return null
  let o = px(b * 1000), h = o, l = o, c = o
  for (let ms = b * 1000; ms <= end; ms += 1000) { const p = px(ms); h = Math.max(h, p); l = Math.min(l, p); c = p }
  return { t: b, o, h, l, c, v: 100 }
}
/** The server's answer at `nowMs`: today's session, developing bar included; `quiet`: nothing printed in the forming
 *  bucket (its closed rows only, the server's proof through now). */
function answer(tfMin, nowMs, { quiet = false } = {}) {
  const nowS = Math.floor(nowMs / 1000)
  const bars = []
  for (let b = OPEN(13); b * 1000 <= nowMs; b += tfMin * 60) {
    if (quiet && b + tfMin * 60 > nowS) break
    const a = agg(tfMin, b, nowMs); if (a) bars.push(a)
  }
  const last = bars.at(-1)
  return {
    bars, contract: 1, grid: 'session', session: 'rth', cache_key: `b1:${SYM}:${tfMin}:session`, series_rev: nowMs, history_rev: 7,
    verified_through: nowS - 1, complete_through: null,
    developing: !quiet && last && last.t + tfMin * 60 > nowS ? { ...last, rev: nowMs } : null, tail_status: 'verified',
  }
}

const NO_IO = {
  memPeekEntry: () => null, idbGet: async () => null, idbGetHistoryEntry: async () => null,
  memPutMonotonic: () => {}, idbPutMonotonic: async () => {}, idbPutHistory: async () => {},
}

/** The 1m key answers quietly; its first answer (the tail asked ahead) at once, every later one (the press's own) late. */
function world() {
  let first1 = true
  const asks = []
  const request = vi.fn((url) => new Promise((resolve) => {
    const tf = Number(/[?&]tf=(\w+)/.exec(url)?.[1])
    if (tf === 1) {
      asks.push(Date.now())
      const ms = first1 ? 20 : 400
      first1 = false
      setTimeout(() => resolve(answer(1, Date.now(), { quiet: true })), ms)
      return
    }
    setTimeout(() => resolve(answer(tf, Date.now())), 20)
  }))
  const store = createBarStore({
    request, history: null, pushEnabled: () => false,
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), io: NO_IO,
  })
  S.store = store
  return { store, asks }
}

function params(over) {
  const ref = (v = null) => ({ current: v })
  return {
    sym: SYM, resolvedTf: '5', _barsTf: '5', _econId: null, showExtended: false, isIntraday: true,
    breadthSeries: false, replayCutoff: null, compareSymbol: null, backgroundWarm: false, deepWarm: false,
    barsOverride: null, barsOverridePending: false, _liveSane: () => true, _gridQ: '', instFetcher: vi.fn(),
    _pinnedFull: false, _overlayActive: false, barCount: 100, _intradayDeepArmed: false,
    _setIntradayDeepArmed: () => {}, axisWidthRatchetRef: ref(0), barsMutateRef: ref(), _timingIdRef: ref(),
    activeTfRef: ref('5'), _onScreenSrcRef: ref(), _shownTfRef: ref(null), tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false),
    _developingBarISO: () => null, _effLivePrice: () => null,
    _intradayDeepBackfillEnabled: () => false, _intradaySmoothSwitchEnabled: () => false,
    _storeDevRef: ref(), _storeDevPaintRef: ref(() => {}),
    ...over,
  }
}

afterEach(() => { S.store?.dispose(); vi.useRealTimers() })

/** The 5m chart shows; at `warmAt` the 1m tail is asked ahead (a one-shot ask, as keepTails makes it); at `pressAt` the
 *  member presses 1m. Returns the hook, the press's props and the press time. */
async function warmThenPress(startAt, warmAt, pressAt) {
  vi.useFakeTimers()
  vi.setSystemTime(startAt)
  const w = world()
  const key1 = `${SYM}_1`
  const p = params()
  const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
  await act(async () => { await vi.advanceTimersByTimeAsync(warmAt - startAt) })
  h.rerender(p)
  await act(async () => {
    const asked = w.store.ensure(key1, { until: [], priority: 'visible' })
    await vi.advanceTimersByTimeAsync(100)
    await asked
  })
  expect(w.asks.length, '(precondition) the tail asked ahead').toBe(1)
  expect(w.store.peek(key1)?.restSeen, '(precondition) its answer is held').toBe(true)
  await act(async () => { await vi.advanceTimersByTimeAsync(pressAt - Date.now()) })
  h.rerender(p)
  expect(w.store.network.answered(key1), '(non-vacuous) the one-shot record is gone: the press reads it unanswered').toBe(false)
  const q = { ...p, resolvedTf: '1', _barsTf: '1', activeTfRef: { current: '1' } }
  q._onScreenSrcRef.current = { sym: SYM, tf: '5', ext: false, bars: h.result.current.bars }
  q._shownTfRef.current = { sym: SYM, tf: '5' }
  h.rerender(q)
  await act(async () => { await vi.advanceTimersByTimeAsync(10) })
  h.rerender(q)
  return { h, q, w }
}

describe('a press onto a copy the tail asked ahead proved current', () => {
  it('TW1 answered in this bucket 7 s before the press: paints at once', async () => {
    const { h } = await warmThenPress(utc(13, 16, 50, 10), utc(13, 16, 50, 15), utc(13, 16, 50, 22))
    expect(h.result.current._tfSwitchHold, 'no hold: the warmed tail proved the copy').toBe(false)
    const b = h.result.current.bars
    expect(Array.isArray(b) && b.length > 0, 'the copy\'s rows paint').toBe(true)
  })

  it('TW2 CONTROL answered 12 s before the press (> DEV_STALE_MS): held for the press\'s own read, as before', async () => {
    expect(DEV_STALE_MS).toBe(10_000)
    const { h, q } = await warmThenPress(utc(13, 16, 50, 5), utc(13, 16, 50, 10), utc(13, 16, 50, 22))
    expect(h.result.current._tfSwitchHold, 'held').toBe(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(600) })
    h.rerender(q)
    expect(h.result.current._tfSwitchHold, 'released by the press\'s own answer').toBe(false)
  })

  it('TW3 CONTROL answered in the previous minute: held, as before', async () => {
    const { h } = await warmThenPress(utc(13, 16, 49, 50), utc(13, 16, 49, 55), utc(13, 16, 50, 2))
    expect(h.result.current._tfSwitchHold, 'held').toBe(true)
  })
})
