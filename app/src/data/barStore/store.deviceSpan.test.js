// THE DEVICE'S COPY OF BOTH SESSIONS DECIDES ABOUT ITS OWN SPAN (2027-01-02, `uct.press.deviceSpan`; reducer `withoutFileAlone`). That copy is
// what the server answers an extended chart. The nightly file of all names' 5m rows, which every browser keeps too, is written from the
// worker's store: before 2026-12-11 that holds candles of a second vendor, most of them without a trade. Read while a name is typed, they
// joined the copy: such a candle was drawn until the answer took it away again, or it kept the chart waiting for that answer, since a copy
// that lacks a candle proves nothing (store.deviceWord W4). Of 306 names typed in the runs of those days 26 waited so, 20 of them for nothing
// else. Through the real store, persist and facade, over a fake device and a fake IndexedDB. All prices are synthetic.
//   N1 a stock with quiet hours, and a candle that only the file has (in such an hour, in the day session, after the name's last trade): at every
//      moment of the day, whichever landed first, it is shown with nothing asked and holds the copy's candles alone. CONTROL: with the
//      switch off, and under the server's kill, it waits
//   N2 a stock that trades all the time: it was shown with such a candle, which the answer then took away; now it never appears
//   N3 what stays: a candle below the copy's first one; one the lake holds; one of this page's live feed; every one on a regular-hours chart
//      whose own switch is off
//   N4 ...and, at the reducer: one that ended after the copy's stamp, or after its build, or where the copy names no build; those outside
//      regular hours where the copy is one of regular hours; any of a saved answer, whichever of the two lands on the other; and all of the file's once the copy's rows are gone
//   N5 a file at other prices: neither is drawn (`_disputes` is asked first)
//   N6 the file's rows read once more, from the disk or from memory, also after the lake joined: the candle does not come back
//   N7 a candle that both hold, with other values in the file: the copy's are drawn, also after the file's rows landed once more under a running
//      candle (the copy is not joined again then). CONTROL: with the switch off the file's are. After the copy's span the file's values land as before
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf, ACTION } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { et, steady, rowsOf, answerOf, endOf } from './testing/quietMarket'
import { memClear } from '../../utils/barsMemCache'
import { _intradayGapStart } from '../../utils/barsIDB'
import { setViewShowExtended } from '../../utils/viewSession'
import { _resetExtHours } from '../deviceStore/extHours'
import { __resetChartSpeedForTests } from '../../lib/chartSpeed'
import { __setPressDeviceRegularForTests, __setPressDeviceSpanForTests, __setPressDeviceWordForTests } from '../../components/chart/pressSwitch'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const SYM = 'THIN', KILL = 'uct_chart_speed', FIRST = ['copy', 'file']
const TUE = '2026-12-29', WED = '2026-12-30', NYE = '2026-12-31', MON = '2027-01-04'
/** Nobody trades from 05:00 to 07:30 and from 16:10 to 19:00, in the five minutes after noon, and after 19:30. */
const QUIET = [[5, 0, 7, 30], [16, 10, 19, 0], [12, 0, 12, 5], [19, 30, 20, 0]]
const day = (iso, quiet = QUIET) => steady(et(iso, 4), et(iso, 19, 59)).filter(([t]) => !quiet.some(([a, b, c, d]) => t >= et(iso, a, b) && t < et(iso, c, d)))
const NIGHT = [...day(TUE), ...day(WED), ...day(NYE)], TODAY = day(MON)
const CLOSE = et(NYE, 20), BUILT = et('2027-01-01', 3), NOON = et(NYE, 12)
/** Candles that only the file has: in a quiet hour, in the day session, after the last trade of the last day. */
const ODD = [et(WED, 6), NOON, et(NYE, 19, 45)]
const fileOf = (trades, more = ODD, by = 1) => [...rowsOf(trades, '5'), ...more.map((t) => ({ t, o: 10, h: 10, l: 10, c: 10, v: 0 }))]
  .sort((a, b) => a.t - b.t).map((b) => ({ t: b.t, o: b.o * by, h: b.h * by, l: b.l * by, c: b.c * by, v: b.v }))

