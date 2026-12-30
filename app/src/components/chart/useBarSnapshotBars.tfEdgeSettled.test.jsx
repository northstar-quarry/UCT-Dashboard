// ⭐⭐ (2026-11-28, the cloud A/B 46189223283: ACGLN M -> 1m, 125-252 ms per press, all of it the hold below waiting on a
// one-row `since=` delta, on a Saturday) A TIMEFRAME PRESS ONTO AN EDGE SETTLED BY PROOF PAINTS AT THE PRESS. Through the
// real hook over a real store (the tfSwitch harness's shape):
//   E1 the session is closed and the key's server proof (`verified_through`) reaches the last close: a thin tail (its
//      last print 15:57, the close 16:00) paints at the press, no wait for the answer
//   E2 the same copy with a proof short of the close holds for the answer, exactly as before (H1 of the tfSwitch rail)
//   E3 no proof at all: holds for the answer, as before
//   (at the end) an index name: the server says nothing of its tail, only when its source was read
// The proof rules themselves (half day, extended close, Monday pre-market, the stream's continuity, a reconnect):
// data/barStore/prefetch.edgeSettled.test.js.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { createBarStore } from '../../data/barStore/index'
import { keyOf } from '../../data/barStore/types'
import { intradayBarCurrentness, CURRENTNESS } from '../../utils/marketSession'
import { fakeCandle, fakePrices } from '../../data/barStore/testing/fakeFeeds'
import { __setPressIndexClockForTests } from './pressSwitch'

const S = vi.hoisted(() => ({ store: null }))
vi.mock('../../data/barStore/index', async (orig) => {
  const m = await orig()
  return { ...m, getBarStore: () => S.store }
})
vi.mock('../../data/barStore/prefetch', async (orig) => {
  const m = await orig()
  // the module facade over THIS test's store (the hook reads the facade)
  let pf = null
  return { ...m, edgeSettled: (key, opts) => { if (!pf || pf.__store !== S.store) { pf = m.createPrefetch({ store: S.store, tickerMeta: () => {}, now: () => Date.now() }); pf.__store = S.store } return pf.edgeSettled(key, opts) } }
})
const { useBarSnapshotBars } = await import('./useBarSnapshotBars')

let SYM = 'SIMN'
const utc = (d, h, m, s = 0) => Date.UTC(2026, 10, d, h, m, s)          // Nov 2026 is EST (UTC-5)
const OPEN = (d) => utc(d, 14, 30) / 1000
const CLOSE13 = utc(13, 21, 0) / 1000                                      // Fri 11-13 16:00 ET
// the proof a Saturday answer carries for a regular view: the live stream's watermark through the extended close
const WATERMARK = utc(14, 1, 0) / 1000                                    // Fri 11-13 20:00 ET
const PRESS = utc(14, 16, 0)                                               // Sat 11-14 11:00 ET
let K1, K5
const name = (sym) => { SYM = sym; K1 = keyOf({ sym, tf: '1' }); K5 = keyOf({ sym, tf: '5' }) }
name('SIMN')

/** Friday's rows of `tf` minutes from the open through `lastMin` minutes after it (a thin tail stops short of the close). */
function friday(tf, lastMin, verifiedThrough) {
  const bars = []
  for (let b = OPEN(13); b <= OPEN(13) + lastMin * 60; b += tf * 60) bars.push({ t: b, o: 10, h: 10.5, l: 9.5, c: 10.2, v: 100 })
  return {
    bars, contract: 1, grid: 'session', session: 'rth', cache_key: `b1:${SYM}:${tf}:session`, series_rev: 1, history_rev: 7,
    verified_through: verifiedThrough, complete_through: null, developing: null, tail_status: 'current',
  }
}
const NO_IO = {
  memPeekEntry: () => null, idbGet: async () => null, idbGetHistoryEntry: async () => null,
  memPutMonotonic: () => {}, idbPutMonotonic: async () => {}, idbPutHistory: async () => {},
}

