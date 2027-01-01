// A REFUSED COPY READ AGAIN SHORT (network `_refusedUnseen`), AND THE SAME TICKER AGAIN A LITTLE LATER (2026-12-31, review of #7054).
// The page's real store with both of its saved copies: this browser's disk and the page's memory. The visit before was deep; an hour later the
// server has changed candles further back than a first visit reads. Whatever the chart holds after that, and whatever the next page finds on
// the disk, is the server's: none of the refused candles, and none missing that the server has filled in.
//   R1  rewritten candles, the ticker read ahead and opened after: the page's memory still held the refused copy, and it came back below the
//       short answer (utils/barsMemCache `_otherHistory`). With no history files to cover it, and with them;
//   R2  filled-in candles (the server says `additive`), opened, left and opened again: the short answer took over the server's history without
//       them, and nothing asked for them again (network `told`);
//   R3  the same, read ahead: both together.
// Synthetic prices only.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { barsCountFor } from './network'
import { keyOf } from './types'
import { etUnix } from './__fixtures__/seededSeries'
import { isHolidayISO } from '../../utils/marketSession'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { setImmediate as turn } from 'node:timers'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
const NOW = etUnix('2026-11-24', 9 * 60 + 20) * 1000            // Tue 09:20 ET: the extended session runs
const OLD = 50.1, NEW = 50.2, bar = (t, c) => ({ t, o: 50, h: 51, l: 49, c, v: 100 })
const param = (u, k) => new URL(u, 'https://x.test').searchParams.get(k)
/** Time goes on in small steps: the disk's reads need turns of the real event loop between them. */
const tick = async (ms) => {
  for (let gone = 0; gone < ms;) {
    const by = Math.min(gone < 600 ? 5 : 50, ms - gone)
    for (let i = 0; i < 6; i++) await new Promise((r) => turn(r))
    await vi.advanceTimersByTimeAsync(by); gone += by
  }
}
/** the modules of a page just loaded (its memory is empty; the disk is the browser's) */
const newPage = async () => {
  vi.resetModules()
  const M = { ...(await import('./index')), ...(await import('./prefetch')) }
  ;(await import('../../components/chart/pressSwitch')).__setPressRefusedCopyForTests(true)
  ;(await import('../../utils/viewSession')).setViewShowExtended(true)
  return M
}
/** every extended-hours bucket of the days before, oldest first (without the days that close early) */
const buckets = (tf) => {
  const out = []
  for (let d = { 60: 430, 5: 45, 1: 9 }[tf]; d >= 0; d--) {
    const day = new Date(Date.UTC(2026, 10, 24 - d)), iso = day.toISOString().slice(0, 10)
    if (day.getUTCDay() % 6 === 0 || isHolidayISO(iso) || iso === '2025-11-28' || iso === '2025-12-24') continue
    for (let t = etUnix(iso, 4 * 60); t < etUnix(iso, 20 * 60); t += tf * 60) out.push(t)
  }
  return out
}

function world(tf, kind) {
  const K = keyOf({ sym: 'SIM', tf, session: 'eth' }), all = buckets(tf), FIRST = barsCountFor(K, { session: 'eth' })
  const upto = () => all.filter((t) => t + tf * 60 <= Date.now() / 1000)
  const H = upto().length, at = H - FIRST - 300, changed = new Set(all.slice(at, at + (kind === 'rewrite' ? 20 : 10)))
  const srv = { rev: 5, calls: [] }
  const rows = () => upto().filter((t) => srv.rev > 5 || kind === 'rewrite' || !changed.has(t))
    .map((t) => bar(t, srv.rev > 5 && kind === 'rewrite' && changed.has(t) ? NEW : OLD))
  const meta = () => ({ ticker: 'SIM', tf, contract: 1, grid: 'eth-clock', session: 'eth', cache_key: `b1:SIM:${tf}:eth-clock`, series_rev: 3000 + srv.rev, history_rev: srv.rev,
    adj_basis: 'A', history_epoch: 1, complete_through: upto().at(-1) + tf * 60, verified_through: Math.floor(Date.now() / 1000) - 5, tail_status: 'verified', developing: null,
    ...(srv.rev > 5 ? { history_changed_from: all[at], history_changed_since: 5, history_change_kind: kind === 'rewrite' ? null : 'additive' } : {}) })
  const request = async (u) => {
    if (!String(u).startsWith('/api/bars/')) throw new Error('not in this test')
    srv.calls.push(param(u, 'to') ? 'to' : param(u, 'since') ? 'since' : Number(param(u, 'bars')))
    await new Promise((r) => setTimeout(r, 60))
    const n = Number(param(u, 'bars')), to = Date.parse(`${param(u, 'to')}T23:59:59Z`) / 1000
    if (param(u, 'since')) return { ...meta(), bars: rows().filter((b) => b.t > Number(param(u, 'since'))) }
    return { ...meta(), bars: rows().filter((b) => !(b.t > to)).slice(-n) }
  }
  const history = { prime: () => {}, olderBars: async (_k, before) => ({ bars: rows().filter((b) => b.t <= before) }) }
  const page = (M, files) => {
    const store = M.createBarStore({ request, stream: fakeStream(), pushEnabled: () => false, candle: fakeCandle(), prices: fakePrices(), history: files ? history : null, device: null, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn() })
    return { store, pf: M.createPrefetch({ store, tickerMeta: () => {}, extended: () => true, visible: () => true, deviceSource: () => null, now: () => Date.now(), steady: () => Date.now() }) }
  }
  /** the held rows against the server's, from the oldest held on */
  const held = (store) => {
    const by = new Map((store.peek(K)?.bars || []).map((b) => [b.t, b.c])), want = rows().filter((b) => b.t >= Math.min(...by.keys()))
    return { rows: by.size, missing: want.filter((b) => !by.has(b.t)).length, refused: want.filter((b) => by.has(b.t) && by.get(b.t) !== b.c).length }
  }
  return { K, FIRST, H, srv, page, held }
}

