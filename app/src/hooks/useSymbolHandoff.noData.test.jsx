// A TYPED TICKER THE NIGHTLY BUILD PROVED HAS NO INTRADAY BARS SHOWS ITS "NO DATA" NOTE IN THE KEY'S OWN TASK
// (2026-12-06). Synthetic symbols only. Such a symbol is in no device pack, so its switch used to hold the previous chart
// for the server's round trip (200-700 ms) only to show that note. The handoff, over the REAL prefetch facade and bar
// store (a fake device source that answers `absent`, a recorded request function):
//   HN1 the switch shows it in the same task as the press: no prepare, and NO wait for its panes' columns (not landed
//       here, and they never land)
//   HN2 the chart's own subscription still asks the server for it, after the switch showed it
//   HN3 the key handler's decision (a linked board) says yes for it in the key task; the first commit shows it
//   HN4 CONTROL: a cold symbol the list does not name takes the prepare, exactly as before
//   HN5 a list that reaches the page while the switch waits lands it (the intraday waiter)
//   HN6 nothing changes for a D chart of that symbol: the list never names D, and the daily hold decides as before
import { renderHook, act } from '@testing-library/react'
import { useLayoutEffect } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const H = vi.hoisted(() => ({ pf: null, columns: false }))
vi.mock('../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../data/barStore/prefetch', () => {
  // the facade's functions (createPrefetch's return), each answered by this test's own instance
  const names = ['keyFor', 'peek', 'ensure', 'prefetch', 'peekDisplayable', 'edgeSettled', 'peekBars', 'holdsBars', 'heldRows', 'prepareForDisplay',
    'prepareDailyForDisplay', 'lakePending', 'lakeForView', 'lakeUnavailable', 'lakeJoined', 'deepPending', 'deepUnavailable', 'deepJoinedFor',
    'coverIfCut', 'historyComplete', 'devicePaints', 'deviceVerdict', 'deviceWarm', 'watch', 'deviceHold', 'askForDisplay', 'noDataNow',
    'prefetchBarsToIDB']
  return Object.fromEntries(names.map((n) => [n, (...a) => H.pf[n](...a)]))
})
vi.mock('../components/chart/engine/serverCompute', () => ({
  columnsReadyFor: () => H.columns, whenColumnsReady: () => new Promise(() => {}), warmColumnsFor: () => {},
}))
vi.mock('../data/deviceStore/switch', () => ({ deviceStoreEnabled: () => true }))
vi.mock('../data/deviceStore/source', () => ({ deviceSource: () => null }))
vi.mock('../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

import useSymbolHandoff from './useSymbolHandoff'
import { decideGroupShow, __resetHandoffGroupsForTests, __resetScopeForTests } from './handoffGroups'
import { useBarSnapshot } from '../data/barStore/useBarSnapshot'
import { createBarStore } from '../data/barStore/index'
import { keyOf, STATUS } from '../data/barStore/types'
import { fakeStream, fakeCandle, fakePrices } from '../data/barStore/testing/fakeFeeds'
import { memClear } from '../utils/barsMemCache'

const OPEN = Date.UTC(2026, 10, 10, 14, 30) / 1000     // Tue 2026-11-10 09:30 ET
const AFTER_CLOSE = (OPEN + 7.5 * 3600) * 1000          // 17:00 ET
const G = 'charts:A'
let store
let request
let list
let scope
const asked = (sym) => request.mock.calls.map((c) => String(c[0])).filter((u) => u.includes(sym))

beforeEach(async () => {
  vi.useFakeTimers()
  vi.setSystemTime(AFTER_CLOSE)
  memClear()
  H.columns = false                                      // the panes' columns have NOT landed, and never do
  list = new Set(['NOBARS'])
  request = vi.fn(() => new Promise(() => {}))           // the server never answers in these tests
  const device = {
    peek: () => null, read: async () => null,
    absent: (s, tf) => list.has(s) && ['5', '15', '30', '60'].includes(tf),
  }
  store = createBarStore({
    request, device, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: null,
  })
  const { createPrefetch } = await vi.importActual('../data/barStore/prefetch')
  H.pf = createPrefetch({ store, tickerMeta: () => {} })
  __resetHandoffGroupsForTests()
  scope = { board: 1 }
})
afterEach(() => { __resetScopeForTests(scope); try { store.dispose() } catch { /* gone */ } vi.useRealTimers() })

describe('a symbol proved to have no intraday bars is shown in the key task', () => {
  it('HN1 shown in the same task as the press: no prepare, no wait for the columns', () => {
    const h = renderHook(({ s }) => useSymbolHandoff(s, '5'), { initialProps: { s: 'AAA' } })
    act(() => { h.rerender({ s: 'NOBARS' }) })              // no timer advanced, no promise awaited
    expect(h.result.current).toBe('NOBARS')
    const s = store.peek(keyOf({ sym: 'NOBARS', tf: '5' }))
    expect(s.status).toBe(STATUS.UNAVAILABLE)
    expect(s.absentProvisional).toBe(true)
    expect(asked('NOBARS'), 'the switch itself asked nothing (no prepare ran)').toEqual([])
  })

  it("HN2 the chart's own subscription still asks the server, after the switch showed it", async () => {
    // (the chart reads its key through useBarSnapshot: chart/useBarSnapshotBars.js)
    const h = renderHook(({ s }) => {
      const shown = useSymbolHandoff(s, '5')
      const snap = useBarSnapshot(keyOf({ sym: shown, tf: '5' }), { store, session: 'rth', priority: 'visible', wake: 'base' })
      return { shown, status: snap?.status ?? null, restSeen: snap?.restSeen ?? null }
    }, { initialProps: { s: 'AAA' } })
    act(() => { h.rerender({ s: 'NOBARS' }) })
    expect(h.result.current.shown).toBe('NOBARS')
    expect(h.result.current.status, 'the note is on screen at once').toBe(STATUS.UNAVAILABLE)
    expect(h.result.current.restSeen).toBe(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(asked('NOBARS').length, "the chart's request left").toBe(1)
    h.unmount()
  })

  it("HN3 the key handler's decision says yes in the key task; the first commit shows it", () => {
    const commits = []
    const h = renderHook(({ s }) => {
      const a = useSymbolHandoff(s, '5', { group: G, scope })
      const b = useSymbolHandoff(s, '15', { group: G, scope })
      useLayoutEffect(() => { commits.push(`${a}/${b}`) })
      return [a, b]
    }, { initialProps: { s: 'AAA' } })
    commits.length = 0
    let decided
    act(() => { decided = decideGroupShow(scope, G, 'NOBARS'); h.rerender({ s: 'NOBARS' }) })
    expect(decided, 'every chart of the group can show it now, columns or not').toBe(true)
    expect(commits[0]).toBe('NOBARS/NOBARS')
    // CONTROL: a cold symbol the list does not name is not decided in the key task
    let cold
    act(() => { cold = decideGroupShow(scope, G, 'COLD'); h.rerender({ s: 'COLD' }) })
    expect(cold).toBe(false)
    expect(h.result.current).toEqual(['NOBARS', 'NOBARS'])
  })

  it('HN4 control: a cold symbol the list does not name takes the prepare, as before', async () => {
    const h = renderHook(({ s }) => useSymbolHandoff(s, '5'), { initialProps: { s: 'AAA' } })
    act(() => { h.rerender({ s: 'COLD' }) })
    expect(h.result.current, 'the previous chart is held').toBe('AAA')
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(asked('COLD').length, 'the prepare asked the server').toBeGreaterThan(0)
    expect(store.peek(keyOf({ sym: 'COLD', tf: '5' })).status).toBe(STATUS.EMPTY)
    expect(h.result.current).toBe('AAA')
  })

  it('HN5 a list that reaches the page while the switch waits lands it', async () => {
    list.clear()
    const h = renderHook(({ s }) => useSymbolHandoff(s, '5'), { initialProps: { s: 'AAA' } })
    act(() => { h.rerender({ s: 'NOBARS' }) })
    expect(h.result.current).toBe('AAA')                    // not listed yet: the prepare, the previous chart held
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(h.result.current).toBe('AAA')
    list.add('NOBARS')                                       // the leader's list arrives
    await act(async () => { await store.persist.refreshDevice(keyOf({ sym: 'NOBARS', tf: '5' })) })   // the device's next look
    expect(h.result.current, 'the waiter saw the note and showed it, columns or not').toBe('NOBARS')
  })

  it('HN6 a D chart of that symbol: unchanged (the list never names D)', async () => {
    const h = renderHook(({ s }) => useSymbolHandoff(s, 'D'), { initialProps: { s: 'AAA' } })
    act(() => { h.rerender({ s: 'NOBARS' }) })
    expect(h.result.current, 'the daily hold, as before').toBe('AAA')
    expect(store.peek(keyOf({ sym: 'NOBARS', tf: 'D' }))?.absentProvisional).toBeFalsy()
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(asked('NOBARS').length, 'the daily prepare asked the server').toBeGreaterThan(0)
  })
})