let fakeDb, open = []
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); _resetExtHours({ on: true, account: true }); setViewShowExtended(true); __setPressDeviceWordForTests(true) })
afterEach(() => {
  for (const s of open.splice(0)) s.dispose()
  vi.useRealTimers(); _resetExtHours(); setViewShowExtended(false); __setPressDeviceWordForTests(null); __setPressDeviceSpanForTests(null); __setPressDeviceRegularForTests(null)
  document.cookie = `${KILL}=; Max-Age=0; path=/`; __resetChartSpeedForTests()
})

/** The device's copy of all that traded before `at`: last night's pack (built at `built`), and today's minutes. */
const copyOf = (at, { from = -Infinity, eth = true, built = BUILT, trades = [...NIGHT, ...TODAY] } = {}) => {
  const whole = at < et(MON, 4) ? CLOSE : Math.min(at - (at % 60), et(MON, 20))
  const rows = rowsOf(trades.filter(([t]) => t >= from && t < whole), '5', { rth: !eth }), last = rows.at(-1).t
  return { rows, n: rows.length, through: whole, savedAt: whole * 1000, builtAt: built * 1000, formingT: endOf(last, '5') > whole ? last : null, ...(eth ? { eth: true } : null) }
}
function shelf({ of = () => null, record = null, mem = () => null }) {
  const key = keyOf({ sym: SYM, tf: '5', session: 'eth' }), request = vi.fn(() => new Promise(() => {}))
  const store = createBarStore({
    request, device: { peek: (s, slot) => of(slot), read: async (s, slot) => of(slot) }, history: null,
    io: { memPeekEntry: mem, idbGet: async (s, t) => (t === '5' ? record : null), idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  open.push(store)
  const send = (type, payload) => store.registry.dispatch(key, { type, key, gen: store.registry.getSnapshot(key).gen, payload: { sym: SYM, ...payload } })
  const all = () => { const s = store.peek(key); return s ? [...s.bars, ...(s.developing ? [s.developing] : [])] : [] }
  const plain = (bars) => bars.map((b) => [b.t, b.o, b.h, b.l, b.c, b.v])
  return { store, key, request, send, plain, s: () => store.peek(key), rows: () => plain(all()), has: (ts) => ts.filter((t) => all().some((b) => b.t === t)) }
}
/** A name typed: the device's copy and the file's rows both land in the page before Enter. `first`: which one. */
async function typed({ at, first = 'copy', saved = fileOf(NIGHT), copy = copyOf(at), span = true, lake = null, live = null, mem = false }) {
  vi.setSystemTime(at * 1000)
  __setPressDeviceSpanForTests(span === 'killed' ? true : span)
  document.cookie = span === 'killed' ? `${KILL}=0; path=/` : `${KILL}=; Max-Age=0; path=/`
  __resetChartSpeedForTests()
  const showExtended = copy.eth === true, record = { bars: saved, lastT: saved.at(-1).t, savedAt: et(NYE, 23) * 1000, meta: null, repairFromT: _intradayGapStart(saved, '5') }
  let there = first === 'copy', inMemory = false
  const h = shelf({ record, of: (slot) => (there && slot === (copy.eth ? 'e5' : '5') ? copy : null), mem: () => (inMemory ? record : null) })
  const pf = createPrefetch({ store: h.store, tickerMeta: () => {}, extended: () => true })
  const warm = async () => { pf.deviceWarm(SYM, '5', { showExtended }); await vi.advanceTimersByTimeAsync(20) }
  const hydrate = async () => { await h.store.persist.hydrate(h.key); await vi.advanceTimersByTimeAsync(20) }
  if (lake) h.send(ACTION.LAKE_HIT, { bars: lake })
  if (there) await warm()
  if (live) h.send(ACTION.PUSH_BAR, live)
  await hydrate()
  if (!there) { there = true; await warm() }
  return { ...h, pf, again: async () => { inMemory = mem; await hydrate() }, copy: h.plain(copy.rows), shows: () => pf.peekDisplayable(SYM, '5', { showExtended }),
    why: () => pf.deviceHold(SYM, '5', { showExtended, peekOnly: true }) }
}

const MOMENTS = [["New Year's Day, 09:44", et('2027-01-01', 9, 44)], ['the Saturday, 12:00', et('2027-01-02', 12)], ['the Monday, 03:30', et(MON, 3, 30)], ['08:02', et(MON, 8, 2, 20)], ['11:02', et(MON, 11, 2, 20)],
  ['17:30', et(MON, 17, 30, 20)], ['the evening, 21:00', et(MON, 21)]]
describe.each(MOMENTS)('N1 %s', (_, at) => {
  it.each(FIRST)('the %s first: shown with the copy\'s candles alone, nothing asked', async (first) => {
    for (const more of [...ODD.map((t) => [t]), ODD]) {
      const got = {}
      for (const span of [true, false, 'killed']) {
        const h = await typed({ at, first, span, saved: fileOf(NIGHT, more) })
        got[span] = [h.shows(), h.request.mock.calls.length]
        if (span !== true) {
          if (at < et(MON, 4) && more.includes(ODD[2])) expect(h.s().source, 'CONTROL: ...a newer candle, the copy did not join').toBe('idb')
          continue
        }
        expect(h.why()).toBe(null)
        expect(h.rows()).toEqual(h.copy)
        expect(h.s(), 'NON-VACUITY: the copy is in the entry, no answer').toMatchObject({ source: 'device', deviceRows: true, deviceExt: true, restSeen: false })
      }
      expect(got, `${more}`).toEqual({ true: [true, 0], false: [false, 0], killed: [false, 0] })
    }
  })
})

describe('N2 a stock that trades all the time', () => {
  const quiet = [[12, 0, 12, 5]], night = [...day(TUE, quiet), ...day(WED, quiet), ...day(NYE, quiet)], trades = [...night, ...day(MON, quiet)], more = [et(WED, 12), NOON]
  it.each(FIRST)('a candle that the answer would take away never appears (the %s first)', async (first) => {
    const at = et(MON, 11, 2, 20), of = {}
    for (const span of [true, false]) {
      const h = await typed({ at, first, span, saved: fileOf(night, more), copy: copyOf(at, { trades }) })
      const shown = h.rows()
      of[span] = [h.shows(), h.has(more)]
      h.send(ACTION.REST_FULL, answerOf(SYM, trades, '5', at))
      expect([h.s().restSeen, h.has(more)], 'NON-VACUITY: answered, and the answer has none').toEqual([true, []])
      if (span) expect(h.rows(), 'the answer changes nothing').toEqual(shown)
    }
    expect(of.true).toEqual([true, []])
    if (first === 'file') expect(of.false, 'CONTROL: switched off it was drawn').toEqual([true, more])
  })
})

describe('N3 what stays as it was', () => {
  const at = et(MON, 11, 2, 20)
  it.each(FIRST)('a candle below the copy\'s first one (the %s first)', async (first) => {
    const h = await typed({ at, first, copy: copyOf(at, { from: et(NYE, 4) }) })
    expect(h.has(ODD)).toEqual([et(WED, 6)])
    expect([h.shows(), h.why()]).toEqual([false, 'ext-hours'])
  })
  it.each(FIRST)('one that the lake holds (the %s first)', async (first) => {
    const h = await typed({ at, first, saved: fileOf(NIGHT, [et(WED, 6)]), lake: fileOf(NIGHT, [NOON]) })
    expect(h.has([et(WED, 6), NOON])).toEqual([NOON])
    // (the file's rows add nothing to the copy and the lake's candle: shown, as without a file. The other way round the file's hole is asked about)
    expect([h.shows(), h.why()]).toEqual(first === 'copy' ? [true, null] : [false, 'ext-hours'])
  })
  it.each(FIRST)('one of this page\'s live feed (the %s first)', async (first) => {
    const t = et(MON, 10, 45), live = { bar: { t: t * 1000, o: 10, h: 10.2, l: 9.9, c: 10.1, v: 500 }, rev: at * 1000, final: true }
    const h = await typed({ at, first, live, copy: copyOf(at, { trades: [...NIGHT, ...TODAY.filter(([x]) => x < t || x >= t + 300)] }) })
    expect(h.has([...ODD, t])).toEqual([t])
    expect([h.shows(), h.why()]).toEqual([true, null])
  })
  it.each(FIRST)('...also where it is older than the copy\'s build (the %s first)', async (first) => {
    const live = { bar: { t: NOON * 1000, o: 10, h: 10.2, l: 9.9, c: 10.1, v: 500 }, rev: et(NYE, 12, 5) * 1000, final: true }
    const h = await typed({ at: et('2027-01-01', 9, 44), first, live, saved: fileOf(NIGHT, [ODD[0]]) })
    expect([h.has([ODD[0], NOON]), h.s().bars.find((b) => b.t === NOON)?.src]).toEqual([[NOON], 'final'])
    expect([h.shows(), h.why()]).toEqual([true, null])
  })
  it('every one on a regular-hours chart (its own switch, store.deviceRegular.test.js, off)', async () => {
    __setPressDeviceRegularForTests(false)
    const h = await typed({ at, first: 'file', copy: copyOf(at, { eth: false }) })
    expect(h.s(), 'NON-VACUITY: the copy of regular hours joined').toMatchObject({ source: 'device', deviceRows: true })
    expect(h.has(ODD)).toEqual(ODD)
  })
})

describe('N4 at the reducer', () => {
  const at = et('2027-01-02', 12), copy = copyOf(at), regular = copyOf(at, { eth: false }), gap = _intradayGapStart(fileOf(NIGHT), '5')
  const says = { bars: copy.rows, eth: true, gaps_known: true, own_span: true, through: CLOSE, built_at: BUILT * 1000 }
  const after = (...actions) => {
    vi.setSystemTime(at * 1000)
    const h = shelf({})
    for (const [type, payload] of actions) h.send(type, payload)
    return h
  }
  const file = (more) => [ACTION.IDB_HIT, { bars: fileOf(NIGHT), repair_from: gap, ...more }], device = (more) => [ACTION.DEVICE_HIT, { ...says, ...more }]
  /** What stays of the three, with the file's rows there first. */
  const joined = (f, d) => {
    const h = after(file(f), device(d))
    expect(h.s(), 'NON-VACUITY: joined').toMatchObject({ source: 'device', deviceRows: true })
    return h.has(ODD)
  }
  const CLAIMS = [['cache_key', 'b1:THIN:5:eth-clock'], ['history_rev', (BUILT + 3600) * 1000], ['series_rev', 9000], ['adj_basis', 'a1']]
  it('CONTROL: none stays, and none lands on the copy, by any of the three doors', () => {
    expect(joined()).toEqual([])
    for (const type of [ACTION.IDB_HIT, ACTION.MEM_HIT, ACTION.SEED_FROM_PACK]) {
      const h = after(device(), [type, file()[1]])
      expect([h.has(ODD), h.s().bars.length, h.s().source], type).toEqual([[], copy.rows.length, 'device'])
    }
  })
  it.each([['its stamp', { through: et(NYE, 12, 4) }, [NOON, ODD[2]]], ['its build', { built_at: et(NYE, 12, 4) * 1000 }, [NOON, ODD[2]]], ['the build it does not name', { built_at: undefined }, ODD],
    ['the stamp it does not name', { through: null }, ODD]])('one that ended after %s', (_, d, stays) => {
    expect(joined({}, d)).toEqual(stays)
    expect(after(device(d), file()).has(ODD), 'the other order').toEqual(stays)
  })
  it.each(CLAIMS)('any of a saved answer, by its %s', (field, value) => {
    expect(joined({ [field]: value })).toEqual(ODD)
    expect(after(device(), file({ [field]: value })).has(ODD), 'the other order').toEqual(ODD)
  })
  it.each([['a copy of regular hours leaves those outside them', { eth: undefined }, [ODD[0], ODD[2]]], ['any: not asked', { own_span: undefined }, ODD]])('%s', (_, d, stays) => {
    expect(joined({}, d)).toEqual(stays)
    expect(after(device(d), file()).has(ODD), 'the other order').toEqual(stays)
  })
  it('any, once a copy of regular hours has come after it', () => {
    expect(after(device(), [ACTION.DEVICE_HIT, { bars: regular.rows, through: CLOSE, built_at: BUILT * 1000 }], file()).has(ODD)).toEqual(ODD)
  })
  it('all of the file\'s rows, once the copy\'s are gone', () => {
    const h = after(device())
    h.store.registry.dispatch(h.key, { type: ACTION.INVALIDATE, key: h.key, reason: 'test' })
    expect([h.s().bars.length, h.s().deviceRows], 'NON-VACUITY').toEqual([0, false])
    h.send(...file())
    expect(h.rows().length).toBe(fileOf(NIGHT).length)
  })
})

it.each(FIRST)('N5 a file at other prices: neither is drawn (the %s first)', async (first) => {
  const h = await typed({ at: et(MON, 11, 2, 20), first, saved: fileOf(NIGHT, ODD, 8) })
  expect([h.s().priceDispute, h.s().bars.length, h.shows()]).toEqual([true, 0, false])
})

describe('N6 the file\'s rows once more', () => {
  const at = et(MON, 11, 2, 20), older = rowsOf([...day('2026-12-24'), ...day('2026-12-28'), ...NIGHT], '5').filter((b) => b.t < et(WED, 0))
  it.each([['from the disk', false], ['from memory', true]])('%s', async (_, mem) => {
    for (const first of FIRST) for (const lake of [false, true]) {
      const h = await typed({ at, first, mem })
      if (lake) { h.send(ACTION.LAKE_HIT, { bars: older }); expect(h.s().bars[0].t, 'NON-VACUITY: the lake joined').toBe(older[0].t) }
      await h.again()
      await vi.advanceTimersByTimeAsync(100)
      expect([h.has(ODD), h.shows(), h.why()], `${first} first, lake ${lake}`).toEqual([[], true, null])
    }
  })
})

describe('N7 the file holds other values of a candle', () => {
  const OTHER = [et(WED, 10), et(NYE, 15, 30)], other = (rows) => rows.map((b) => (OTHER.includes(b.t) ? { ...b, h: b.h + 0.5, v: b.v + 77 } : b)), saved = other(fileOf(NIGHT))
  it.each(MOMENTS)('%s', async (_, at) => {
    let ran = 0
    for (const first of FIRST) for (const mem of [false, true]) for (const on of [true, false]) {
      const h = await typed({ at, first, saved, mem, span: on })
      const values = () => OTHER.map((t) => h.rows().find((b) => b[0] === t)), copys = OTHER.map((t) => h.copy.find((b) => b[0] === t))
      if (on) expect([h.rows(), h.shows()], `${first} first`).toEqual([h.copy, true])
      const running = h.s().developing != null
      await h.again()
      await vi.advanceTimersByTimeAsync(100)
      if (on) expect([h.rows(), h.shows()], `${first} first, once more`).toEqual([h.copy, true])
      else if (running && mem) { ran++; expect(values(), 'CONTROL').not.toEqual(copys) }
    }
    expect(ran > 0, 'NON-VACUITY: a running candle in the session').toBe(at === et(MON, 8, 2, 20) || at === et(MON, 11, 2, 20))
  })
  it('after the span, where the file is newer than the copy\'s build: as before', () => {
    const at = et('2027-01-02', 12), copy = copyOf(at)
    vi.setSystemTime(at * 1000)
    const h = shelf({})
    h.send(ACTION.DEVICE_HIT, { bars: copy.rows, eth: true, gaps_known: true, own_span: true, through: CLOSE, built_at: et(NYE, 12) * 1000 })
    h.send(ACTION.IDB_HIT, { bars: saved })
    const v = (rows, t) => rows.find((b) => b[0] === t)[5], mine = h.plain(copy.rows)
    expect(OTHER.map((t) => v(h.rows(), t) - v(mine, t))).toEqual([0, 77])
  })
})
