// A KEY ONLY A HIDDEN LAYER HOLDS IS SEEN BY NOBODY (2026-12-11, index.js `shown`, persist `_seen`). A saved W / M copy shut
// the device's copy out wherever a chart held the key, and a hidden double-buffer layer (the row ahead, set on a press or
// as a ticker is typed) counted as a chart: the press then waited for the server with the device's good copy in the browser.
//   H1 a hidden layer's subscribe reads the device beside the saved copy, and the device's copy joins (its candles stand)
//   H2 a shown chart's does not (the saved copy it shows is never replaced under the member), nor does a press's read
//   H3 a key BOTH a shown chart and a hidden layer hold is seen: no read; the shown chart gone, the hidden layer's key reads
//   H4 a layer that is hidden (setHidden) is counted out, one that is shown again counted in
//   H6 (review of #4762, LOW 1) the LAYER'S OWN state decides, never the effective one: a front chart on a hidden kept board
//      (and a chart on the board's own handle) keeps the device out; a hidden layer on that board lets it in; the front slot
//      hidden by a flip on the shown board lets it in
//   (2026-12-12, merged with feat/wm-reads-on) H2 / H3 / H4 / H6's saved copy was saved SINCE THE CLOSE and noted by persist
//      (a mem record, hydrateMem): one behind the close a chart refuses for its age (deviceStore/fresh.savedWmBehind), and the
//      device's copy takes its place on screen too (persist.deviceOverSavedWm W4). Here the rule under test is `_seen` alone.
//   H5 the hidden layer's reader (useBarSnapshot on a current layer) draws the joined copy at the next quiet moment, though
//      it drew a change just before (its re-renders are rate limited: forwardWhileCurrent's gap), so a press finds it current
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createElement } from 'react'
import { renderHook, act } from '@testing-library/react'
import { useBarSnapshot } from './useBarSnapshot'
import { BoardVisibilityContext, createBoardVisibility, HIDDEN_QUIET_MS, HIDDEN_FEED_MIN_GAP_MS, __resetHiddenFeedForTests } from '../../components/chart/boardVisibility'
import { createBarStore } from './index'
import { keyOf, ACTION } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'
import { setDeviceWmNamed } from '../deviceStore/tfs'
// W / M reads OFF at load, whatever the app's default (deviceStore/tfs reads the key once); switched on per test below
vi.hoisted(() => { vi.stubGlobal('localStorage', { getItem: (k) => (k === 'uct.deviceWM' ? '0' : null), setItem() {}, removeItem() {} }) })
vi.unstubAllGlobals()

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const DAY = 86400
const NOW = Date.UTC(2026, 10, 10, 23, 0)                     // Tue 2026-11-10, 18:00 ET
const FRI = Date.UTC(2026, 10, 13) / 1000                     // the label of the week in progress
const THROUGH = Date.UTC(2026, 10, 11) / 1000                 // complete through Tuesday's session
const rows = (close) => Array.from({ length: 30 }, (_, i) => ({ t: FRI - (29 - i) * 7 * DAY, o: 50, h: 60, l: 40, c: close(i), v: 100 }))
const OLD = (i) => (i === 27 ? 41 : i === 29 ? 43 : 50)       // last week's save of this week: frozen as its first day
const GOOD = (i) => (i === 29 ? 57 : 50)
const good = Array.from({ length: 30 }, (_, i) => GOOD(i))
const K = keyOf({ sym: 'AAA', tf: 'W' })

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW); setDeviceWmNamed(true) })
afterEach(() => { vi.useRealTimers(); setDeviceWmNamed(false) })

