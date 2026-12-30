// ⭐ (2026-12-29, the chart-speed sprint) THE SWAP'S PROOF THAT A YOUNG STOCK'S CHART IS ITS WHOLE CHART, OVER THE REAL STORE
// (shadowWhole wholeWithoutJoin). The door asked `historyComplete` alone, and the real store never sets that for the two
// usual cases, because neither needs the deep join it stands for: a device copy that is the whole series, and a server answer
// that states the series' first row. Here the real registry, reducer, persist, network and prefetch run over a fake request
// and a fake device; useDoubleBuffer.test.jsx H23 pins what the door does with the answer.
//   S1 a device copy that is the whole series (35 months, 12 weeks, 60 days): proved, no history asked
//   S2 a server answer that states the first row it holds: proved, with the deep history still out
//   S3 CONTROL the same answer without the statement, or naming an older row: not proved while the history is due
//   S4 CONTROL the deep history failed / answered partial: not due any more, and not proved
//   S5 CONTROL a saved copy deeper than one cover page: nothing is "due", its history is still out: not proved
//   S6 the deep join itself: historyComplete, as before, and nothing here contradicts it
//   S7 a young intraday name whose answer states its first row: proved, although its lake load failed and is still due.
//      CONTROL no statement: not proved, the load failed or settled without the whole series (`shadowWhole` then says that
//      nothing more is coming)
//   S8 the 35 rows drawn, then 60 older ones join before the press: the swap's bars check refuses the drawing
// Each at three clocks (CLOCKS): a Friday before the open, in its session, and the Saturday after it. No proof reads the clock.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from '../../data/barStore/index'
import { createPrefetch } from '../../data/barStore/prefetch'
import { encodeMeta } from '../../data/barStore/persist'
import { installFakeIndexedDB } from '../../data/barStore/testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from '../../data/barStore/testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'
import { dateCoverMaxFor } from '../../utils/barsBackfill'
import { flipDecision } from './doubleBuffer'

const W = vi.hoisted(() => ({ pf: null }))
vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({
  ...(await orig()),
  ...Object.fromEntries(['heldRows', 'lakePending', 'deepPending', 'deepUnavailable', 'historyComplete', 'deviceWhole', 'holdsWholeSeries']
    .map((k) => [k, (...a) => W.pf[k](...a)])),
}))
const { wholeWithoutJoin, shadowWhole } = await import('./shadowWhole')

const unix = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 1000
const bar = (t) => ({ t, o: 100, h: 101, l: 99, c: 100, v: 10 })
const etAt = (iso, hh, mm) => unix(iso) + (hh + 5) * 3600 + mm * 60
// `closed`: the newest closed day / week / month at that clock; `last`: the newest closed 5-minute bar (Eastern Standard Time)
const CLOCKS = [
  ['a Friday before the open', { now: Date.UTC(2026, 10, 20, 13, 0), closed: { D: '2026-11-19', W: '2026-11-13', M: '2026-10-01' }, last: etAt('2026-11-19', 15, 55) }],
  ['a Friday in the session', { now: Date.UTC(2026, 10, 20, 16, 0), closed: { D: '2026-11-19', W: '2026-11-13', M: '2026-10-01' }, last: etAt('2026-11-20', 10, 50) }],
  ['a Saturday', { now: Date.UTC(2026, 10, 21, 17, 0), closed: { D: '2026-11-20', W: '2026-11-20', M: '2026-10-01' }, last: etAt('2026-11-20', 15, 55) }],
]
let C = CLOCKS[2][1]
/** `n` periods of `tf` ending at the last closed one, oldest first ('YYYY-MM-DD') */
function periods(tf, n) {
  const out = []
  const d = new Date(`${C.closed[tf]}T00:00:00Z`)
  while (out.length < n) {
    if (tf !== 'D' || d.getUTCDay() % 6) out.push(d.toISOString().slice(0, 10))
    if (tf === 'M') d.setUTCMonth(d.getUTCMonth() - 1)
    else d.setUTCDate(d.getUTCDate() - (tf === 'W' ? 7 : 1))
  }
  return out.reverse()
}
const COUNT = { M: 35, W: 12, D: 60 }
const never = () => new Promise(() => {})

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); localStorage.setItem('uct.barsHistory.enabled', '1') })
afterEach(() => { vi.useRealTimers(); localStorage.removeItem('uct.barsHistory.enabled') })

