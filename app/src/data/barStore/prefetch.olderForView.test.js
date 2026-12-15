// A PREPARE NEVER REPORTS SHORT OF ITS VIEW WITH NOTHING ON ITS WAY (2026-12-10, a popular-names sweep: SLV 1m held 4.07 s on
// 1,155 of the 7,419 rows its view draws, SOXX 15m on 1,011 of 6,851, nothing asked after the first 100 ms). Through the
// real store, network and prefetch, over a fake server and a lake that fails. All prices are synthetic.
//   O1 a wide view, the lake failing: the older rows are asked until the view is covered, then it reports (red: at once, short)
//   O2 ...a window given up under it (the hidden layer that had the key left it) is asked again
//   O3 the server has nothing older: one look, then the report; never a loop
//   O4 left meanwhile: nothing more is asked
//   O5 CONTROL a view the answer covers, a prepare naming no need, a date chart: not one window
// (2026-12-14, the extended-hours sweep of 12-14: XLPM 5m, JHMC 15m, ZCBG 15m held to the 4 s hang guard, `wait=older:3578-3971`)
//   O6 (red first) a window the server is still fetching (`filling`): reported on its answer, never slept on and asked again
//   O7 (red first) a window that answers late: reported at OLDER_WAIT_MAX_MS from the prepare's start; nothing more is asked
// (2026-12-14, the live-market sweep of 12-14: 6 switches `hold=released:short`, p50 1,114 ms) the switch's reported-hold bound
// is not waited out once the prepare's older window came back EMPTY (prefetch.olderWindowEmpty; useSymbolHandoff `releasable`)
//   O8 (red first) the server has nothing older: the prepare says so (olderWindowEmpty), until the key's next prepare
//   O9 CONTROL a window that added rows (the view covered), a window still filling, a late window past the bound: it does not
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch, OLDER_READS_MAX, OLDER_WAIT_MAX_MS } from './prefetch'
import { keyOf } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const OPEN = Date.UTC(2026, 10, 18, 14, 30) / 1000        // Wed 2026-11-18 09:30 ET
const CLOSE = OPEN + 390 * 60
const NOW = CLOSE + 2 * 3600
const bar = (t) => { const i = Math.floor(t / 900) % 997; const o = Math.round((50 + ((i * 7) % 13) / 4) * 100) / 100; return { t, o, h: o + 0.5, l: o - 0.5, c: o + 0.25, v: 1000 + i } }
/** `n` regular-session 15m rows ending with today's last */
function rowsOf(n) {
  const out = []
  for (let d = 0; out.length < n; d++) {
    const w = new Date((OPEN - d * 86400) * 1000).getUTCDay()
    if (w === 0 || w === 6) continue
    for (let i = 25; i >= 0 && out.length < n; i--) out.push(bar(OPEN - d * 86400 + i * 900))
  }
  return out.reverse()
}

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW * 1000) })
afterEach(() => { vi.useRealTimers() })

