// A SWITCH RIGHT AFTER A BAR CLOSES (2026-12-30, pressSwitch `turn`; prefetch `_justTurned`). 21 presses in that day's runs held the old
// ticker to the 4 s guard and then showed the rows they had held since 0.1 s after the press. Through the REAL switch (useSymbolHandoff),
// the REAL chart rule (useBarSnapshotBars), the real store and facade, over a server that proves a minute as the real one does
// (data/barStore/testing/turnMarket). Every frame the charts commit is recorded.
//   H1  (the wait first) 2 s after the turn of a 1m / 5m / 15m / 60m bar: off, B at the guard; on, with its own answer, one request;
//       never a blank frame, and the same rows
//   H2  pressed just before the turn, answered just after it; H3 pressed 6 s after it, the market's minute 12 s late
//   H4  B held and answered before the turn (a row ahead): on, in the very commit of the press
//   H5  a linked group: every chart in one frame, though only one of them had a bar close
//   H6  what is still waited for: a proof one minute older, the session's first bar
//   H7  the bar itself comes when it lands: the chart, shown, draws it
import { render, act } from '@testing-library/react'
import { useLayoutEffect, useRef } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const S = vi.hoisted(() => ({ store: null }))
vi.mock('../components/chart/barStoreSwitch', async (orig) => ({ ...(await orig()), BARSTORE: true }))
vi.mock('../data/barStore/index', async (orig) => ({ ...(await orig()), getBarStore: () => S.store }))
vi.mock('../components/chart/engine/serverCompute', async (orig) => ({ ...(await orig()), columnsReadyFor: () => true, whenColumnsReady: async () => true, warmColumnsFor: () => {} }))

const { createBarStore } = await import('../data/barStore/index')
const { _resetPrefetchForTests, prefetch } = await import('../data/barStore/prefetch')
const { fakeStream, fakeCandle, fakePrices } = await import('../data/barStore/testing/fakeFeeds')
const { et, steady } = await import('../data/barStore/testing/quietMarket')
const { turnAnswer, pastRows } = await import('../data/barStore/testing/turnMarket')
const { useBarSnapshotBars } = await import('../components/chart/useBarSnapshotBars')
const { __setPressTurnForTests } = await import('../components/chart/pressSwitch')
const useSymbolHandoff = (await import('./useSymbolHandoff')).default
const { __resetHandoffGroupsForTests } = await import('./handoffGroups')
const { HANDOFF_HANG_MS } = await import('./handoffBudget')
const { keyOf } = await import('../data/barStore/types')

const FRI = '2026-11-20'
const T = (h, m = 0, s = 0) => et(FRI, h, m, s)
const NAMES = { AAA: steady(T(9, 30), T(15, 59)), BBB: steady(T(9, 30), T(9, 41)), CCC: steady(T(9, 30), T(15, 59)), EEE: [] }   // (B: nothing since 09:41; E: nothing today)
const NO_IO = { memPeekEntry: () => null, idbGet: async () => null, idbGetHistoryEntry: async () => null, memPutMonotonic: () => {}, idbPutMonotonic: async () => {}, idbPutHistory: async () => {} }

function world() {
  const server = { ms: 90, land: undefined }
  const asked = []
  const request = (url) => new Promise((resolve, reject) => {
    const m = /^\/api\/bars\/(\w+)\?tf=(\w+)\b/.exec(String(url))
    if (!m) { reject(new Error('not in this rail')); return }
    asked.push({ sym: m[1], tf: m[2], at: Date.now() })
    setTimeout(() => {
      const since = Number(/[?&]since=(\d+)/.exec(url)?.[1] ?? NaN)
      const a = turnAnswer(m[1], NAMES[m[1]], m[2], Date.now(), { land: server.land, past: pastRows(m[2], FRI) })
      resolve(Number.isFinite(since) ? { ...a, bars: a.bars.filter((b) => b.t >= since) } : a)
    }, server.ms)
  })
  const store = createBarStore({
    request, device: null, history: null, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => false,
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), io: NO_IO,
  })
  S.store = store
  return { store, server, asks: (sym, from = 0) => asked.filter((a) => a.sym === sym && a.at >= from).length }
}

