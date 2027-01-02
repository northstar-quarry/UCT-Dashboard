// THE DEVICE'S COPY OF REGULAR HOURS DECIDES ABOUT ITS OWN SPAN TOO (2027-01-02, `uct.press.deviceRegular`; reducer `withoutFileAlone`). The nightly
// files write 5m, 1h and daily rows of every name from the worker's store: some with other values than the server serves, some that nobody else has.
// They land on the copy when they are read from the disk, and once more from the page's memory as the chart subscribes. With a running candle the
// copy is not joined again after that: the file's candles stood in the picture until the server's answer changed them back. Through the real store,
// persist and the switch's own count (prefetch), over a fake device and an IndexedDB record; prices are synthetic.
//   R1 5m, 1h and daily, at seven moments, whichever landed first, from the disk and from memory: the entry's regular candles are the copy's, at the
//      press and after the second landing, and nothing is asked. CONTROL: with the switch off, and under the chart-speed kill, the file's values
//      are there under a running candle
//   R2 a candle that only the file has, after the last regular trade of a closed day: the copy joins at the first look. CONTROL: refused
//   R3 what stays as it was: the file's pre- and post-market rows, and the device mark of the copy's rows; a candle below the copy's first one,
//      after its stamp or build, of the lake, of the live feed, of a saved answer; a 15m chart
//   R4 a daily copy the build vouches for keeps that word when the file lands (it was taken away); one that starts later than the file keeps its saved
//      time, by which the chart's daily gate judges today's candle (R1: so does every daily copy; CONTROL: it became the file's, and the gate refused)
//   R5 a name without a copy on the device, and a browser without the device's store, draw the file as before, field for field
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf, ACTION } from './types'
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
import { __setPressDeviceRegularForTests, __setPressDeviceSavedForTests } from '../../components/chart/pressSwitch'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const SYM = 'THIN', KILL = 'uct_chart_speed', FIRST = ['copy', 'file'], TFS = ['5', '60', 'D']
const DAYS = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31'], NYE = '2026-12-31', WED = '2026-12-30', MON = '2027-01-04'
const CLOSE = et(NYE, 20), BUILT = et('2027-01-01', 3), dayT = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 1000
/** Nobody trades from 05:00 to 07:30, in the five minutes after noon, and from 15:20 on. On December 29 nobody trades before the open. */
const QUIET = [[5, 0, 7, 30], [12, 0, 12, 5], [15, 20, 19, 0]]
const day = (iso) => steady(et(iso, iso === '2026-12-29' ? 9.5 : 4), et(iso, 19, 59)).filter(([t]) => !QUIET.some(([a, b, c, d]) => t >= et(iso, a, b) && t < et(iso, c, d)))
const TRADES = [...DAYS, MON].flatMap(day), until = (at) => TRADES.filter(([t]) => t < at)
/** The rows of `trades` on `tf`: of regular hours alone (`rth`), or of all. Daily: one row a day, of regular hours. */
function rowsFor(trades, tf, rth) {
  if (tf !== 'D') return rowsOf(trades, tf, { rth })
  const by = new Map()
  for (const b of rowsOf(trades, '5', { rth: true })) { const k = dayT(new Date((b.t - 5 * 3600) * 1000).toISOString().slice(0, 10)), d = by.get(k); by.set(k, d ? { ...d, h: Math.max(d.h, b.h), l: Math.min(d.l, b.l), c: b.c, v: d.v + b.v } : { ...b, t: k }) }
  return [...by.values()]
}
/** A candle that both have, with other values in the file; and, intraday, two that only the file has: in the day session, after the last trade. */
const OTHER = { 5: et(WED, 10), 60: et(WED, 10, 30), D: dayT(WED) }, ODD = { 5: [et(NYE, 12), et(NYE, 15, 50)], 60: [et(NYE, 15, 30)], D: [] }
const fileOf = (tf, { odd = ODD[tf], from = -Infinity } = {}) => [...rowsFor(until(CLOSE), tf, false).filter((b) => b.t >= from && !odd.includes(b.t)).map((b) => (b.t === OTHER[tf] ? { ...b, h: b.h + 0.5, v: b.v + 77 } : b)),
  ...odd.map((t) => ({ t, o: 10, h: 10, l: 10, c: 10, v: 0 }))].sort((a, b) => a.t - b.t).map((b) => (tf === 'D' ? { ...b, t: new Date(b.t * 1000).toISOString().slice(0, 10) } : b))