/** A page over a server that holds `days` of YNG: `state` the first row its answer names, `history` its deep read. */
function page({ tf = 'M', rows = COUNT[tf] ? periods(tf, COUNT[tf]) : [], state = null, history = never, device = null, saved = null, serve = null, lake = null } = {}) {
  const calls = []
  const request = vi.fn(async (u) => {
    const url = String(u)
    calls.push(url)
    if (url.startsWith('/api/bars-history/')) return history()
    if (serve) return serve(url)
    const n = Number(/[?&]bars=(\d+)/.exec(url)?.[1] || 600)
    return { ticker: 'YNG', tf, bars: rows.slice(-n).map(bar), ...(state ? { history_from: state } : {}) }
  })
  const store = createBarStore({
    request, device, history: lake ? { olderBars: lake } : null,
    io: { idbGet: async () => saved, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  W.pf = createPrefetch({ store, tickerMeta: () => {}, extended: () => false })
  const key = W.pf.keyFor('YNG', tf, { showExtended: false })
  const report = () => ({ sym: 'YNG', tf, ext: false, bars: store.peek(key)?.bars || [], cutoff: null, anchor: null })
  return { store, key, calls, request, report, hist: () => calls.filter((u) => u.startsWith('/api/bars-history/')).length }
}
const run = (ms) => vi.advanceTimersByTimeAsync(ms)
/** the switch's own ask for a D / W / M chart, a chart subscribed to it */
async function ask(w, tf) {
  const off = w.store.subscribe(w.key, () => {}, { priority: 'visible' })
  W.pf.prepareDailyForDisplay('YNG', tf)
  await run(200)
  return off
}

describe.each(CLOCKS)("%s: a short chart that is the symbol's whole chart, proved as the normal switch proves it", (_name, clock) => {
  beforeEach(() => { C = clock; vi.setSystemTime(C.now) })
  for (const tf of ['M', 'W', 'D']) {
    it(`S1 ${tf}: a device copy that is the whole series`, async () => {
      const rows = periods(tf, COUNT[tf]).map((d) => bar(unix(d)))
      const through = unix(C.closed.D) + 86_400
      const hit = (s, t) => (s === 'YNG' && t === tf ? { rows, through, savedAt: through * 1000, wholeFrom: rows[0].t } : null)
      const w = page({ tf, serve: never, device: { peek: (s, t) => hit(s, t), read: async (s, t) => hit(s, t) } })
      await W.pf.deviceWarm('YNG', tf)
      await run(50)
      expect(w.report().bars.length, 'NON-VACUITY: the copy landed').toBe(COUNT[tf])
      expect(W.pf.deviceWhole('YNG', tf)).toBe(true)
      expect(W.pf.historyComplete('YNG', tf), 'the old proof alone').toBe(false)
      expect(wholeWithoutJoin(w.report())).toBe(true)
      expect(wholeWithoutJoin({ ...w.report(), anchor: '2026-01-02|120' }), 'never at a date').toBe(false)
    })
    it(`S2 ${tf}: a server answer that states the first row it holds, the deep history still out`, async () => {
      const rows = periods(tf, COUNT[tf])
      const w = page({ tf, rows, state: rows[0] })
      const off = await ask(w, tf)
      expect(w.report().bars.length, 'NON-VACUITY: the answer landed').toBeGreaterThanOrEqual(COUNT[tf] - 1)
      expect(W.pf.historyComplete('YNG', tf), 'the old proof alone').toBe(false)
      expect(wholeWithoutJoin(w.report())).toBe(true)
      off()
    })
    it(`S3 CONTROL ${tf}: no statement, or one that names an older row: not proved while the history is due`, async () => {
      for (const state of [null, '1998-02-01']) {
        memClear()
        const w = page({ tf, state })
        const off = await ask(w, tf)
        expect(w.report().bars.length).toBeGreaterThan(0)
        expect(W.pf.deepPending('YNG', tf), 'NON-VACUITY: due').toBe(true)
        expect(wholeWithoutJoin(w.report()), `${state}`).toBe(false)
        off()
      }
    })
  }

  it('S4 CONTROL: the deep history answered partial: not due any more, and not proved', async () => {
    const rows = periods('M', 35)
    const w = page({ rows, history: () => ({ ticker: 'YNG', tf: 'M', sealed: true, partial: true, last_sealed: '2026-10-01', bars: rows.slice(0, -1).map(bar) }) })
    const off = await ask(w, 'M')
    expect(W.pf.deepPending('YNG', 'M'), 'NON-VACUITY: nothing is due now').toBe(false)
    expect(W.pf.deepUnavailable('YNG', 'M')).toBe(true)
    expect(wholeWithoutJoin(w.report())).toBe(false)
    off()
  })

  it('S5 CONTROL: a saved copy deeper than one cover page, its history still out: nothing is "due", and not proved', async () => {
    const n = dateCoverMaxFor('D') + 100
    const rows = periods('D', n).map((d) => bar(unix(d)))
    const s = { bars: rows, sym: 'YNG', tf: 'D' }
    let meta = null
    try { meta = encodeMeta(s) } catch { meta = null }
    const w = page({ tf: 'D', saved: { bars: rows, savedAt: C.now - 60_000, meta }, serve: never })
    const off = await ask(w, 'D')
    expect(w.report().bars.length, 'NON-VACUITY: the saved copy landed').toBeGreaterThan(dateCoverMaxFor('D'))
    expect(W.pf.deepPending('YNG', 'D')).toBe(false)
    expect(shadowWhole(w.report()), "NON-VACUITY: the switch's own exemption speaks for it").toBe(true)
    expect(wholeWithoutJoin(w.report())).toBe(false)
    off()
  })

  it('S6 the sealed deep join: both agree', async () => {
    const rows = periods('M', 35)
    const w = page({ rows, history: () => ({ ticker: 'YNG', tf: 'M', sealed: true, last_sealed: '2026-10-01', bars: rows.slice(0, -1).map(bar) }) })
    const off = await ask(w, 'M')
    expect(W.pf.historyComplete('YNG', 'M')).toBe(true)
    expect(wholeWithoutJoin(w.report())).toBe(true)
    off()
  })

  it('S8 older rows join between the drawing and the press: the bars check refuses the 35 rows drawn', async () => {
    const all = periods('M', 95)
    let answer = null
    const w = page({ rows: all.slice(-35), history: () => new Promise((resolve) => { answer = resolve }) })
    const off = await ask(w, 'M')
    const drawn = { ...w.report(), settings: 1 }
    const want = { sym: 'YNG', tf: 'M', ext: false, settings: 1, cutoff: null, anchor: null, need: 131 }
    const decide = () => flipDecision(want, drawn, () => w.store.peek(w.key).bars, () => 'view-short').why
    expect(decide(), 'NON-VACUITY: before the join only the view refuses').toBe('view-short')
    expect(answer, 'NON-VACUITY: the history is out').toBeTypeOf('function')
    answer({ ticker: 'YNG', tf: 'M', sealed: true, last_sealed: '2026-10-01', bars: all.slice(0, -1).map(bar) })
    await run(500)
    expect(w.report().bars.length, 'NON-VACUITY: the older rows joined').toBeGreaterThan(drawn.bars.length)
    expect(decide()).toBe('stale')
    off()
  })
})

describe.each(CLOCKS)('%s, intraday: the proof is the series\' first row, never "nothing more is due"', (_name, clock) => {
  beforeEach(() => { C = clock; vi.setSystemTime(C.now) })
  const rth = (n) => {
    const out = []
    for (let t = C.last; out.length < n; t -= 300) {
      const d = new Date((t - 5 * 3600) * 1000), m = d.getUTCHours() * 60 + d.getUTCMinutes()
      if (d.getUTCDay() % 6 && m >= 570 && m <= 955) out.push(bar(t))
    }
    return out.reverse()
  }
  const full = (rows, extra = {}) => ({
    ticker: 'YNG', tf: '5', bars: rows, contract: 1, grid: 'eth-clock', session: 'rth', cache_key: 'b1:YNG:5:eth-clock',
    series_rev: 7000, history_rev: 7, verified_through: C.last + 300, complete_through: C.last + 300, tail_status: 'current', developing: null, ...extra,
  })
  const down = async () => { throw new Error('lake down') }
  const settled = async () => ({ bars: [], complete: false })
  for (const [name, stated, lake, nothingDue] of [
    ['S7 the answer states its first row (40 rows), the lake load failed: proved', true, down, false],
    ['S7 CONTROL no statement, the lake load failed: not proved', false, down, false],
    ['S7 CONTROL no statement, the lake load settled without the whole series: nothing more is due, and not proved', false, settled, true],
  ]) {
    it(name, async () => {
      const rows = rth(40)
      const w = page({ tf: '5', serve: async (url) => (/[?&]to=/.test(url) ? never() : full(rows, stated ? { series_from: rows[0].t } : {})), lake })
      const off = w.store.subscribe(w.key, () => {}, { priority: 'visible' })
      await run(600)
      await w.store.network.lakeSeed?.(w.key)
      await run(100)
      expect(w.report().bars.length, 'NON-VACUITY: the answer landed').toBe(40)
      expect(shadowWhole(w.report()), "NON-VACUITY: what the swap's own exemption says").toBe(nothingDue)
      expect(wholeWithoutJoin(w.report())).toBe(stated)
      off()
    })
  }
})