function world(vt1, { local = false, noK1 = false, landedAt = null, index = null } = {}) {
  const request = vi.fn((url) => new Promise((resolve) => {
    const tf = Number(/[?&]tf=(\w+)/.exec(url)?.[1])
    setTimeout(() => resolve(friday(tf, tf === 1 ? 387 : 385, CLOSE13)), 3_000)   // the answer, 3 s after it is asked
  }))
  const store = createBarStore({
    request, candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => false,
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), io: NO_IO,
  })
  S.store = store
  // Saturday morning (the A/B's case: the copy read with no session expected, its status derived then): both keys held,
  // the 1m one with the proof under test, as a server answer or (`local`) as a saved copy; nothing subscribed since
  vi.setSystemTime(utc(14, 15, 0))
  store.registry.dispatch(K5, { type: 'rest-full', key: K5, gen: 0, payload: friday(5, 385, CLOSE13) })
  if (noK1) { /* the caller seeds the 1m key */ } else if (local) {
    const a = friday(1, 387, vt1)
    store.registry.dispatch(K1, { type: 'mem-hit', key: K1, gen: 0, payload: { bars: a.bars, verified_through: a.verified_through } })
  } else {
    // (review of #4348, F3) the store records when the answer that set the proof LANDED (reducer `verifiedAt`): `landedAt`
    // dispatches it then (default: now, Saturday morning)
    if (landedAt != null) vi.setSystemTime(landedAt * 1000)
    store.registry.dispatch(K1, { type: 'rest-full', key: K1, gen: 0, payload: { ...friday(1, index ? 389 : 387, vt1), ...index } })   // 1m: last print 15:57
    // (...and its status read again on Saturday morning, as the registry's tick does)
    if (landedAt != null) { vi.setSystemTime(utc(14, 15, 0)); store.registry.tick() }
  }
  // (the fixture is the A/B's: the tail itself (15:57) is short of the close, so only the proof can release it: the same
  // tail without the proof is not current. (2026-12-09, #4378 item 2) The store's own status now reads the same proof as
  // the switch (a proven status, `current` included, landed after the close's lag window), so it may call it current too.)
  if (!noK1) {
    expect(intradayBarCurrentness({ tf: '1', tailT: OPEN(13) + 387 * 60, nowMs: Date.now(), serverStatus: 'current', pending: true }))
      .toBe(CURRENTNESS.UPDATING)
  }
  return { store, request }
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
    _storeDevRef: ref(), _storeDevPaintRef: ref(() => {}),
    ...over,
  }
}

/** Mount on 5m on Saturday, let it settle, then press 1m the way StockChart does. */
async function press() {
  vi.setSystemTime(PRESS - 10_000)
  let p = params()
  const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
  for (let i = 0; i < 6; i++) { await act(async () => { await vi.advanceTimersByTimeAsync(1000) }); h.rerender(p) }
  expect(h.result.current.bars?.length, 'NON-VACUITY: the 5m chart is on screen before the press').toBeGreaterThan(0)
  p = { ...p, resolvedTf: '1', _barsTf: '1' }
  p._onScreenSrcRef.current = { sym: SYM, tf: '5', ext: false, bars: h.result.current.bars }
  h.rerender(p)
  return { h, p, at: () => ({ bars: h.result.current.bars, hold: h.result.current._tfSwitchHold }) }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { S.store?.dispose(); vi.useRealTimers() })

