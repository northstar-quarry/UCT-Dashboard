// THE NETWORK UNDER A STATED SERIES START (2026-12-22, the client half of #5858). Through the real registry, reducer and
// network, a mock server that answers as api/services/bars_series_start.py does while its rule is ON, and a lake that
// still holds the earlier company's bars (an index published before the lake's own cut).
//   N1  a date before the series starts (S at 2010): the lake's stale rows never reach the window (the floor), the origin's
//       settled `no_intraday_history` is read with its `earliest` rows and its `series_start`: the window holds the series'
//       first rows (the chart's "showing the earliest" landing), is answered, and is NEVER asked again (no 5-minute poll)
//   N2  a server whose rule is dry answers the same reason without `series_start`: exactly the old behaviour, the empty
//       answer and its NO_DATA_POLL_MS repeat (inert without the field)
//   N3  a stitched symbol at a date between `from` and `own`: not settled by this rule (those rows are the lake's); at a
//       date before `from` the window lands the LAKE'S first rows at `from` (never the server's at `own`), or stays empty
//   N4  scroll-back at the start: the lake's earlier rows are refused at its door and the lake is done; the server's
//       window adds nothing; a second scroll asks nobody (no loop)
//   N5  a device that learns the start from the window's own answer (it never saw the plain key) tells the symbol's
//       other entries
// Synthetic prices only.
import { describe, it, expect, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork, NO_DATA_POLL_MS } from './network'
import { createSeriesStarts, withSeriesFloor } from './seriesStart'
import { windowHeldPastEnd, windowEndOf } from './historyFeed'
import { ACTION, keyOf } from './types'
import { viewWindowOfDate } from '../../components/chart/viewWindow'
import { etMidnightEpoch } from '../historyLake/adjust'
import { etUnix } from './__fixtures__/seededSeries'

const SYM = 'SSS'
const OWN = etMidnightEpoch('2021-06-30')
const FROM = etMidnightEpoch('2012-05-18')
const H = 1_796_000_000_000
const TERM = 10_000
const CK = `b1:${SYM}:15:plain`
const isoAdd = (iso, days) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10) }
function rows(days, px) {
  const out = []
  for (const iso of days) for (let m = 570; m < 960; m += 15) {
    const c = Math.round((px + (out.length % 23) * 0.01) * 100) / 100
    out.push({ t: etUnix(iso, m), o: c, h: c + 0.05, l: c - 0.05, c, v: 1000 + out.length })
  }
  return out
}
const OLD = rows(['2019-03-04', '2019-03-05', '2019-03-06', '2019-03-07', '2019-03-08'], 6)
const MID = rows(['2021-08-02', '2021-08-03', '2021-08-04', '2021-08-05', '2021-08-06'], 40)
const NEW = rows(['2026-11-04', '2026-11-05', '2026-11-06', '2026-11-09', '2026-11-10'], 20)
const ALL = [...OLD, ...MID, ...NEW]
const K = keyOf({ sym: SYM, tf: '15' })
const winKey = (iso) => keyOf({ sym: SYM, tf: '15', session: 'rth', window: viewWindowOfDate(iso, '15') })
const parseUrl = (url) => { const u = new URL(url, 'http://x'); return { sym: decodeURIComponent(u.pathname.split('/').pop()), bars: Number(u.searchParams.get('bars')), to: u.searchParams.get('to') } }

/** /api/bars as the server answers it: `start` set = its series-start rule ON for the symbol; null = dry. */
function server(start) {
  const urls = []
  const src = start ? ALL.filter((b) => b.t >= start.own) : ALL
  const contract = { contract: 1, cache_key: CK, history_rev: start ? H + TERM : H, series_rev: 5, complete_through: null, developing: null, ...(start ? { series_start: start } : {}) }
  const request = vi.fn(async (url) => {
    urls.push(url)
    const q = parseUrl(url)
    if (!q.to) return { ticker: SYM, tf: '15', bars: src.slice(-q.bars), held_from: src[0].t, ...contract }
    const cutoff = etMidnightEpoch(isoAdd(q.to, 1)) - 1
    const at = src.filter((b) => b.t <= cutoff)
    if (!at.length) {
      return { ticker: SYM, tf: '15', bars: [], no_data: true, reason: 'no_intraday_history', window_complete: true,
        earliest: { bars: src.slice(0, q.bars), proven: false }, ...(start ? { series_start: start } : {}) }
    }
    return { ticker: SYM, tf: '15', bars: at.slice(-q.bars), window_complete: true, ...contract }
  })
  return { request, urls }
}
/** A lake that still serves everything ever printed under the symbol (its index not yet cut). `identity`: the identity
 *  plan its index was published under (historyFeed `identityOf`; null: none). */
