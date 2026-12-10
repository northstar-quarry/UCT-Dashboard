// lib/bootChartBars.js — the board's first chart bars asked when the preferences land (the cold first open of /charts).
// INVARIANTS: (1) the early ask is the URL the chart's own tail asks, built by the BarStore's builder; (2) the chart's
// request ADOPTS it (one network request in all) and lands its rows in the same store entry; (3) a chart that asks
// anything else never gets it (and it is never painted: nothing reaches the store until a chart asks); (4) once per
// document, /charts only, never beside a chart that asked first, never where device copies may exist, a bounded window.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  firstBoardAsks, firstChartBarsUrl, startBootChartBars, takeBootChartBars, __resetBootChartBarsForTests,
  BOOT_CHART_BARS_ADOPT_WINDOW_MS,
} from './bootChartBars'
import { _chartLaneFetch } from '../utils/prefetchBars'
import { createRegistry } from '../data/barStore/registry'
import { createNetwork, barsUrl, barsCountFor } from '../data/barStore/network'
import { keyOf } from '../data/barStore/types'
import { COVER_ROWS } from '../data/barStore/coverRows'
import { publishPrefsUser, __resetPrefsSessionForTests } from './prefsSession'

const T0 = Date.UTC(2026, 10, 10, 15, 0)   // Tue 2026-11-10 10:00 ET
const board = (widgets, groups = { A: 'NVDA', B: 'AMD' }, chart_settings = { extendedHoursShading: false }) => ({
  charts_workspace_layout: JSON.stringify({ widgets, cols: 24, version: 1 }),
  charts_workspace_groups: JSON.stringify(groups),
  chart_settings: JSON.stringify(chart_settings),
})
const chart = (id, color, tf, extra = {}) => ({ id, type: 'chart', color, x: 0, y: 0, w: 12, h: 10, opts: { tf, ...extra } })
const urlOf = (sym, tf, ext) => {
  const session = ext ? 'eth' : 'rth'
  const key = keyOf({ sym, tf, session })
  return barsUrl(key, { bars: barsCountFor(key, { session }), session, rthRows: COVER_ROWS })
}
// (review of #4460, b) the URL a chart whose view needs `need` rows asks first
const urlAt = (sym, tf, need) => {
  const key = keyOf({ sym, tf, session: 'rth' })
  return barsUrl(key, { bars: barsCountFor(key, { session: 'rth' }), session: 'rth', rthRows: need })
}
function answerFor(sym) {
  const now = Math.floor(Date.now() / 1000)
  const open = Date.UTC(2026, 10, 10, 14, 30) / 1000
  const bars = []
  for (let t = open; t + 60 <= now; t += 60) bars.push({ t, o: 100, h: 101, l: 99, c: 100.5, v: 10 })
  return {
    bars, contract: 1, grid: 'eth-clock', session: 'rth', cache_key: `b1:${sym}:1:eth-clock`, series_rev: 1, history_rev: 1,
    verified_through: now, complete_through: now - 60, developing: null, tail_status: 'verified', sym,
  }
}
const okResponse = (body) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => body, clone() { return this } })
const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve() }
// the real builders; the lake prime recorded (its own rail is below, on the real history feed)
const primed = []
const prime = (k) => primed.push(k)

