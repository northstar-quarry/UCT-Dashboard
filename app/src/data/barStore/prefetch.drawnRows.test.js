// ⭐⭐ (2026-12-30, the live page, pre-market: twelve liquid names typed by a first-time member at 5m + 1h, regular hours: 173 ms at p50,
// 492 at p90; 7 and 16 in extended hours) A REGULAR-HOURS CHART'S FIRST READ NAMES THE ROWS ITS VIEW DRAWS (drawnRows.js). A page
// of 1,152 stored rows holds 468 the chart draws, the view needs 600, and the switch waited for the history lake to bring the
// rest. The real store and facade, a server that counts as api/services/bars_rth_window.py does, a lake that is late or absent:
//   L1 (red first) ahead of the press (the likeliest name, the ticker typed, its linked charts, the row under the pointer): one read a
//      chart, its rows cover the view, and the press waits for nothing
//   L2 (red first) a cold switch reports with its answer
//   L3 (red first) an answered copy short of its view, current or behind the clock: the report comes with the answer asked beside the lake
//   L4 a device's copy: its first picture is made as before
//   L5 who names none: a list's warm, the rows around it, a poll, a re-read nobody's view stands behind
//   L6 the need is the view's own: a wide one, a 4-hour chart's in 1h rows, the wider of two charts on one key
//   L7 a name the server does not hold that far: its plain answer, and the lake as before
//   L8 off: no address names it, and the press waits for the lake as before
// All prices are synthetic.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { parseBarsUrl, OPEN } from './testing/fakeBarsServer'
import { etMidnightEpoch } from '../historyLake/adjust'
import { isRthBar } from '../../components/chart/barTime'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
vi.mock('../../lib/tickerUniverse', async (original) => ({ ...(await original()), isKnownTicker: (s) => /^[A-Z]{4}$/.test(s) }))

const CLOSED = (OPEN + 6.5 * 3600 + 5 * 60) * 1000   // Tue 2026-11-10 16:05 ET
const NEED = 600
let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(CLOSED); localStorage.setItem('barspack.version', 'test') })
afterEach(() => { vi.useRealTimers(); for (const k of ['barspack.version', 'uct.drawnRows']) localStorage.removeItem(k) })

/** Whole days (04:00-20:00 ET) of the last 330 weekdays; the 1h rows on the server's regular grid, 17 a day, 7 of them regular. */
const days = []
for (const d = new Date('2026-11-10T12:00:00Z'); days.length < 330; d.setUTCDate(d.getUTCDate() - 1)) if (d.getUTCDay() % 6) days.unshift(etMidnightEpoch(d.toISOString().slice(0, 10)))
const row = (t) => ({ t, o: 10, h: 11, l: 9, c: 10.5, v: 100 })
const HOUR = [4, 5, 6, 7, 8, 9, 9.5, 10.5, 11.5, 12.5, 13.5, 14.5, 15.5, 16, 17, 18, 19]
const ALL = {
  5: days.slice(-60).flatMap((t0) => Array.from({ length: 192 }, (_, k) => row(t0 + 4 * 3600 + k * 300))),
  60: days.flatMap((t0) => HOUR.map((h) => row(t0 + h * 3600))),
}
/** The server: `bars` rows, or, asked in drawn rows, back to the open of the day that completes them (its store reaching that far). */
function answer(q, rows) {
  const held = ALL[q.tf].filter((b) => b.t * 1000 <= Date.now()).slice(q.sym === 'YNGA' ? -900 : 0)
  if (q.since != null) return held.filter((b) => b.t > q.since)
  const per = q.tf === '5' ? 78 : 7
  const from = rows ? days[days.length - 1 - Math.ceil(rows / per)] + 9.5 * 3600 : Infinity
  return held[0].t <= from ? held.slice(-Math.max(q.bars, held.filter((b) => b.t >= from).length)) : held.slice(-q.bars)
}