function staleLake(all = ALL, identity = null) {
  return {
    identityOf: vi.fn(async () => identity),
    olderBars: vi.fn(async (key, beforeT, { bars = 2000 } = {}) => {
      const at = all.filter((b) => b.t <= beforeT)
      return at.some((b) => b.t < beforeT) ? { bars: at.slice(-bars - 1), exhausted: false, complete: false } : { bars: [], exhausted: true }
    }),
    windowBars: vi.fn(async (key, { bars }) => {
      const end = windowEndOf(Number(key.split('@to=')[1]))
      const at = all.filter((b) => b.t <= end)
      return at.length ? { bars: at.slice(-bars), through: all.at(-1).t } : null
    }),
    prime: vi.fn(), hasSymbol: async () => true, edgeWarm: async () => 0,
  }
}
function net({ request, lake }) {
  const store = new Map()
  const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, v) }, removeItem: (k) => { store.delete(k) } }
  const table = createSeriesStarts({ storage })
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }), frame: (fn) => fn(), seriesStarts: table })
  const history = withSeriesFloor(lake, (sym) => registry.seriesStart(sym))      // (index.js builds the store's feed so)
  const timers = []
  const network = createNetwork({
    registry, request, history, idle: (fn) => { fn(); return () => {} },
    setTimer: (fn, ms) => { const h = { fn, ms }; timers.push(h); return h },
    clearTimer: (h) => { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1) },
    isHidden: () => false, onVisible: () => () => {},
  })
  const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((res) => setTimeout(res, 0)) }
  const run = async () => { const t = timers.shift(); t?.fn(); await flush() }
  const settle = async (key) => { for (let i = 0; i < 8 && !network.answered(key); i++) await run() }
  return { registry, network, run, timers, flush, settle, table }
}
const ARMED = { own: OWN, from: OWN }
/** The page has seen the symbol's armed answer on its plain key (the member is on the chart before a date is typed). */
function seen(registry, start = ARMED) {
  registry.dispatch(K, { type: ACTION.IDB_HIT, key: K, payload: { bars: ALL, cache_key: CK, history_rev: H, series_rev: 1 } })
  registry.dispatch(K, { type: ACTION.REST_FULL, key: K, gen: registry.peek(K).gen, neverShrink: true,
    payload: { ticker: SYM, tf: '15', bars: NEW.slice(-40), contract: 1, cache_key: CK, history_rev: H + TERM, series_rev: 5, complete_through: null, developing: null, series_start: start } })
}

describe('N1: a date before the series starts is settled, with the first bars', () => {
  it('the lake\'s earlier rows never reach the window, the origin\'s settled answer lands its earliest rows, and nothing is asked again', async () => {
    const origin = server(ARMED)
    const lake = staleLake()
    const { registry, network, timers, run, settle } = net({ request: origin.request, lake })
    seen(registry)
    const KW = winKey('2010-03-02')
    const seenRows = []
    registry.subscribe(KW, (s) => { if (s.bars.length) seenRows.push(s.bars[0].t) })
    network.start(KW)
    await settle(KW)
    expect(lake.windowBars, 'a window that ends before the start is not read from the lake').not.toHaveBeenCalled()
    expect(origin.urls.length).toBe(1)
    expect(origin.urls[0]).toMatch(/[?&]to=2010-03-02(?:&|$)/)
    const w = registry.peek(KW)
    expect(w.restSeen).toBe(true)
    expect(w.error).toBe(null)
    expect(w.status).not.toBe('unavailable')
    expect(w.bars.length).toBeGreaterThan(0)
    expect(w.bars[0].t, 'the series\' first bar').toBe(MID[0].t)
    expect(w.bars.every((b) => b.t >= OWN)).toBe(true)
    expect(seenRows.every((t) => t >= OWN), 'no frame of the window ever held an earlier row').toBe(true)
    expect(windowHeldPastEnd(KW, w.bars), 'the date box frames them as the earliest; a replay reads the window empty').toBe(true)
    expect(network.nothingOlder(KW)).toBe(true)
    // settled: no 5-minute question, and whatever timer is left asks nothing
    expect(timers.some((t) => t.ms === NO_DATA_POLL_MS)).toBe(false)
    for (let i = 0; i < 6; i++) await run()
    expect(origin.urls.length).toBe(1)
  })

  it('a date inside the earlier company\'s bars is the same landing (a stale lake window of them is cut to nothing)', async () => {
    const origin = server(ARMED)
    const lake = staleLake()
    const { registry, network, settle } = net({ request: origin.request, lake })
    seen(registry)
    const KW = winKey('2019-03-07')
    network.start(KW)
    await settle(KW)
    const w = registry.peek(KW)
    expect(w.bars.length).toBeGreaterThan(0)
    expect(w.bars.every((b) => b.t >= OWN)).toBe(true)
    expect(w.bars[0].t).toBe(MID[0].t)
  })
})

