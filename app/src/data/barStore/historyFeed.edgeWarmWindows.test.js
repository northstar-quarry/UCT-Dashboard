// THE EDGE HOLDS A TYPED DATE'S PIECES BEFORE ITS YEAR IS WHOLE (2026-12-22): historyFeed `edgeWarmWindows`.
// The date box's draft names its month and day before its year; the window on every year it can still become names
// lake pieces, and they are HEADed (no body) while the year is typed, so the read-ahead of the whole date reads a warm
// edge (a first read in a data center 100-640 ms a piece, ~20 ms once the edge holds it: the 12-21 date sweep).
//   X1 the union of the windows' pieces, each once, the likeliest window's first, HEADed at the read's own URLs
//   X2 exactly the pieces each window's read takes for the rows asked (historyFeed `windowPieces`, what `prime` warms)
//   X3 a piece is asked once a page; a warm given up forgets, so the same draft asks again
//   X4 capped; windows the lake has not reached, other symbols, plain keys, failures and aborts cost nothing
//   X5 `whole` (a draft whose day is not typed yet): ALL its pieces or NONE, and a refusal marks nothing as asked
import { describe, it, expect, vi } from 'vitest'
import { createHistoryFeed, EDGE_WARM_WINDOWS_MAX, EDGE_WARM_WINDOWS_OPEN_MAX, EDGE_WARM_WINDOWS_PARALLEL, WINDOW_PRIME_BARS } from './historyFeed'
import { createHistorySource } from '../historyLake/source'
import { keyOf } from './types'
import { viewWindowOfDate } from '../../components/chart/viewWindow'
import { etMidnightEpoch } from '../historyLake/adjust'

const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve() }
const winKey = (sym, tf, iso) => keyOf({ sym, tf, window: viewWindowOfDate(iso, tf) })
const day = (iso) => etMidnightEpoch(iso)
/** A 5m series in quarterly pieces 2004Q1..2006Q4 and a 15m one in yearly pieces 2004..2006, `bars` each. */
function index(symbol, { bars5 = 5000, bars15 = 6500 } = {}) {
  const five = {}, fifteen = {}
  let off = 0
  for (const y of [2004, 2005, 2006]) {
    for (let q = 1; q <= 4; q++) {
      const m0 = String((q - 1) * 3 + 1).padStart(2, '0'), m1 = String(q * 3).padStart(2, '0')
      five[`${y}Q${q}`] = { bars: bars5, bytes: 100, crc: y * 10 + q, first: day(`${y}-${m0}-01`) + 34200, last: day(`${y}-${m1}-28`) + 57600, off }
      off += 100
    }
    fifteen[String(y)] = { bars: bars15, bytes: 200, crc: y, first: day(`${y}-01-02`) + 34200, last: day(`${y}-12-30`) + 57600, off }
    off += 200
  }
  return { symbol, v: 1, series: { 5: five, 15: fifteen } }
}
const stub = (ix = index) => ({ loadIndex: vi.fn(async (sym) => ix(sym)), warmEdge: vi.fn(async (_s, _r, e) => e.length) })
const periods = (source, call = 0) => source.warmEdge.mock.calls[call][2].map((e) => e.period)