describe('a timeframe press onto a closed session\'s edge', () => {
  it('E1 the server proof reaches the close: the thin 1m tail paints AT the press, the answer still 3 s away', async () => {
    world(WATERMARK)
    const { at } = await press()
    const f = at()
    expect(f.hold).toBe(false)
    expect(f.bars?.at(-1)?.t).toBe(OPEN(13) + 387 * 60)   // 15:57, as held
  })
  it('E2 a proof short of the close (15:58): the press holds for the answer, as before', async () => {
    world(CLOSE13 - 120)
    const { h, p, at } = await press()
    expect(at().hold).toBe(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(3_500) })
    h.rerender(p)
    expect(at().hold).toBe(false)
  })
  it('E4 the proof on a SAVED copy (no server answer this life): painted at the press, whole (its 15:57 candle included)', async () => {
    world(WATERMARK, { local: true })
    const { at } = await press()
    const f = at()
    expect(f.hold).toBe(false)
    expect(f.bars?.at(-1)?.t).toBe(OPEN(13) + 387 * 60)
  })
  it('E4b the same saved copy without the proof is HELD for the answer (cloud A/B 46211526393, EVGN: never stale-then-jump)', async () => {
    world(null, { local: true })
    const { h, p, at } = await press()
    expect(at().hold).toBe(true)
    expect(at().bars ?? null).toBe(null)
    await act(async () => { await vi.advanceTimersByTimeAsync(3_500) })
    h.rerender(p)
    expect(at().hold, 'the answer ends the hold').toBe(false)
    expect(at().bars?.at(-1)?.t).toBe(OPEN(13) + 387 * 60)
  })
  it('E6 a press from D onto a cold 1m saved copy (no 1m drawn before): held for the answer without proof, painted at once with it', async () => {
    for (const [vt, held] of [[null, true], [WATERMARK, false]]) {
      world(vt, { local: true })
      vi.setSystemTime(PRESS)
      const ref = (v = null) => ({ current: v })
      const p = params({ resolvedTf: '1', _barsTf: '1', activeTfRef: ref('1'), _shownTfRef: ref({ sym: SYM, tf: 'D' }) })
      const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
      const bars = h.result.current.bars
      if (held) expect(bars ?? null, 'an unproven local copy was painted on the press').toBe(null)
      else expect(bars?.at(-1)?.t, 'a proven local copy was held').toBe(OPEN(13) + 387 * 60)
      h.unmount()
      S.store?.dispose()
    }
  })
  it('E5 the AFTER-CLOSE LAG: an answer that landed 1 s past the close (its proof stamped then) neither releases the hold nor paints a saved copy whole', async () => {
    world(CLOSE13 + 1, { landedAt: CLOSE13 + 1 })
    // (2026-12-09) the store's own status applies the same lag guard (marketSession TAIL_LAG_WINDOW_MS): not current either
    expect(['updating', 'provisional']).toContain(S.store.peek(K1).status)
    const a = await press()
    expect(a.at().hold).toBe(true)
    S.store?.dispose()
    world(CLOSE13 + 1, { local: true })
    const b = await press()
    expect(b.at().bars?.at(-1)?.t ?? null).not.toBe(OPEN(13) + 387 * 60)
  })
  it('E7 (review of #3156) an ANSWER of an earlier life (read in session at 15:30, kept in memory): an off-hours press holds, then completes', async () => {
    for (const path of ['tfSwitch', 'fromDaily']) {
      world(null, { noK1: true })
      // the 1m key as the session left it: answered at 15:30 with its rows to 15:29 and a proof through then only
      vi.setSystemTime(utc(13, 20, 30))
      // (its tail `verified` then: the status the store derives from it stays settled out of session, the stale case)
      S.store.registry.dispatch(K1, { type: 'rest-full', key: K1, gen: 0, payload: { ...friday(1, 359, utc(13, 20, 30) / 1000), tail_status: 'verified' } })
      expect(S.store.peek(K1).restSeen, 'NON-VACUITY: a server answer is held').toBe(true)
      let h, p, at
      if (path === 'tfSwitch') ({ h, p, at } = await press())
      else {
        vi.setSystemTime(PRESS)
        const ref = (v = null) => ({ current: v })
        p = params({ resolvedTf: '1', _barsTf: '1', activeTfRef: ref('1'), _shownTfRef: ref({ sym: SYM, tf: 'D' }) })
        h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
        at = () => ({ bars: h.result.current.bars, hold: h.result.current._tfSwitchHold })
      }
      expect(at().bars?.at(-1)?.t ?? null, `${path}: the 15:29 tail was painted at 17:00`).not.toBe(OPEN(13) + 359 * 60)
      await act(async () => { await vi.advanceTimersByTimeAsync(3_500) })
      h.rerender(p)
      expect(at().bars?.at(-1)?.t, `${path}: the answer completes it`).toBe(OPEN(13) + 387 * 60)
      h.unmount()
      S.store?.dispose()
    }
  })
  it('E3 no proof: holds for the answer, as before', async () => {
    world(null)
    const { at } = await press()
    expect(at().hold).toBe(true)
  })
})

describe('an index: no proof and no word on its tail, only when the server read its source (pressSwitch `indexClock`)', () => {
  beforeAll(() => name('SPX'))
  afterAll(() => name('SIMN'))
  it.each([['at 17:00: painted at the press', utc(13, 22, 0), true, false], ['a minute after the close: held for the answer', utc(13, 21, 1), true, true], ['at 17:00, the switch off: held, as before', utc(13, 22, 0), false, true]])('read %s', async (_, readAt, on, hold) => {
    __setPressIndexClockForTests(on)
    try {
      world(null, { index: { tail_status: null, series_rev: null, history_rev: null, refreshed_at: readAt / 1000 } })
      const f = (await press()).at()
      expect(f.hold).toBe(hold)
      if (!hold) expect(f.bars?.at(-1)?.t).toBe(OPEN(13) + 389 * 60)
    } finally { __setPressIndexClockForTests(null) }
  })
})
