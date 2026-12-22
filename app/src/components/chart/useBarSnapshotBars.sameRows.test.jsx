// ⭐⭐ (2026-12-21) SAME ROWS, THROUGH THE CHART'S HOOK AND THE REAL STORE (data/barStore/adapter.js SAME ROWS; useNeighborFrames
// deriveSession). A real store (createBarStore) with a fake device source and a server that answers when told to,
// mid-session. The chart paints the device's copy; then the server's first answer lands. Synthetic symbols and prices.
//   HR1 the answer holds the same candles: the store re-sources every row it carries (new objects, a new array), and the
//       chart's hook hands out THE ARRAY IT ALREADY DREW; the answer's marks are rendered (`data` is the answer now)
//   HR2 ...with the key's pre-market row too (the device's regular-session copy has none): the hook's rows gain that row
//       and every other row is the object already drawn; the regular-hours session rows are THE ARRAY ALREADY DRAWN
//   HR3 ...one closed row's price differs: exactly that row is new in the hook's rows and in the session rows
//   HR4 ...one closed row's volume differs: the same
//   HR5 ...every row differs (a split-adjusted answer): no row of the device's copy is left
//   OFF the control: with SAME ROWS off HR1 hands out a new array of new rows (what every answer cost)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { createBarStore } from '../../data/barStore/index'
import { keyOf } from '../../data/barStore/types'
import { fakeCandle, fakePrices } from '../../data/barStore/testing/fakeFeeds'
import { _resetAdapterMemos, __setSameRowsForTests, legacyRowStats } from '../../data/barStore/adapter'
import { deriveSession } from './useNeighborFrames'
import { __setNeighborFramesForTests, __resetDerivedForTests } from './neighborFrames'
import { tailStart } from './tailDerive'
import * as speed from '../../lib/chartSpeed'

const S = vi.hoisted(() => ({ store: null }))
vi.mock('../../data/barStore/index', async (orig) => {
  const m = await orig()
  return { ...m, getBarStore: () => S.store }
})
const { useBarSnapshotBars } = await import('./useBarSnapshotBars')

const SYM = 'NEWB'
const DAY = 86400
const et = (hh, mm, ss = 0) => Date.UTC(2026, 10, 18, hh + 5, mm, ss) / 1000   // Wed 2026-11-18 (EST)
const px = (t) => { const i = (t / 60) % 31; const o = 50 + i / 8; return { o, h: o + 0.4, l: o - 0.4, c: o + 0.1, v: 100 + i } }
function rows(from, upto) {
  const out = []
  for (let t = from; t + 300 <= upto; t += 300) out.push({ t, ...px(t) })
  return out
}
const yday = () => rows(et(9, 30) - DAY, et(16, 0) - DAY)
const today = () => rows(et(9, 30), et(10, 0))
const FORMING = () => ({ t: et(10, 0), ...px(et(10, 0)) })
const PRE = () => ({ t: et(9, 0), ...px(et(9, 0)) })
const NO_IO = {
  memPeekEntry: () => null, idbGet: async () => null, idbGetHistoryEntry: async () => null,
  memPutMonotonic: () => {}, idbPutMonotonic: async () => {}, idbPutHistory: async () => {},
}
const K = keyOf({ sym: SYM, tf: '5' })
const drawn = (r) => ({ t: r.t, o: r.o, h: r.h, l: r.l, c: r.c, v: r.v })

/** A store whose device holds the regular-session 5m copy as of 10:04 and whose server answers on `answer(closed)`. */
function world() {
  const pending = []
  const request = vi.fn((url) => new Promise((resolve) => pending.push({ url, resolve })))
  const hit = () => ({ rows: [...yday(), ...today(), FORMING()], through: et(10, 4), savedAt: et(10, 4) * 1000, formingT: et(10, 0) })
  const device = { peek: vi.fn((s, t) => (s === SYM && String(t) === '5' ? hit() : null)), read: vi.fn(async (s, t) => (s === SYM && String(t) === '5' ? hit() : null)) }
  const store = createBarStore({
    request, device, history: null, candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => false,
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), io: NO_IO,
  })
  S.store = store
  const answer = (closed) => {
    const now = Math.floor(Date.now() / 1000)
    const body = {
      ticker: SYM, tf: '5', bars: closed, contract: 1, grid: 'eth-clock', session: 'rth', cache_key: `b1:${SYM}:5:eth-clock`,
      series_rev: now, history_rev: 1, verified_through: now - 2, complete_through: et(10, 0), tail_status: 'verified',
      developing: { ...FORMING(), rev: now },
    }
    for (const r of pending.splice(0)) r.resolve(body)
  }
  return { store, request, answer }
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
const SESSION = { session: { p: { intradayLike: true, isIntraday: true, showExtended: false, tf: '5' }, sig: 'sess|rth|5' } }

