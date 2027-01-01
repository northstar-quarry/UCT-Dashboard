// AN ANSWER THIS BROWSER SAVED BEFORE THE DEVICE'S COPY WAS BUILT BRINGS NOTHING INTO THE COPY'S SPAN (2027-01-02, `uct.press.deviceSaved`; persist
// `_beforeBuild`, reducer `_applyLocal` `aged`). A name opened on an earlier day has the server's answer of that visit in this browser. Its rows carry the
// answer's `rev` and the copy's none, so wherever the two share a candle the saved one won: one that the server has corrected since came back on screen
// until the answer (17 of 103 names on a 5m chart, real saved answers of two browsers, 2027-01-01), and the daily chart of a name that did not trade on
// the last day went empty. The weekly charts have had the rule since 2026-12-23 (`_savedBeforeBuild`): the younger of the two looks at the server counts.
// Through the real store, persist and the switch's own count (prefetch), over a fake device; the saved answer is written by the store itself. Synthetic prices.
//   A1 every chart of a day and the daily, at seven moments, whichever landed first, from the disk and from memory: the entry's candles are the copy's,
//      at the press and after the second landing, and nothing is asked. The saved answer has one candle with other values, one that the server has
//      dropped since, and lacks one. CONTROL: with the switch off they are the saved answer's under a running candle
//   A2 the daily copy of a name that did not trade on the last day keeps the build's word: the chart is not refused. CONTROL: refused
//   A3 its candles below the copy's first one stay, with their seals cut there, in both orders: the next request asks from there. So stays what it holds after
//      the copy's stamp
//   A4 what stays as it was, entry for entry: an answer saved after the build, at an unknown time, or against a copy of unknown build; the two margins; a
//      copy that names no span (the switches of #7172 and #7174); an entry the server has answered; a saved answer on another price basis. (W and M: their own rule, persist.wmSavedBeforeBuild.test.js)
//   A5 one with no candle in common with the copy never takes its place (CONTROL: it did, older as it is)
//   A6 a candle of this page's live feed stays; no copy on the device, or no device store: the saved answer as before
//   A7 (the live side's question) the daily chart, a newer copy beside a running candle that the live feed or a live price moved: the candle is never
//      smaller than it was, its close is the newer word, no other candle moves. So it is after a landing that brought nothing
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { deltaStartFor } from './network'
import { decodeEntry, encodeMeta, toCacheRows } from './persist'
import { keyOf, parseKey, ACTION } from './types'
import { normT } from './reducer'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { et, steady, rowsOf, endOf } from './testing/quietMarket'
import { memClear } from '../../utils/barsMemCache'
import { _intradayGapStart } from '../../utils/barsIDB'
import { setViewShowExtended } from '../../utils/viewSession'
import { _resetExtHours } from '../deviceStore/extHours'
import { __resetChartSpeedForTests } from '../../lib/chartSpeed'
import { isRthBar } from '../../components/chart/barTime'
import { __setPressDeviceRegularForTests, __setPressDeviceSavedForTests, __setPressDeviceSpanForTests } from '../../components/chart/pressSwitch'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const SYM = 'THIN', KILL = 'uct_chart_speed', FIRST = ['copy', 'saved']
const NYE = '2026-12-31', WED = '2026-12-30', TUE = '2026-12-29', MON = '2027-01-04', DAYS = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-28', TUE, WED, NYE]
const dayT = (iso) => Date.parse(`${iso}T00:00:00Z`) / 1000, isoOf = (t) => new Date(t * 1000).toISOString().slice(0, 10)
/** The visit, ten minutes after the last close of the year; last night's build; the build's as-of day, stamped. */
const VISIT = et(NYE, 20, 10), BUILT = et('2027-01-01', 3), NIGHT = dayT('2027-01-01')
/** Nobody trades from 05:00 to 07:30 and from 15:20 to 19:00. */
const QUIET = [[5, 0, 7, 30], [15, 20, 19, 0]]
const day = (iso) => steady(et(iso, 4), et(iso, 19, 59)).filter(([t]) => !QUIET.some(([a, b, c, d]) => t >= et(iso, a, b) && t < et(iso, c, d)))
const TRADES = [...DAYS, MON].flatMap(day), before = (trades, at) => trades.filter(([t]) => t < at)