describe('the edge warm of the windows a draft can still become', () => {
  it('X1 the union, each piece once, the first window\'s pieces first (newest of each first), one index read', async () => {
    const source = stub()
    const feed = createHistoryFeed({ source })
    // "8/15/": 2006, 2005, 2004 (the newest first). 4,000 rows back from 08-15 take Q3 and, short of 4,000 in it, Q2
    const n = await feed.edgeWarmWindows([winKey('AAA', '5', '2006-08-15'), winKey('AAA', '5', '2005-08-15'), winKey('AAA', '5', '2004-08-15')])
    expect(source.loadIndex).toHaveBeenCalledTimes(1)
    expect(source.warmEdge).toHaveBeenCalledTimes(1)
    const [sym, series, , opts] = source.warmEdge.mock.calls[0]
    expect([sym, series]).toEqual(['AAA', '5'])
    expect(periods(source)).toEqual(['2006Q3', '2006Q2', '2005Q3', '2005Q2', '2004Q3', '2004Q2'])
    expect(n).toBe(6)
    expect(opts.limit).toBe(EDGE_WARM_WINDOWS_PARALLEL)
  })
  it('X1 a yearly series: windows a year apart share pieces, and each is asked ONCE', async () => {
    const source = stub()
    const feed = createHistoryFeed({ source })
    // 4,000 rows back from 02-10 of a 6,500-row year: that year's piece (a share of it) and the one before
    await feed.edgeWarmWindows([winKey('AAA', '15', '2006-02-10'), winKey('AAA', '15', '2005-02-10')])
    expect(periods(source)).toEqual(['2006', '2005', '2004'])
  })
  it('X1 the HEADs go to the URLs the read itself asks (the real source), never a GET', async () => {
    const calls = []
    const fetch = vi.fn(async (url, init) => {
      calls.push({ url, method: init?.method ?? 'GET' })
      if (/\.json/.test(url)) return { ok: true, status: 200, json: async () => index('AAA') }
      return { ok: true, status: 200 }
    })
    const feed = createHistoryFeed({ source: createHistorySource({ fetch, base: '/api/hist' }) })
    await feed.edgeWarmWindows([winKey('AAA', '5', '2006-08-15')])
    const heads = calls.filter((c) => c.method === 'HEAD').map((c) => c.url)
    expect(heads).toEqual(['/api/hist/v1/5/s-AAA/2006Q3.ubh?c=20063&o=1400&n=100', '/api/hist/v1/5/s-AAA/2006Q2.ubh?c=20062&o=1300&n=100'])
    expect(calls.filter((c) => c.method === 'GET' && /\.ubh/.test(c.url)), 'no body is ever asked').toEqual([])
  })
  it('X2 the rows asked decide the pieces: a narrow view one piece, a wide one more (and the default is the prime\'s)', async () => {
    const a = stub(); await createHistoryFeed({ source: a }).edgeWarmWindows([winKey('AAA', '5', '2006-09-20')], { bars: 1152 })
    expect(periods(a), '1,152 rows before 09-20 are all inside Q3').toEqual(['2006Q3'])
    const b = stub(); await createHistoryFeed({ source: b }).edgeWarmWindows([winKey('AAA', '5', '2006-09-20')], { bars: 12000 })
    expect(periods(b)).toEqual(['2006Q3', '2006Q2', '2006Q1'])
    const c = stub(); await createHistoryFeed({ source: c }).edgeWarmWindows([winKey('AAA', '5', '2006-09-20')], { bars: 0 })
    const d = stub(); await createHistoryFeed({ source: d }).edgeWarmWindows([winKey('AAA', '5', '2006-09-20')], { bars: WINDOW_PRIME_BARS })
    expect(periods(c)).toEqual(periods(d))
  })
  it('X3 a piece is asked once a page; a warm given up forgets what it asked, so the same draft asks again', async () => {
    const source = stub()
    const feed = createHistoryFeed({ source })
    const keys = [winKey('AAA', '5', '2006-08-15'), winKey('AAA', '5', '2005-08-15')]
    expect(await feed.edgeWarmWindows(keys)).toBe(4)
    expect(await feed.edgeWarmWindows(keys), 'asked already').toBe(0)
    expect(source.warmEdge).toHaveBeenCalledTimes(1)
    await feed.edgeWarmWindows([winKey('AAA', '5', '2006-08-15'), winKey('AAA', '5', '2004-08-15')])
    expect(periods(source, 1), 'only the pieces not asked yet').toEqual(['2004Q3', '2004Q2'])
    // given up while its HEADs are out: forgotten
    const ac = new AbortController()
    let release
    const slow = { loadIndex: vi.fn(async (sym) => index(sym)), warmEdge: vi.fn(() => new Promise((r) => { release = () => r(2) })) }
    const f2 = createHistoryFeed({ source: slow })
    const p = f2.edgeWarmWindows([winKey('AAA', '5', '2006-08-15')], { signal: ac.signal })
    await flush()
    ac.abort(); release(); await p
    slow.warmEdge.mockImplementation(async (_s, _r, e) => e.length)
    expect(await f2.edgeWarmWindows([winKey('AAA', '5', '2006-08-15')]), 'the same draft, typed again').toBe(2)
  })
  it('X4 capped at EDGE_WARM_WINDOWS_MAX pieces an ask, the likeliest windows keeping theirs', async () => {
    // a thin name: 40 rows a quarter, so one 4,000-row window takes every piece before it (12 here); 24 years of it would
    // be hundreds. A wide index: 120 quarters.
    const wide = (symbol) => {
      const five = {}
      let off = 0
      for (let y = 1990; y <= 2019; y++) for (let q = 1; q <= 4; q++) {
        const m0 = String((q - 1) * 3 + 1).padStart(2, '0'), m1 = String(q * 3).padStart(2, '0')
        five[`${y}Q${q}`] = { bars: 40, bytes: 10, crc: y * 10 + q, first: day(`${y}-${m0}-01`) + 34200, last: day(`${y}-${m1}-28`) + 57600, off }
        off += 10
      }
      return { symbol, v: 1, series: { 5: five } }
    }
    const source = stub(wide)
    const n = await createHistoryFeed({ source }).edgeWarmWindows([winKey('AAA', '5', '2019-12-27'), winKey('AAA', '5', '2018-12-27')])
    expect(EDGE_WARM_WINDOWS_MAX).toBe(96)
    expect(n).toBe(96)
    expect(periods(source)[0]).toBe('2019Q4')
    expect(periods(source).length).toBe(96)
    expect(new Set(periods(source)).size).toBe(96)
  })
  it('X5 `whole`: a draft open to every month asks a yearly series whole (a piece a year), and a finer one NOTHING', async () => {
    const monthEnds = (tf, ys) => ys.flatMap((y) => ['12-28', '11-30', '10-31', '09-30', '08-31', '07-31', '06-30', '05-31', '04-30', '03-31', '02-28', '01-31'].map((md) => winKey('AAA', tf, `${y}-${md}`)))
    expect(EDGE_WARM_WINDOWS_OPEN_MAX).toBe(48)
    // 15m, a piece a year: 36 windows name 3 pieces
    const a = stub()
    expect(await createHistoryFeed({ source: a }).edgeWarmWindows(monthEnds('15', [2006, 2005, 2004]), { whole: true })).toBe(3)
    expect(periods(a)).toEqual(['2006', '2005', '2004'])
    // 5m in 120 thin quarters: every month-end of 30 years names all 120 of them, more than an open draft may ask
    const wide = (symbol) => {
      const five = {}
      let off = 0
      for (let y = 1990; y <= 2019; y++) for (let q = 1; q <= 4; q++) {
        const m0 = String((q - 1) * 3 + 1).padStart(2, '0'), m1 = String(q * 3).padStart(2, '0')
        five[`${y}Q${q}`] = { bars: 5000, bytes: 10, crc: y * 10 + q, first: day(`${y}-${m0}-01`) + 34200, last: day(`${y}-${m1}-28`) + 57600, off }
        off += 10
      }
      return { symbol, v: 1, series: { 5: five } }
    }
    const ys = []; for (let y = 2019; y >= 1990; y--) ys.push(y)
    const b = stub(wide)
    const feed = createHistoryFeed({ source: b })
    expect(await feed.edgeWarmWindows(monthEnds('5', ys), { whole: true, bars: 1152 }), 'too open: nothing').toBe(0)
    expect(b.warmEdge).not.toHaveBeenCalled()
    // ...and the refusal marked nothing: the month typed, its quarter each year (30 pieces) is asked whole
    const march = ys.map((y) => winKey('AAA', '5', `${y}-03-28`))
    expect(await feed.edgeWarmWindows(march, { whole: true, bars: 1152 })).toBe(30)
    expect(periods(b)[0]).toBe('2019Q1')
    expect(new Set(periods(b)).size).toBe(30)
    // pieces asked already do not count against an open draft: every month again names 90 new ones (refused), March none
    expect(await feed.edgeWarmWindows(monthEnds('5', ys), { whole: true, bars: 1152 })).toBe(0)
    expect(await feed.edgeWarmWindows(march, { whole: true, bars: 1152 }), 'asked already').toBe(0)
    expect(b.warmEdge).toHaveBeenCalledTimes(1)
    // CONTROL: the same wide ask WITHOUT `whole` (the day typed) takes the likeliest pieces up to its cap
    expect(await feed.edgeWarmWindows(monthEnds('5', ys), { bars: 1152 })).toBe(90)
  })
  it('X4 nothing: a window past the lake\'s newest day, another symbol\'s or a plain key, no index, an abort, a failure', async () => {
    const source = stub()
    const feed = createHistoryFeed({ source })
    expect(await feed.edgeWarmWindows([winKey('AAA', '5', '2007-03-01')]), 'the lake ends 2006-12').toBe(0)
    expect(source.warmEdge).not.toHaveBeenCalled()
    expect(await feed.edgeWarmWindows([keyOf({ sym: 'AAA', tf: '5' }), keyOf({ sym: 'AAA', tf: 'D' })]), 'no window').toBe(0)
    expect(await feed.edgeWarmWindows([])).toBe(0)
    expect(await feed.edgeWarmWindows(null)).toBe(0)
    // one symbol and series an ask: a window of another is left out, never mixed in
    await feed.edgeWarmWindows([winKey('AAA', '5', '2006-09-20'), winKey('BBB', '5', '2006-09-20'), winKey('AAA', '15', '2006-09-20')], { bars: 1152 })
    expect(source.warmEdge).toHaveBeenCalledTimes(1)
    expect(source.warmEdge.mock.calls[0].slice(0, 2)).toEqual(['AAA', '5'])
    expect(periods(source)).toEqual(['2006Q3'])
    const none = { loadIndex: vi.fn(async () => null), warmEdge: vi.fn() }
    expect(await createHistoryFeed({ source: none }).edgeWarmWindows([winKey('AAA', '5', '2006-09-20')])).toBe(0)
    const bad = { loadIndex: vi.fn(async () => { throw new Error('boom') }), warmEdge: vi.fn() }
    expect(await createHistoryFeed({ source: bad }).edgeWarmWindows([winKey('AAA', '5', '2006-09-20')])).toBe(0)
    const ac = new AbortController(); ac.abort()
    const live = stub()
    expect(await createHistoryFeed({ source: live }).edgeWarmWindows([winKey('AAA', '5', '2006-09-20')], { signal: ac.signal })).toBe(0)
    await flush()
    expect(live.loadIndex, 'an aborted warm asks nothing at all').not.toHaveBeenCalled()
    const noHead = { loadIndex: vi.fn(async (sym) => index(sym)) }
    expect(await createHistoryFeed({ source: noHead }).edgeWarmWindows([winKey('AAA', '5', '2006-09-20')])).toBe(0)
  })
})
