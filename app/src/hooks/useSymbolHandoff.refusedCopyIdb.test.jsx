// A REFUSED DAILY COPY THAT IS ONLY IN IndexedDB (review of #4502): a returning member's usual case, through the REAL
// store, prepare and handoff, with a fake IndexedDB and a held /api/bars. Nothing is in memory when the hold starts, so
// nothing reads as refused then; the prepare loads the copy, counts it as prepared and asks nothing. Asked for only at
// the start, the switch sat to its 4 s hang guard.
//   I1 the copy is behind the close: the server is asked the moment the prepare reports it, the old chart stays, and the
//      answer shows the new one, far inside the hang guard
//   I2 CONTROL: a copy that holds the newest session is shown, and nothing is asked
//   I3 the server fails: the new symbol is shown on the failure, not at the hang guard
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { installFakeIndexedDB } from '../data/barStore/testing/fakeIndexedDB'
import { installFakeBarsServer } from '../data/barStore/testing/fakeBarsServer'
import { fakeStream, fakeCandle, fakePrices } from '../data/barStore/testing/fakeFeeds'

const box = vi.hoisted(() => ({ store: null }))
vi.mock('../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
vi.mock('../data/barStore/index', async (orig) => ({ ...(await orig()), getBarStore: () => box.store }))
vi.mock('../components/chart/engine/serverCompute', () => ({ columnsReadyFor: () => true, whenColumnsReady: () => Promise.resolve(true), warmColumnsFor: () => {} }))

import useSymbolHandoff, { HANDOFF_HANG_MS } from './useSymbolHandoff'
import { createBarStore } from '../data/barStore/index'
import { _resetPrefetchForTests, dailyCopyRefused } from '../data/barStore/prefetch'
import { keyOf } from '../data/barStore/types'
import { idbPutMonotonic } from '../utils/barsIDB'
import { memClear } from '../utils/barsMemCache'

const NOW = Date.UTC(2026, 10, 11, 3, 0)            // Tue 2026-11-10, 22:00 ET (the fake server's newest day is 11-10)
/** 900 weekdays ending on November `d`, at the fake server's prices (one basis). */
const days = (d) => {
  const out = []
  for (let t = Date.UTC(2026, 10, d); out.length < 900; t -= 86400000) {
    const w = new Date(t).getUTCDay()
    if (w !== 0 && w !== 6) out.unshift({ t: new Date(t).toISOString().slice(0, 10), o: 10, h: 11, l: 9, c: 10.5, v: 100 })
  }
  return out
}
let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => {
  fakeDb._clear(); memClear(); vi.useFakeTimers()
  localStorage.setItem('barspack.version', 'test')
  localStorage.setItem('uct.barsHistory.enabled', '0')          // no deep history due: the saved copy is the set
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear() })

const step = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
/** A browser whose IndexedDB holds BBB's daily copy ending on November `end`, saved that evening; the chart shows AAA
 *  and BBB is picked. */
async function pick(end, mode = 'ok') {
  vi.setSystemTime(Date.UTC(2026, 10, end + 1, 1, 30))         // 20:30 ET of its last session
  await idbPutMonotonic('BBB', 'D', days(end))
  memClear()
  vi.setSystemTime(NOW)
  const server = installFakeBarsServer({ modeFor: () => mode })
  box.store = createBarStore({ stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: null, device: null })
  _resetPrefetchForTests()
  const h = renderHook(({ s }) => useSymbolHandoff(s, 'D'), { initialProps: { s: 'AAA' } })
  expect(box.store.peek(keyOf({ sym: 'BBB', tf: 'D' })), 'NON-VACUITY: not in memory at the pick').toBeFalsy()
  expect(dailyCopyRefused('BBB', 'D'), 'NON-VACUITY: nothing reads as refused at the pick').toBe(false)
  act(() => { h.rerender({ s: 'BBB' }) })
  const asked = () => server.calls.filter((c) => c.q.sym === 'BBB' && c.q.tf === 'D')
  return { h, server, asked, rows: () => box.store.peek(keyOf({ sym: 'BBB', tf: 'D' }))?.bars?.length ?? 0 }
}

describe('a daily copy only in IndexedDB', () => {
  it('I1 behind the close: asked for when the prepare reports it, and its answer shows the new chart', async () => {
    const w = await pick(9)
    await step(250)
    expect(w.rows(), 'NON-VACUITY: the prepare loaded the copy').toBe(900)
    expect(w.asked().length, 'the server was asked').toBeGreaterThan(0)
    expect(w.h.result.current, 'a chart with nothing to draw is never shown').toBe('AAA')
    for (const c of w.asked()) if (!c.done) c.respond()
    await step(100)
    expect(w.h.result.current, `well inside the hang guard (${HANDOFF_HANG_MS} ms)`).toBe('BBB')
  })

  it('I2 CONTROL: a copy holding the newest session is shown, and nothing is asked', async () => {
    const w = await pick(10)
    await step(250)
    expect(w.rows(), 'NON-VACUITY: the prepare loaded the copy').toBe(900)
    expect(w.h.result.current).toBe('BBB')
    expect(w.asked()).toEqual([])
  })

  it('I3 the server fails: shown on the failure, not at the hang guard', async () => {
    const w = await pick(9, 'fail')
    await step(250)
    expect(w.asked().length).toBeGreaterThan(0)
    for (const c of w.asked()) if (!c.done) c.respond()
    await step(200)
    expect(w.h.result.current).toBe('BBB')
  })
})