const end = (t, tf) => (tf === 'D' ? t + 86400 : endOf(t, tf))
/** The device's copy of regular hours of all that traded before `at`: last night's pack, and today's minutes. `lacks`: candles it has none of. */
const copyOf = (at, tf, { from = -Infinity, built = BUILT, more = {} } = {}) => {
  const through = at < et(MON, 9, 30) ? dayT('2027-01-01') : Math.min(at - (at % 60), et(MON, 20))
  const rows = rowsFor(until(Math.min(through, at)), tf, true).filter((b) => b.t >= from && !ODD[tf].includes(b.t)), last = rows.at(-1).t
  return { rows, n: rows.length, through, savedAt: through * 1000, builtAt: built * 1000, formingT: end(last, tf) > Math.max(at, through) ? last : null, lastT: last, ...more }
}

let fakeDb, open = []
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); _resetExtHours({ on: false, account: false }); setViewShowExtended(false) })
afterEach(() => {
  for (const s of open.splice(0)) s.dispose()
  vi.useRealTimers(); _resetExtHours(); __setPressDeviceRegularForTests(null); __setPressDeviceSavedForTests(null)
  document.cookie = `${KILL}=; Max-Age=0; path=/`; __resetChartSpeedForTests()
})

const plain = (bars, tf) => bars.map((b) => [normT(b.t, tf), b.o, b.h, b.l, b.c, b.v])
function shelf(tf, { of = () => null, record = null, mem = () => null, device = true } = {}) {
  const key = keyOf({ sym: SYM, tf, session: 'rth' }), request = vi.fn(() => new Promise(() => {}))
  const store = createBarStore({
    request, device: device ? { peek: (s, slot) => of(slot), read: async (s, slot) => of(slot) } : null, history: null,
    io: { memPeekEntry: mem, idbGet: async (s, t) => (t === tf ? record : null), idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  open.push(store)
  const send = (type, payload) => store.registry.dispatch(key, { type, key, gen: store.registry.getSnapshot(key).gen, payload: { sym: SYM, ...payload } })
  const all = () => { const s = store.peek(key); return s ? [...s.bars, ...(s.developing ? [s.developing] : [])] : [] }
  return { store, key, request, send, s: () => store.peek(key), bars: all, rows: () => plain(all(), tf), drawn: () => plain(all().filter((b) => tf === 'D' || isRthBar(b.t)), tf),
    has: (ts) => ts.filter((t) => all().some((b) => b.t === t)) }
}
const switchTo = (on) => {
  __setPressDeviceRegularForTests(on === 'killed' ? true : on)
  document.cookie = on === 'killed' ? `${KILL}=0; path=/` : `${KILL}=; Max-Age=0; path=/`
  __resetChartSpeedForTests()
}
/** A name typed on a chart of regular hours: the device's copy (`copy` null: none) and the file's rows both land in the page before Enter. */
async function typed(tf, { at, first = 'copy', saved = fileOf(tf), copy = copyOf(at, tf), on = true, mem = false, live = null, device = true }) {
  vi.setSystemTime(at * 1000); switchTo(on)
  const record = { bars: saved, lastT: saved.at(-1).t, savedAt: et(NYE, 23) * 1000, meta: null, repairFromT: tf === 'D' ? null : _intradayGapStart(saved, tf) }
  let there = first === 'copy', inMemory = false
  const h = shelf(tf, { record, device, of: (slot) => (there && slot === tf ? copy : null), mem: () => (inMemory ? record : null) })
  const pf = createPrefetch({ store: h.store, tickerMeta: () => {}, extended: () => false })
  const warm = async () => { pf.deviceWarm(SYM, tf, { showExtended: false }); await vi.advanceTimersByTimeAsync(20) }
  const hydrate = async () => { await h.store.persist.hydrate(h.key); await vi.advanceTimersByTimeAsync(100) }
  if (there) await warm()
  if (live) h.send(ACTION.PUSH_BAR, live)
  await hydrate()
  if (!there) { there = true; await warm() }
  return { ...h, pf, again: async () => { inMemory = mem; await hydrate() }, copy: copy && plain(copy.rows, tf), stamp: copy?.savedAt, shows: () => pf.peekDisplayable(SYM, tf, { showExtended: false }),
    /** (daily) the saved time the chart's gate judges the copy by, and whether it refuses it. */
    gate: () => [h.store.persist.savedAtOf(h.key), pf.dailyCopyRefused(SYM, tf)] }
}

const MOMENTS = [["New Year's Day, 09:44", et('2027-01-01', 9, 44)], ['the Saturday, 12:00', et('2027-01-02', 12)], ['the Monday, 03:30', et(MON, 3, 30)], ['09:42', et(MON, 9, 42, 20)], ['11:02', et(MON, 11, 2, 20)],
  ['17:30', et(MON, 17, 30, 20)], ['the evening, 21:00', et(MON, 21)]]
describe.each(TFS)('R1 %s', (tf) => {
  it.each(MOMENTS)('%s', async (_, at) => {
    let ran = 0
    for (const first of FIRST) for (const mem of [false, true]) for (const on of [true, false, 'killed']) {
      const h = await typed(tf, { at, first, mem, on }), say = `${first} first, ${mem ? 'memory' : 'disk'}, ${on}`
      expect(h.copy.length > 5 && h.shows(), say).toBe(true)
      if (on === true) expect(h.drawn(), `${say}: at the press`).toEqual(h.copy)
      const running = h.s().developing != null, gate = h.gate()
      await h.again()
      if (tf === 'D' && on === true) expect([gate[0], h.gate()], `${say}: the saved time`).toEqual([h.stamp, gate])
      if (tf === 'D' && on !== true && running && mem) expect(h.gate(), `CONTROL ${say}: the saved time`).toEqual([et(NYE, 23) * 1000, true])
      if (on === true) {
        expect([h.drawn(), h.shows()], `${say}: once more`).toEqual([h.copy, true])
        expect(h.request.mock.calls.length, say).toBe(0)
      } else if (running && mem) { ran++; expect(h.drawn(), `CONTROL ${say}`).not.toEqual(h.copy) }
    }
    expect(ran > 0, 'NON-VACUITY: a running candle in the session').toBe(at > et(MON, 9, 30) && at < et(MON, tf === 'D' ? 19 : 16))
  })
})

describe('R2 a closed day, the file first, its newest regular candle after the last trade', () => {
  it.each(['5', '60'])('%s', async (tf) => {
    for (const on of [true, false]) {
      const h = await typed(tf, { at: et('2027-01-02', 12), first: 'file', on })
      expect(h.s().source, String(on)).toBe(on ? 'device' : 'idb')
      if (on) expect([h.drawn(), h.shows()]).toEqual([h.copy, true])
    }
  })
})

describe('R3 what stays as it was', () => {
  const at = et(MON, 11, 2, 20), outside = (bars, tf) => plain(bars.filter((b) => tf !== 'D' && !isRthBar(b.t)), tf)
  it.each(['5', '60'])('the file\'s pre- and post-market rows, and the device mark (%s)', async (tf) => {
    for (const first of FIRST) for (const mem of [false, true]) {
      const was = []
      for (const on of [false, true]) {
        const h = await typed(tf, { at, first, mem, on })
        await h.again()
        was.push([outside(h.bars(), tf), h.s().bars.filter((b) => b.dv === true && !ODD[tf].includes(b.t)).map((b) => b.t)])
      }
      expect(was[1], `${first} first, ${mem}`).toEqual(was[0])
      expect(was[1][0], 'NON-VACUITY').toEqual(outside(fileOf(tf), tf))
    }
  })
  it.each(['5', '60'])('a candle below the copy\'s first one (%s)', async (tf) => {
    for (const first of FIRST) {
      const h = await typed(tf, { at, first, copy: copyOf(at, tf, { from: et(NYE, 9, 30) }), mem: true })
      await h.again()
      const file = plain(fileOf(tf), tf).filter((b) => b[0] < et(NYE, 9, 30))
      expect(h.rows().filter((b) => b[0] < et(NYE, 9, 30)), first).toEqual(file)
    }
  })
  const one = (tf, b) => ({ bar: { ...b, t: b.t * 1000 }, rev: et(NYE, 23) * 1000, final: true })
  it('one of this page\'s live feed', async () => {
    const t = ODD[5][0], h = await typed('5', { at: et('2027-01-01', 9, 44), first: 'copy', live: one('5', { t, o: 10, h: 10.2, l: 9.9, c: 10.1, v: 500 }) })
    expect([h.has([t]), h.s().bars.find((b) => b.t === t)?.src]).toEqual([[t], 'final'])
  })
  it('one that the lake holds', () => {
    const sat = et('2027-01-02', 12), t = ODD[5][0], c = copyOf(sat, '5'), row = () => h.s().bars.find((b) => b.t === t)
    vi.setSystemTime(sat * 1000)
    const h = shelf('5')
    h.send(ACTION.LAKE_HIT, { bars: rowsFor(until(CLOSE), '5', false).concat({ t, o: 10, h: 10, l: 10, c: 10, v: 3 }).sort((a, b) => a.t - b.t) })
    h.send(ACTION.DEVICE_HIT, { bars: c.rows, own_span: true, through: c.through, built_at: c.builtAt })
    expect(row()).toMatchObject({ v: 3, lk: true })
    h.send(ACTION.MEM_HIT, { bars: fileOf('5') })
    expect(row()).toMatchObject({ v: 3, lk: true })
  })
  const reduced = (tf, device, file, order) => {
    vi.setSystemTime(et('2027-01-02', 12) * 1000)
    const h = shelf(tf), c = copyOf(et('2027-01-02', 12), tf)
    const acts = [[ACTION.DEVICE_HIT, { bars: c.rows, own_span: true, through: c.through, built_at: c.builtAt, ...device }], [ACTION.IDB_HIT, { bars: fileOf(tf), ...file }]]
    for (const [type, payload] of order === 'copy' ? acts : acts.reverse()) h.send(type, payload)
    const v = (t) => h.s().bars.find((b) => b.t === t)?.v, mine = c.rows.find((b) => b.t === OTHER[tf]).v
    return [h.has(ODD[tf]).length, v(OTHER[tf]) - mine]
  }
  it.each(TFS)('at the reducer, %s: the file on the copy, and the copy on the file', (tf) => {
    const n = ODD[tf].length
    for (const [name, device, file, copyFirst, fileFirst] of [
      ['CONTROL', {}, {}, [0, 0], [0, 0]], ['not asked', { own_span: undefined }, {}, [n, 77], [n, 0]], ['no build', { built_at: undefined }, {}, [n, 77], [n, 0]], ['no stamp', { through: null }, {}, [n, 77], [n, 0]],
      ['the span ends before them', { built_at: et(WED, 4) * 1000 }, {}, [n, 77], [n, 0]],
      ...[['cache_key', `b1:THIN:${tf}:x`], ['history_rev', (BUILT + 3600) * 1000], ['series_rev', 9000], ['adj_basis', 'a1']].map(([k, v]) => [`a saved answer's ${k}`, {}, { [k]: v }, [n, 77], [n, null]]),
    ]) {
      expect(reduced(tf, device, file, 'copy'), name).toEqual(copyFirst)
      const [odd, by] = reduced(tf, device, file, 'file')
      expect(fileFirst[1] === null ? [odd] : [odd, by], `${name}, the other order`).toEqual(fileFirst[1] === null ? [fileFirst[0]] : fileFirst)
    }
  })
  it('a 15m chart: no nightly file is written for it, the copy says nothing (but to an older saved answer: store.deviceSaved.test.js, its switch off here)', async () => {
    vi.setSystemTime(at * 1000); switchTo(true); __setPressDeviceSavedForTests(false)
    const c = { rows: rowsOf(until(et(MON, 11)), '15', { rth: true }), through: et(MON, 11), savedAt: et(MON, 11) * 1000, builtAt: BUILT * 1000, formingT: null }
    const h = shelf('15', { of: (slot) => (slot === '15' ? { ...c, n: c.rows.length } : null) })
    createPrefetch({ store: h.store, tickerMeta: () => {}, extended: () => false }).deviceWarm(SYM, '15', { showExtended: false }); await vi.advanceTimersByTimeAsync(20)
    expect([h.s().source, h.s().deviceUntil ?? null]).toEqual(['device', null])
  })
})

it('R4 a daily copy that the build vouches for keeps that word when the file lands', async () => {
  const at = et('2027-01-02', 12)
  for (const on of [true, false]) {
    const h = shelf('D'), c = copyOf(at, 'D')
    vi.setSystemTime(at * 1000)
    h.send(ACTION.DEVICE_HIT, { bars: c.rows, through: c.through, built_at: c.builtAt, day_ok: NYE, ...(on ? { own_span: true } : null) })
    expect(h.s().deviceDayOk, 'NON-VACUITY').toBe(NYE)
    h.send(ACTION.MEM_HIT, { bars: fileOf('D') })
    expect(h.s().deviceDayOk ?? null, String(on)).toBe(on ? NYE : null)
  }
})

it('R4 ...and one that starts later than the file: the file\'s older days stay, the newest candle and the saved time are the copy\'s', async () => {
  for (const first of FIRST) for (const mem of [false, true]) {
    const h = await typed('D', { at: et(MON, 11, 2, 20), first, mem, copy: copyOf(et(MON, 11, 2, 20), 'D', { from: dayT('2026-12-29') }) }), gate = h.gate()
    await h.again()
    expect(h.drawn(), `${first} first, ${mem}`).toEqual([...plain(fileOf('D'), 'D').filter((b) => b[0] < dayT('2026-12-29')), ...h.copy])
    expect([gate, h.gate()]).toEqual([[h.stamp, false], [h.stamp, false]])
  }
})

it('R4 CONTROL: a file that ends a day after the copy gives the key its newest candle, and its saved time', async () => {
  const at = et('2027-01-02', 12), c = copyOf(at, 'D'), copy = { ...c, rows: c.rows.slice(0, -1), n: c.n - 1, through: dayT(NYE), savedAt: dayT(NYE) * 1000, builtAt: et(NYE, 3) * 1000, lastT: dayT(WED) }
  for (const mem of [false, true]) {
    const h = await typed('D', { at, copy, mem })
    await h.again()
    expect([h.bars().at(-1).t, h.gate()[0]], String(mem)).toEqual([dayT(NYE), et(NYE, 23) * 1000])
  }
})

describe.each(TFS)('R5 no copy on the device, %s', (tf) => {
  it.each(MOMENTS)('%s: the file as before', async (_, at) => {
    const said = {}
    for (const device of [true, false]) for (const mem of [false, true]) for (const on of [true, false]) {
      const h = await typed(tf, { at, copy: null, on, mem, device })
      await h.again()
      expect(h.rows(), 'NON-VACUITY: the file is what there is').toEqual(plain(fileOf(tf), tf));
      (said[`${device} ${mem}`] ??= []).push(JSON.stringify([h.s(), h.shows()]))
    }
    for (const [k, [on, off]] of Object.entries(said)) expect(on, k).toBe(off)
  })
})