describe('N2: inert while the server states no start', () => {
  it('the same reason without `series_start` is the empty answer it always was, asked again every NO_DATA_POLL_MS', async () => {
    const origin = server(null)
    const lake = { ...staleLake(), windowBars: vi.fn(async () => null) }
    const { registry, network, timers, settle } = net({ request: origin.request, lake })
    const KW = winKey('2010-03-02')                            // before every row the dry server holds
    network.start(KW)
    await settle(KW)
    expect(lake.windowBars).toHaveBeenCalledTimes(1)
    const w = registry.peek(KW)
    expect(w.bars.length).toBe(0)
    expect(w.error).toBe('no_data')
    expect(w.noDataReason).toBe('no_intraday_history')
    expect(w.seriesStart).toBe(null)
    expect(timers.some((t) => t.ms === NO_DATA_POLL_MS)).toBe(true)
    expect(registry.seriesStart(SYM)).toBe(null)
  })

  it('...and a window the stale lake holds lands the lake\'s rows as before (no statement: nothing is cut)', async () => {
    const origin = server(null)
    const lake = staleLake()
    const { registry, network, settle } = net({ request: origin.request, lake })
    const KW = winKey('2019-03-07')
    network.start(KW)
    await settle(KW)
    expect(registry.peek(KW).bars.some((b) => b.t < OWN)).toBe(true)
  })
})

describe('N3: a stitched symbol between `from` and `own`', () => {
  it('is not settled by this rule: those rows are the lake\'s to answer', async () => {
    const STITCHED = { own: OWN, from: FROM }
    const origin = server(STITCHED)
    const lake = { ...staleLake(), windowBars: vi.fn(async () => null) }     // (the lake does not answer this read)
    const { registry, network, timers, settle } = net({ request: origin.request, lake })
    seen(registry, STITCHED)
    const KW = winKey('2015-06-02')
    network.start(KW)
    await settle(KW)
    expect(lake.windowBars, 'a window at or after `from` is the lake\'s to read').toHaveBeenCalledTimes(1)
    const w = registry.peek(KW)
    expect(w.bars.length).toBe(0)
    expect(w.error).toBe('no_data')
    expect(timers.some((t) => t.ms === NO_DATA_POLL_MS)).toBe(true)
  })

  // (review of #5884, item 7) the server's `earliest` rows are at `own`: never landed as a stitched series' first rows
  it('a date before `from` lands the LAKE\'s first rows from `from`, not the server\'s first rows at `own`', async () => {
    const STITCHED = { own: OWN, from: FROM }
    const BEFORE = rows(['2010-03-01', '2010-03-02'], 3)
    const STITCH = rows(['2012-05-18', '2012-05-21', '2012-05-22'], 80)
    const origin = server(STITCHED)
    const lake = staleLake([...BEFORE, ...STITCH, ...MID, ...NEW], { since: '2021-06-30', stitched: [{ sym: 'PRE' }] })
    const { registry, network, timers, settle } = net({ request: origin.request, lake })
    seen(registry, STITCHED)
    const KB = winKey('2010-03-02')
    network.start(KB)
    await settle(KB)
    const w = registry.peek(KB)
    expect(w.bars[0].t, 'the series\' first row, at `from`').toBe(STITCH[0].t)
    expect(w.bars.some((b) => b.t < FROM)).toBe(false)
    expect(w.error).toBe(null)
    expect(windowHeldPastEnd(KB, w.bars), 'framed as "the earliest"').toBe(true)
    expect(timers.some((t) => t.ms === NO_DATA_POLL_MS), 'settled: not asked again').toBe(false)
  })

  it('...and when the lake cannot give them (none, or an index not made under the plan) the window stays the empty answer', async () => {
    const STITCHED = { own: OWN, from: FROM }
    const STITCH = rows(['2012-05-18', '2012-05-21'], 80)
    for (const lake of [staleLake([...MID, ...NEW], { since: '2021-06-30' }), staleLake([...STITCH, ...MID, ...NEW], null)]) {
      const origin = server(STITCHED)
      const { registry, network, timers, settle } = net({ request: origin.request, lake })
      seen(registry, STITCHED)
      const KB = winKey('2010-03-02')
      network.start(KB)
      await settle(KB)
      const w = registry.peek(KB)
      expect(w.bars.length, 'never the server\'s rows at `own` called the earliest').toBe(0)
      expect(w.error).toBe('no_data')
      expect(timers.some((t) => t.ms === NO_DATA_POLL_MS)).toBe(true)
    }
  })
})

