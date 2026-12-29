// THE DAILY HOLD AND THE DEVICE'S WHOLE COPY, THROUGH THE REAL STORE (2026-12-21, review of #5761). The rail beside this
// one (useSymbolHandoff.dailyHoldDeviceWhole) mocks the bar store and has no `watch`, so it runs the handoff's 25 ms poll,
// a path production never takes: there the hold is woken by prefetch.watch, INSIDE the dispatch of the device copy, and
// persist noted the copy's whole-series mark only after that dispatch. The wake read "its deep history is due", nothing
// woke the watcher again, and the switch still waited out DAILY_HOLD_MAX_MS. Here: the real switch (useSymbolHandoff), the
// real prefetch facade and its `watch`, the real store, persist and network, a fake device whose read lands 30 ms after
// the press, and a server that never answers. Thu 2026-12-10 11:00 ET.
//   DL1 (red first) M, the device's 145-month copy (the whole series, short of the view): shown when it lands
//   DL2 CONTROL the same landing of a copy that is NOT the whole series (D, 90 sessions): held, its deep history is due
//   DL3 the switch off (components/chart/pressSwitch `wholeCopy`): the whole copy is shown at the bound, as before
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'

const S = vi.hoisted(() => ({ store: null }))
vi.mock('../components/chart/barStoreSwitch', async (orig) => ({ ...(await orig()), BARSTORE: true }))
vi.mock('../data/deviceStore/switch', async (orig) => ({ ...(await orig()), deviceStoreEnabled: () => true }))
vi.mock('../data/deviceStore/source', async (orig) => ({ ...(await orig()), deviceSource: () => null }))
vi.mock('../data/barStore/index', async (orig) => ({ ...(await orig()), getBarStore: () => S.store }))
vi.mock('../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
vi.mock('../components/chart/engine/serverCompute', async (orig) => ({ ...(await orig()), columnsReadyFor: () => true, whenColumnsReady: () => Promise.resolve(true), warmColumnsFor: () => {} }))

const { createBarStore } = await import('../data/barStore/index')
const { _resetPrefetchForTests } = await import('../data/barStore/prefetch')
const { installFakeIndexedDB } = await import('../data/barStore/testing/fakeIndexedDB')
const { fakeStream, fakeCandle, fakePrices } = await import('../data/barStore/testing/fakeFeeds')
const { keyOf } = await import('../data/barStore/types')
const { memClear } = await import('../utils/barsMemCache')
const { __setPressWholeCopyForTests } = await import('../components/chart/pressSwitch')
const H = await import('./useSymbolHandoff')
const useSymbolHandoff = H.default

const NOW = Date.UTC(2026, 11, 10, 16, 0)                      // Thu 2026-12-10 11:00 ET
const THROUGH = NOW / 1000 - 60
const months = (n) => Array.from({ length: n }, (_, i) => ({ t: Date.UTC(2026, 11 - (n - 1 - i), 1) / 1000, o: 50, h: 60, l: 40, c: 50 + (i % 7), v: 100 + i }))
const days = (n) => Array.from({ length: n }, (_, i) => ({ t: Date.UTC(2026, 11, 10) / 1000 - (n - 1 - i) * 86400, o: 50, h: 60, l: 40, c: 50 + (i % 5), v: 100 + i }))
const hit = (rows, whole) => ({ rows, n: rows.length, through: THROUGH, savedAt: THROUGH * 1000, formingT: rows.at(-1).t, lastT: rows.at(-1).t, ...(whole ? { wholeFrom: rows[0].t } : {}) })

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => {
  fakeDb._clear(); memClear(); vi.useFakeTimers(); vi.setSystemTime(NOW); __setPressWholeCopyForTests(true)
  localStorage.clear(); localStorage.setItem('barspack.version', 't'); localStorage.setItem('uct.barsHistory.bucket', '5')
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))     // the server never answers: only the device copy can end the hold early
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear(); __setPressWholeCopyForTests(null) })

const step = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
/** The chart shows AAA; `sym` is picked on a `tf` chart; its device copy `c` lands 30 ms later. */
async function pick(sym, tf, c) {
  const device = { peek: () => null, read: vi.fn((s, t) => new Promise((res) => setTimeout(() => res(s === sym && t === tf ? c : null), 30))) }
  S.store = createBarStore({ device, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: null })
  _resetPrefetchForTests()
  const h = renderHook(({ s }) => useSymbolHandoff(s, tf), { initialProps: { s: 'AAA' } })
  act(() => { h.rerender({ s: sym }) })
  expect(h.result.current, 'NON-VACUITY: nothing of it is in memory at the press: the daily hold').toBe('AAA')
  await step(20)
  expect(h.result.current, 'the read is still out').toBe('AAA')
  await step(25)                                                  // the copy landed at 30 ms: one wake of the watcher, inside its dispatch
  const s = S.store.peek(keyOf({ sym, tf }))
  expect(s?.source, 'NON-VACUITY: the device copy is the entry').toBe('device')
  return { h, device, entry: s }
}

describe('the daily hold, woken by the device copy’s own dispatch', () => {
  it('DL1 M, the whole series short of the view: shown when the copy lands, far inside the bound', async () => {
    const w = await pick('WHOL', 'M', hit(months(145), true))
    expect(w.entry.bars.length + (w.entry.developing ? 1 : 0), 'NON-VACUITY: short of the view').toBeLessThan(H.COVER_ROWS)
    expect(45, 'NON-VACUITY: well before the bound').toBeLessThan(H.DAILY_HOLD_MAX_MS)
    expect(w.h.result.current).toBe('WHOL')
    w.h.unmount(); S.store.dispose?.()
  })

  it('DL3 the switch off: the whole copy waits for the bound, and is then shown', async () => {
    __setPressWholeCopyForTests(false)
    const w = await pick('WHOL', 'M', hit(months(145), true))
    expect(w.h.result.current, 'not at its landing').toBe('AAA')
    await step(H.DAILY_HOLD_MAX_MS)
    expect(w.h.result.current, 'the bound shows the very same copy').toBe('WHOL')
    w.h.unmount(); S.store.dispose?.()
  })

  it('DL2 CONTROL a copy that is not the whole series: held past its landing (its deep history is due)', async () => {
    const w = await pick('PART', 'D', hit(days(90), false))
    expect(S.store.deepPending(keyOf({ sym: 'PART', tf: 'D' })), 'NON-VACUITY: its deep history is due').toBe(true)
    await step(H.DAILY_HOLD_MAX_MS + 300)
    expect(w.h.result.current).toBe('AAA')
    w.h.unmount(); S.store.dispose?.()
  })
})
