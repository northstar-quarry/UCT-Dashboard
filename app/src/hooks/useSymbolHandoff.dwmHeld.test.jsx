// A D / W / M SWITCH SHOWS WHEN ITS ANSWERS ARE IN HAND, WHATEVER ELSE TOUCHED THE KEY (2026-12-10, a market-hours sweep: NEXT W,
// MICC W, CD M, TAC M, ARLP M held 4.04 s, HANDOFF_HANG_MS, after every answer had landed). Short weekly and monthly histories
// never cover a view, so their switch waits for "nothing more is coming": the server's answer and the deep history's join.
// Through the real switch, store, network and lane, over a fake server; times are ms from the press.
//   H1 a hidden chart layer asked the ticker first, then let it go: the answer is not forgotten (red on master: 4 s)
//   H2 ...and the history its job had taken is not asked again (red: twice, joined at twice the time)
//   H3 a slow answer: the backup page waits behind no background hold, nor ahead of a history already here (red: 4 s)
//   H4 CONTROL: never before the server has answered, however early the history lands
//   H6 a W / M page of the ordinary size is asked whole, beside the history: shown on it when it covers the view, or when the
//      server says the series starts there, whatever the history takes (red: the history's whole wait)
//   H7 CONTROL neither: the history's wait, as before; D asks its 30 rows, as before
//   H5 many orders of the same events, drawn at random: never more than 200 ms after the last answer it waits for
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
import { _resetPrefetchForTests, prepareTypedDaily } from '../data/barStore/prefetch'
import { keyOf } from '../data/barStore/types'
import { idbPutMonotonic } from '../utils/barsIDB'
import { memClear } from '../utils/barsMemCache'

const NOW = Date.UTC(2026, 11, 10, 16, 0)            // Thu 2026-12-10 11:00 ET
const months = (n, last = '2026-12-01') => { const out = []; const d = new Date(`${last}T00:00:00Z`); while (out.length < n) { out.push(d.toISOString().slice(0, 10)); d.setUTCMonth(d.getUTCMonth() - 1) } return out.reverse() }
const weeks = (n, last = '2026-12-11') => { const out = []; let t = Date.parse(`${last}T00:00:00Z`); while (out.length < n) { out.push(new Date(t).toISOString().slice(0, 10)); t -= 7 * 864e5 } return out.reverse() }
const bar = (t) => ({ t, o: 100, h: 101, l: 99, c: 100, v: 10 })
const days = (n, last = '2026-12-10') => { const out = []; let t = Date.parse(`${last}T00:00:00Z`); while (out.length < n) { const w = new Date(t).getUTCDay(); if (w && w < 6) out.push(new Date(t).toISOString().slice(0, 10)); t -= 864e5 } return out.reverse() }
const series = (tf, n) => (tf === 'M' ? months(n) : tf === 'D' ? days(n) : weeks(n)).map(bar)

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { fakeDb._clear(); memClear(); vi.useFakeTimers(); localStorage.clear(); localStorage.setItem('uct.barsHistory.bucket', '5') })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear() })

const rnd = (seed) => { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }

let runs = 0
/** One switch. The server holds `n` rows and answers the 30-row tail after `tailMs`, a fuller page after `restMs`, the deep
 *  history after `histMs`. `saved`: the rows this browser saved. A hidden layer subscribes `hiddenAt` before the press and
 *  leaves `leaveAt` after it; the ticker was typed `typedAt` before. `held`: the lane lets no background request go. */
async function run({ tf = 'W', n = 53, saved = 0, tailMs = 20, histMs = 730, restMs = 120, hiddenAt = null, leaveAt = null, typedAt = null, held = false, stated = false, slowPage = false } = {}) {
  const sym = 'Y' + [...String(++runs).padStart(3, '0')].map((d) => 'ABCDEFGHIJ'[d]).join('')   // a new ticker each: the page's lane outlives a run
  vi.setSystemTime(NOW)
  if (held) localStorage.removeItem('barspack.version'); else localStorage.setItem('barspack.version', 't')
  fakeDb._clear(); memClear()
  const full = series(tf, n)
  if (saved) await idbPutMonotonic(sym, tf, full.slice(-saved - 1, -1))
  memClear()
  const calls = []
  let t0 = 0
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => new Promise((resolve, reject) => {
    const u = String(url)
    const c = { u, at: Date.now() - t0, end: null }
    if (u.includes(`/${sym}?`)) calls.push(c)
    const ok = (j) => resolve({ ok: true, status: 200, headers: { get: () => null }, json: async () => j, text: async () => JSON.stringify(j) })
    const hist = u.includes('/bars-history/')
    const bars = Number(/[?&]bars=(\d+)/.exec(u)?.[1] || 0)
    const ms = hist ? histMs : bars === 30 || (slowPage && bars === 600) ? tailMs : restMs
    const id = setTimeout(() => {
      c.end = Date.now() - t0
      if (!u.includes(`/${sym}?`)) { ok({ ticker: 'AAA', tf, bars: series(tf, 900) }); return }
      if (hist) ok({ ticker: sym, tf, sealed: true, last_sealed: full[full.length - 2].t, bars: full.slice(0, -1) })
      else ok({ ticker: sym, tf, bars: full.slice(-bars), contract: 1, cache_key: `b1:${sym}:${tf}:plain`, history_rev: 1797315179287, series_rev: 1797315179290, ...(stated ? { history_from: full[0].t } : {}) })
    }, ms)
    init.signal?.addEventListener?.('abort', () => { clearTimeout(id); c.aborted = Date.now() - t0; reject(Object.assign(new Error('aborted'), { name: 'AbortError' })) })
  })))
  box.store = createBarStore({ stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: null, device: null })
  _resetPrefetchForTests()
  const key = keyOf({ sym, tf })
  const h = renderHook(({ s }) => useSymbolHandoff(s, tf), { initialProps: { s: 'AAA' } })
  const step = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  const before = Math.max(hiddenAt ?? 0, typedAt ?? 0)
  t0 = Date.now() + before
  let unsub = null
  let shown = null
  let asked = false
  for (let i = 0; i <= (before + 4600) / 5; i++) {
    const t = i * 5 - before
    if (hiddenAt != null && !unsub && asked !== 'left' && t >= -hiddenAt) unsub = box.store.subscribe(key, () => {}, { session: 'rth', priority: 'visible', depth: 600, hidden: true })
    if (typedAt != null && t === -typedAt) prepareTypedDaily(sym, tf, { cover: 600 })
    if (unsub && t >= leaveAt) { unsub(); unsub = null; asked = 'left' }
    if (t === 0) act(() => { h.rerender({ s: sym }) })
    await step(5)
    if (t >= 0 && shown == null && h.result.current === sym) { shown = t; break }
  }
  if (unsub) unsub()
  const took = (re) => calls.filter((c) => re.test(c.u))
  const out = { shown, history: took(/bars-history/), tail: took(/bars=30(?!\d)/), page: took(/[?&]bars=(600|1200|2000)/).filter((c) => !/history/.test(c.u)), calls: calls.map((c) => `${c.u} ${c.at}>${c.end ?? 'x'}`) }
  h.unmount(); box.store.dispose?.()
  return out
}