/** the chart on the device's copy, painted: { w, h, p, bars (the array drawn), session (its regular-hours rows), base } */
async function shown() {
  const w = world()
  const p = params()
  const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
  await act(async () => { await vi.advanceTimersByTimeAsync(5) })
  h.rerender(p)
  const bars = h.result.current.bars
  expect(bars?.length, 'NON-VACUITY: the device copy is painted').toBe(yday().length + today().length + 1)
  const base = w.store.getBaseSnapshot(K)
  expect(base.source).toBe('device')
  expect(base.restSeen).toBe(false)
  expect(h.result.current.data, 'no answer yet').toBeUndefined()
  return { w, h, p, bars, base, session: deriveSession(bars, SESSION) }
}
async function answered(x, closed) {
  await act(async () => { x.w.answer(closed); await vi.advanceTimersByTimeAsync(50) })
  x.h.rerender(x.p)
  const base = x.w.store.getBaseSnapshot(K)
  expect(base.restSeen, 'NON-VACUITY: the answer landed').toBe(true)
  return { base, bars: x.h.result.current.bars }
}
const newAt = (a, b) => b.map((r) => (a.includes(r) ? null : r.t)).filter((t) => t != null)

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(et(10, 4, 30) * 1000)
  document.cookie = 'uct_device_store=; max-age=0; path=/'; speed.__resetChartSpeedForTests()
  _resetAdapterMemos(); __setSameRowsForTests(true); __setNeighborFramesForTests(true); __resetDerivedForTests()
})
afterEach(() => {
  S.store?.dispose(); vi.useRealTimers(); document.cookie = 'uct_device_store=; max-age=0; path=/'; speed.__resetChartSpeedForTests()
  __setSameRowsForTests(null); __setNeighborFramesForTests(null)
})

describe('the server\u2019s first answer over the device copy the chart drew', () => {
  it('HR1 the same candles: the array already drawn, the answer\u2019s marks rendered', async () => {
    const x = await shown()
    const kept0 = legacyRowStats().kept
    const { base, bars } = await answered(x, [...yday(), ...today()])
    expect(base.bars, 'NON-VACUITY: the store made a new array').not.toBe(x.base.bars)
    expect(base.bars.filter((r, i) => r !== x.base.bars[i]).length, 'NON-VACUITY: ...of new objects for every row the answer carries').toBe(base.bars.length)
    expect(base.bars.every((r) => r.src === 'rest')).toBe(true)
    expect(bars, 'the hook hands out the array it drew').toBe(x.bars)
    expect(legacyRowStats().kept).toBeGreaterThan(kept0)
    expect(deriveSession(bars, SESSION)).toBe(x.session)
    // ...and the answer is what the chart renders from now
    expect(x.h.result.current.data?.tail_status).toBe('verified')
    expect(x.h.result.current.data?.bars).toBe(x.bars)
    expect(bars.map(drawn)).toEqual([...yday(), ...today(), FORMING()].map(drawn))
  })

  it('HR2 ...with the pre-market row of the shared key: one row joins, the regular-hours rows are the array drawn', async () => {
    const x = await shown()
    const { base, bars } = await answered(x, [...yday(), PRE(), ...today()])
    expect(base.bars.some((r) => r.t === et(9, 0)), 'NON-VACUITY: the key holds the pre-market row now').toBe(true)
    expect(bars).not.toBe(x.bars)
    expect(newAt(x.bars, bars), 'every other row is the object already drawn').toEqual([et(9, 0)])
    expect(tailStart(x.bars, bars), 'NON-VACUITY: a row joined in the middle: no tail path, the filter runs').toBe(-1)
    expect(deriveSession(bars, SESSION), 'the session rows the chart draws').toBe(x.session)
  })

  it.each([
    ['HR3 the price', (r) => ({ ...r, c: r.c + 0.5, h: r.h + 0.5 })],
    ['HR4 the volume', (r) => ({ ...r, v: r.v + 41 })],
  ])('%s of one closed row differs: exactly that row is new', async (_n, move) => {
    const x = await shown()
    const closed = [...yday(), ...today()]
    const k = closed.length - 3
    closed[k] = move(closed[k])
    const { bars } = await answered(x, closed)
    expect(bars).not.toBe(x.bars)
    expect(newAt(x.bars, bars)).toEqual([closed[k].t])
    expect(drawn(bars.find((r) => r.t === closed[k].t))).toEqual(drawn(closed[k]))
    const session = deriveSession(bars, SESSION)
    expect(session).not.toBe(x.session)
    expect(newAt(x.session, session)).toEqual([closed[k].t])
    expect(bars.map(drawn)).toEqual([...closed, FORMING()].map(drawn))
  })

  it('HR5 every row differs (a split-adjusted answer): no row of the device copy is left', async () => {
    const x = await shown()
    const half = (r) => ({ ...r, o: r.o / 2, h: r.h / 2, l: r.l / 2, c: r.c / 2, v: r.v * 2 })
    const closed = [...yday(), ...today()].map(half)
    const { bars } = await answered(x, closed)
    expect(bars.slice(0, closed.length).map(drawn)).toEqual(closed.map(drawn))
    expect(bars.slice(0, closed.length).some((r) => x.bars.includes(r))).toBe(false)
  })

  it('OFF (the control): the same candles are a new array of new rows', async () => {
    __setSameRowsForTests(false)
    const x = await shown()
    const { bars } = await answered(x, [...yday(), ...today()])
    expect(bars).not.toBe(x.bars)
    expect(newAt(x.bars, bars).length, 'every answered row is a new object').toBeGreaterThanOrEqual(yday().length + today().length)
    expect(deriveSession(bars, SESSION)).not.toBe(x.session)
    expect(bars.map(drawn)).toEqual(x.bars.map(drawn))
  })
})
