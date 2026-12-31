// ⭐⭐ THE PRESS ON A SHORT DAILY CHART (2026-12-30, the market-hours runs: BTA D shown after 1,693 ms, NHP D after 667). For BTA
// the server had answered with every row it had after 36 ms, the deep history (an edge MISS that added nothing) came after the
// rest, and the device held a copy marked as the whole series all along. Through the real switch, store, network and lane, over a fake device and a
// fake server; times are ms from the press. The device is slower than the server here, so the server's rows fill the key first.
//   P1 (red first) D, W, M: shown once the copy has said where the series starts, with the history still out
//   P2 CONTROL the server has older days; the copy is an older session's; it is not marked whole; the switch is off: shown with the
//      history, as before
//   P3 a press on a row whose bars a warm brought beforehand: shown at once
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { installFakeIndexedDB } from '../data/barStore/testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from '../data/barStore/testing/fakeFeeds'

const box = vi.hoisted(() => ({ store: null }))
vi.mock('../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
vi.mock('../data/barStore/index', async (orig) => ({ ...(await orig()), getBarStore: () => box.store }))
vi.mock('../components/chart/engine/serverCompute', () => ({ columnsReadyFor: () => true, whenColumnsReady: () => Promise.resolve(true), warmColumnsFor: () => {} }))

import useSymbolHandoff from './useSymbolHandoff'
import { createBarStore } from '../data/barStore/index'
import { _resetPrefetchForTests } from '../data/barStore/prefetch'
import { keyOf } from '../data/barStore/types'
import { memClear } from '../utils/barsMemCache'
import { COPY_START_KEY, __resetCopyStartForTests } from '../data/barStore/copyStartSwitch'

const NOW = Date.UTC(2026, 11, 10, 16, 0)            // Thu 2026-12-10 11:00 ET, in the session
const unix = (iso) => Date.parse(`${iso}T00:00:00Z`) / 1000
const LAST_NIGHT = unix('2026-12-10'), NIGHT_BEFORE = unix('2026-12-09')      // the stamps of the copies as of 12-09 and 12-08
const iso = (ms) => new Date(ms).toISOString().slice(0, 10)
const days = (n) => { const out = []; for (let t = NOW - NOW % 864e5; out.length < n; t -= 864e5) { const w = new Date(t).getUTCDay(); if (w && w < 6) out.push(iso(t)) } return out.reverse() }
const weeks = (n) => Array.from({ length: n }, (_, i) => iso(Date.UTC(2026, 11, 11) - (n - 1 - i) * 7 * 864e5))
const months = (n) => Array.from({ length: n }, (_, i) => iso(Date.UTC(2026, 11 - (n - 1 - i), 1)))
const labels = (tf, n) => (tf === 'D' ? days(n) : tf === 'W' ? weeks(n) : months(n))
const bar = (t) => ({ t, o: 100, h: 101, l: 99, c: 100, v: 10 })

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { fakeDb._clear(); memClear(); vi.useFakeTimers(); localStorage.clear(); localStorage.setItem('uct.barsHistory.bucket', '5'); localStorage.setItem('barspack.version', 't'); __resetCopyStartForTests() })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear(); __resetCopyStartForTests() })
const switchOff = () => { localStorage.setItem(COPY_START_KEY, '0'); __resetCopyStartForTests() }

let runs = 0
const HIST_MS = 1650, PAGE_MS = 35, READ_MS = 60
/**
 * One switch to a ticker with `n` rows, its device copy holding them from row `copyFrom` on. `aimed`: a hidden chart layer was put on
 * the row that long before the press (a row pointed at), so its page is on the way. `warmed`: a warm asked the page that long
 * before instead (the server only, never the device).
 */