/** The charts: `tf`, `ext` (extended hours: the device's copy holds both sessions), and three candles of the saved answer: with other values than the
 *  server's now, dropped by the server since, and one that it lacks. */
const at3 = (a, b, c) => ({ other: a, gone: b, lacks: c })
const CHARTS = {
  '5m': { tf: '5', ...at3(et(WED, 10), et(WED, 15, 50), et(NYE, 11)) }, '15m': { tf: '15', ...at3(et(WED, 10), et(WED, 15, 45), et(NYE, 11)) }, '30m': { tf: '30', ...at3(et(WED, 10), et(WED, 15, 30), et(NYE, 11)) },
  '1h': { tf: '60', ...at3(et(WED, 10, 30), et(WED, 15, 30), et(NYE, 11, 30)) }, D: { tf: 'D', ...at3(dayT(WED), dayT('2026-12-24'), dayT(TUE)) },
  '5m extended': { tf: '5', ext: true, ...at3(et(WED, 8), et(WED, 17), et(NYE, 11)) }, '15m extended': { tf: '15', ext: true, ...at3(et(WED, 8), et(WED, 17), et(NYE, 11)) },
  '1h extended': { tf: '60', ext: true, ...at3(et(WED, 8), et(WED, 17), et(NYE, 11)) },
}
const grid = (c) => (c.tf === '60' && c.ext ? '60e' : c.tf)
const slotOf = (c) => (c.ext ? `e${c.tf}` : c.tf)
/** The rows of `trades` on chart `c`: of both sessions, or of regular hours alone (`rth`). Daily: one a day, of its regular session. */
function rowsFor(c, trades, rth) {
  if (c.tf !== 'D') return rowsOf(trades, grid(c), { rth: rth || (c.tf === '60' && !c.ext) })
  const by = new Map()
  for (const b of rowsOf(trades, '5', { rth: true })) { const k = dayT(isoOf(b.t - 5 * 3600)), d = by.get(k); by.set(k, d ? { ...d, h: Math.max(d.h, b.h), l: Math.min(d.l, b.l), c: b.c, v: d.v + b.v } : { ...b, t: k }) }
  return [...by.values()]
}
const end = (c, t) => (c.tf === 'D' ? t + 86400 : endOf(t, grid(c)))
/** The server's answer at `at`. `old`: as it was on the day of the visit, with the three candles; `by`: all its prices times this. */
function answerAt(c, at, { trades = TRADES, old = false, from = -Infinity, by = 1 } = {}) {
  let rows = rowsFor(c, before(trades, at), false).filter((b) => b.t >= from && end(c, b.t) <= at + (c.tf === 'D' ? 86400 : 0))
  if (old) rows = rows.filter((b) => b.t !== c.lacks && b.t !== c.gone).map((b) => (b.t === c.other ? { ...b, h: b.h + 0.5, v: b.v + 77 } : b)).concat(c.gone >= from ? { t: c.gone, o: 10, h: 10, l: 10, c: 10, v: 3 } : []).sort((a, b) => a.t - b.t)
  rows = rows.map((b) => ({ ...b, o: b.o * by, h: b.h * by, l: b.l * by, c: b.c * by, v: b.v / by }))
  const d = c.tf === 'D', regular = c.tf === '60' && !c.ext, hours = d ? 'plain' : regular ? 'rth-tv' : 'eth-clock'
  return { ticker: SYM, tf: c.tf, bars: d ? rows.map((b) => ({ ...b, t: isoOf(b.t) })) : rows, contract: 1, grid: hours, session: d ? null : regular ? 'rth' : 'eth', cache_key: `b1:${SYM}:${c.tf}:${hours}`, series_rev: at * 1000,
    history_rev: et(WED, 3) * 1000, verified_through: d ? null : at - 30, complete_through: d ? null : end(c, rows.at(-1).t), tail_status: 'verified', developing: null }
}
/** The device's copy of chart `c`: last night's pack, and today's minutes. */
function copyOf(c, at, { trades = TRADES, from = -Infinity, built = BUILT, until = Infinity, more = {} } = {}) {
  const night = c.ext ? et(NYE, 20) : NIGHT, through = Math.min(until, at < et(MON, c.ext ? 4 : 9, c.ext ? 0 : 30) ? night : Math.min(at - (at % 60), et(MON, 20)))
  const rows = rowsFor(c, before(trades, Math.min(through, at)), !c.ext).filter((b) => b.t >= from), last = rows.at(-1).t
  return { rows, n: rows.length, through, savedAt: through * 1000, ...(built == null ? null : { builtAt: built * 1000 }), formingT: end(c, last) > Math.max(at, through) ? last : null, lastT: last, ...(c.ext ? { eth: true } : null), ...more }
}

