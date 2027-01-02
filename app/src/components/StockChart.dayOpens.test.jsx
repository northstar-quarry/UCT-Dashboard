// A CHART THAT STANDS ON SCREEN WHILE A NEW DAY OPENS, on the real chart (2027-01-01, data/barStore/liveFeed `_oweDay`): only the server opens a day,
// and a daily, weekly or monthly chart asks it every five minutes from whenever it was opened. Standing at 09:30 it drew yesterday's candle as the
// newest one for up to that long, while its ticker traded. Monday 2027-01-04 is the first session of a week, a month and a year at once. The real
// chart, store, network and stream pool; the connection, the quotes and the server are made up (the server has the day 5 s after the open).
//   DO1 (red first) D, W and M: the day's candle is drawn within 25 s of the open, and it goes with the trades from then on
//   DO2 switched off ('uct.dayOpens' = '0'): yesterday's candle stays the newest one for minutes, as before
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'
import { loadWithBarStore } from '../testing/barStoreModes'
import { installRecordingCanvas } from '../testing/stockChartLibraryTrace'

const S = vi.hoisted(() => ({ calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [], prices: {}, subs: new Set() }))
vi.mock('lightweight-charts', async () => (await import('../testing/stockChartLibraryTrace')).recordingLibrary(S))
vi.mock('../lib/realtimeBarsGate', () => ({ realtimeBarsEnabled: () => true }))
vi.mock('../utils/barsIDB', async (orig) => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {}, idbPutMonotonic: async () => {} }))
vi.mock('../hooks/useRealtimePrices', async () => {
  const { useSyncExternalStore } = await import('react')
  const sub = (cb) => { S.subs.add(cb); return () => S.subs.delete(cb) }
  return { default: () => ({ prices: useSyncExternalStore(sub, () => S.prices), status: 'idle' }) }
})
vi.mock('../hooks/livePriceStore', () => ({ getSnapshot: () => S.prices, subscribe: (cb) => { S.subs.add(cb); return () => S.subs.delete(cb) }, registerTickers: () => () => {}, leftOutAt: () => null }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))

const OPEN = Date.UTC(2027, 0, 4, 14, 30) / 1000
const now = () => Date.now() / 1000
const wait = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const iso = (ms) => new Date(ms).toISOString().slice(0, 10)
const row = (t) => ({ t, o: 99, h: 101, l: 98, c: 100, v: 1e6 })
/** 90 closed rows before that Monday, and the label of its own day, week or month. */
const ROWS = {
  D: () => { const out = []; for (let k = 4; out.length < 90; k++) { const d = Date.UTC(2027, 0, 4 - k); if (![0, 6].includes(new Date(d).getUTCDay()) && iso(d) !== '2026-12-25') out.unshift(row(iso(d))) } return out },
  W: () => Array.from({ length: 90 }, (_, k) => row(iso(Date.UTC(2027, 0, 1 - 7 * (89 - k))))),
  M: () => Array.from({ length: 90 }, (_, k) => row(iso(Date.UTC(2026, 11 - (89 - k), 1)))),
}
const TODAY = { D: '2027-01-04', W: '2027-01-08', M: '2027-01-01' }
let es = []
class FakeES {
  constructor(url) {
    Object.assign(this, { pairs: (new URL(url, 'http://x').searchParams.get('bars') || '').split(','), on: {}, closed: false })
    es.push(this)
    setTimeout(() => { if (!this.closed) this.onopen?.({}) }, 50)
  }
  addEventListener(type, fn) { (this.on[type] ||= []).push(fn) }
  removeEventListener() {}
  close() { this.closed = true }
  say(type, data) { for (const fn of this.on[type] || []) fn({ data: JSON.stringify(data) }) }
}
const open = () => es.filter((e) => !e.closed)
beforeEach(() => { es = []; localStorage.clear(); Object.assign(S, { calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [], prices: {} }); vi.stubGlobal('EventSource', FakeES) })
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear() })