async function press({ tf = 'D', n = 88, copyFrom = 0, whole = true, through = LAST_NIGHT, aimed = 0, warmed = 0 } = {}) {
  const sym = 'Z' + [...String(++runs).padStart(3, '0')].map((d) => 'ABCDEFGHIJ'[d]).join('')     // a new ticker each: the page's lane outlives a run
  vi.setSystemTime(NOW)
  const full = labels(tf, n), rows = full.slice(copyFrom, tf === 'D' ? -1 : undefined).map((t) => bar(unix(t)))
  const copy = { rows, n: rows.length, through, savedAt: through * 1000, formingT: tf === 'D' ? null : rows.at(-1).t, lastT: rows.at(-1).t, wholeFrom: whole ? rows[0].t : null, of: {} }
  const device = { peek: () => null, read: (s, t) => new Promise((res) => setTimeout(() => res(s === sym && t === tf ? copy : null), READ_MS)) }
  const calls = []
  let t0 = Date.now() + aimed + warmed
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => new Promise((resolve, reject) => {
    const u = String(url), hist = u.includes('/bars-history/'), mine = u.includes(`/${sym}?`), c = { u, at: Date.now() - t0, end: null }
    if (mine) calls.push(c)
    const ok = (j) => resolve({ ok: true, status: 200, headers: { get: () => null }, json: async () => j, text: async () => JSON.stringify(j) })
    const bars = Number(/[?&]bars=(\d+)/.exec(u)?.[1] || 0)
    const id = setTimeout(() => {
      c.end = Date.now() - t0
      if (!mine) ok({ ticker: 'AAA', tf, bars: labels(tf, 900).map(bar) })
      else if (hist) ok({ ticker: sym, tf, sealed: true, last_sealed: full.at(-2), bars: full.slice(0, -1).map(bar) })
      else ok({ ticker: sym, tf, bars: full.slice(-bars).map(bar), contract: 1, cache_key: `b1:${sym}:${tf}:plain`, history_rev: 5, series_rev: 6 })
    }, hist ? HIST_MS : PAGE_MS)
    init.signal?.addEventListener?.('abort', () => { clearTimeout(id); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })) })
  })))
  box.store = createBarStore({ stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: null, device })
  _resetPrefetchForTests()
  const key = keyOf({ sym, tf })
  const h = renderHook(({ s }) => useSymbolHandoff(s, tf), { initialProps: { s: 'AAA' } })
  const step = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  let off = null
  if (aimed) { off = box.store.subscribe(key, () => {}, { session: 'rth', priority: 'visible', depth: 600, hidden: true }); await step(aimed) }
  if (warmed) { box.store.registry.acquire(key); box.store.network.fetchOnce(key, { priority: 'background', depth: 600, warm: true }); await step(warmed) }
  act(() => { h.rerender({ s: sym }) })
  let shown = h.result.current === sym ? 0 : null
  for (let t = 5; t <= 4600 && shown == null; t += 5) { await step(5); if (h.result.current === sym) shown = t }
  const out = { shown, source: box.store.peek(key)?.source, what: `${tf} ${sym}: shown ${shown} | ${calls.map((c) => `${c.u} ${c.at}>${c.end ?? 'x'}`).join(' | ')}` }
  off?.(); h.unmount(); box.store.dispose?.()
  return out
}

describe('a press on a chart shorter than its view, the device holding the whole series', () => {
  it.each([['D', 88], ['W', 20], ['M', 14]])('P1 %s: shown once the copy has said where the series starts, the history still out', async (tf, n) => {
    const r = await press({ tf, n, aimed: 20 })
    expect(r.source, `NON-VACUITY: the server filled the key. ${r.what}`).toBe('rest')
    expect(r.shown, r.what).not.toBeNull()
    expect(r.shown, r.what).toBeLessThan(150)
  })

  it.each([
    ['the server has older days', { copyFrom: 10 }],
    ['the copy is an older session’s', { through: NIGHT_BEFORE }],
    ['the copy is not marked whole', { whole: false }],
    ['the switch is off', {}, switchOff],
  ])('P2 CONTROL %s: shown with the history, as before', async (_, o, before) => {
    before?.()
    const r = await press({ ...o, aimed: 20 })
    expect(r.shown, r.what).toBeGreaterThan(HIST_MS - 60)
    expect(r.shown, r.what).toBeLessThan(HIST_MS + 200)
  })

  it('P3 rows a warm brought before the press: shown at once', async () => {
    const r = await press({ warmed: 400 })
    expect(r.shown, r.what).toBeLessThanOrEqual(5)
    switchOff()
    const off = await press({ warmed: 400 })
    expect(off.shown, `CONTROL, the switch off: ${off.what}`).toBeGreaterThan(300)
  })
})