let fakeDb, open = []
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers() })
afterEach(() => {
  for (const s of open.splice(0)) s.dispose()
  vi.useRealTimers(); _resetExtHours(); setViewShowExtended(false); __setPressDeviceSavedForTests(null); __setPressDeviceRegularForTests(null); __setPressDeviceSpanForTests(null)
  document.cookie = `${KILL}=; Max-Age=0; path=/`; __resetChartSpeedForTests()
})

const plain = (bars, tf) => bars.map((b) => [normT(b.t, tf), b.o, b.h, b.l, b.c, b.v])
const later = (ms, v) => new Promise((resolve) => setTimeout(() => resolve(v()), ms))
/** `ms`: how long a read of the device and one of the IndexedDB take. A copy read once stays in the device's recent-read cache (`peek`). */
function shelf(c, { of = () => null, record = null, mem = () => null, device = true, ms = [3, 8] } = {}) {
  _resetExtHours({ on: !!c.ext, account: !!c.ext }); setViewShowExtended(!!c.ext)
  const key = keyOf({ sym: SYM, tf: c.tf, session: c.ext ? 'eth' : 'rth' }), request = vi.fn(() => new Promise(() => {})), read = { copy: false, saved: 0 }
  const store = createBarStore({
    request, device: device ? { peek: (s, slot) => (read.copy ? of(slot) : null), read: (s, slot) => later(ms[0], () => { const got = of(slot); if (got) read.copy = true; return got }) } : null, history: null,
    io: { memPeekEntry: mem, idbGet: (s, t) => later(ms[1], () => { read.saved++; return t === parseKey(key).cacheTf ? record : null }), idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  open.push(store)
  const send = (type, payload, event) => store.registry.dispatch(key, { type, key, gen: store.registry.getSnapshot(key).gen, ...(event ? { event: { sym: SYM, ...event } } : { payload: { sym: SYM, ...payload } }) })
  const all = () => { const s = store.peek(key); return s ? [...s.bars, ...(s.developing ? [s.developing] : [])] : [] }
  return { store, key, request, read, send, s: () => store.peek(key), bars: all, rows: () => plain(all(), c.tf), drawn: () => plain(all().filter((b) => c.tf === 'D' || c.ext || isRthBar(b.t)), c.tf) }
}
const SAVES = new Map()
/** What this browser saved on an earlier visit: the answer, taken by a store and written as the store writes it. */
function savedOf(c, { visit = VISIT, own = false, at = visit, ...o } = {}) {
  const id = JSON.stringify([c, visit, own, at, o, o.trades?.length])
  if (SAVES.has(id)) return SAVES.get(id)
  vi.setSystemTime(visit * 1000)
  const h = shelf(c, { device: false })
  h.send(ACTION.REST_FULL, answerAt(c, visit, { old: true, ...o }))
  const s = h.s(), bars = toCacheRows(s)
  const record = { bars, lastT: bars.at(-1).t, savedAt: at == null ? null : at * 1000, meta: { ...encodeMeta(s), ...(own ? null : { serverStamped: true }) }, repairFromT: c.tf === 'D' ? null : _intradayGapStart(bars, grid(c)) }
  expect([record.meta.spans.length, record.meta.historyRev], 'NON-VACUITY: a saved answer, sealed but for the daily').toEqual([c.tf === 'D' ? 0 : 1, et(WED, 3) * 1000])
  SAVES.set(id, record)
  return record
}
const switchTo = (on) => {
  __setPressDeviceSavedForTests(on === 'killed' ? true : on)
  document.cookie = on === 'killed' ? `${KILL}=0; path=/` : `${KILL}=; Max-Age=0; path=/`
  __resetChartSpeedForTests()
}
/** A name typed on chart `c`: the device's copy (`copy` null: none) and the saved answer are both read, `first` first, and land in the page before Enter.
 *  `again`: once more, as the chart subscribes, from the page's memory (`mem`) or from the disk. */
async function typed(c, { at, first = 'copy', saved = savedOf(c), copy = copyOf(c, at), on = true, mem = false, live = null, device = true }) {
  vi.setSystemTime(at * 1000); switchTo(on)
  let inMemory = false, now = copy
  const h = shelf(c, { record: saved, device, of: (slot) => (slot === slotOf(c) ? now : null), mem: () => (inMemory ? saved : null), ms: first === 'copy' ? [3, 8] : [12, 3] })
  const pf = createPrefetch({ store: h.store, tickerMeta: () => {}, extended: () => !!c.ext })
  pf.deviceWarm(SYM, c.tf, { showExtended: !!c.ext })
  await vi.advanceTimersByTimeAsync(5)
  if (copy && device) expect([h.s().source, h.read.copy, h.read.saved], 'NON-VACUITY: the first of the two is in').toEqual(first === 'copy' ? ['device', true, 0] : ['idb', false, 1])
  if (live) h.send(ACTION.PUSH_BAR, live)
  await vi.advanceTimersByTimeAsync(150)
  expect([h.read.copy, h.read.saved > 0], 'NON-VACUITY: both were read').toEqual([!!copy && device, true])
  return { ...h, pf, again: async () => { inMemory = mem; const done = h.store.persist.hydrate(h.key); await vi.advanceTimersByTimeAsync(150); await done }, copy: copy && plain(copy.rows, c.tf), stamp: copy?.savedAt, shows: () => pf.peekDisplayable(SYM, c.tf, { showExtended: !!c.ext }),
    /** The device's copy moves on to `next`, and the page takes it (true: the entry moved). */
    move: async (next) => { now = next; const moved = await h.store.persist.refreshDevice(h.key, { urgent: true }); await vi.advanceTimersByTimeAsync(20); return moved },
    /** (daily) the saved time the chart's gate judges the copy by, and whether it refuses it. */
    gate: () => [h.store.persist.savedAtOf(h.key), pf.dailyCopyRefused(SYM, c.tf)] }
}

const SAT = et('2027-01-02', 12), OPEN = et(MON, 11, 2, 20)
const MOMENTS = [["New Year's Day, 09:44", et('2027-01-01', 9, 44)], ['the Saturday, 12:00', SAT], ['the Monday, 03:30', et(MON, 3, 30)], ['09:42', et(MON, 9, 42, 20)], ['11:02', OPEN],
  ['17:30', et(MON, 17, 30, 20)], ['the evening, 21:00', et(MON, 21)]]
describe.each(Object.keys(CHARTS))('A1 %s', (name) => {
  const c = CHARTS[name]
  it.each(MOMENTS)('%s', async (_, at) => {
    let ran = 0
    for (const first of FIRST) for (const mem of [false, true]) for (const on of at === OPEN ? [true, false, 'killed'] : [true, false]) {
      const h = await typed(c, { at, first, mem, on }), say = `${first} first, ${mem ? 'memory' : 'disk'}, ${on}`
      const was = new Map(h.copy.map((b) => [b[0], b])), old = plain(savedOf(c).bars, c.tf)
      expect([old.find((b) => b[0] === c.other)[5] - was.get(c.other)[5], was.has(c.gone), old.some((b) => b[0] === c.gone), was.has(c.lacks), old.some((b) => b[0] === c.lacks)], 'NON-VACUITY: the three candles').toEqual([77, false, true, true, false])
      if (on === true) expect([h.drawn(), h.shows()], `${say}: at the press`).toEqual([h.copy, true])
      const running = h.s().developing != null, gate = h.gate()
      await h.again()
      if (on === true) {
        expect([h.drawn(), h.shows()], `${say}: once more`).toEqual([h.copy, true])
        expect(h.request.mock.calls.length, say).toBe(0)
        if (c.tf === 'D') expect([gate, h.gate()], `${say}: the saved time`).toEqual([[h.stamp, false], [h.stamp, false]])
      } else if (running && mem) { ran++; expect(h.drawn(), `CONTROL ${say}`).not.toEqual(h.copy) }
    }
    expect(ran > 0, 'NON-VACUITY: a running candle in the session').toBe(at > et(MON, 9, 30) && at < et(MON, c.tf === 'D' ? 19 : 16))
  })
})

describe('A2 a name that did not trade on the last day, the daily chart on the Saturday', () => {
  const c = CHARTS.D, trades = TRADES.filter(([t]) => t < et(NYE, 4) || t > et(MON, 0))
  it.each(FIRST)('the %s first', async (first) => {
    for (const from of [dayT(DAYS[0]), dayT('2026-12-23')]) for (const mem of [false, true]) for (const on of [true, false]) {          // (the saved answer as old as the copy, and older)
      const h = await typed(c, { at: SAT, first, mem, on, saved: savedOf(c, { trades }), copy: copyOf(c, SAT, { trades, from, more: { dayOk: NYE, wholeFrom: from } }) })
      await h.again()
      const say = `${first} first, ${from}, ${mem}, ${on}`
      expect(h.s().bars.at(-1).t, say).toBe(dayT(WED))
      if (on) expect([h.s().deviceDayOk, h.pf.dailyCopyRefused(SYM, 'D'), h.drawn().filter((b) => b[0] >= from), h.drawn()[0][0]], say).toEqual([NYE, false, h.copy, dayT(DAYS[0])])
      else if (mem) expect([h.s().deviceDayOk ?? null, h.pf.dailyCopyRefused(SYM, 'D')], `CONTROL ${say}`).toEqual([null, true])
    }
  })
})

describe.each(Object.keys(CHARTS))('A3 the saved answer reaches further back: %s', (name) => {
  const c = CHARTS[name], from = c.tf === 'D' ? dayT(WED) : et(WED, c.ext ? 4 : 9, c.ext ? 0 : 30), first0 = plain(savedOf0(c), c.tf)
  it.each([['the Saturday', SAT], ['11:02', OPEN]])('%s', async (_, at) => {
    const entries = []
    for (const first of FIRST) for (const mem of [false, true]) {
      const h = await typed(c, { at, first, mem, copy: copyOf(c, at, { from }) }), say = `${first} first, ${mem}`
      await h.again()
      const older = h.rows().filter((b) => b[0] < h.copy[0][0]), s = h.s()
      expect(older, say).toEqual(first0.filter((b) => b[0] < h.copy[0][0]))
      expect(h.drawn().filter((b) => b[0] >= h.copy[0][0]), say).toEqual(h.copy)
      if (c.tf !== 'D') {
        expect(s.sealedSpans.map(([a, b]) => [a, b]), `${say}: the seals`).toEqual([[first0[0][0], h.copy[0][0]]])
        expect((deltaStartFor(s) ?? 0) <= h.copy[0][0], `${say}: the next request asks for all of the copy's span`).toBe(true)
      }
      entries.push(JSON.stringify([h.rows(), s.cacheKey, s.historyRev, s.seriesRev, s.sealedSpans, s.localHoleFrom ?? null, s.deviceFrom, s.deviceUntil]))
    }
    expect(new Set(entries).size, 'one entry, whatever came first').toBe(1)
    const off = await typed(c, { at: OPEN, mem: true, copy: copyOf(c, OPEN, { from }), on: false })
    await off.again()
    expect(off.drawn().filter((b) => b[0] >= off.copy[0][0]), 'CONTROL').not.toEqual(off.copy)
  })
})
/** (the saved answer's rows, for a list made before the tests run) */
function savedOf0(c) { return answerAt(c, VISIT, { old: true }).bars }

it('A3 ...and so stays what it holds after the copy\'s stamp', async () => {
  const c = CHARTS['5m extended'], evening = (rows) => rows.filter((b) => b[0] >= et(NYE, 16) && b[0] < et(MON, 0))
  for (const first of FIRST) {
    const h = await typed(c, { at: SAT, first, copy: copyOf(c, SAT, { until: et(NYE, 16) }) })
    expect(evening(h.rows()), first).toEqual(evening(plain(savedOf(c).bars, '5')))
    expect(evening(h.rows()).length > 10, 'NON-VACUITY').toBe(true)
  }
})

describe('A4 as it was, entry for entry', () => {
  const same = async (c, o) => {
    const say = []
    for (const on of [true, false]) { const h = await typed(c, { mem: true, ...o, on }); await h.again(); say.push(JSON.stringify([h.s(), h.shows(), h.store.persist.savedAtOf(h.key)])) }
    return say[0] === say[1]
  }
  const MIN = 60
  it.each(Object.keys(CHARTS).filter((n) => !/^(15m|30m)$/.test(n)))('the time of the save and of the build (%s)', async (name) => {
    const c = CHARTS[name]
    for (const first of FIRST) {
      const t = async (o, more) => same(c, { at: OPEN, first, saved: savedOf(c, o), ...more })
      // (the saved one first: the copy takes its place at once, and the second landing is what the switch is about)
      expect([await t({ at: BUILT + 10 * MIN }), await t({ at: null }), await t({}, { copy: copyOf(c, OPEN, { built: null }) }), await t({ at: BUILT - 4 * MIN }), await t({ at: BUILT - 59 * MIN, own: true })], first).toEqual([true, true, true, true, true])
      expect([await t({}), await t({ at: BUILT - 6 * MIN }), await t({ at: BUILT - 61 * MIN, own: true })], `CONTROL ${first}`).toEqual([false, false, false])
    }
  })
  it.each(['5m', '1h', 'D', '5m extended'])('a copy that names no span: its own switch off (%s)', async (name) => {
    const c = CHARTS[name]
    for (const off of [false, true]) {
      if (off) (c.ext ? __setPressDeviceSpanForTests : __setPressDeviceRegularForTests)(false)
      for (const first of FIRST) expect(await same(c, { at: OPEN, first }), `${off ? '' : 'CONTROL '}${first}`).toBe(off)
    }
  })
  it.each(['5m', '1h', 'D', '5m extended'])('an entry the server has answered; a saved answer on another price basis (%s)', async (name) => {
    const c = CHARTS[name]
    const saved = savedOf(c)
    for (const on of [true, false]) {
      vi.setSystemTime(OPEN * 1000); switchTo(on)
      const h = shelf(c)
      h.send(ACTION.REST_FULL, answerAt(c, OPEN, { from: c.tf === 'D' ? dayT(TUE) : et(TUE, 4) }))
      const n = h.bars().length
      h.send(ACTION.MEM_HIT, { ...decodeEntry(h.key, saved), before_build: true })
      expect(h.bars().length > n, String(on)).toBe(true)
    }
    for (const first of FIRST) expect(await same(c, { at: OPEN, first, saved: savedOf(c, { by: 2 }) }), first).toBe(true)
  })
})

describe('A5 a saved answer with no candle in common with the copy', () => {
  it.each(['5m', '1h', 'D', '5m extended'])('%s', async (name) => {
    const c = CHARTS[name], trades = before(TRADES, et(TUE, 0)), from = c.tf === 'D' ? dayT(WED) : et(WED, 4)
    for (const on of [true, false]) {
      const h = await typed(c, { at: OPEN, on, mem: true, saved: savedOf({ ...c, lacks: 0, gone: c.tf === 'D' ? dayT('2026-12-24') : et('2026-12-28', 15, 30), other: 0 }, { trades }), copy: copyOf(c, OPEN, { from }) })
      await h.again()
      if (on) expect(h.drawn()).toEqual(h.copy)
      else expect(h.drawn().some((b) => b[0] < from), 'CONTROL: the older one is there').toBe(true)
    }
  })
})

describe('A6', () => {
  it('a candle of this page\'s live feed stays', async () => {
    const c = CHARTS['5m'], t = et(WED, 15, 50)
    for (const mem of [false, true]) {
      const h = await typed(c, { at: et('2027-01-01', 9, 44), mem, live: { bar: { t: t * 1000, o: 10, h: 10.2, l: 9.9, c: 10.1, v: 500 }, rev: VISIT * 1000, final: true } })
      await h.again()
      expect(h.s().bars.find((b) => b.t === t), String(mem)).toMatchObject({ v: 500, src: 'final' })
    }
  })
  it.each(Object.keys(CHARTS))('no copy on the device, or no device store: the saved answer as before (%s)', async (name) => {
    const c = CHARTS[name]
    for (const device of [true, false]) for (const mem of [false, true]) {
      const said = []
      for (const on of [true, false]) {
        const h = await typed(c, { at: OPEN, copy: null, on, mem, device })
        await h.again()
        expect(h.rows(), 'NON-VACUITY').toEqual(plain(savedOf(c).bars, c.tf))
        said.push(JSON.stringify([h.s(), h.shows()]))
      }
      expect(said[0], `${device} ${mem}`).toBe(said[1])
    }
  })
})

describe('A7 the daily chart: a newer copy beside a running candle', () => {
  const c = CHARTS.D, today = dayT(MON), later = et(MON, 11, 6, 20), M = (s) => et(MON, 11, 0) + s
  const live = (b, s) => ({ t: today, ...b, v: b.v ?? 90000, rev: M(s) * 1000 + 30 })
  it.each(FIRST)('after the saved answer brought nothing (the %s first)', async (first) => {
    for (const [what, act, want] of [
      // the copy's last minute ends at 11:06:00
      ['a live price before the copy\'s last minute', (h) => h.send(ACTION.TICK_FALLBACK, null, { price: 10.5, ts: M(190) * 1000 }), (d) => ({ h: 10.5, l: d.l, c: d.c, v: d.v })],
      ['a live price after it', (h) => h.send(ACTION.TICK_FALLBACK, null, { price: 9.9, ts: M(365) * 1000 }), (d) => ({ h: d.h, l: 9.9, c: 9.9, v: d.v })],
      ['a candle of the live feed after it', (h) => h.send(ACTION.PUSH_BAR, null, live({ o: 10, h: 10.6, l: 9.8, c: 10.55 }, 366)), () => ({ h: 10.6, l: 9.8, c: 10.55, v: 90000 })],
      ['one before it', (h) => h.send(ACTION.PUSH_BAR, null, live({ o: 10, h: 10.3, l: 10, c: 10.3, v: 4000 }, 190)), (d) => ({ h: d.h, l: d.l, c: d.c, v: d.v })],
    ]) {
      const h = await typed(c, { at: OPEN, first, mem: true })
      await h.again()
      expect([h.s().source, h.s().developing?.t], `NON-VACUITY ${what}`).toEqual(['device', today])
      const closed = h.rows().slice(0, -1)
      vi.setSystemTime(later * 1000)
      act(h)
      const was = h.s().developing, next = copyOf(c, later), d = next.rows.at(-1)
      expect(d.v > copyOf(c, OPEN).rows.at(-1).v, 'NON-VACUITY: minutes later').toBe(true)
      expect(await h.move(next), what).toBe(true)
      const now = h.s().developing
      expect({ t: now.t, h: now.h, l: now.l, c: now.c, v: now.v }, what).toEqual({ t: today, ...want(d) })
      expect([now.h >= was.h, now.l <= was.l], `${what}: never smaller`).toEqual([true, true])
      expect(h.rows().slice(0, -1), `${what}: no other candle`).toEqual(closed)
      expect([h.pf.dailyCopyRefused(SYM, 'D'), h.request.mock.calls.length], what).toEqual([false, 0])
    }
  })
  it('CONTROL: with the switch off the saved answer took the copy\'s name, and the newer copy is refused', async () => {
    const h = await typed(c, { at: OPEN, mem: true, on: false })
    await h.again()
    vi.setSystemTime(later * 1000)
    expect([h.s().source === 'device', await h.move(copyOf(c, later))]).toEqual([false, false])
  })
})
