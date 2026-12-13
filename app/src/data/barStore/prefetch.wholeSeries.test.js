// ⛔ (2026-12-09) A SHORT COPY PAINTS AT ONCE ONLY ON PROOF THAT IT IS THE NAME'S WHOLE SERIES (prefetch.holdsWholeSeries).
// The switch's short-copy rule (useSymbolHandoff paintsWholeNow) read "nothing more is coming" off a lake that was not DUE,
// and a lake whose load FAILED is not due. So a saved 300-row copy topped up by a `since=` delta painted short as if it were
// the whole series, although the server's full read covers the view. Proof now: a FULL answer that STATED the series'
// oldest row (`series_from`; reducer `wholeFrom`, saved with the copy, while the held rows reach back to it), or the lake's complete
// join (store historyComplete); without it the prepare asks the full read and the switch commits on that.
// (review of #4378) 1: a thin name proved whole paints after a RELOAD with no request, and a join that proves it stops the
// wait at once; 2: never a row count, only the server's `series_from` (second review: every ETH 60m answer is short of its
// ask); 3: a copy saved shorter than the series proves nothing.
// Real store, network, persist and facade; the saved copy is the one an earlier page wrote (persist encodeMeta).
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { encodeMeta } from './persist'
import { COVER_ROWS } from './coverRows'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const et = (iso, hh, mm) => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d, hh + 5, mm) / 1000 }
const NOW = et('2026-12-08', 11, 2) * 1000                     // Tue 11:02 ET, the session running
const LAST = et('2026-12-08', 10, 55)                           // the newest closed 5m bucket
const bar = (t) => ({ t, o: 10, h: 10.2, l: 9.9, c: 10.1, v: 1000 })
/** `n` regular-session 5m rows ending at `last` (09:30-15:55 ET, weekdays) */
function rthRows(n, last = LAST) {
  const out = []
  for (let t = last; out.length < n; t -= 300) {
    const d = new Date((t - 5 * 3600) * 1000)
    const m = d.getUTCHours() * 60 + d.getUTCMinutes()
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6 || m < 570 || m > 955) continue
    out.push(bar(t))
  }
  return out.reverse()
}
const answer = (sym, rows, extra = {}) => ({
  ticker: sym, tf: '5', bars: rows, contract: 1, grid: 'eth-clock', session: 'rth', cache_key: `b1:${sym}:5:eth-clock`,
  series_rev: 7000, history_rev: 7, verified_through: LAST + 300, complete_through: LAST + 300, tail_status: 'current',
  developing: null, ...extra,
})
const urlOf = (c) => String(c[0])
const askedOf = (url) => Number(/[?&]bars=(\d+)/.exec(url)?.[1])
const plain = (calls) => calls.map(urlOf).filter((u) => !/[?&]to=/.test(u))
/** the copy an earlier page saved of `s` (persist encodeMeta), its rows optionally cut to the newest `keep` */
const savedOf = (s, keep = null) => {
  const bars = (keep ? s.bars.slice(-keep) : s.bars).map(({ t, o, h, l, c, v }) => ({ t, o, h, l, c, v }))
  return { bars, savedAt: NOW - 120_000, meta: encodeMeta(keep ? { ...s, bars: s.bars.slice(-keep) } : s) }
}

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

