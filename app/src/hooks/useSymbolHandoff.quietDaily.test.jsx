// THE PRESS ON A TICKER THAT HAS NOT TRADED TODAY, THROUGH THE REAL SWITCH AND STORE (2026-12-29; barStore/quietDaily.js, switch
// `uct.press.quietDaily`). The real useSymbolHandoff, prefetch facade, store and persist; a fake device; a server that never answers,
// so only the rule can show the chart. D, Thu 2026-12-10 11:00 ET; the copy ends Wed 12-09 and carries the device's word.
//   QH1 on, its copy already in the store: shown in the press's own task · its copy landing 30 ms later: shown as it lands
//   QH2 CONTROL off: held, both ways
//   QH3 on, no second witness (the today pack not loaded): held
//   QH4 the pack holds the ticker: shown at once with the pack's candle of today, as before this rule, on or off
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'

const S = vi.hoisted(() => ({ store: null, pack: { usable: true, date: '2026-12-10', bar: null } }))
vi.mock('../components/chart/barStoreSwitch', async (orig) => ({ ...(await orig()), BARSTORE: true }))
vi.mock('../data/deviceStore/switch', async (orig) => ({ ...(await orig()), deviceStoreEnabled: () => true }))
vi.mock('../data/deviceStore/source', async (orig) => ({ ...(await orig()), deviceSource: () => null }))
vi.mock('../data/barStore/index', async (orig) => ({ ...(await orig()), getBarStore: () => S.store }))
vi.mock('../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
vi.mock('../lib/todayPackClient', async (orig) => ({ ...(await orig()), todayPackUsable: () => S.pack.usable, todayPackDate: () => S.pack.date, getTodayBar: () => S.pack.bar }))
vi.mock('../components/chart/engine/serverCompute', async (orig) => ({ ...(await orig()), columnsReadyFor: () => true, whenColumnsReady: () => Promise.resolve(true), warmColumnsFor: () => {} }))

const { createBarStore } = await import('../data/barStore/index')
const { _resetPrefetchForTests } = await import('../data/barStore/prefetch')
const { installFakeIndexedDB } = await import('../data/barStore/testing/fakeIndexedDB')
const { fakeStream, fakeCandle, fakePrices } = await import('../data/barStore/testing/fakeFeeds')
const { keyOf } = await import('../data/barStore/types')
const { memClear } = await import('../utils/barsMemCache')
const { __setPressQuietDailyForTests } = await import('../components/chart/pressSwitch')
const useSymbolHandoff = (await import('./useSymbolHandoff')).default

const NOW = Date.UTC(2026, 11, 10, 16, 0)
const THROUGH = NOW / 1000 - 60
const days = (n = 700) => {
  const out = []
  for (let t = Date.UTC(2026, 11, 9) / 1000; out.length < n; t -= 86400) { const w = new Date(t * 1000).getUTCDay(); if (w !== 0 && w !== 6) out.unshift({ t, o: 50, h: 60, l: 40, c: 51, v: 100 }) }
  return out
}
const copy = () => { const rows = days(); return { rows, n: rows.length, through: THROUGH, savedAt: THROUGH * 1000, formingT: null, lastT: rows.at(-1).t, wholeFrom: rows[0].t, noDayRow: '2026-12-10' } }

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => {
  fakeDb._clear(); memClear(); vi.useFakeTimers(); vi.setSystemTime(NOW)
  S.pack = { usable: true, date: '2026-12-10', bar: null }
  localStorage.clear(); localStorage.setItem('barspack.version', 't'); localStorage.setItem('uct.barsHistory.bucket', '5')
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear(); __setPressQuietDailyForTests(null); S.store?.dispose?.() })
const step = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

/** The chart shows AAA and QUIT is pressed: { atPress, landed } = is it shown in the press's own task, and once the copy landed? */
async function press(mode, held) {
  __setPressQuietDailyForTests(mode)
  const c = copy()
  const device = { peek: () => null, read: vi.fn((s, t) => new Promise((res) => setTimeout(() => res(s === 'QUIT' && t === 'D' ? c : null), 30))) }
  S.store = createBarStore({ device, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: null })
  _resetPrefetchForTests()
  const key = keyOf({ sym: 'QUIT', tf: 'D' })
  if (held) { S.store.registry.acquire(key); S.store.persist.refreshDevice(key, { urgent: true }); await step(40) }
  const h = renderHook(({ s }) => useSymbolHandoff(s, 'D'), { initialProps: { s: 'AAA' } })
  act(() => { h.rerender({ s: 'QUIT' }) })
  const atPress = h.result.current === 'QUIT'
  await step(45)
  expect([S.store.peek(key)?.source, S.store.peek(key)?.status], 'NON-VACUITY: the device copy is the entry, behind for the store').toEqual(['device', 'provisional'])
  const landed = h.result.current === 'QUIT'
  h.unmount()
  return { atPress, landed }
}

describe('a daily press on a quiet ticker', () => {
  it('QH1 on: shown in the press’s own task from a held copy, and the moment a copy lands', async () => {
    expect(await press('two', true)).toEqual({ atPress: true, landed: true })
    expect(await press('two', false)).toEqual({ atPress: false, landed: true })
  })
  it('QH2 CONTROL off: held, both ways', async () => {
    expect(await press('off', true)).toEqual({ atPress: false, landed: false })
    expect(await press('off', false)).toEqual({ atPress: false, landed: false })
  })
  it('QH3 on, without a second witness: held', async () => {
    S.pack = { usable: false, date: '2026-12-10', bar: null }
    expect(await press('two', true)).toEqual({ atPress: false, landed: false })
  })
  it('QH4 the pack holds the ticker: shown at once with the pack’s candle of today, on or off (the older rule, not this one)', async () => {
    S.pack = { usable: true, date: '2026-12-10', bar: { o: 50, h: 51, l: 49, c: 50, v: 10 } }
    for (const mode of ['off', 'two']) expect(await press(mode, true), mode).toEqual({ atPress: true, landed: true })
  })
})