function boot({ current = false } = {}) {
  const got = rows(GOOD)
  const hit = { n: 30, rows: got, through: THROUGH, savedAt: THROUGH * 1000, formingT: got[29].t, lastT: got[29].t, wholeFrom: got[0].t, historyRev: 6 }
  const dev = { copy: hit, wait: null }
  const device = { peek: vi.fn(() => null), read: vi.fn(async () => { if (dev.wait) await dev.wait; return dev.copy }) }
  // (`current`) the saved copy, saved an hour ago (after Tuesday's close), read in through persist so its saved time is noted
  const record = { bars: rows(OLD), savedAt: NOW - 3600e3, meta: { v: 1, key: K, cacheKey: 'k', historyRev: 5 } }
  const store = createBarStore({
    request: vi.fn(() => new Promise(() => {})), device, history: null,      // the server never answers: only the device moves it
    io: { ...(current ? { memPeekEntry: () => record } : {}), idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  // the saved copy (this browser's, last week): no server answer this life
  if (current) store.persist.hydrateMem(K)
  else store.registry.dispatch(K, { type: ACTION.IDB_HIT, key: K, gen: store.registry.getSnapshot(K).gen, payload: { sym: 'AAA', bars: rows(OLD), saved_at: NOW - 20 * 3600e3, history_rev: 5, cache_key: 'k' } })
  const s0 = store.peek(K)
  expect([s0.source, s0.restSeen], 'NON-VACUITY: a saved copy').toEqual([current ? 'mem' : 'idb', false])
  const closes = () => { const s = store.peek(K); return [...s.bars.map((b) => b.c), ...(s.developing ? [s.developing.c] : [])] }
  const press = async () => { await store.persist.refreshDevice(K, { urgent: true }); await vi.advanceTimersByTimeAsync(5) }
  return { store, device, dev, hit, s0, closes, press }
}

describe('a key only a hidden layer holds: the device read goes', () => {
  it('H1 a hidden layer\'s subscribe reads the device, and its copy joins', async () => {
    const w = boot()
    const off = w.store.subscribe(K, () => {}, { hidden: true })
    await vi.advanceTimersByTimeAsync(50)
    expect(w.device.read).toHaveBeenCalled()
    expect(w.store.peek(K).source).toBe('device')
    expect(w.closes()).toEqual(good)
    off(); w.store.dispose()
  })
  it('H2 a shown chart\'s subscribe does not, nor does a press\'s read: the saved copy stands', async () => {
    const w = boot({ current: true })
    const off = w.store.subscribe(K, () => {})
    await vi.advanceTimersByTimeAsync(50)
    await w.press()
    expect(w.device.read).not.toHaveBeenCalled()
    expect(w.store.peek(K)).toBe(w.s0)
    off(); w.store.dispose()
  })
  it('H3 held by a shown chart AND a hidden layer: seen, no read; the shown chart gone, it reads', async () => {
    const w = boot({ current: true })
    const offShown = w.store.subscribe(K, () => {})
    const offHidden = w.store.subscribe(K, () => {}, { hidden: true })
    await vi.advanceTimersByTimeAsync(50)
    await w.press()
    expect(w.device.read, 'a key a shown chart holds is on screen').not.toHaveBeenCalled()
    expect(w.store.peek(K)).toBe(w.s0)
    offShown()
    await w.press()
    expect(w.device.read).toHaveBeenCalledTimes(1)
    expect(w.store.peek(K).source).toBe('device')
    offHidden(); w.store.dispose()
  })
  it('H4 setHidden counts a layer out when hidden and in when shown again', async () => {
    const w = boot({ current: true })
    w.dev.copy = null                                                   // no device copy at the subscribe
    const off = w.store.subscribe(K, () => {}, { hidden: true })
    await vi.advanceTimersByTimeAsync(50)
    expect(w.device.read, 'NON-VACUITY: the hidden layer\'s subscribe asked').toHaveBeenCalledTimes(1)
    w.dev.copy = w.hit                                                  // the device's copy is in now
    off.setHidden(false)                                                // ...but the layer is SHOWN
    await w.press()
    expect(w.device.read).toHaveBeenCalledTimes(1)
    expect(w.store.peek(K)).toBe(w.s0)
    off.setHidden(true)                                                 // hidden again: the press's read goes
    await w.press()
    expect(w.device.read).toHaveBeenCalledTimes(2)
    expect(w.store.peek(K).source).toBe('device')
    expect(w.closes()).toEqual(good)
    off(); w.store.dispose()
  })
  it('H6 a front chart on a hidden kept board keeps the device out; a hidden layer on it does not', async () => {
    for (const [name, seen] of [['front slot', true], ['board handle', true], ['hidden layer', false]]) {
      const w = boot({ current: true })
      const board = createBoardVisibility({ layer: true, current: true, kept: true })
      const slot = name === 'board handle' ? board : createBoardVisibility({ layer: true, current: true, parent: board })
      if (name === 'hidden layer') slot.set('hidden')
      // the board is kept behind another one: before the chart subscribes, or (the front slot) after, told by the handle
      const front = name === 'front slot'
      if (!front) board.set('hidden')
      if (front) w.dev.copy = null                                    // (no device copy at its subscribe on the shown board)
      const wrapper = ({ children }) => createElement(BoardVisibilityContext.Provider, { value: slot }, children)
      const view = renderHook(() => useBarSnapshot(K, { store: w.store, wake: 'base' }), { wrapper })
      await act(async () => { await vi.advanceTimersByTimeAsync(50) })
      if (front) { w.device.read.mockClear(); w.dev.copy = w.hit; act(() => { board.set('hidden') }) }
      expect(slot.state, `NON-VACUITY (${name}): hidden, effectively`).toBe('hidden')
      await w.press()
      if (seen) {
        expect(w.device.read, `${name}: the device kept out`).not.toHaveBeenCalled()
        expect(w.store.peek(K), `${name}: the saved copy stands`).toBe(w.s0)
      } else {
        expect(w.device.read, `${name}: asked`).toHaveBeenCalled()
        expect(w.store.peek(K).source, `${name}: joined`).toBe('device')
      }
      if (name === 'front slot') {
        act(() => { board.set('visible') })                            // shown again: still seen
        await w.press()
        expect(w.device.read).not.toHaveBeenCalled()
        act(() => { slot.flip('hidden') })                             // the front slot hidden by a flip, the board shown
        await w.press()
        expect(w.device.read, 'a slot hidden by its own state: the read goes').toHaveBeenCalled()
        expect(w.store.peek(K).source).toBe('device')
      }
      view.unmount(); w.store.dispose()
    }
  })
  it("H5 the hidden layer's reader draws the joined copy at the next quiet moment, inside its gap", async () => {
    __resetHiddenFeedForTests()
    const w = boot()
    // the saved copy's older weeks, read in below; the device's whole copy holds them too
    const older = Array.from({ length: 10 }, (_, i) => ({ t: FRI - (39 - i) * 7 * DAY, o: 50, h: 60, l: 40, c: 50, v: 100 }))
    w.dev.copy = { ...w.hit, n: 40, rows: [...older, ...w.hit.rows], wholeFrom: older[0].t }
    let land
    w.dev.wait = new Promise((r) => { land = r })                      // the device's read is out
    const vis = createBoardVisibility({ layer: true, current: true })
    vis.set('hidden')
    const wrapper = ({ children }) => createElement(BoardVisibilityContext.Provider, { value: vis }, children)
    const view = renderHook(() => useBarSnapshot(K, { store: w.store, wake: 'base' }), { wrapper })
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
    expect(w.device.read, "NON-VACUITY: the hidden layer's subscribe asked the device").toHaveBeenCalledTimes(1)
    const first = view.result.current
    expect(first?.source).toBe('idb')
    // a change it draws (the saved copy's older weeks, read in): that rate-limited re-render starts the gap
    act(() => { w.store.registry.dispatch(K, { type: ACTION.IDB_HIT, key: K, gen: w.store.registry.getSnapshot(K).gen, payload: { sym: 'AAA', bars: [...older, ...rows(OLD)], saved_at: NOW - 20 * 3600e3, history_rev: 5, cache_key: 'k' } }) })
    expect(w.store.peek(K).bars.length, 'NON-VACUITY: the older weeks joined').toBeGreaterThan(30)
    await act(async () => { await vi.advanceTimersByTimeAsync(HIDDEN_QUIET_MS + 20) })
    const drawn = view.result.current
    expect(drawn, 'NON-VACUITY: the change was drawn').toBe(w.store.getBaseSnapshot(K))
    expect(drawn, 'NON-VACUITY: ...a new snapshot').not.toBe(first)
    expect(drawn.source).toBe('idb')
    // the device's copy lands and joins, well inside the gap
    await act(async () => { land(); await vi.advanceTimersByTimeAsync(5) })
    expect(w.store.peek(K).source, `NON-VACUITY: it joined ${JSON.stringify(w.store.persist.deviceTrailOf?.(K))}`).toBe('device')
    await act(async () => { await vi.advanceTimersByTimeAsync(HIDDEN_QUIET_MS + 20) })
    expect(view.result.current?.source, `drawn at the next quiet moment, not after the gap (${HIDDEN_FEED_MIN_GAP_MS} ms)`).toBe('device')
    expect(view.result.current).toBe(w.store.getBaseSnapshot(K))
    view.unmount(); w.store.dispose()
  })
})