/** The chart, opened 100 s before the open: from there `drawn()` is its newest candle and `go(s)` lets `s` seconds pass, with trades once it is open. */
async function standing(tf) {
  let asked = 0, price = 101
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    const json = (body) => ({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => body })
    if (!String(url).includes(`/api/bars/ZZDAY?tf=${tf}&`)) return json({})
    asked++
    const t = now(), rev = (t >= OPEN + 5 ? OPEN + 5 + Math.floor((t - OPEN - 5) / 10) * 10 : OPEN - 60_000) * 1000
    const dev = t >= OPEN + 5 ? { t: TODAY[tf], o: 101, h: 101.2, l: 100.9, c: 101.1, v: 4e5 } : null, old = ROWS[tf]()
    return json({
      ticker: 'ZZDAY', tf, bars: dev ? [...old, dev] : old, contract: 1, grid: 'plain', session: null, cache_key: `b1:ZZDAY:${tf}:plain`, series_rev: rev, history_rev: 5,
      newest_bar_is_forming: !!dev, verified_through: null, sealed_through: null, complete_through: null, developing: dev ? { ...dev, rev } : null,
    })
  }))
  const M = await loadWithBarStore(true, async () => ({ StockChart: (await import('./StockChart')).default }))
  installRecordingCanvas()
  vi.useFakeTimers(); vi.setSystemTime((OPEN - 100) * 1000)
  render(<M.StockChart sym="ZZDAY" tf={tf} backgroundWarm={false} sessionView="regular" />)
  const drawn = () => {
    const x = [...S.live.values()].filter((v) => v.kind === 'candle').at(-1)?.s.data().filter((p) => p.open !== undefined).at(-1)
    return x ? { t: typeof x.time === 'object' ? iso(Date.UTC(x.time.year, x.time.month - 1, x.time.day)) : typeof x.time === 'number' ? iso(x.time * 1000) : x.time, c: x.close } : null
  }
  const go = async (s, seen = null) => {
    for (let i = 0; i < s * 2; i++) {
      await wait(500)
      const t = now()
      if (i % 20 === 0) for (const e of open()) e.say('heartbeat', {})
      if (t < OPEN) continue
      price = +(price + 0.01).toFixed(2)
      const m = Math.floor(t / 60) * 60
      await act(async () => {
        for (const e of open()) if (e.pairs.includes('ZZDAY:1')) e.say('bar', { sym: 'ZZDAY', tf: '1', rev: Date.now(), bar: { t: m * 1000, o: 101, h: price, l: 101, c: price, v: 900, trade_ts: Date.now() } })
        S.prices = { ZZDAY: { price, change_pct: 1, day_open: 101, day_high: price, day_low: 101, prev_close: 100, volume: 4e5, observed_at: t, updated_at: t, trade_ts: Date.now(), ext_session: 'market_open' } }
        for (const cb of [...S.subs]) cb()
      })
      seen?.(t - OPEN)
    }
  }
  return { go, drawn, price: () => price, asked: () => asked }
}

describe('a chart on screen while a new day opens', () => {
  it.each(['D', 'W', 'M'])('DO1 %s: the day\'s candle within 25 s, and it goes with the trades', async (tf) => {
    const w = await standing(tf), last = ROWS[tf]().at(-1).t
    await w.go(100)
    expect(w.drawn()).toEqual({ t: last, c: 100 })
    const before = w.asked()
    let came = null
    await w.go(40, (s) => { if (came == null && w.drawn()?.t === TODAY[tf]) came = s })
    expect(came).not.toBe(null)
    expect(came).toBeLessThanOrEqual(25)
    expect(w.asked() - before).toBe(1)
    await w.go(20)
    expect(w.drawn()).toEqual({ t: TODAY[tf], c: w.price() })
  }, 60_000)

  it('DO2 switched off: yesterday\'s candle stays the newest for minutes', async () => {
    localStorage.setItem('uct.dayOpens', '0')
    const w = await standing('D')
    await w.go(100 + 180)
    expect(w.drawn()).toEqual({ t: '2026-12-31', c: 100 })
  }, 60_000)
})
