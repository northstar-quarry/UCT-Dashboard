// A SWITCH TO A NAME THIS DEVICE HOLDS, RIGHT AFTER A BAR CLOSES (2026-12-30, pressSwitch `turn`; prefetch `_deviceTurn`). Through the REAL
// switch and the REAL chart rule, the real store and facade, over a fake device and a server that answers when told to.
//   DT1 pressed 1 s after the turn: B in the press's own commit, drawn, nothing asked before it; off, A stays until the server's answer
//   DT2 the switch waits 300 ms for its panes' columns and the time runs out meanwhile: A stays, as before (never a blank chart)
//   DT3 a chart that opens on it: drawn until TURN_DRAWN_MS, not after (its loading state, until the answer)
//   DT4 a linked group, 1m + 15m: both in one frame
import { render, act } from '@testing-library/react'
import { useLayoutEffect, useRef } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const S = vi.hoisted(() => ({ store: null, colsMs: 0 }))
vi.mock('../components/chart/barStoreSwitch', async (orig) => ({ ...(await orig()), BARSTORE: true }))
vi.mock('../data/deviceStore/switch', async (orig) => ({ ...(await orig()), deviceStoreEnabled: () => true }))
vi.mock('../data/deviceStore/source', async (orig) => ({ ...(await orig()), deviceSource: () => null }))
vi.mock('../data/barStore/index', async (orig) => ({ ...(await orig()), getBarStore: () => S.store }))
vi.mock('../components/chart/engine/serverCompute', async (orig) => ({
  ...(await orig()), columnsReadyFor: () => S.colsMs === 0, warmColumnsFor: () => {},
  whenColumnsReady: () => new Promise((resolve) => setTimeout(() => resolve(true), S.colsMs)),
}))

const { createBarStore } = await import('../data/barStore/index')
const { _resetPrefetchForTests, TURN_DRAWN_MS } = await import('../data/barStore/prefetch')
const { fakeCandle, fakePrices } = await import('../data/barStore/testing/fakeFeeds')
const { et, steady, rowsOf } = await import('../data/barStore/testing/quietMarket')
const { turnAnswer, pastRows } = await import('../data/barStore/testing/turnMarket')
const { useBarSnapshotBars } = await import('../components/chart/useBarSnapshotBars')
const { __setPressTurnForTests } = await import('../components/chart/pressSwitch')
const useSymbolHandoff = (await import('./useSymbolHandoff')).default
const { __resetHandoffGroupsForTests } = await import('./handoffGroups')
const { keyOf } = await import('../data/barStore/types')

const FRI = '2026-11-20'
const T = (h, m = 0, s = 0) => et(FRI, h, m, s)
const TODAY = steady(T(9, 30), T(15, 59))
const NO_IO = { memPeekEntry: () => null, idbGet: async () => null, idbGetHistoryEntry: async () => null, memPutMonotonic: () => {}, idbPutMonotonic: async () => {}, idbPutHistory: async () => {} }

/** A device with B's copies, each complete through `through`; a server that answers when told. */
function world(through) {
  const pending = [], asked = []
  const request = (url) => new Promise((resolve) => { const m = /^\/api\/bars\/(\w+)\?tf=(\w+)\b/.exec(String(url)); asked.push(m?.[1]); pending.push({ sym: m?.[1], tf: m?.[2], resolve }) })
  const hit = (s, tf) => {
    if (s !== 'BBB') return null
    const today = rowsOf(TODAY, tf, { upto: through }), last = today.at(-1)?.t
    return { rows: [...pastRows(tf, FRI), ...today], through, savedAt: through * 1000, formingT: tf !== '1' && last + Number(tf) * 60 > through ? last : null }
  }
  const store = createBarStore({
    request, device: { peek: (s, tf) => hit(s, tf), read: async (s, tf) => hit(s, tf) }, history: null, candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => false,
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), io: NO_IO,
  })
  S.store = store
  const answer = (sym) => { for (const r of pending.splice(0)) { if (r.sym === sym) r.resolve(turnAnswer(sym, TODAY, r.tf, Date.now(), { past: pastRows(r.tf, FRI) })); else pending.push(r) } }
  return { store, answer, asked }
}
const ref = (v = null) => ({ current: v })
const NOOP = () => {}, NULLF = () => null, FALSEF = () => false, TRUEF = () => true, INST = async () => null
const chartParams = (sym, tf, refs) => ({
  sym, resolvedTf: tf, _barsTf: tf, _econId: null, showExtended: false, isIntraday: true, breadthSeries: false, replayCutoff: null, compareSymbol: null,
  backgroundWarm: false, deepWarm: false, barsOverride: null, barsOverridePending: false, _liveSane: TRUEF, _gridQ: '', instFetcher: INST,
  _pinnedFull: false, _overlayActive: false, barCount: 600, _intradayDeepArmed: false, _setIntradayDeepArmed: NOOP, _developingBarISO: NULLF,
  _effLivePrice: NULLF, _intradayDeepBackfillEnabled: FALSEF, _intradaySmoothSwitchEnabled: FALSEF, ...refs,
})
function Chart({ sym, tf, group, i, slots, log, w }) {
  const shown = useSymbolHandoff(sym, tf, { showExtended: false, group })
  const refs = useRef(null)
  if (!refs.current) {
    refs.current = {
      axisWidthRatchetRef: ref(0), barsMutateRef: ref(), _timingIdRef: ref(), activeTfRef: ref(tf), _onScreenSrcRef: ref(),
      tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false), _storeDevRef: ref(), _storeDevPaintRef: ref(NOOP),
    }
  }
  const { bars } = useBarSnapshotBars(chartParams(shown, tf, refs.current))
  slots[i] = { shown, n: bars?.length ?? 0 }
  useLayoutEffect(() => { log.push({ at: Date.now(), charts: slots.map((x) => ({ ...x })), asked: w.asked.filter((s) => s === 'BBB').length }) })
  return null
}
const advance = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
async function board(w, tfs, { first = 'AAA', group = null } = {}) {
  const slots = tfs.map(() => null), log = []
  const el = (sym) => <>{tfs.map((tf, i) => <Chart key={tf} sym={sym} tf={tf} group={group} i={i} slots={slots} log={log} w={w} />)}</>
  const h = render(el(first))
  if (first === 'AAA') { await advance(5); await act(async () => { w.answer('AAA'); await vi.advanceTimersByTimeAsync(400) }) }
  const shown = () => log.at(-1).charts.map((c) => c.shown).join()
  return { h, log, shown, press: (sym) => act(() => { h.rerender(el(sym)) }), blanks: () => log.filter((f) => f.charts.some((c) => c.shown === 'BBB' && c.n === 0)).length }
}

