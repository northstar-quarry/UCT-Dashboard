// ⛔ (2026-12-30) THE PREVIOUS DAY'S HIGH / LOW / CLOSE LINES (on by default) MAY COME LATE, THEY NEVER MOVE. A 1m chart is painted from its
// newest 960 to 1,000 rows and a busy name's extended day alone has 960, so the "previous day" was a piece of one: its lines stood
// at a wrong price, and jumped by 70 to 200 px when the older rows came in (found by the reviewer of the hidden charts; the
// first form of this test is theirs). The real chart, the real library, the real store; the canvas calls compared.
//   A, B, B2  a page that begins inside the previous session: no line, and all three once it is whole
//   F         the same in the regular-hours view of the server's page (extended rows, the regular ones drawn)
//   G         a thin name whose sessions begin at 09:45: only an older row proves one whole
//   E3        a page from 08:00: 09:30 is the first minute of the regular hours alone
//   E, E2, G2, C, D  CONTROLS the session is whole on the page (it begins at 04:00, in both views; an older row is held; five
//             sessions of 5m; two of regular hours): the lines are in the first paint, and stay where they are
//   H, H2     a listing on its second day: no line until the server says nothing older exists, or the history settles with
//             nothing more, with the same rows; then all three. H3 CONTROL: neither, and none
//   L         what it says to a press that would show it (chart/samePicture, chart/doubleBuffer noteSwapLines)
//   (every case) the chart waits for nothing once it is gone
import { describe, it, expect, vi, afterAll, afterEach } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'
import { installRecordingCanvas } from '../testing/stockChartLibraryTrace'
import { etUnix } from '../data/barStore/__fixtures__/seededSeries'
import { isHolidayISO } from '../utils/marketSession'

const S = vi.hoisted(() => ({ calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [] }))
vi.mock('lightweight-charts', async () => (await import('../testing/stockChartLibraryTrace')).recordingLibrary(S))
vi.mock('../lib/realtimeBarsGate', () => ({ realtimeBarsEnabled: () => false }))
vi.mock('../utils/barsIDB', async (orig) => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {}, idbPutMonotonic: async () => {} }))
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))

let clock = null
const at = (iso) => { clock?.restore(); clock = pinWallClock(iso) }
afterAll(() => clock?.restore())
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
const noop = () => {}

const DATES = []
for (let ms = Date.UTC(2026, 11, 4); DATES.length < 14; ms -= 86_400_000) {
  const d = new Date(ms), iso = d.toISOString().slice(0, 10)
  if (d.getUTCDay() % 6 && !isHolidayISO(iso) && iso !== '2026-11-27') DATES.unshift(iso)
}
/** A row in every bucket of [from, to) minutes of the newest `n` sessions, up to `until` on the last. Each day's high is made at 09:50
 *  and its low at 10:20, so a piece of a session from later on has others. */
function rowsOf(tf, n, { from = 240, to = 1200, until = null } = {}) {
  const step = +tf, out = []
  let i = 0
  for (const d of DATES.slice(-n)) {
    const base = 80 + ((+d.slice(8) * 7) % 11) * 0.3
    for (let m = from; m < to; m += step, i++) {
      if (d === DATES.at(-1) && until != null && m > until) break
      const spike = m === 590 ? 2.5 : m === 620 ? -2.5 : 0
      const c = base + Math.sin(i / 23) * 0.8
      out.push(Object.freeze({ t: etUnix(d, m), o: +(c - 0.05).toFixed(2), h: +(c + 0.15 + Math.max(0, spike)).toFixed(2), l: +(c - 0.2 + Math.min(0, spike)).toFixed(2), c: +c.toFixed(2), v: 1000 + ((i * 7919) % 90000) }))
    }
  }
  return out
}

async function load() {
  cleanup()
  Object.assign(S, { calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [] })
  vi.stubGlobal('requestIdleCallback', (cb) => setTimeout(() => cb({ timeRemaining: () => 10, didTimeout: false }), 5))
  vi.stubGlobal('cancelIdleCallback', (h) => clearTimeout(h))
  vi.stubGlobal('fetch', vi.fn((url) => {
    if (/\/api\/bars/.test(String(url))) return new Promise(() => {})
    return Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => ({}) })
  }))
  localStorage.clear()
  const M = await loadWithBarStore(true, async () => ({
    StockChart: (await import('./StockChart')).default,
    store: (await import('../data/barStore/index')).getBarStore(),
    ACTION: (await import('../data/barStore/types')).ACTION,
    chartKeyFor: (await import('./chart/useBarSnapshotBars')).chartKeyFor,
    LayerPaintContext: (await import('./chart/layerPaint')).LayerPaintContext,
  }))
  expect(M.__barStore, 'NON-VACUITY: the chart reads the bar store').toBe(true)
  M.rec = installRecordingCanvas()
  return M
}
const candles = () => [...S.live.values()].find((x) => x.chart === S.chart && x.kind === 'candle')?.s.data() || []
async function settle(pred, what) {
  const t0 = performance.now()
  while (!pred()) { if (performance.now() - t0 > 12_000) throw new Error(`never: ${what} (candles ${candles().length}, library calls ${S.calls.length})`); await wait(20) }
  let n = S.calls.length
  for (let quiet = 0; quiet < 4;) { await wait(50); if (S.calls.length === n) quiet += 1; else { n = S.calls.length; quiet = 0 } }
}