beforeEach(() => { __resetBootChartBarsForTests(); __resetPrefsSessionForTests(); publishPrefsUser('a'); primed.length = 0; vi.useFakeTimers(); vi.setSystemTime(T0) })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('firstBoardAsks: the charts as the mounted widget derives them', () => {
  it('intraday main-tab charts: the group symbol (SPY without one), the widget blob over the account session', () => {
    const p = board([
      chart('c1', 'A', '15'),
      chart('c2', 'B', '5', { settings: { extendedHoursShading: true } }),
      chart('c3', 'C', '1'),
    ])
    expect(firstBoardAsks(p, 3)).toEqual([
      { sym: 'NVDA', tf: '15', ext: false },
      { sym: 'AMD', tf: '5', ext: true },
      { sym: 'SPY', tf: '1', ext: false },
    ])
  })
  it('the default session is extended (resolveShowExtended: extendedHoursShading ?? true)', () => {
    expect(firstBoardAsks(board([chart('c1', 'A', '1')], { A: 'X' }, {}))).toEqual([{ sym: 'X', tf: '1', ext: true }])
  })
  it('never a D/W/M chart, a custom timeframe, an extra tab, an unlinked chart or another widget', () => {
    const p = board([
      chart('d', 'A', 'D'), chart('c45', 'A', '45'), chart('tab', 'A', '5', { chartTabs: [{ id: 't1', tf: '1' }], activeChartTab: 1 }),
      { id: 'n', type: 'chart', color: 'N', opts: { tf: '5' } }, { id: 'w', type: 'watchlist', color: 'A', opts: {} },
    ])
    expect(firstBoardAsks(p)).toEqual([])
  })
  it('at most two, each once', () => {
    const p = board([chart('a', 'A', '5'), chart('b', 'A', '5'), chart('c', 'B', '1'), chart('d', 'B', '15')])
    expect(firstBoardAsks(p)).toEqual([{ sym: 'NVDA', tf: '5', ext: false }, { sym: 'AMD', tf: '1', ext: false }])
  })
})