async function boot({ on = true, serverMs = 60, lakeMs = 5000, device = null, deltas = true } = {}) {
  localStorage.setItem('uct.drawnRows', on ? '1' : '0')
  vi.resetModules()
  const asks = []
  globalThis.fetch = vi.fn((url, opts) => new Promise((resolve, reject) => {
    const q = parseBarsUrl(url)
    if (!ALL[q.tf]) { resolve({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => ({ ticker: q.sym, tf: q.tf, bars: [] }) }); return }
    const rows = Number(new URL(String(url), 'http://x').searchParams.get('rth_rows')) || 0
    asks.push({ ...q, rows, url: String(url) })
    const id = setTimeout(() => resolve({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => ({ ticker: q.sym, tf: q.tf, bars: q.since != null && !deltas ? [] : answer(q, rows) }) }), serverMs)
    opts?.signal?.addEventListener?.('abort', () => { clearTimeout(id); const e = new Error('aborted'); e.name = 'AbortError'; reject(e) })
  }))
  const lake = {
    prime: vi.fn(), hasSymbol: vi.fn(async () => true),
    olderBars: vi.fn((key, beforeT, { signal } = {}) => new Promise((resolve, reject) => {
      const id = setTimeout(() => resolve({ bars: ALL[/_60/.test(key) ? '60' : '5'].filter((b) => b.t < beforeT), complete: true }), lakeMs)
      signal?.addEventListener?.('abort', () => { clearTimeout(id); const e = new Error('aborted'); e.name = 'AbortError'; reject(e) })
    })),
  }
  const { createBarStore } = await import('./index')
  const pfm = await import('./prefetch')
  const { keyOf } = await import('./types')
  const log = await import('../../components/chart/paintLog')
  const store = createBarStore({ stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => true, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: lake, device })
  const pf = pfm.createPrefetch({ store, tickerMeta: () => {}, quoteAhead: () => {}, extended: () => false, visible: () => true })
  const key = (sym, tf) => keyOf({ sym, tf, session: 'rth' })
  const drawn = (sym, tf) => (store.peek(key(sym, tf))?.bars || []).filter((b) => isRthBar(b.t)).length
  /** the reads of `sym`, as '5:600' (the drawn rows named), '5:since', '5' */
  const said = (sym) => asks.filter((a) => a.sym === sym).map((a) => `${a.tf}${a.since != null ? ':since' : a.rows ? `:${a.rows}` : ''}`).sort()
  /** Enter on (sym, tf): [report, ms, drawn rows then] */
  const press = async (sym, tf, need = NEED, max = 3000) => {
    let done = null
    const t0 = Date.now()
    pf.prepareForDisplay(sym, tf, { need, showExtended: false }).then((r) => { done = [r, Date.now() - t0, drawn(sym, tf)] })
    while (!done && Date.now() - t0 < max) await run(2)
    return done
  }
  return { store, pf, lake, asks, key, drawn, said, press, log }
}
const run = (ms) => vi.advanceTimersByTimeAsync(ms)
const LANES = {
  'the likeliest name': (w) => { for (const tf of ['5', '60']) w.pf.tailAhead('LIKE', tf, { showExtended: false, lane: 'guess' }) },
  'the ticker typed, and its linked chart': (w) => { w.pf.warmTypedSymbol('LIKE', '5', { alsoTfs: ['5', '60'] }) },
  'a daily chart\'s typed ticker, its linked charts': (w) => { w.pf.warmTypedSymbol('LIKE', 'D', { alsoTfs: ['5', '60'] }) },
  'the row under the pointer': (w) => { for (const tf of ['5', '60']) w.pf.prefetchBarOnIntent('LIKE', tf) },
}