/** The server holds `held` rows; `tail`: how many its first answer carries. */
function boot({ held = 12000, tail = 1152, windowMs = 40, filling = false } = {}) {
  const ALL = rowsOf(held)
  const windows = []
  const request = vi.fn((url) => new Promise((resolve) => {
    const u = String(url)
    const bars = Number(/[?&]bars=(\d+)/.exec(u)?.[1] || 0)
    const to = /[?&]to=([^&]+)/.exec(u)?.[1]
    if (to) windows.push(u)
    const end = to ? Date.parse(`${decodeURIComponent(to).slice(0, 10)}T00:00:00Z`) / 1000 + 86400 + 5 * 3600 : Infinity
    const src = ALL.filter((b) => b.t < end)
    // (`filling`: the server's `to-filling` answer, bars_fetch _to_window_filling_response: the rows it holds, none older)
    setTimeout(() => resolve({
      ticker: 'WIDE', tf: '15', bars: to && filling ? [] : src.slice(-(to ? bars : Math.min(bars, tail))), contract: 1, grid: 'eth-clock', session: 'rth',
      cache_key: 'b1:WIDE:15:eth-clock', series_rev: 9000, history_rev: 1, verified_through: CLOSE, complete_through: CLOSE, tail_status: 'verified', developing: null,
      ...(to && filling ? { filling: true, short: true, window_complete: false } : {}),
    }), to ? windowMs : 40)
  }))
  const store = createBarStore({
    request, device: null, history: { olderBars: vi.fn(async () => { throw new Error('the lake failed') }), prime: vi.fn(), hasSymbol: vi.fn(async () => true) },
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const pf = createPrefetch({ store, tickerMeta: () => {}, extended: () => false })
  const key = keyOf({ sym: 'WIDE', tf: '15' })
  return { store, pf, key, windows, rows: () => store.peek(key)?.bars?.length ?? 0 }
}
const settled = (p) => { let v = 'PENDING'; p.then((x) => { v = x }, () => { v = 'REJECTED' }); return () => v }

describe('a prepare whose view is wider than its first page', () => {
  it('O1 asks the older rows until the view is covered, and only then reports', async () => {
    const w = boot()
    const state = settled(w.pf.prepareForDisplay('WIDE', '15', { need: 6851 }))
    const at = []
    for (let ms = 0; ms < 4000 && state() === 'PENDING'; ms += 20) { await vi.advanceTimersByTimeAsync(20); at.push(w.rows()) }
    expect(state()).toBe('current')
    expect(w.rows(), `rows as they landed ${[...new Set(at)].join(' ')}`).toBeGreaterThanOrEqual(6851)
    expect(w.windows.length).toBeLessThanOrEqual(OLDER_READS_MAX)
    expect(w.windows.length, 'NON-VACUITY').toBeGreaterThan(1)
    expect(at.length * 20, 'far inside the hang guard').toBeLessThan(1500)
  })
  it('O2 a window given up by the layer that left the key is asked again', async () => {
    const w = boot()
    const unsub = w.store.subscribe(w.key, () => {}, { session: 'rth', priority: 'visible', depth: 600, hidden: true })
    const state = settled(w.pf.prepareForDisplay('WIDE', '15', { need: 3000 }))
    for (let ms = 0; ms < 1000 && !w.windows.length; ms += 10) await vi.advanceTimersByTimeAsync(10)
    expect(w.windows.length, 'NON-VACUITY: a window is out').toBe(1)
    unsub()                                                        // (its stop aborts the window in flight)
    await vi.advanceTimersByTimeAsync(1000)
    expect(state()).toBe('current')
    expect(w.rows()).toBeGreaterThanOrEqual(3000)
  })
  it('O3 nothing older: one look, then the report', async () => {
    const w = boot({ held: 900, tail: 900 })
    const state = settled(w.pf.prepareForDisplay('WIDE', '15', { need: 6851 }))
    await vi.advanceTimersByTimeAsync(3000)
    expect(state()).toBe('current')
    expect(w.windows.length).toBe(1)
  })
  it('O4 left meanwhile: nothing more is asked', async () => {
    const w = boot()
    const ctl = new AbortController()
    w.pf.prepareForDisplay('WIDE', '15', { need: 6851, signal: ctl.signal }).catch(() => {})
    for (let ms = 0; ms < 1000 && !w.windows.length; ms += 10) await vi.advanceTimersByTimeAsync(10)
    ctl.abort()
    await vi.advanceTimersByTimeAsync(3000)
    expect(w.windows.length).toBe(1)
  })
  it('O5 CONTROL: a view the answer covers, no need named, a date chart', async () => {
    for (const [tf, opts] of [['15', { need: 600 }], ['15', {}], ['15', { need: 3000, viewWindow: { to: Date.UTC(2026, 5, 1, 12) / 1000 } }]]) {
      const w = boot()
      w.pf.prepareForDisplay('WIDE', tf, opts).catch(() => {})
      await vi.advanceTimersByTimeAsync(3000)
      const older = w.windows.filter((u) => !u.includes('to=2026-06-01'))
      expect(older, JSON.stringify(opts)).toEqual([])
      w.store.dispose?.()
    }
  })
})

describe('a prepare never waits seconds on its older windows (2026-12-14)', () => {
  const reportAt = async (w, opts, maxMs = 6000) => {
    const state = settled(w.pf.prepareForDisplay('WIDE', '15', opts))
    let ms = 0
    for (; ms < maxMs && state() === 'PENDING'; ms += 20) await vi.advanceTimersByTimeAsync(20)
    return { state: state(), ms }
  }
  it('O6 a window still filling: reported on its answer, not slept on and asked again', async () => {
    const w = boot({ filling: true })
    const r = await reportAt(w, { need: 6851 })
    expect(r.state).toBe('current')
    expect(w.windows.length, 'NON-VACUITY: the window was asked').toBe(1)
    expect(r.ms, 'slept on the vendor fill (up to OLDER_READS_MAX rounds)').toBeLessThan(400)
    await vi.advanceTimersByTimeAsync(6000)
    expect(w.windows.length, 'asked again by the prepare').toBe(1)
  })
  it('O7 a window that answers late: reported at OLDER_WAIT_MAX_MS, and no further window is asked', async () => {
    const w = boot({ windowMs: 3000 })
    const r = await reportAt(w, { need: 6851 })
    expect(r.state).toBe('current')
    expect(w.windows.length, 'NON-VACUITY: the window was asked').toBe(1)
    expect(r.ms, 'waited for the late window').toBeLessThanOrEqual(OLDER_WAIT_MAX_MS + 40)
    expect(r.ms, 'NON-VACUITY: it did wait for the window inside the bound').toBeGreaterThanOrEqual(OLDER_WAIT_MAX_MS - 100)
    await vi.advanceTimersByTimeAsync(6000)
    expect(w.windows.length, 'asked past the bound').toBe(1)
    expect(w.rows(), 'the late window still lands').toBeGreaterThan(1152)
  })
})

describe('the prepare says when its older window came back empty (2026-12-14)', () => {
  const run = async (w, opts, ms = 3000) => { w.pf.prepareForDisplay('WIDE', '15', opts).catch(() => {}); await vi.advanceTimersByTimeAsync(ms) }
  it('O8 nothing older: olderWindowEmpty, while the entry starts where it did', async () => {
    const w = boot({ held: 900, tail: 900 })
    expect(w.pf.olderWindowEmpty('WIDE', '15'), 'NON-VACUITY: nothing said before the prepare').toBe(false)
    await run(w, { need: 6851 })
    expect(w.windows.length, 'NON-VACUITY: one window asked').toBe(1)
    expect(w.rows(), 'NON-VACUITY: short of the view').toBeLessThan(6851)
    expect(w.pf.olderWindowEmpty('WIDE', '15')).toBe(true)
    // ...said only of this prepare: the key's next one starts with nothing said
    w.pf.prepareForDisplay('WIDE', '15', { need: 6851 }).catch(() => {})
    expect(w.pf.olderWindowEmpty('WIDE', '15')).toBe(false)
  })
  it('O9 CONTROL a window that added rows, a window still filling, a late window past the bound: nothing said', async () => {
    for (const [cfg, opts] of [[{}, { need: 3000 }], [{ filling: true }, { need: 6851 }], [{ windowMs: 3000 }, { need: 6851 }]]) {
      const w = boot(cfg)
      await run(w, opts, 1500)
      expect(w.windows.length, `NON-VACUITY: a window asked ${JSON.stringify(cfg)}`).toBeGreaterThan(0)
      expect(w.pf.olderWindowEmpty('WIDE', '15'), JSON.stringify(cfg)).toBe(false)
      w.store.dispose?.()
    }
  })
})