describe('the chart adopts the early ask: one request, the same answer', () => {
  it('the chart lane request of the same URL takes the early answer and sends nothing', async () => {
    const early = vi.fn(async () => okResponse(answerFor('NVDA')))
    const urls = await startBootChartBars(board([chart('c1', 'A', '1')]), { path: '/charts', prime, fetchImpl: early })
    expect(urls).toEqual([urlOf('NVDA', '1', false)])
    const net = vi.fn(async () => { throw new Error('the chart must not send its own request') })
    vi.stubGlobal('fetch', net)
    const j = await _chartLaneFetch(urls[0], null)
    expect(early).toHaveBeenCalledTimes(1)
    expect(net).not.toHaveBeenCalled()
    expect(j.sym).toBe('NVDA')
    // one use: the next ask of the URL is the chart's own
    vi.stubGlobal('fetch', vi.fn(async () => okResponse(answerFor('NVDA'))))
    await _chartLaneFetch(urls[0], null)
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it('END TO END: a subscribed key in the BarStore network sends ONE request and holds the early rows', async () => {
    const sent = []
    const early = vi.fn(async (u) => { sent.push(u); return okResponse(answerFor('NVDA')) })
    await startBootChartBars(board([chart('c1', 'A', '1')]), { path: '/charts', prime, fetchImpl: early })
    const page = vi.fn(async (u) => { sent.push(u); return okResponse(answerFor('NVDA')) })
    vi.stubGlobal('fetch', page)
    const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
    const net = createNetwork({ registry, request: (url, o) => _chartLaneFetch(url, o?.signal ?? null), isHidden: () => false, onVisible: () => () => {} })
    const key = keyOf({ sym: 'NVDA', tf: '1', session: 'rth' })
    // before the chart mounts the early answer is in NO store entry (nothing is painted from it)
    await flush()
    expect(registry.has(key) ? registry.getSnapshot(key).bars?.length || 0 : 0).toBe(0)
    const stop = net.start(key, { session: 'rth' })
    for (let i = 0; i < 20 && !(registry.has(key) && registry.getSnapshot(key).restSeen); i++) await vi.advanceTimersByTimeAsync(10)
    const snap = registry.getSnapshot(key)
    expect(snap.restSeen).toBe(true)
    expect(sent).toEqual([urlOf('NVDA', '1', false)])   // ONE request in all: the early one
    expect(page).not.toHaveBeenCalled()
    stop()
  })

  it('B1 (review of #4460, b) a view that needs another rung ADOPTS the in-flight early answer: one request, no second full read', async () => {
    const sent = []
    const early = vi.fn(async (u) => { sent.push(u); return okResponse(answerFor('NVDA')) })
    const [u] = await startBootChartBars(board([chart('c1', 'A', '1')]), { path: '/charts', prime, fetchImpl: early })
    expect(u).toBe(urlAt('NVDA', '1', COVER_ROWS))
    const page = vi.fn(async (x) => { sent.push(x); return okResponse(answerFor('NVDA')) })
    vi.stubGlobal('fetch', page)
    const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
    const asked = []
    const net = createNetwork({ registry, request: (x, o) => { asked.push(String(x)); return _chartLaneFetch(x, o?.signal ?? null) }, isHidden: () => false, onVisible: () => () => {} })
    const key = keyOf({ sym: 'NVDA', tf: '1', session: 'rth' })
    const done = net.fetchOnce(key, { session: 'rth', need: 1100 })
    for (let i = 0; i < 20 && !(registry.has(key) && registry.getSnapshot(key).restSeen); i++) await vi.advanceTimersByTimeAsync(10)
    await done
    expect(asked).toEqual([urlAt('NVDA', '1', 1100)])   // the chart's own URL (rung 1200)...
    expect(asked[0]).not.toBe(u)
    expect(registry.getSnapshot(key).restSeen).toBe(true)
    expect(sent).toEqual([u])                           // ...answered by the early read: ONE request in all
    expect(page).not.toHaveBeenCalled()
  })
  it('B2 (review of #4460, b) a view that asked another rung FIRST: the early read is never sent beside it', async () => {
    expect(takeBootChartBars(urlAt('NVDA', '5', 1100))).toBe(null)
    const f = vi.fn(async () => okResponse(answerFor('NVDA')))
    expect(await startBootChartBars(board([chart('c1', 'A', '5')]), { path: '/charts', prime, fetchImpl: f })).toEqual([])
    expect(f).not.toHaveBeenCalled()
  })

  it('a chart that asks another URL never gets it (another symbol, another session, a deeper read)', async () => {
    const early = vi.fn(async () => okResponse(answerFor('NVDA')))
    await startBootChartBars(board([chart('c1', 'A', '1')]), { path: '/charts', prime, fetchImpl: early })
    vi.stubGlobal('fetch', vi.fn(async (u) => okResponse(answerFor(decodeURIComponent(u.split('/api/bars/')[1].split('?')[0])))))
    const key = keyOf({ sym: 'NVDA', tf: '1', session: 'rth' })
    for (const other of [urlOf('AMD', '1', false), urlOf('NVDA', '1', true), barsUrl(key, { bars: 5000, session: 'rth' })]) {
      const j = await _chartLaneFetch(other, null)
      expect(j.sym).not.toBe(undefined)
    }
    expect(globalThis.fetch).toHaveBeenCalledTimes(3)
    expect(takeBootChartBars(urlOf('NVDA', '1', false))).not.toBe(null)   // still unused, for its own URL only
  })

  it('a failed or non-ok early answer is no answer: the chart sends its own', async () => {
    const early = vi.fn(async () => ({ ok: false, status: 429, headers: { get: () => '1' } }))
    const [u] = await startBootChartBars(board([chart('c1', 'A', '1')]), { path: '/charts', prime, fetchImpl: early })
    vi.stubGlobal('fetch', vi.fn(async () => okResponse(answerFor('NVDA'))))
    const j = await _chartLaneFetch(u, null)
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    expect(j.sym).toBe('NVDA')
  })

  it('an answer not adopted within the window is never handed out', async () => {
    const [u] = await startBootChartBars(board([chart('c1', 'A', '1')]), { path: '/charts', prime, fetchImpl: vi.fn(async () => okResponse(answerFor('NVDA'))) })
    vi.advanceTimersByTime(BOOT_CHART_BARS_ADOPT_WINDOW_MS + 1)
    expect(takeBootChartBars(u)).toBe(null)
  })
})

describe('when nothing is asked early', () => {
  it('once per document: only the first preferences read', async () => {
    const f = vi.fn(async () => okResponse(answerFor('NVDA')))
    await startBootChartBars(board([chart('c1', 'A', '5')]), { path: '/dashboard', prime, fetchImpl: f })
    expect(await startBootChartBars(board([chart('c1', 'A', '5')]), { path: '/charts', prime, fetchImpl: f })).toEqual([])
    expect(f).not.toHaveBeenCalled()
  })
  it('a URL the chart already asked is never asked again beside it', async () => {
    const u = urlOf('NVDA', '5', false)
    expect(takeBootChartBars(u)).toBe(null)   // the chart's own request went first
    const f = vi.fn(async () => okResponse(answerFor('NVDA')))
    expect(await startBootChartBars(board([chart('c1', 'A', '5')]), { path: '/charts', prime, fetchImpl: f })).toEqual([])
    expect(f).not.toHaveBeenCalled()
  })
})

describe('the boot builder IS the chart builder (network.js barsUrl), every intraday case', () => {
  it('ONE AUTHORITY: network.js builds its URL and count through the leaf the boot imports (data/barStore/barsUrl.js)', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const src = fs.readFileSync(path.resolve(__dirname, '../data/barStore/network.js'), 'utf8')
    expect(src).toMatch(/import \{ barsCountOf, barsUrlOf \} from '\.\/barsUrl'/)
    expect(src).toMatch(/return barsUrlOf\(/)
    expect(src).toMatch(/return barsCountOf\(/)
    const boot = fs.readFileSync(path.resolve(__dirname, './bootChartBars.js'), 'utf8')
    expect(boot.includes('/api/bars/')).toBe(false)   // the boot spells no URL of its own
  })
  it('equal for every native intraday timeframe, both sessions, an awkward symbol', () => {
    for (const sym of ['SPY', 'BRK.B', 'BF/B', 'ABC-WS']) {
      for (const tf of ['1', '5', '15', '30', '60']) {
        for (const ext of [false, true]) expect(firstChartBarsUrl({ sym, tf, ext }), `${sym} ${tf} ${ext}`).toBe(urlOf(sym, tf, ext))
      }
    }
  })
})

describe('the history lake beside the early bars', () => {
  it('each asked chart lake index leaves with its bars (the leaf the store adopts it through)', async () => {
    const asked = []
    await startBootChartBars(board([chart('c1', 'A', '1'), chart('c2', 'B', '5')]), { path: '/charts', prime, lakeIndex: (s) => { asked.push(s); return `/i/${s}` }, fetchImpl: vi.fn(async () => okResponse(answerFor('NVDA'))) })
    expect(asked).toEqual(['NVDA', 'AMD'])
  })
  it('each asked key is primed through the store door (network.primeLake), and only those', async () => {
    await startBootChartBars(board([chart('c1', 'A', '1'), chart('d', 'A', 'D')]), { path: '/charts', prime, fetchImpl: vi.fn(async () => okResponse(answerFor('NVDA'))) })
    expect(primed).toEqual([{ sym: 'NVDA', tf: '1', ext: false }])
  })
  it('NO SECOND LAKE REQUEST: the chart\'s read of a primed key joins the prime (one index, one request per piece)', async () => {
    vi.useRealTimers()
    const { createHistoryFeed } = await import('../data/barStore/historyFeed')
    const { createHistorySource } = await import('../data/historyLake/source')
    const idx = { symbol: 'AAA', v: 1, series: { 5: { '2026Q4': { bars: 4000, bytes: 90, crc: 3, first: 5, last: 6, off: 210 } } } }
    const urls = []
    let release
    const held = new Promise((r) => { release = r })
    const fetch = vi.fn(async (url) => {
      urls.push(String(url))
      if (String(url).includes('/index/')) return { ok: true, status: 200, json: async () => idx }
      await held
      return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(4), headers: { get: () => null } }
    })
    const source = createHistorySource({ fetch })
    const feed = createHistoryFeed({ source })
    feed.prime(keyOf({ sym: 'AAA', tf: '5' }))
    for (let i = 0; i < 20; i++) await Promise.resolve()
    const read = source.loadBars('AAA', '5', { from: 5 }).catch(() => {})   // the chart's read, the prime still in flight
    for (let i = 0; i < 20; i++) await Promise.resolve()
    release()
    await read
    const count = (u) => urls.filter((x) => x === u).length
    expect(count('/api/hist/v1/index/s-AAA.json')).toBe(1)
    expect(count('/api/hist/v1/5/s-AAA/2026Q4.ubh?c=3&o=210&n=90')).toBe(1)
  })
})

describe('follow-ups: no retained answers, never across members', () => {
  it('an untaken answer is DROPPED when the window closes, and its body released', async () => {
    const cancel = vi.fn()
    const early = vi.fn(async () => ({ ...okResponse(answerFor('NVDA')), body: { cancel } }))
    const [u] = await startBootChartBars(board([chart('c1', 'A', '1')]), { path: '/charts', prime, fetchImpl: early })
    await vi.advanceTimersByTimeAsync(BOOT_CHART_BARS_ADOPT_WINDOW_MS + 1)
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(takeBootChartBars(u)).toBe(null)
  })
  it('a take by ANOTHER member gets nothing: its own request goes out', async () => {
    const [u] = await startBootChartBars(board([chart('c1', 'A', '1')]), { path: '/charts', prime, user: 'a', fetchImpl: vi.fn(async () => okResponse(answerFor('NVDA'))) })
    publishPrefsUser('b')
    vi.stubGlobal('fetch', vi.fn(async () => okResponse(answerFor('NVDA'))))
    await _chartLaneFetch(u, null)
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })
  it('an answer asked for one member is refused to a take by another, with no change event between', async () => {
    const [u] = await startBootChartBars(board([chart('c1', 'A', '1')]), { path: '/charts', prime, user: 'b', fetchImpl: vi.fn(async () => okResponse(answerFor('NVDA'))) })
    expect(takeBootChartBars(u)).toBe(null)   // the page is member 'a'
  })
  it('a take while the member is still the one it was asked for is adopted', async () => {
    const [u] = await startBootChartBars(board([chart('c1', 'A', '1')]), { path: '/charts', prime, user: 'a', fetchImpl: vi.fn(async () => okResponse(answerFor('NVDA'))) })
    expect(takeBootChartBars(u)).not.toBe(null)
  })
  it('a member change drops every early answer (the first /me answer is not a change)', async () => {
    __resetPrefsSessionForTests()
    const [u] = await startBootChartBars(board([chart('c1', 'A', '1')]), { path: '/charts', prime, user: 'a', fetchImpl: vi.fn(async () => okResponse(answerFor('NVDA'))) })
    publishPrefsUser('a')                       // undefined -> a: the first answer, kept
    expect(takeBootChartBars(u)).not.toBe(null)
    __resetBootChartBarsForTests()
    const [u2] = await startBootChartBars(board([chart('c1', 'A', '1')]), { path: '/charts', prime, user: 'a', fetchImpl: vi.fn(async () => okResponse(answerFor('NVDA'))) })
    publishPrefsUser(null)                      // sign-out
    publishPrefsUser('a')                       // and back: a change all the same
    expect(takeBootChartBars(u2)).toBe(null)
  })
  it('no member named: nothing is asked', async () => {
    __resetPrefsSessionForTests()
    const f = vi.fn()
    expect(await startBootChartBars(board([chart('c1', 'A', '1')]), { path: '/charts', prime, fetchImpl: f })).toEqual([])
    expect(f).not.toHaveBeenCalled()
  })
})