describe('N4: scroll-back at the start ends without a loop', () => {
  it('a chart on the key: the armed answer clips, the lake is done at its floor, the server adds nothing, a second scroll asks nobody', async () => {
    const origin = server(ARMED)
    const lake = staleLake()
    const { registry, network, flush, run, settle } = net({ request: origin.request, lake })
    // the device holds both companies' rows (a saved copy); a chart shows the key and its first answer is the armed one
    registry.dispatch(K, { type: ACTION.IDB_HIT, key: K, payload: { bars: ALL, cache_key: CK, history_rev: H, series_rev: 1 } })
    expect(registry.peek(K).bars[0].t).toBe(OLD[0].t)
    network.start(K)
    await settle(K)
    for (let i = 0; i < 6; i++) await run()                   // (the lake's load after the answer, and whatever it queued)
    await flush()
    const first = registry.peek(K).bars[0].t
    expect(first, 'the first row of the current company').toBe(MID[0].t)
    expect(registry.peek(K).bars.some((x) => x.t < OWN)).toBe(false)
    const windows = () => origin.urls.filter((u) => /[?&]to=/.test(u)).length
    const lakeOlder = () => lake.olderBars.mock.calls.filter((c) => c[1] === first).length
    // (counted over the key's whole life: the risen history's own re-read and the store's deepening after the first
    // answer may already have asked the server a window, and the lake for the rows before the first bar)
    const a = await network.scrollBack(K, { priority: 'urgent' })
    await flush()
    expect(a?.added > 0).toBe(false)
    expect(lakeOlder(), 'the lake is asked for rows older than the first bar, once').toBe(1)
    const asked = windows()
    expect(asked, 'the server was asked for the window before the first bar').toBeGreaterThanOrEqual(1)
    expect(registry.peek(K).bars[0].t).toBe(first)
    for (let i = 0; i < 3; i++) {
      const again = await network.scrollBack(K, { priority: 'urgent' })
      await flush()
      expect(again?.added > 0).toBe(false)
    }
    expect(lakeOlder(), 'the lake said it holds nothing older of this series: never asked again').toBe(1)
    expect(windows(), 'and nothing older is asked of the server again').toBe(asked)
    expect(registry.peek(K).bars.some((x) => x.t < OWN)).toBe(false)
    network.stop(K)
  })
})

describe('N6: a stitched symbol scrolls back into the lake\'s rows', () => {
  it('the lake window joins from `from` (the predecessor\'s bars), and no row before it', async () => {
    const STITCHED = { own: OWN, from: FROM }
    const BEFORE = rows(['2010-03-01', '2010-03-02'], 3)
    const STITCH = rows(['2015-06-01', '2015-06-02'], 80)
    const origin = server(STITCHED)
    const lake = staleLake([...BEFORE, ...STITCH, ...MID, ...NEW], { since: '2021-06-30', stitched: [{ sym: 'PRE' }] })
    const { registry, network, flush } = net({ request: origin.request, lake })
    seen(registry, STITCHED)
    expect(registry.peek(K).bars[0].t).toBe(MID[0].t)
    const res = await network.scrollBack(K, { priority: 'urgent' })
    await flush()
    expect(res?.added).toBe(STITCH.length)
    expect(registry.peek(K).bars[0].t).toBe(STITCH[0].t)
    expect(registry.peek(K).bars.some((b) => b.t < FROM)).toBe(false)
    expect(origin.urls, 'the lake answered: the server is not asked').toEqual([])
    expect(windowHeldPastEnd(K, registry.peek(K).bars), 'a plain key is never a window past its end').toBe(false)
    expect(windowHeldPastEnd(winKey('2026-11-10'), NEW)).toBe(false)
  })

  it('(review of #5884, item 3b) an index not made under the plan hands over no row before `own`', async () => {
    const STITCHED = { own: OWN, from: FROM }
    const STITCH = rows(['2015-06-01', '2015-06-02'], 80)
    const lake = staleLake([...STITCH, ...MID, ...NEW], { since: '2019-01-02' })
    const { registry, network, flush } = net({ request: server(STITCHED).request, lake })
    seen(registry, STITCHED)
    await network.scrollBack(K, { priority: 'urgent' })
    await flush()
    expect(lake.olderBars).toHaveBeenCalled()
    expect(registry.peek(K).bars[0].t).toBe(MID[0].t)
    expect(registry.peek(K).bars.some((b) => b.t < OWN)).toBe(false)
  })
})