const ref = (v = null) => ({ current: v })
const NOOP = () => {}, NULLF = () => null, FALSEF = () => false, TRUEF = () => true, INST = async () => null
const chartParams = (sym, tf, refs) => ({
  sym, resolvedTf: tf, _barsTf: tf, _econId: null, showExtended: false, isIntraday: true, breadthSeries: false, replayCutoff: null, compareSymbol: null,
  backgroundWarm: false, deepWarm: false, barsOverride: null, barsOverridePending: false, _liveSane: TRUEF, _gridQ: '', instFetcher: INST,
  _pinnedFull: false, _overlayActive: false, barCount: 600, _intradayDeepArmed: false, _setIntradayDeepArmed: NOOP, _developingBarISO: NULLF,
  _effLivePrice: NULLF, _intradayDeepBackfillEnabled: FALSEF, _intradaySmoothSwitchEnabled: FALSEF, ...refs,
})
function Chart({ sym, tf, group, i, slots, log }) {
  const shown = useSymbolHandoff(sym, tf, { showExtended: false, group })
  const refs = useRef(null)
  if (!refs.current) {
    refs.current = {
      axisWidthRatchetRef: ref(0), barsMutateRef: ref(), _timingIdRef: ref(), activeTfRef: ref(tf), _onScreenSrcRef: ref(),
      tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false), _storeDevRef: ref(), _storeDevPaintRef: ref(NOOP),
    }
  }
  const { bars } = useBarSnapshotBars(chartParams(shown, tf, refs.current))
  slots[i] = { shown, n: bars?.length ?? 0, last: bars?.at(-1)?.t ?? null, status: S.store.peek(keyOf({ sym: shown, tf }))?.status }
  useLayoutEffect(() => { log.push({ at: Date.now(), charts: slots.map((x) => ({ ...x })) }) })
  return null
}
const advance = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
/** A board on A, answered at `at` (unix s); then one press on `sym` at `pressAt`, watched 5 s in steps of 10 ms. */
async function press(w, { tfs = ['1'], sym = 'BBB', at, pressAt, group = null, before = null, watch = 5000 }) {
  vi.setSystemTime(at * 1000)
  const slots = tfs.map(() => null), log = []
  const el = (s) => <>{tfs.map((tf, i) => <Chart key={tf} sym={s} tf={tf} group={group} i={i} slots={slots} log={log} />)}</>
  const h = render(el('AAA'))
  await advance(500)
  expect(log.at(-1).charts.every((c) => c.shown === 'AAA' && c.n >= 600), 'NON-VACUITY: A is drawn').toBe(true)
  await before?.()
  await advance(Math.round(pressAt * 1000) - Date.now())
  const t0 = Date.now()
  act(() => { h.rerender(el(sym)) })
  const now = log.at(-1).charts.every((c) => c.shown === sym)   // (in the press's own commit)
  for (let ms = 0; ms < watch; ms += 10) await advance(10)
  const first = log.find((f) => f.at >= t0 && f.charts.some((c) => c.shown === sym))
  return {
    h, log, t0, now, ms: first ? first.at - t0 : null, first, blank: log.filter((f) => f.at >= t0 && f.charts.some((c) => c.n === 0)).length,
    mixed: log.filter((f) => new Set(f.charts.map((c) => c.shown)).size > 1).length, asks: w.asks(sym, t0),
  }
}
/** The same press with the switch off, then on. */
async function both(o, make = world) {
  const out = {}
  for (const on of [false, true]) {
    __setPressTurnForTests(on)
    _resetPrefetchForTests(); __resetHandoffGroupsForTests()
    const w = make()
    out[on ? 'on' : 'off'] = await press(w, { ...o, before: o.before ? () => o.before(w) : null })
    out[on ? 'on' : 'off'].h.unmount()
    w.store.dispose()
  }
  return out
}
/** B's chart answered ahead of the press, by a warm (a row ahead of a list). */
const ahead = (tf) => async (w) => { await act(async () => { prefetch([keyOf({ sym: 'BBB', tf })], { priority: 'urgent' }); await vi.advanceTimersByTimeAsync(150) }); expect(w.store.peek(keyOf({ sym: 'BBB', tf }))?.restSeen, 'NON-VACUITY: held').toBe(true) }

beforeEach(() => { vi.useFakeTimers(); _resetPrefetchForTests(); __resetHandoffGroupsForTests() })
afterEach(() => { S.store?.dispose(); __setPressTurnForTests(null); vi.useRealTimers() })

