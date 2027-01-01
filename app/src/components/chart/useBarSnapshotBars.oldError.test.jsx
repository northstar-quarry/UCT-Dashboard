// (2026-12-31) WHOSE ERROR IS IT? The entry of a ticker keeps the last error any request of it met. A warm of the next name that failed
// while the chart server was restarting, or a chart that was shown then and left, had it say "Failed to load chart for TSLA" the moment
// that ticker was opened again, minutes later, before the chart had asked anything (StockChart showFatalError reads `error` and no bars).
//   OE1 an error from before this chart asked: loading, not failed; its rows when they come
//   OE2 its own request fails (the server's own word): failed, on a ticker switch too, where the hook is not woken by answers otherwise
//   OE3 the same error again from its own request (the entry does not change by it): failed
//   OE4 an answer that is none (`bad_answer`, noted a moment after its error): failed
//   OE5 the next good answer: neither
//   OE6 rows and an old error: the rows, as before
//   OE7 from a ticker whose error is its own to one with the same error from before: loading again
import { it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useBarSnapshotBars } from './useBarSnapshotBars'
import { getBarStore, _resetBarStoreForTests } from '../../data/barStore/index'
import { ACTION, keyOf } from '../../data/barStore/types'
import { memClear } from '../../utils/barsMemCache'

const T0 = Date.UTC(2026, 11, 31, 17, 22, 4)     // Thu 2026-12-31 12:22:04 ET
let answer
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(T0)
  _resetBarStoreForTests(); memClear()
  answer = () => new Promise(() => {})
  vi.stubGlobal('fetch', vi.fn((url) => (String(url).includes('/api/bars/') ? answer(String(url)) : new Promise(() => {}))))
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

function params(sym, tf = '5') {
  const ref = (v = null) => ({ current: v })
  return {
    sym, resolvedTf: tf, _barsTf: tf, _econId: null, showExtended: false, isIntraday: tf !== 'D',
    breadthSeries: false, replayCutoff: null, compareSymbol: null, backgroundWarm: true, deepWarm: false,
    barsOverride: null, barsOverridePending: false, _liveSane: () => true, _gridQ: '', instFetcher: vi.fn(),
    _pinnedFull: false, _overlayActive: false, barCount: 600,
    axisWidthRatchetRef: ref(0), barsMutateRef: ref(), _timingIdRef: ref(),
    activeTfRef: ref(tf), _onScreenSrcRef: ref(), tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false),
    _developingBarISO: () => null, _effLivePrice: () => null,
    _intradayDeepBackfillEnabled: () => true, _intradaySmoothSwitchEnabled: () => false,
  }
}
const rows = (p, n = 40) => { const end = Math.floor(Date.now() / 300_000) * 300; return Array.from({ length: n }, (_, i) => ({ t: end - (n - 1 - i) * 300, o: p, h: p + 1, l: p - 1, c: p, v: 100 })) }
const good = (sym) => ({ ticker: sym, tf: '5', bars: rows(sym === 'AMD' ? 20 : 10), contract: 1, grid: 'eth-clock', session: 'rth', cache_key: `b1:${sym}:5:eth-clock`, series_rev: Date.now(), history_rev: 1, tail_status: 'verified', verified_through: Math.floor(Date.now() / 1000) })
const says = (status, body = {}) => async () => ({ ok: status < 400, status, headers: { get: () => null }, clone() { return this }, json: async () => body, text: async () => JSON.stringify(body) })
const K = (sym) => keyOf({ sym, tf: '5' })
const oldError = (sym, error = '502') => {
  const st = getBarStore()
  st.registry.acquire?.(K(sym))
  act(() => { st.registry.dispatch(K(sym), { type: ACTION.REST_ERROR, key: K(sym), gen: st.peek(K(sym))?.gen ?? 0, payload: { error } }) })
  expect(st.peek(K(sym)).error, 'NON-VACUITY: the entry holds it').toBe(error)
}
/** A ticker of its own for every case: a copy one of them saved is never another's. */
let sym = null, made = 0
beforeEach(() => { sym = `ZQ${String.fromCharCode(65 + made++)}` })
const pass = (ms) => act(() => vi.advanceTimersByTimeAsync(ms))
const chart = (name) => renderHook((p) => useBarSnapshotBars(p), { initialProps: params(name) })

it('OE1 an error from before this chart asked: loading; then its rows', async () => {
  oldError(sym)
  let give = null
  answer = () => new Promise((resolve) => { give = resolve })
  const { result } = chart(sym)
  expect([result.current.bars ?? null, result.current.error]).toEqual([null, undefined])
  await pass(5000)
  expect(give, 'NON-VACUITY: it has asked').toBeTruthy()
  expect([result.current.bars ?? null, result.current.error], 'its request is out: loading').toEqual([null, undefined])
  give(await says(200, good(sym))())
  await pass(200)
  expect(result.current.bars?.length ?? 0).toBeGreaterThan(20)
  expect(result.current.error).toBeUndefined()
})

it.each([['500', says(500)], ['404', says(404)], ['503 warming', says(503, { tf: '5', bars: [], error: 'warming', warming: true })]])('OE2 %s to its own request: failed, after a ticker switch too', async (_, how) => {
  answer = async (url) => (url.includes('/AMD') ? says(200, good('AMD'))() : how())
  const { result, rerender } = chart('AMD')
  await pass(300)
  expect(result.current.bars?.length ?? 0, 'NON-VACUITY: AMD is drawn').toBeGreaterThan(20)
  rerender(params(sym))
  await pass(300)
  expect(result.current.error).toBeTruthy()
  expect(result.current.bars ?? null).toBeNull()
})

it('OE3 the same error again, now from its own request: failed', async () => {
  oldError(sym, '500')
  answer = says(500)
  const { result } = chart(sym)
  await pass(300)
  expect(result.current.error?.status).toBe(500)
})

it('OE4 an answer that is none: failed', async () => {
  answer = says(200, { ticker: sym, tf: '5' })
  const { result } = chart(sym)
  await pass(300)
  expect(getBarStore().peek(K(sym)).error, 'NON-VACUITY').toBe('bad_answer')
  expect(result.current.error).toBeTruthy()
})

it('OE5 failed, then answered: neither', async () => {
  let n = 0
  answer = async () => (++n === 1 ? says(500)() : says(200, good(sym))())
  const { result } = chart(sym)
  await pass(300)
  expect(result.current.error, 'NON-VACUITY').toBeTruthy()
  await pass(3000)
  expect(result.current.error).toBeUndefined()
  expect(result.current.bars?.length ?? 0).toBeGreaterThan(20)
})

it('OE6 rows and an old error: the rows', async () => {
  const st = getBarStore()
  st.registry.acquire?.(K(sym))
  act(() => { st.registry.dispatch(K(sym), { type: ACTION.REST_FULL, key: K(sym), gen: 0, payload: good(sym) }) })
  oldError(sym)
  const { result } = chart(sym)
  expect(result.current.bars?.length ?? 0).toBeGreaterThan(20)
})

it('OE7 the next ticker with the same error from before: loading', async () => {
  const next = `${sym}N`
  oldError(next)
  const { result, rerender } = chart(sym)
  act(() => { getBarStore().registry.dispatch(K(sym), { type: ACTION.REST_ERROR, key: K(sym), gen: getBarStore().peek(K(sym)).gen, payload: { error: '502' } }) })
  expect(result.current.error?.status, 'NON-VACUITY: come after this chart').toBe(502)
  rerender(params(next))
  expect(result.current.error).toBeUndefined()
})