describe('N5: the window\'s own answer is enough', () => {
  it('a page that never saw the plain key learns the start from the settled answer and tells the symbol\'s other entries', async () => {
    const origin = server(ARMED)
    const lake = { ...staleLake(), windowBars: vi.fn(async () => null) }     // (a lake already cut answers nothing there)
    const { registry, network, settle } = net({ request: origin.request, lake })
    const K5 = keyOf({ sym: SYM, tf: '5' })
    registry.dispatch(K5, { type: ACTION.IDB_HIT, key: K5, payload: { bars: ALL } })       // (rows of any grid: a held copy)
    expect(registry.peek(K5).bars.some((b) => b.t < OWN)).toBe(true)
    const KW = winKey('2010-03-02')
    network.start(KW)
    await settle(KW)
    expect(registry.peek(KW).bars[0].t).toBe(MID[0].t)
    expect(registry.seriesStart(SYM)).toEqual(ARMED)
    expect(registry.peek(K5).bars.some((b) => b.t < OWN)).toBe(false)
  })
})

describe('N7: the lake\'s rows between `from` and `own` need the lake door\'s proof (review of #5884, M3)', () => {
  const STITCHED = { own: OWN, from: FROM }
  const STITCH = rows(['2012-05-18', '2012-05-21', '2012-05-22'], 80)
  const PROVEN = { since: '2021-06-30', stitched: [{ sym: 'PRE' }] }

  it('a date before `from`, the statement not yet noted: the first rows are judged against the answer\'s own statement', async () => {
    // (no plain-key answer first: the settled empty answer is the page's first word on the symbol, so the lake door's
    // wrapper has no statement yet and hands the feed's rows through unjudged)
    for (const [identity, landed] of [[null, false], [{ since: '2019-01-02' }, false], [PROVEN, true]]) {
      const origin = server(STITCHED)
      const lake = staleLake([...STITCH, ...MID, ...NEW], identity)
      const { registry, network, settle, table } = net({ request: origin.request, lake })
      expect(table.get(SYM)).toBe(null)
      const KB = winKey('2010-03-02')
      network.start(KB)
      await settle(KB)
      const w = registry.peek(KB)
      if (landed) {
        expect(w.bars[0].t, 'an index made under the plan: the series\' first row, at `from`').toBe(STITCH[0].t)
        expect(table.get(SYM)).toEqual(STITCHED)
      } else {
        expect(w.bars.length, `${JSON.stringify(identity)}: never a stale index's rows as the series' first`).toBe(0)
        expect(w.error).toBe('no_data')
      }
    }
  })

  it('scroll-back after the table lost the symbol: an unjudged lake read lands no row before `own`', async () => {
    const lake = staleLake([...STITCH, ...MID, ...NEW], null)
    const origin = server(STITCHED)
    const { registry, network, flush, table } = net({ request: origin.request, lake })
    seen(registry, STITCHED)
    expect(registry.peek(K).seriesStart).toEqual(STITCHED)
    // a rollback's first word (a higher term, another symbol) voids the table's statement; the entry keeps its own
    table.note('OTH', null, 3)
    expect(table.get(SYM)).toBe(null)
    expect(registry.peek(K).seriesStart).toEqual(STITCHED)
    await network.scrollBack(K, { priority: 'urgent' })
    await flush()
    expect(lake.olderBars, 'NON-VACUITY: the lake was read and held the rows').toHaveBeenCalled()
    expect(registry.peek(K).bars.some((b) => b.t < OWN), 'the reducer floors an unproven lake read at `own`').toBe(false)
  })
})