describe('a switch right after a bar closes', () => {
  it.each([['1', T(10, 31)], ['5', T(10, 35)], ['15', T(10, 45)], ['60', T(11, 30)]])('H1 %sm, 2 s after its turn', async (tf, turn) => {
    const r = await both({ tfs: [tf], at: turn - 30, pressAt: turn + 2 })
    expect(r.off.ms, 'the wait: the 4 s guard').toBeGreaterThanOrEqual(HANDOFF_HANG_MS - 20)
    expect(r.on.ms, 'its own answer').toBeLessThan(150)
    expect([r.on.blank, r.off.blank]).toEqual([0, 0])
    expect(r.on.first.charts[0].n, 'the same rows').toBe(r.off.first.charts[0].n)
    expect(r.on.first.charts[0].last).toBe(r.off.first.charts[0].last)
    expect(r.on.first.charts[0].last, 'NON-VACUITY: its last trade').toBeLessThanOrEqual(T(9, 41))
    if (tf !== '60') expect(r.on.first.charts[0].status, 'and it says so (at 1h this name is one candle short, which the badge lets pass)').toBe('updating')
  })

  it('H2 pressed 50 ms before the turn, answered after it', async () => {
    const r = await both({ at: T(10, 30, 30), pressAt: T(10, 31) - 0.05 })
    expect(r.off.ms).toBeGreaterThanOrEqual(HANDOFF_HANG_MS - 20)
    expect(r.on.ms).toBeLessThan(150)
  })

  it('H3 pressed 6 s after the turn, the market 12 s late', async () => {
    const make = () => { const w = world(); w.server.land = 12; return w }
    const r = await both({ at: T(10, 30, 30), pressAt: T(10, 31, 6) }, make)
    expect(r.off.ms).toBeGreaterThanOrEqual(HANDOFF_HANG_MS - 20)
    expect(r.on.ms).toBeLessThan(150)
  })

  it('H4 B answered before the turn, pressed 1 s after it: in the very commit of the press; 3 s after it: with an answer', async () => {
    let r = await both({ at: T(10, 30, 40), pressAt: T(10, 31, 1), before: ahead('1') })
    expect([r.off.now, r.on.now]).toEqual([false, true])
    expect(r.on.asks, 'the chart asks for the bar as it opens').toBeGreaterThanOrEqual(1)
    expect(r.on.first.charts[0].n).toBeGreaterThanOrEqual(600)
    r = await both({ at: T(10, 30, 40), pressAt: T(10, 31, 3), before: ahead('1') })
    expect(r.on.now).toBe(false)
    expect(r.on.ms).toBeLessThan(150)
    expect(r.off.ms, 'NON-VACUITY').toBeGreaterThan(1000)
  })

  it('H5 a linked group at the minute: all of B in one frame, at once', async () => {
    const r = await both({ tfs: ['1', '5', '15'], group: 'charts:A', at: T(10, 31, 30), pressAt: T(10, 32, 2) })
    expect(r.off.ms, 'the 1m chart kept all three back').toBeGreaterThanOrEqual(HANDOFF_HANG_MS - 20)
    expect(r.on.ms).toBeLessThan(200)
    expect([r.on.mixed, r.off.mixed, r.on.blank]).toEqual([0, 0, 0])
  })

  it('H6 still waited for: a proof one minute older; the first bar of the session', async () => {
    const late = () => { const w = world(); w.server.land = 70; return w }
    __setPressTurnForTests(true)
    let r = await press(late(), { at: T(10, 30, 30), pressAt: T(10, 31, 2) })
    expect(r.ms).toBeGreaterThanOrEqual(HANDOFF_HANG_MS - 20)
    r.h.unmount(); S.store.dispose(); _resetPrefetchForTests(); __resetHandoffGroupsForTests()
    r = await press(world(), { sym: 'EEE', at: T(9, 30, 30), pressAt: T(9, 31, 1) })
    expect(r.ms, "today's first bar may be on its way").toBeGreaterThan(1000)
  })

  it('H7 the bar itself: drawn when it lands, on the chart that is shown', async () => {
    __setPressTurnForTests(true)
    const w = world()
    const r = await press(w, { sym: 'CCC', at: T(10, 30, 30), pressAt: T(10, 31, 2), watch: 12_000 })
    expect(r.ms).toBeLessThan(150)
    expect(r.first.charts[0].last, 'at first without it').toBe(T(10, 29))
    expect(r.log.at(-1).charts[0].last, 'then with it').toBeGreaterThanOrEqual(T(10, 30))
    const landed = r.log.find((f) => f.charts[0].shown === 'CCC' && f.charts[0].last >= T(10, 30)).at - T(10, 31) * 1000
    expect(landed, "the server has it 5.5 s after the turn; the chart asks again as the answer says, 4 s later").toBeLessThan(9_800)
    expect(r.blank).toBe(0)
  })
})