/** One page: `serve(url)` answers the bars requests; `saved` is the copy an earlier page wrote; the lake's load `lake`. */
function page({ serve, saved = null, lake = async () => { throw new Error('lake down') } }) {
  const request = vi.fn(async (url) => serve(String(url)))
  const olderBars = vi.fn(lake)
  const store = createBarStore({
    request, history: { olderBars },
    io: { idbGet: async () => saved, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const pf = createPrefetch({ store, tickerMeta: () => {} })
  return { store, pf, request, olderBars }
}
/** What the switch's short-copy rule reads (useSymbolHandoff paintsWholeNow), for a regular-hours view of `sym` */
function rule(w, sym) {
  const sess = { showExtended: false }
  const due = w.pf.lakePending(sym, '5', sess) && !w.pf.lakeUnavailable(sym, '5', sess)
  return {
    displayable: w.pf.peekDisplayable(sym, '5', sess),
    rows: w.pf.heldRows(sym, '5', { ...sess, upTo: COVER_ROWS }),
    lakeDue: due,
    answered: w.pf.heldRows(sym, '5', { ...sess, answered: true, upTo: 1 }) >= 1,
    whole: w.pf.holdsWholeSeries(sym, '5', sess),
  }
}

describe('the short-copy rule needs proof of the whole series', () => {
  it('a saved 300-row copy plus a since= delta, the lake failed: NOT the whole series (the switch waits for the rows)', async () => {
    // the earlier page: the copy it saved (300 rows of a name with years of history)
    const before = page({ serve: () => answer('LONGN', rthRows(300, LAST - 300)) })
    const key = before.pf.keyFor('LONGN', '5', { showExtended: false })
    before.pf.prefetchBars(['LONGN'], '5', { urgent: true })
    await vi.advanceTimersByTimeAsync(600)
    const s0 = before.store.peek(key)
    expect(s0.bars.length, 'NON-VACUITY: the earlier page held 300 rows').toBe(300)
    // a copy with no proof of the whole series: saved by code before the mark, or a seed's (the device's ~300 newest rows)
    const saved = savedOf({ ...s0, wholeFrom: null })
    // this page: the full read would carry 1,152 rows; the delta carries the newest bucket; the server's older window (the
    // fallback depth once the lake failed) is still on its way when the member clicks
    // (2026-12-13, FIX E) ...and the server's full read on THIS page still answered those 300 rows (it held no more then:
    // a chart's short copy is otherwise asked whole on its first request, network `_copyShort`), so the chart's own
    // first request is the delta a short copy is topped up with
    let fullReads = 0
    const w = page({ saved, serve: (url) => (/[?&]since=/.test(url) ? answer('LONGN', [bar(LAST)])
      : /[?&]to=/.test(url) ? new Promise((resolve) => setTimeout(() => resolve(answer('LONGN', [])), 5000))
        : answer('LONGN', fullReads++ === 0 ? rthRows(300, LAST - 300) : rthRows(1152))) })
    const first = w.store.ensure(key, { priority: 'visible', full: true })
    await vi.advanceTimersByTimeAsync(100)
    await first
    expect(fullReads, 'NON-VACUITY: one full read on this page, 300 rows').toBe(1)
    // a chart holds the key (the double buffer's hidden layer, a neighbour): its answer stays this life's
    const off = w.store.subscribe(key, () => {}, { priority: 'visible' })
    await vi.advanceTimersByTimeAsync(600)
    await w.store.network.lakeSeed?.(key)
    await vi.advanceTimersByTimeAsync(50)
    expect(w.request.mock.calls.map(urlOf).filter((u) => !/[?&]to=/.test(u)).slice(1).every((u) => /[?&]since=/.test(u)), `NON-VACUITY: no full read since ${w.request.mock.calls.map(urlOf)}`).toBe(true)
    expect(w.store.peek(key).bars.length, 'NON-VACUITY: the saved 300 rows and the one of the delta').toBe(301)
    expect(w.olderBars, 'NON-VACUITY: the lake was asked').toHaveBeenCalled()
    const r = rule(w, 'LONGN')
    // the inputs that painted it short: displayable, short of the view, the lake not due (failed), the server answered
    expect(r.displayable && r.answered && !r.lakeDue, `NON-VACUITY: every other input of the rule says paint ${JSON.stringify(r)}`).toBe(true)
    expect(r.rows, 'NON-VACUITY: short of the view').toBeLessThan(COVER_ROWS)
    expect(w.pf.lakeUnavailable('LONGN', '5', { showExtended: false }), 'NON-VACUITY: the lake failed').toBe(true)
    expect(r.whole).toBe(false)
    // ...so the switch goes through the prepare, which asks the FULL read (never another delta), and commits on it
    const calls = w.request.mock.calls.length
    const prep = w.pf.prepareForDisplay('LONGN', '5', { showExtended: false, need: COVER_ROWS })
    await vi.advanceTimersByTimeAsync(6000)
    const out = await prep
    const asked = w.request.mock.calls.slice(calls).map(urlOf).filter((u) => !/[?&]to=/.test(u))
    expect(asked.length, `the prepare asked ${asked}`).toBeGreaterThanOrEqual(1)
    expect(asked.some((u) => !/[?&]since=/.test(u)), `a full read: ${asked}`).toBe(true)
    expect(out).toBe('current')
    const after = rule(w, 'LONGN')
    expect(after.rows).toBe(COVER_ROWS)                          // the view covered (a full answer that FILLED its ask:
    // not the whole series, and not needed: the rows cover the view)
    off()
  })

  it('CONTROL: an ordinary short name whose FULL answer states its oldest row (14 rows) is its whole series: painted at once', async () => {
    const rows = rthRows(14)
    const w = page({ serve: () => answer('THINN', rows, { series_from: rows[0].t }) })
    const off = w.store.subscribe(w.pf.keyFor('THINN', '5', { showExtended: false }), () => {}, { priority: 'visible' })
    await vi.advanceTimersByTimeAsync(600)
    await w.store.network.lakeSeed?.(w.pf.keyFor('THINN', '5', { showExtended: false }))
    await vi.advanceTimersByTimeAsync(50)
    expect(w.request.mock.calls.map(urlOf).some((u) => !/[?&]since=/.test(u)), 'NON-VACUITY: a full read').toBe(true)
    const r = rule(w, 'THINN')
    expect(r.displayable && r.answered && !r.lakeDue, JSON.stringify(r)).toBe(true)
    expect(r.rows).toBe(14)
    expect(r.whole).toBe(true)
    expect(w.store.peek(w.pf.keyFor('THINN', '5', { showExtended: false })).wholeFrom).toBe(rows[0].t)
    // ...and its prepare asks nothing more
    const calls = w.request.mock.calls.length
    expect(await w.pf.prepareForDisplay('THINN', '5', { showExtended: false, need: COVER_ROWS })).toBe('current')
    expect(w.request.mock.calls.slice(calls).map(urlOf).filter((u) => !/[?&]to=/.test(u))).toEqual([])
    off()
  })

  it('CONTROL: the lake\'s complete join proves it too (a saved copy + delta whose lake load took every older piece)', async () => {
    const before = page({ serve: () => answer('LAKEN', rthRows(300, LAST - 300)) })
    const key = before.pf.keyFor('LAKEN', '5', { showExtended: false })
    before.pf.prefetchBars(['LAKEN'], '5', { urgent: true })
    await vi.advanceTimersByTimeAsync(600)
    const saved = savedOf({ ...before.store.peek(key), wholeFrom: null })
    const w = page({ saved, serve: (url) => (/[?&]since=/.test(url) ? answer('LAKEN', [bar(LAST)]) : answer('LAKEN', rthRows(1152))),
      lake: async () => ({ bars: [], exhausted: true, complete: true }) })
    w.pf.prefetchBars(['LAKEN'], '5', { urgent: true })
    await vi.advanceTimersByTimeAsync(600)
    await w.store.network.lakeSeed?.(key)
    await vi.advanceTimersByTimeAsync(50)
    expect(w.pf.historyComplete('LAKEN', '5', { showExtended: false }), 'NON-VACUITY: the lake settled complete').toBe(true)
    expect(rule(w, 'LAKEN').whole).toBe(true)
  })

  it('1: a thin name proved whole on an earlier page paints after a RELOAD at once, with no request', async () => {
    const rows = rthRows(14)
    const before = page({ serve: () => answer('THINN', rows, { series_from: rows[0].t }) })
    const key = before.pf.keyFor('THINN', '5', { showExtended: false })
    before.pf.prefetchBars(['THINN'], '5', { urgent: true })
    await vi.advanceTimersByTimeAsync(600)
    const s0 = before.store.peek(key)
    expect(s0.wholeFrom, 'NON-VACUITY: the earlier page proved the whole series').toBe(rows[0].t)
    // this page: every read is slow (5 s), so a prepare that asks one waits for it
    const w = page({ saved: savedOf(s0), serve: (url) => new Promise((resolve) => setTimeout(() => resolve(/[?&]since=/.test(url) ? answer('THINN', []) : answer('THINN', rows, { series_from: rows[0].t })), 5000)) })
    let out = null
    w.pf.prepareForDisplay('THINN', '5', { showExtended: false, need: COVER_ROWS }).then((o) => { out = o })
    await vi.advanceTimersByTimeAsync(1000)
    expect(out, 'the prepare waited for a read').toBe('current')
    expect(plain(w.request.mock.calls).filter((u) => !/[?&]since=/.test(u)), 'a full read asked of a proved copy').toEqual([])
    const r = rule(w, 'THINN')
    expect(r.rows, 'NON-VACUITY: the saved rows came back').toBe(14)
    expect(r.answered, 'NON-VACUITY: no answer of this life').toBe(false)
    expect(r.whole).toBe(true)
  })

  it('1: a lake join that proves the whole series ends the wait at once (the full read still out)', async () => {
    const before = page({ serve: () => answer('JOINN', rthRows(300, LAST - 300)) })
    const key = before.pf.keyFor('JOINN', '5', { showExtended: false })
    before.pf.prefetchBars(['JOINN'], '5', { urgent: true })
    await vi.advanceTimersByTimeAsync(600)
    const saved = savedOf({ ...before.store.peek(key), wholeFrom: null })
    const w = page({ saved,
      serve: (url) => (/[?&]since=/.test(url) ? answer('JOINN', [bar(LAST)])
        : new Promise((resolve) => setTimeout(() => resolve(answer('JOINN', rthRows(1152))), 5000))),
      lake: () => new Promise((resolve) => setTimeout(() => resolve({ bars: [], exhausted: true, complete: true }), 200)) })
    let out = null
    w.pf.prepareForDisplay('JOINN', '5', { showExtended: false, need: COVER_ROWS }).then((o) => { out = o })
    await vi.advanceTimersByTimeAsync(1500)
    expect(plain(w.request.mock.calls).some((u) => !/[?&]since=/.test(u)), `NON-VACUITY: the full read was asked ${plain(w.request.mock.calls)}`).toBe(true)
    expect(w.pf.historyComplete('JOINN', '5', { showExtended: false }), 'NON-VACUITY: the join proved it').toBe(true)
    expect(out, 'the prepare waited for the full read after the join proved the series').not.toBe(null)
    expect(rule(w, 'JOINN').whole).toBe(true)
  })

  it('2: NEVER A ROW COUNT: a full answer short of its ask proves the whole series only with the server stamp (series_from)', async () => {
    // (the server's older `to=` window: nothing older, so the rows held are the full answer's)
    const cases = [
      // an ETH 60m-like slice or a backfill: short of its ask, unstamped (an older server, or no full fetch recorded): not whole
      ['SHORT', (rows) => ({}), false],
      // the server states the oldest row, and the rows reach it: whole
      ['STAMP', (rows) => ({ series_from: rows[0].t }), true],
      // the server's oldest row is OLDER than the answer's (the answer cut by a cap, `[:N]`): not whole
      ['CUT', (rows) => ({ series_from: rows[0].t - 300 * 78 }), false],
    ]
    for (const [sym, stamp, whole] of cases) {
      const w = page({ serve: (url) => {
        if (/[?&]to=/.test(url)) return answer(sym, [])
        const rows = rthRows(300)                                   // (no holiday in reach: every row is held)
        return answer(sym, rows, /[?&]since=/.test(url) ? {} : stamp(rows))
      } })
      const key = w.pf.keyFor(sym, '5', { showExtended: false })
      const off = w.store.subscribe(key, () => {}, { priority: 'visible' })
      await vi.advanceTimersByTimeAsync(600)
      const full = plain(w.request.mock.calls).filter((u) => !/[?&]since=/.test(u))
      expect(full.length, 'NON-VACUITY: a full read').toBeGreaterThan(0)
      expect(w.store.peek(key).bars.length, 'NON-VACUITY: short of its ask').toBeLessThan(askedOf(full.at(-1)))
      expect(w.pf.holdsWholeSeries(sym, '5', { showExtended: false }), sym).toBe(whole)
      off()
    }
  })

  it('3: a copy saved SHORTER than the series it was proved on (evicted, rebuilt from it) proves nothing', async () => {
    const rows = rthRows(14)
    const before = page({ serve: () => answer('CUTN', rows, { series_from: rows[0].t }) })
    const key = before.pf.keyFor('CUTN', '5', { showExtended: false })
    before.pf.prefetchBars(['CUTN'], '5', { urgent: true })
    await vi.advanceTimersByTimeAsync(600)
    expect(before.store.peek(key).wholeFrom, 'NON-VACUITY: proved whole').toBe(rows[0].t)
    const w = page({ saved: savedOf(before.store.peek(key), 10), serve: (url) => new Promise((resolve) => setTimeout(() => resolve(/[?&]since=/.test(url) ? answer('CUTN', []) : answer('CUTN', rows, { series_from: rows[0].t })), 5000)) })
    const prep = w.pf.prepareForDisplay('CUTN', '5', { showExtended: false, need: COVER_ROWS })
    await vi.advanceTimersByTimeAsync(1000)
    expect(w.store.peek(key).wholeFrom, 'NON-VACUITY: the mark came back with the copy').toBe(rows[0].t)
    expect(w.store.peek(key).bars.length, 'NON-VACUITY: the shorter copy').toBe(10)
    expect(w.pf.holdsWholeSeries('CUTN', '5', { showExtended: false })).toBe(false)
    expect(plain(w.request.mock.calls).some((u) => !/[?&]since=/.test(u)), 'the full read asked').toBe(true)
    await vi.advanceTimersByTimeAsync(6000)
    await prep
    expect(w.pf.holdsWholeSeries('CUTN', '5', { showExtended: false }), 'proved again by the full answer').toBe(true)
  })
})

// (2026-12-09, second review of #4378) THE STAMP IS A NEW KEY, never the pack trailer's `whole` (deviceStore/codec.wholeOf:
// a client that sees it SKIPS the history join). The reducer reads `series_from` and never `whole`; the trailer readers
// read `series_from` (FIX 2, 2026-12-09: the packs state the same fact) only into `seriesFrom`, never into `whole`; the
// server writes `series_from` and never a `whole` on a bars answer.
describe('series_from never collides with the pack trailer whole', () => {
  const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
  const read = (f) => readFileSync(resolve(ROOT, f), 'utf8').replace(/\r\n/g, '\n')
  it('R: disjoint vocabularies', () => {
    const red = read('app/src/data/barStore/reducer.js')
    const line = red.split('\n').find((l) => l.includes('p.series_from'))
    expect(line, 'NON-VACUITY: the reducer reads the stamp').toBeTruthy()
    expect(red).not.toMatch(/\bp\.whole\b|p\[['"]whole['"]\]/)
    const codec = read('app/src/data/deviceStore/codec.js') + read('app/src/data/deviceStore/delta.js')
    expect(codec, 'NON-VACUITY: the trailer key is read where this rail says').toMatch(/hasOwn\(tr, 'whole'\)/)
    // (2026-12-09, FIX 2) the packs now state the SAME fact under the SAME name (codec.seriesFromOf -> `seriesFrom`), and the
    // two vocabularies still never meet: nothing reads `series_from` into `whole`, nor `whole` into a series_from
    expect(codec, 'NON-VACUITY: the pack key is read where this rail says').toMatch(/hasOwn\(tr, 'series_from'\)/)
    const sfAt = codec.indexOf('export function seriesFromOf')
    const sfReader = codec.slice(sfAt, codec.indexOf('\n}\n', sfAt))
    expect(sfReader).toContain('return { seriesFrom: out }')
    expect(sfReader).not.toMatch(/whole/)
    const py = read('api/routers/bars.py')
    expect(py).toContain('payload["series_from"] = int(first)')
    expect(py).not.toMatch(/payload\[['"]whole['"]\]/)
  })
})