describe('a regular-hours chart\'s first read names the rows its view draws', () => {
  for (const [name, go] of Object.entries(LANES)) {
    it(`L1 ${name}: one read a chart covers the view, the press waits for nothing`, async () => {
      const w = await boot()
      go(w); await run(600)
      expect(w.said('LIKE')).toEqual(['5:600', '60:600'])
      for (const tf of ['5', '60']) {
        expect(w.drawn('LIKE', tf), `${tf}: rows of the view`).toBeGreaterThanOrEqual(NEED)
        const [report, ms] = await w.press('LIKE', tf)
        expect([report, ms <= 10], `${tf}: ${ms} ms`).toEqual(['current', true])
      }
      expect(w.said('LIKE'), 'the press asked again').toEqual(['5:600', '60:600'])
    })

    it(`L8 off, ${name}: no address names it, and the press waits for the lake`, async () => {
      const w = await boot({ on: false })
      go(w); await run(600)
      expect(w.said('LIKE')).toEqual(['5', '60'])
      expect(w.drawn('LIKE', '5')).toBeLessThan(NEED)
      const [, ms] = await w.press('LIKE', '5')
      expect(ms).toBeGreaterThan(400)
      expect(w.asks.every((a) => !a.rows)).toBe(true)
    })
  }

  for (const tf of ['5', '60']) {
    it(`L2 a cold switch, ${tf}m: the report comes with its answer, whatever the lake does`, async () => {
      const w = await boot()
      const [report, ms, rows] = await w.press('COLD', tf)
      expect(report).toBe('current')
      expect(ms).toBeLessThanOrEqual(100)
      expect(rows).toBeGreaterThanOrEqual(NEED)
      expect(w.said('COLD')).toEqual([`${tf}:600`])
      const off = await boot({ on: false })
      expect((await off.press('COLD', tf))[1], 'CONTROL: off, it waits').toBeGreaterThan(400)
    })
  }

  it('L3 an answered copy short of its view: the report comes with the answer asked beside the lake', async () => {
    for (const [on, sooner] of [[true, true], [false, false]]) {
      const w = await boot({ on })
      w.store.ensure(w.key('LIST', '5'), { priority: 'visible', warm: true }); await run(200)
      expect(w.drawn('LIST', '5'), 'NON-VACUITY: a list\'s own warm, short of the view').toBeLessThan(NEED)
      const [report, ms, rows] = await w.press('LIST', '5')
      expect(report).toBe('current')
      expect(ms <= 100, `${on ? 'on' : 'off'}: ${ms} ms`).toBe(sooner)
      expect(rows >= NEED).toBe(sooner)
      localStorage.removeItem('uct.drawnRows')
    }
  })

  it('L3 ...and one behind the clock: its new candles, then the rows of the view, no lake', async () => {
    vi.setSystemTime((OPEN + 5 * 3600 + 20) * 1000)
    const w = await boot()
    w.store.ensure(w.key('LIST', '5'), { priority: 'visible', warm: true }); await run(200)
    expect(w.drawn('LIST', '5')).toBeLessThan(NEED)
    vi.setSystemTime(Date.now() + 16 * 60_000)
    const [report, ms, rows] = await w.press('LIST', '5')
    expect(report).toBe('current')
    expect(rows).toBeGreaterThanOrEqual(NEED)
    expect(ms).toBeLessThanOrEqual(200)
    expect(w.said('LIST')).toContain('5:600')
  })

  it('L3 ...and where the new candles are not in that answer, the one full read asked again names them', async () => {
    vi.setSystemTime((OPEN + 5 * 3600 + 20) * 1000)
    const w = await boot({ deltas: false })
    w.store.ensure(w.key('LIST', '5'), { priority: 'visible', warm: true }); await run(200)
    vi.setSystemTime(Date.now() + 16 * 60_000)
    const [report, ms, rows] = await w.press('LIST', '5')
    expect(w.said('LIST')).toEqual(['5', '5:600', '5:since'])
    expect([report, rows >= NEED]).toEqual(['current', true])
    expect(ms).toBeLessThanOrEqual(200)
  })

  it('L3 a copy too old for new candles alone, asked ahead of the press: read again whole, with the rows of the view', async () => {
    const at = (OPEN + 5 * 3600 + 20) * 1000
    vi.setSystemTime(at - 6 * 86_400_000)
    const w = await boot()
    w.store.ensure(w.key('LIKE', '5'), { priority: 'visible', warm: true }); await run(200)
    vi.setSystemTime(at)
    w.pf.tailAhead('LIKE', '5', { showExtended: false, lane: 'guess' }); await run(300)
    expect(w.said('LIKE')).toEqual(['5', '5:600'])
    expect(w.drawn('LIKE', '5')).toBeGreaterThanOrEqual(NEED)
  })

  it('L4 a device\'s copy: the first picture is made as before', async () => {
    const got = []
    for (const on of [true, false]) {
      vi.setSystemTime(CLOSED)
      const rows = ALL[5].filter((b) => b.t * 1000 < CLOSED && isRthBar(b.t)).slice(-300)
      const hit = { rows, through: OPEN + 6.5 * 3600, savedAt: CLOSED, formingT: null }
      const own = (s, t) => (s === 'DEVI' && t === '5' ? hit : null)
      const w = await boot({ on, serverMs: 60, lakeMs: 250, device: { peek: own, read: async (s, t) => own(s, t) } })
      await w.pf.deviceWarm('DEVI', '5'); await run(5)
      expect(w.store.peek(w.key('DEVI', '5'))?.bars.length, 'NON-VACUITY: the device\'s rows are held').toBe(300)
      got.push((await w.press('DEVI', '5')).slice(0, 2))
      localStorage.removeItem('uct.drawnRows')
    }
    expect(got[0]).toEqual(got[1])
    expect(got[0][1], 'it waits for the lake, not for the answer').toBeGreaterThanOrEqual(250)
  })

  it('L5 a list\'s warm, the rows around it, a poll and a chart\'s own reads name none', async () => {
    const w = await boot()
    w.pf.prefetchBars(['ROWA', 'ROWB'], '5'); w.pf.prefetchBars(['ROWC'], '5', { urgent: true })
    w.pf.prefetchAllTimeframes('ROWD', { tfs: ['5', '60'] }); w.pf.prefetch([w.key('ROWE', '5')], { warm: true })
    w.pf.prewarmVisibleList(['ROWF', 'ROWG'], { chartTf: '5' })
    vi.setSystemTime((OPEN + 3600) * 1000)
    const off = w.store.subscribe(w.key('SHWN', '5'), () => {}, { session: 'rth' })
    await run(150_000); off()
    expect(w.asks.length, 'NON-VACUITY').toBeGreaterThan(6)
    expect(w.asks.some((a) => a.sym === 'SHWN' && a.since != null), 'NON-VACUITY: a poll').toBe(true)
    expect(w.asks.filter((a) => a.rows).map((a) => a.url)).toEqual([])
  })

  it('L6 the need is the view\'s own', async () => {
    const w = await boot()
    expect((await w.press('WIDE', '5', 1100))[2]).toBeGreaterThanOrEqual(1100)
    expect(w.said('WIDE')).toEqual(['5:1200'])
    const wide = {}; w.log.noteMemberView(wide, 500, { tf: '5' })
    w.pf.tailAhead('LIKE', '5', { showExtended: false, lane: 'guess' }); await run(200)
    expect(w.said('LIKE'), 'a chart 500 bars across, and the averages behind it').toEqual(['5:1000'])
    w.pf.warmTypedSymbol('FOUR', '5', { alsoTfs: ['60', '240'] }); await run(600)
    expect(w.said('FOUR'), 'a 4-hour chart reads 1h rows, two or more a bar').toEqual(['5:1000', '60:2000'])
    // ...and the widest view that asked stays the key's while a chart shows it
    const off = w.store.subscribe(w.key('SHWN', '5'), () => {}, { session: 'rth' }); await run(200)
    for (const need of [1100, 600]) { w.store.ensure(w.key('SHWN', '5'), { until: [], full: true, need }); await run(200) }
    expect(w.said('SHWN').filter((a) => a !== '5:since')).toEqual(['5', '5:1200', '5:1200'])
    off()
  })

  it('L7 a name the server does not hold that far: its plain answer, then the lake as before', async () => {
    const w = await boot({ lakeMs: 200 })
    const [report, ms, rows] = await w.press('YNGA', '5')
    expect(w.said('YNGA')).toEqual(['5:600'])
    expect(report).toBe('current')
    expect(ms).toBeGreaterThanOrEqual(200)
    expect(rows).toBeGreaterThanOrEqual(NEED)
  })
})