const WAYS = {
  'read ahead, then opened': async ({ pf, store, K, tf }, look) => {
    pf.prefetchBars(['SIM'], String(tf), { priority: true, urgent: true })
    await tick(4000)
    const off = store.subscribe(K, () => {}, { session: 'eth' }); look('opened')
    await tick(200); look('200 ms after')
    await tick(8000); look('8 s after')
    off()
  },
  'opened, left at once, opened again': async ({ pf, store, K, tf }, look) => {
    let done = false
    pf.prepareForDisplay('SIM', String(tf), { showExtended: true }).then(() => { done = true })
    for (let i = 0; i < 80 && !done; i++) await tick(50)
    let off = store.subscribe(K, () => {}, { session: 'eth' }); look('opened')
    await tick(500); off(); look('left')
    await tick(5000)
    off = store.subscribe(K, () => {}, { session: 'eth' }); look('opened again')
    await tick(8000); look('8 s after')
    off()
  },
}

afterEach(() => { vi.useRealTimers() })
describe('a refused copy, read again short, and the ticker again', () => {
  it.each([
    ['R1', 5, 'rewrite', 'read ahead, then opened', false], ['R1', 60, 'rewrite', 'read ahead, then opened', false], ['R1', 5, 'rewrite', 'read ahead, then opened', true],
    ['R2', 1, 'additive', 'opened, left at once, opened again', true], ['R3', 1, 'additive', 'read ahead, then opened', true],
  ])('%s: %s minutes, %s: %s (history files: %s)', async (_name, tf, kind, way, files) => {
    const pages = [await newPage(), await newPage(), await newPage()]
    vi.useFakeTimers(); vi.setSystemTime(NOW - 3600_000)
    installFakeIndexedDB()
    const w = world(tf, kind)
    // the visit before: deep, and saved
    const one = w.page(pages[0], files).store
    const read = one.ensure(w.K, { until: [], depth: w.H, session: 'eth' })
    await tick(5000); await read
    const before = w.held(one)
    expect(before.rows, 'NON-VACUITY: the visit before held more than a first visit reads').toBeGreaterThan(w.FIRST + 300)
    const saved = Promise.resolve(one.persist.flush()).catch(() => {})
    await tick(3000); await saved
    one.dispose()
    // an hour later, a new page, and the server has changed its history
    vi.setSystemTime(NOW); w.srv.rev = 6; w.srv.calls.length = 0
    const two = w.page(pages[1], files), seen = {}
    await WAYS[way]({ ...two, K: w.K, tf }, (what) => { seen[what] = w.held(two.store) })
    expect(w.srv.calls, 'NON-VACUITY: the copy was refused and read again short').toContain(w.FIRST)
    if (files) expect(Object.values(seen).at(-1).rows, 'NON-VACUITY: the older rows followed').toBeGreaterThan(w.FIRST + 300)
    await tick(3000)
    two.store.dispose()
    // the next page of this browser: what does its disk hold?
    const three = w.page(pages[2], files).store
    const back = three.persist.hydrate(w.K, { urgent: true })
    await tick(2000); await back
    seen['the disk after'] = w.held(three)
    expect(seen['the disk after'].rows, 'NON-VACUITY: the disk holds a copy').toBeGreaterThan(0)
    three.dispose()
    expect(Object.entries(seen).filter(([, x]) => x.missing || x.refused).map(([what, x]) => `${what}: ${x.missing} missing, ${x.refused} refused of ${x.rows}`)).toEqual([])
  }, 120_000)
})