describe('a D / W / M switch and the answers it waits for', () => {
  it('H1 + H2 a hidden layer asked first and let go: shown as the history lands, asked once', async () => {
    for (const tf of ['W', 'M']) {
      for (const leaveAt of [30, 100, 300, 800]) {
        for (const histMs of [500, 1500]) {
          if (leaveAt > histMs) continue
          const r = await run({ tf, n: 141, hiddenAt: 60, leaveAt, histMs, restMs: 40 })
          const what = `${tf}, the layer leaves at ${leaveAt}, the history lands at ${histMs}: ${r.calls.join(' | ')}`
          expect(r.history.length, what).toBe(1)
          expect(r.shown, what).not.toBeNull()
          expect(r.shown, what).toBeLessThan(histMs + 100)
        }
      }
    }
  })
  it('H3 a tail slower than the backup page is asked for: the history in hand joins first', async () => {
    const r = await run({ tailMs: 2000, histMs: 730, saved: 52, held: true, slowPage: true })
    expect(r.page[0].end, 'NON-VACUITY').toBe(2000)
    expect(r.shown, r.calls.join(' | ')).toBeLessThan(2100)
  })
  it('H3 ...and with the history still out, the backup page goes at once, and the history joins as it lands', async () => {
    const r = await run({ tailMs: 900, histMs: 2000, saved: 52, held: true, slowPage: true })
    expect(r.page.map((c) => c.at), r.calls.join(' | ')).toEqual([0, 900])
    expect(r.shown, r.calls.join(' | ')).toBeLessThan(2100)
  })
  it('H4 CONTROL: never before the server has answered', async () => {
    const r = await run({ tailMs: 1200, histMs: 50, saved: 52, slowPage: true })
    expect(r.shown).toBeGreaterThanOrEqual(1195)
    expect(r.shown).toBeLessThan(1400)
  })
  it('H6 the view rows first: they cover it, or the server says they are all there is', async () => {
    for (const o of [{ tf: 'W', n: 900 }, { tf: 'M', n: 141, saved: 52, stated: true }, { tf: 'W', n: 53, saved: 52, stated: true }]) {
      const r = await run({ ...o, histMs: 1500, restMs: 100 })
      const what = `${JSON.stringify(o)} ${r.calls.join(' | ')}`
      expect(r.shown, what).toBeLessThan(200)
      expect([r.tail.length, r.history.length], what).toEqual([0, 1])
    }
  })
  it('H7 CONTROL: neither, and a daily chart: as before', async () => {
    const short = await run({ tf: 'M', n: 141, saved: 52, histMs: 800, restMs: 100 })
    expect(short.shown, short.calls.join(' | ')).toBeGreaterThanOrEqual(795)
    expect(short.shown).toBeLessThan(900)
    const daily = await run({ tf: 'D', n: 900, saved: 52, histMs: 300, tailMs: 50 })
    expect(daily.tail.length, daily.calls.join(' | ')).toBe(1)
  })
  it('H5 whatever the order', async () => {
    for (let seed = 1; seed <= 90; seed++) {
      const r = rnd(seed)
      const pick = (a) => a[Math.floor(r() * a.length)]
      const hidden = r() < 0.6
      const o = { tf: pick(['M', 'W']), n: pick([53, 141, 306]), saved: pick([0, 0, 52, 300]), tailMs: pick([20, 70, 120, 500, 900, 2000]), histMs: pick([50, 130, 500, 730, 1500, 2500]), restMs: pick([40, 120]),
        hiddenAt: hidden ? pick([20, 60, 120]) : null, leaveAt: hidden ? pick([10, 30, 60, 100, 160, 300, 520, 800, 1600]) : null, typedAt: !hidden && r() < 0.6 ? pick([80, 150, 300]) : null, held: r() < 0.5, slowPage: r() < 0.5 }
      if (o.saved >= o.n) o.saved = o.n - 1
      const x = await run(o)
      expect(x.shown, `seed ${seed} ${JSON.stringify(o)} ${x.calls.join(' | ')}`).not.toBeNull()
      expect(x.shown, `seed ${seed} ${JSON.stringify(o)} ${x.calls.join(' | ')}`).toBeLessThan(Math.max(o.tailMs, o.histMs) + 200)
    }
  }, 120000)
})