/** The previous day's lines as drawn (prevDayLevelsPrimitive: a dash, then one horizontal stroke at a half pixel, from the candle that made
 *  the level to the newest one): where from, where to, and y. The library's own lines stand at whole pixels, across the pane. */
const levels = (calls) => calls.flatMap((c, i) => {
  const m = /^moveTo\((-?[\d.]+),(-?\d+\.5)\)/.exec(c), n = /^lineTo\((-?[\d.]+),(-?\d+\.5)\)/.exec(calls[i + 1] || '')
  return m && n && m[2] === n[2] && +n[1] - +m[1] > 60 && calls.slice(Math.max(0, i - 4), i).some((x) => /setLineDash/.test(x)) ? [`${Math.round(+m[1])}..${Math.round(+n[1])} @ ${m[2]}`] : []
})

/** `page`: the rows of the first paint. `then`: the later answer (its rows, what it states). */
async function one({ tf, ext, now, page, then, forming = false, layer = false }) {
  cleanup()
  Object.assign(S, { calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [] })
  at(now)
  const M = await load()
  vi.spyOn(M.store.persist, 'deviceThroughOf').mockImplementation(() => null)
  const keyOf = (sym) => M.chartKeyFor({ sym, resolvedTf: tf, showExtended: ext, replayCutoff: null, hasOverride: false })
  const land = (sym, rows, x = {}) => M.store.registry.dispatch(keyOf(sym), { type: M.ACTION.REST_FULL, key: keyOf(sym), gen: M.store.registry.getSnapshot(keyOf(sym)).gen,
    payload: { ticker: sym, sym, tf, bars: rows.map((b) => ({ ...b })), newest_bar_is_forming: forming, ...x } })
  // (who waits for a key's history to settle: the chart must stop waiting when it goes)
  const waiting = new Set(), settled = M.store.network.subscribeSettled
  vi.spyOn(M.store.network, 'subscribeSettled').mockImplementation((k, cb) => {
    const w = { k, cb }, off = settled(k, cb)
    waiting.add(w)
    return () => { waiting.delete(w); off() }
  })
  M.store.registry.acquire(keyOf('BBB')); M.store.registry.acquire(keyOf('AAA'))
  land('AAA', then.rows)
  land('BBB', page)
  // (the chart as a member has it: the default settings)
  const reports = []
  const paint = layer ? (r) => reports.push(r) : null   // (`layer`: what it says to a press that would show it)
  const chart = (s) => <M.StockChart sym={s} tf={tf} backgroundWarm={false} forceExtendedHours={ext} onSettingsPersist={noop} />
  const board = (s) => (layer ? <M.LayerPaintContext.Provider value={paint}>{chart(s)}</M.LayerPaintContext.Provider> : chart(s))
  const view = render(board('AAA'))
  await settle(() => candles().length > 0, 'the first symbol drew')
  view.rerender(board('BBB'))
  await settle(() => candles().length > 0 && candles().length <= page.length, 'the page was painted')
  await wait(1200)   // (this paint stands while the older rows are on their way)
  const painted = candles().length
  const before = levels(M.rec.drawingOf(S.chart))
  const says = layer ? reports.findLast((r) => r.sym === 'BBB') : null
  let came = 0
  const said = says ? [says.prevDayStands(), says.prevDayLate(() => { came += 1 })] : null
  if (then.settles) {   // (the lake's load found nothing older: no row, no answer, no render of its own)
    vi.spyOn(M.store, 'historyComplete').mockImplementation((k) => k === keyOf('BBB'))
    act(() => { for (const w of [...waiting]) if (w.k === keyOf('BBB')) w.cb() })
  } else act(() => { land('BBB', then.rows, then.says) })
  await settle(() => true, 'the later answer'); await wait(600)
  const after = levels(M.rec.drawingOf(S.chart))
  M.store.registry.release(keyOf('BBB')); M.store.registry.release(keyOf('AAA'))
  const drawn = candles().length
  if (said) said.push(came, says.prevDayStands())   // (before the chart goes)
  cleanup()
  return { painted, drawn, before, after, left: waiting.size, said }
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear() })
const EVENING = '2026-12-05T16:00:00Z', MORNING = '2026-12-04T15:47:20Z', LATE = '2026-12-04T20:30:20Z'
const cut = (rows, n) => ({ page: rows.slice(-n), then: { rows } })
const young = rowsOf('1', 2, { from: 585 })
const CASES = {
  'A 1m extended after the close, 1,000 rows': { lines: 0, tf: '1', ext: true, now: EVENING, ...cut(rowsOf('1', 6), 1000) },
  'B 1m extended at 10:47, a page of 960': { lines: 0, tf: '1', ext: true, now: MORNING, forming: true, ...cut(rowsOf('1', 6, { until: 646 }), 960) },
  'B2 1m extended at 15:30, a page of 960': { lines: 0, tf: '1', ext: true, now: LATE, forming: true, ...cut(rowsOf('1', 6, { until: 929 }), 960) },
  'F 1m regular hours at 10:47, a page of 960 extended rows': { lines: 0, tf: '1', ext: false, now: MORNING, forming: true, ...cut(rowsOf('1', 6, { until: 646 }), 960) },
  'G 1m extended, a thin name from 09:45, 1,000 rows': { lines: 0, tf: '1', ext: true, now: EVENING, ...cut(rowsOf('1', 6, { from: 585 }), 1000) },
  'G2 CONTROL the same with one row of the session before': { lines: 3, tf: '1', ext: true, now: EVENING, ...cut(rowsOf('1', 6, { from: 585 }), 2 * 615 + 1) },
  'E CONTROL 1m extended at 10:47, a page from 04:00 of the day before': { lines: 3, tf: '1', ext: true, now: MORNING, forming: true, ...cut(rowsOf('1', 6, { until: 646 }), 960 + 407) },
  'E2 CONTROL the same page in the regular-hours view: it begins before 09:30': { lines: 3, tf: '1', ext: false, now: MORNING, forming: true, ...cut(rowsOf('1', 6, { until: 646 }), 960 + 407) },
  'E3 1m extended at 10:47, a page from 08:00 of the day before': { lines: 0, tf: '1', ext: true, now: MORNING, forming: true, ...cut(rowsOf('1', 6, { until: 646 }), 720 + 407) },
  'C CONTROL 5m extended after the close, 1,000 rows': { lines: 3, tf: '5', ext: true, now: EVENING, ...cut(rowsOf('5', 12), 1000) },
  'D CONTROL 1m regular hours after the close, 1,000 rows': { lines: 3, tf: '1', ext: false, now: EVENING, ...cut(rowsOf('1', 8, { from: 570, to: 960 }), 1000) },
  'H 1m extended, a listing on its second day': { lines: 0, tf: '1', ext: true, now: EVENING, page: young, then: { rows: young, says: { series_from: young[0].t } } },
  'H2 the same, and the history settles with nothing older': { lines: 0, tf: '1', ext: true, now: EVENING, page: young, then: { rows: young, settles: true } },
  'H3 CONTROL the same rows again, and no word that they are all': { lines: 0, last: 0, tf: '1', ext: true, now: EVENING, page: young, then: { rows: young } },
}
describe("the previous day's lines may come late, they never move", () => {
  for (const [name, { lines, last = 3, ...c }] of Object.entries(CASES)) {
    it(name, async () => {
      const x = await one(c)
      const what = JSON.stringify(x)
      expect(x.painted, 'NON-VACUITY: painted from the page alone').toBeLessThanOrEqual(c.page.length)
      expect(x.after, `all three lines, once the session is known to be whole: ${what}`).toHaveLength(last)
      expect(x.before, `the first paint: ${what}`).toHaveLength(lines)
      expect(x.after, `a line moved: ${what}`).toEqual(expect.arrayContaining(x.before))
      expect(x.left, 'the chart is gone, and still waits for older rows').toBe(0)
      if (c.then.rows === c.page) expect(x.drawn, 'NON-VACUITY: no row was added').toBe(x.painted)
    }, 120_000)
  }
  it('L a hidden chart says that its lines are missing, and when they came', async () => {
    const x = await one({ layer: true, tf: '1', ext: true, now: MORNING, forming: true, ...cut(rowsOf('1', 6, { until: 646 }), 960) })
    expect(x.said, 'it stands? it will tell? told; it stands now?').toEqual([false, true, 1, true])
  }, 120_000)
  it('L CONTROL one that has them', async () => {
    const x = await one({ layer: true, tf: '1', ext: true, now: MORNING, forming: true, ...cut(rowsOf('1', 6, { until: 646 }), 960 + 407) })
    expect(x.said).toEqual([true, false, 0, true])
  }, 120_000)
})