beforeEach(() => { vi.useFakeTimers(); _resetPrefetchForTests(); __resetHandoffGroupsForTests(); S.colsMs = 0 })
afterEach(() => { S.store?.dispose(); __setPressTurnForTests(null); vi.useRealTimers() })

describe("a device's copy right after a bar closes", () => {
  it.each([['1', T(10, 31)], ['5', T(10, 35)], ['60', T(11, 30)]])('DT1 %sm, pressed 1 s after its turn', async (tf, turn) => {
    for (const on of [false, true]) {
      __setPressTurnForTests(on)
      _resetPrefetchForTests(); __resetHandoffGroupsForTests()
      vi.setSystemTime((turn - 20) * 1000)
      const w = world(turn - 60)
      const b = await board(w, [tf])
      expect(b.shown(), 'NON-VACUITY').toBe('AAA')
      await advance((turn + 1) * 1000 - Date.now())
      b.press('BBB')
      await advance(30)
      expect(b.shown(), on ? 'on' : 'off').toBe(on ? 'BBB' : 'AAA')
      if (on) {
        const f = b.log.find((x) => x.charts[0].shown === 'BBB')
        expect(f.charts[0].n, 'drawn').toBeGreaterThanOrEqual(600)
        expect(f.asked, 'before any request').toBe(0)
        await act(async () => { w.answer('BBB'); await vi.advanceTimersByTimeAsync(700) })   // (the answer has no more than the copy)
        expect([b.shown(), b.blanks()]).toEqual(['BBB', 0])
      }
      b.h.unmount(); w.store.dispose()
    }
  })

  it("DT2 the time runs out while the switch waits for its panes' columns: A stays until the answer", async () => {
    vi.setSystemTime(T(10, 30, 40) * 1000)
    const w = world(T(10, 30))
    const b = await board(w, ['1'])
    S.colsMs = 300
    await advance(T(10, 31, 2) * 1000 + 350 - Date.now())
    b.press('BBB')
    await advance(310)                                         // (10:31:02.660)
    expect(b.shown()).toBe('AAA')
    await act(async () => { w.answer('BBB'); await vi.advanceTimersByTimeAsync(700) })
    expect([b.shown(), b.blanks()]).toEqual(['BBB', 0])
  })

  it.each([[TURN_DRAWN_MS - 200, true], [TURN_DRAWN_MS + 200, false]])('DT3 a chart that opens on it %d ms after the turn: drawn %s', async (ms, drawn) => {
    vi.setSystemTime(T(10, 31) * 1000 + ms)
    const w = world(T(10, 30))
    const b = await board(w, ['1'], { first: 'BBB' })
    await advance(20)
    expect(w.store.peek(keyOf({ sym: 'BBB', tf: '1' }))?.source, 'NON-VACUITY: the device copy is held').toBe('device')
    expect(b.log.at(-1).charts[0].n > 0).toBe(drawn)
    await act(async () => { w.answer('BBB'); await vi.advanceTimersByTimeAsync(100) })
    expect(b.log.at(-1).charts[0].n).toBeGreaterThan(0)
  })

  it('DT4 a linked group, 1m + 15m: both in one frame, at once', async () => {
    vi.setSystemTime(T(10, 31, 40) * 1000)
    const w = world(T(10, 31))
    const b = await board(w, ['1', '15'], { group: 'charts:A' })
    await advance(T(10, 32, 1) * 1000 - Date.now())
    b.press('BBB')
    await advance(30)
    expect(b.shown()).toBe('BBB,BBB')
    expect(b.log.every((f) => f.charts[0].shown === f.charts[1].shown), 'never one chart ahead of the other').toBe(true)
    expect(b.blanks()).toBe(0)
  })
})
