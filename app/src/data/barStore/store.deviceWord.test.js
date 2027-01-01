// THE DEVICE'S COPY KEEPS ITS WORD WHEN OTHER SAVED ROWS JOIN IT (2027-01-01, `uct.press.deviceWord`; reducer `_stretchKnown`). Every browser
// keeps a nightly file of all names' 5m and 1h rows. Read while a name is typed, they join the device's copy of both sessions; and where two
// candles of one day stood more than a few buckets apart, which outside the day session is nearly every stock, the joined copy was marked as
// one with a hole, and an extended chart waited for the server: 117 of 120 in a run at a person's typing pace. The copy knows that stretch: it
// fills it, or nobody traded. Through the real store, persist and facade, over a fake device and a fake IndexedDB. All prices are synthetic.
//   W1 every timeframe, with the market closed, before it opens, in the session and after it, whichever landed first: shown, nothing asked,
//      and from the copy's first candle on the picture is the copy's. CONTROL: with the switch off, and under the server's kill, it waits
//   W2 the saved rows lack an hour of the day session that the copy holds: the picture is the copy's, no gap in it
//   W3 a hole older than the copy's first candle stays one, also between two candles of the lake: it waits
//   W4 the copy lacks a candle that the saved rows hold: it is not whole, its word explains nothing: it waits
//   W5 a minute of today never reached the device (the real overlay, live.js): its copy ends with the last session: it waits
//   W6 a copy of regular hours explains nothing: an extended chart waits; a copy that is too old waits as ever
//   W7 the server's answer that lands later changes no candle and adds none
//   W8 the series' stated start comes with the joined copy, so a young name is not "short" (with the switch off it was lost)
//   W9 a candle of this page's live feed that the copy does not have yet says nothing against it
//   W10 the saved rows reach back further than the copy: nothing vouches for the older ones, also where the lake's candles now stand beside them:
//      it waits. The lake's own older candles are fine
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf, parseKey, ACTION } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { et, steady, rowsOf, answerOf, endOf } from './testing/quietMarket'
import { createLiveOverlay } from '../deviceStore/live'
import { memClear } from '../../utils/barsMemCache'
import { _intradayGapStart } from '../../utils/barsIDB'
import { setViewShowExtended } from '../../utils/viewSession'
import { _resetExtHours } from '../deviceStore/extHours'
import { __resetChartSpeedForTests } from '../../lib/chartSpeed'
import { __setPressDeviceWordForTests } from '../../components/chart/pressSwitch'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const SYM = 'QUIT', KILL = 'uct_chart_speed', TFS = ['1', '5', '15', '30', '60']
const TUE = '2026-12-29', WED = '2026-12-30', NYE = '2026-12-31', MON = '2027-01-04'
/** Nobody trades from 05:00 to 07:30 and from 16:10 to 19:00. */
const QUIET = [[5, 0, 7, 30], [16, 10, 19, 0]]
const day = (iso, to = [19, 59]) => steady(et(iso, 4), et(iso, ...to)).filter(([t]) => !QUIET.some(([a, b, c, d]) => t >= et(iso, a, b) && t < et(iso, c, d)))
const NIGHT = [...day(TUE), ...day(WED), ...day(NYE)]
const TODAY = day(MON)
const CLOSE = et(NYE, 20)

let fakeDb, open = []
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); _resetExtHours({ on: true, account: true }); setViewShowExtended(true) })
afterEach(() => {
  for (const s of open.splice(0)) s.dispose()
  vi.useRealTimers(); _resetExtHours(); setViewShowExtended(false); __setPressDeviceWordForTests(null)
  document.cookie = `${KILL}=; Max-Age=0; path=/`; __resetChartSpeedForTests()
})

/** The device's copy of all that traded before `at`, complete through the last whole minute (the close, with no session running). */
const copyOf = (at, tf, { from = -Infinity, without = () => false, eth = true, through = null, trades = [...NIGHT, ...TODAY] } = {}) => {
  const whole = through ?? (at < et(MON, 4) ? CLOSE : Math.min(at - (at % 60), et(MON, 20)))
  const rows = rowsOf(trades.filter(([t]) => t >= from && t < whole), tf === '60' ? '60e' : tf, { rth: !eth }).filter((b) => !without(b.t))
  const last = rows.at(-1).t
  return { rows, n: rows.length, through: whole, savedAt: whole * 1000, formingT: endOf(last, tf === '60' ? '60e' : tf) > whole ? last : null, ...(eth ? { eth: true } : null) }
}
/** A name typed: the device's copy and the saved rows both land in the page before Enter. `first`: which one. */
async function typed({ at, tf = '5', first = 'copy', saved = NIGHT, newest = Infinity, copy = copyOf(at, tf), word = true, live = null, lake = null, joins = true }) {
  vi.setSystemTime(at * 1000)
  __setPressDeviceWordForTests(word === 'killed' ? true : word)
  document.cookie = word === 'killed' ? `${KILL}=0; path=/` : `${KILL}=; Max-Age=0; path=/`
  __resetChartSpeedForTests()
  const key = keyOf({ sym: SYM, tf, session: 'eth' }), wire = parseKey(key).cacheTf
  const rows = rowsOf(saved, tf === '60' ? '60e' : tf).slice(-newest)
  const record = { bars: rows, lastT: rows.at(-1).t, savedAt: et(NYE, 23) * 1000, meta: null, repairFromT: _intradayGapStart(rows, wire) }
  expect(record.repairFromT, 'NON-VACUITY: the saved rows read as rows with a hole').toBeGreaterThan(0)
  const request = vi.fn(() => new Promise(() => {}))
  let there = first === 'copy'
  const showExtended = copy.eth === true               // (a copy of regular hours comes for a regular-hours chart of the page)
  const of = (slot) => (there && slot === (copy.eth ? `e${tf}` : tf) ? copy : null)
  const store = createBarStore({
    request, device: { peek: (s, slot) => of(slot), read: async (s, slot) => of(slot) }, history: null,
    io: { memPeekEntry: () => null, idbGet: async (s, t) => (t === wire ? record : null), idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  open.push(store)
  const pf = createPrefetch({ store, tickerMeta: () => {}, extended: () => true })
  const send = (type, payload) => store.registry.dispatch(key, { type, key, gen: store.registry.getSnapshot(key).gen, payload: { sym: SYM, ...payload } })
  if (lake) send(ACTION.LAKE_HIT, { bars: lake })
  if (first === 'copy') { pf.deviceWarm(SYM, tf, { showExtended }); await vi.advanceTimersByTimeAsync(5) }
  for (const frame of live ?? []) send(ACTION.PUSH_BAR, frame)
  await store.persist.hydrate(key)
  await vi.advanceTimersByTimeAsync(20)
  if (!there) { there = true; pf.deviceWarm(SYM, tf, { showExtended }); await vi.advanceTimersByTimeAsync(20) }
  const s = store.peek(key)
  if (joins) expect(s, 'NON-VACUITY: the copy is in the entry, no answer').toMatchObject({ source: 'device', deviceRows: true, restSeen: false })
  expect(s.bars[0].t, 'NON-VACUITY: ...and so are the saved rows').toBe(Math.min(rows[0].t, copy.rows[0].t, lake?.[0].t ?? Infinity))
  const plain = (bars) => bars.map((b) => [b.t, b.o, b.h, b.l, b.c, b.v])
  return { store, key, pf, send, request, s: () => store.peek(key), shows: (ext = true) => pf.peekDisplayable(SYM, tf, { showExtended: ext }),
    why: () => pf.deviceHold(SYM, tf, { showExtended: true, peekOnly: true }), rows: () => plain(store.peek(key).bars),
    ofCopy: () => { const e = store.peek(key); return plain([...e.bars, ...(e.developing ? [e.developing] : [])].filter((b) => b.t >= copy.rows[0].t)) }, copy: plain(copy.rows) }
}

const MOMENTS = [["New Year's Day, 09:44", et('2027-01-01', 9, 44)], ['the Saturday, 12:00', et('2027-01-02', 12)], ['the Monday, 03:30', et(MON, 3, 30)], ['08:02', et(MON, 8, 2, 20)], ['11:02', et(MON, 11, 2, 20)],
  ['17:30', et(MON, 17, 30, 20)], ['the evening, 21:00', et(MON, 21)]]
describe.each(MOMENTS)('W1 %s', (_, at) => {
  it.each(['copy', 'saved'])('the %s first: shown with nothing asked, at every timeframe', async (first) => {
    const got = []
    for (const tf of TFS) {
      const shown = {}
      for (const word of [true, false, 'killed']) {
        const h = await typed({ at, tf, first, word })
        shown[word] = [h.shows(), h.why(), h.request.mock.calls.length]
        if (word === true) {
          expect(h.ofCopy(), `${tf}: the copy's candles, no other`).toEqual(h.copy)
          expect(h.pf.heldPaints(SYM, tf, { showExtended: true }), `${tf}: a hidden chart may be drawn from it too`).toBe(true)
        }
      }
      got.push([tf, shown.true, shown.false, shown.killed])
    }
    expect(got).toEqual(TFS.map((tf) => [tf, [true, null, 0], [false, 'ext-hours', 0], [false, 'ext-hours', 0]]))
  })
})

describe('the other direction', () => {
  const at = et(MON, 11, 2, 20), FIRST = ['copy', 'saved']
  it.each(FIRST)('W2 the saved rows lack an hour that the copy holds (the %s first)', async (first) => {
    const saved = NIGHT.filter(([t]) => t < et(NYE, 10) || t >= et(NYE, 11))
    const h = await typed({ at, first, saved })
    expect(h.ofCopy()).toEqual(h.copy)
    expect(h.copy.filter(([t]) => t >= et(NYE, 10) && t < et(NYE, 11)), 'NON-VACUITY: the hour is in the copy').toHaveLength(12)
    expect([h.shows(), h.s().localHoleFrom]).toEqual([true, null])
  })
  it.each(FIRST)('W3 a hole older than the copy\'s first candle (the %s first)', async (first) => {
    const h = await typed({ at, first, copy: copyOf(at, '5', { from: et(NYE, 4) }) })
    expect(h.s().localHoleFrom, 'the stretch of the evening before the copy starts').toBe(et(WED, 16, 5))
    expect([h.shows(), h.why()]).toEqual([false, 'ext-hours'])
    const beside = await typed({ at, first, copy: copyOf(at, '5', { from: et(NYE, 4) }), lake: rowsOf(NIGHT, '5').filter((b) => b.t < et(NYE, 4)) })
    expect(beside.s().bars.filter((b) => b.t < et(NYE, 4)).every((b) => b.lk === true), 'NON-VACUITY: every older candle is the lake\'s').toBe(true)
    expect([beside.shows(), beside.why(), beside.s().localHoleFrom]).toEqual([false, 'ext-hours', et(WED, 16, 5)])
  })
  it.each(FIRST)('W4 the copy lacks candles that the saved rows hold (the %s first)', async (first) => {
    for (const gone of [(t) => t >= et(NYE, 10) && t < et(NYE, 11), (t) => t === et(NYE, 19, 55), (t) => t === et(WED, 12)]) {
      const h = await typed({ at, first, copy: copyOf(at, '5', { without: gone }) })
      expect([h.shows(), h.why()]).toEqual([false, 'ext-hours'])
    }
  })
  it('W5 a minute of today never reached the device', async () => {
    const read = (gap) => {
      const o = createLiveOverlay({ nameOf: (s) => s, eth: true, ethNames: () => new Set([SYM]) })
      o.sink.reset({ day: MON })
      for (const b of rowsOf(TODAY.filter(([t]) => t < et(MON, 11, 2)), '5')) o.sink.upsert(SYM, '5', b)
      if (gap) o.sink.gap({ fromMinute: et(MON, ...gap) / 60, toMinute: et(MON, ...gap) / 60 })
      o.sink.frameDone({ day: MON, seq: 11 * 60 + 1 - 240, minute: et(MON, 11, 1) / 60 })
      return o.read(SYM, 'e5', NYE)
    }
    const whole = read(null)
    expect([whole.through, whole.cols.t.length], 'CONTROL: with every minute it is read up to now').toEqual([et(MON, 11, 2), rowsOf(TODAY.filter(([t]) => t < et(MON, 11)), '5').length + (whole.forming ? 1 : 0)])
    for (const gap of [[10, 7], [6, 15], [4, 1]]) {
      expect(read(gap), `${gap}`).toBe(null)
      for (const first of FIRST) {          // (the engine then hands out the pack alone: the last session's rows, under its stamp)
        const h = await typed({ at, first, copy: copyOf(at, '5', { through: CLOSE }), joins: false })
        expect([h.shows(), h.why()]).toEqual([false, first === 'copy' ? 'stale' : null])
      }
    }
  })
  it.each(FIRST)('W6 a copy of regular hours, and a copy that is too old (the %s first)', async (first) => {
    const reg = await typed({ at, first, copy: copyOf(at, '5', { eth: false }) })
    expect([reg.shows(), reg.why(), reg.s().localHoleFrom > 0]).toEqual([false, 'ext-hours', true])
    const old = await typed({ at, first, copy: copyOf(at, '5', { through: et(MON, 10, 59) }), joins: false })
    expect([old.shows(), old.why()]).toEqual([false, first === 'copy' ? 'stale' : null])
  })
  it('W7 the later answer changes no candle and adds none', async () => {
    for (const tf of ['5', '60']) {
      const h = await typed({ at, tf })
      const shown = h.rows()
      expect(h.shows(), 'NON-VACUITY').toBe(true)
      h.send(ACTION.REST_FULL, answerOf(SYM, [...NIGHT, ...TODAY], tf === '60' ? '60e' : tf, at))
      expect(h.s().restSeen, 'NON-VACUITY: answered').toBe(true)
      expect(h.rows()).toEqual(shown)
    }
  })
  it('W8 the stated start of the series', async () => {
    const copy = { ...copyOf(at, '5'), seriesFrom: rowsOf(NIGHT, '5')[0].t }
    const from = []
    for (const word of [true, false]) for (const first of FIRST) from.push((await typed({ at, first, copy, word })).s().wholeFrom ?? null)
    expect(from[0]).toBe(copy.seriesFrom)
    expect(from[1]).toBe(copy.seriesFrom)
    expect(from[3], 'CONTROL: the saved rows first, the switch off').toBe(null)
  })
  it('W9 a live candle the copy lacks: the running one', async () => {
    const t = et(MON, 11), live = [{ bar: { t: t * 1000, o: 10, h: 10.2, l: 9.9, c: 10.1, v: 500 }, rev: at * 1000, final: false }]
    const h = await typed({ at, live })
    expect(Math.max(h.s().bars.at(-1).t, h.s().developing?.t ?? 0), 'NON-VACUITY').toBe(t)
    expect([h.shows(), h.s().localHoleFrom]).toEqual([true, null])
  })
  it.each(FIRST)('W9 ...and a closed one among the copy\'s (the %s first)', async (first) => {
    const t = et(MON, 10, 45), live = [{ bar: { t: t * 1000, o: 10, h: 10.2, l: 9.9, c: 10.1, v: 500 }, rev: at * 1000, final: true }]
    const h = await typed({ at, first, live, copy: copyOf(at, '5', { trades: [...NIGHT, ...TODAY.filter(([x]) => x < t || x >= t + 300)] }) })
    expect([h.copy.some(([x]) => x === t), h.s().bars.find((b) => b.t === t)?.src], 'NON-VACUITY: the feed has it, the copy does not').toEqual([false, 'final'])
    expect([h.shows(), h.s().localHoleFrom]).toEqual([true, null])
  })
  describe('W10 older candles below the copy', () => {
    const all = rowsOf(NIGHT, '5'), from = all.at(-220).t            // (the copy starts among the oldest 40 of the file's 240)
    const old = all.filter((b) => b.t < from).slice(-20)
    const lake = (without) => rowsOf([...day('2026-12-28'), ...NIGHT], '5').filter((b) => b.t !== without && b.t < et(NYE, 4))
    const below = (h) => h.s().bars.filter((b) => b.t < from)
    it.each(FIRST)('from the file (the %s first)', async (first) => {
      const h = await typed({ at, first, newest: 240, copy: copyOf(at, '5', { from }) })
      expect(below(h).map((b) => b.t), 'NON-VACUITY: 20 candles nothing vouches for').toEqual(old.map((b) => b.t))
      expect(h.s().localHoleFrom, 'NON-VACUITY: the marked stretch itself lies inside the copy').toBeGreaterThan(from)
      expect([h.shows(), h.why()]).toEqual([false, 'ext-hours'])
    })
    it.each(FIRST)('from the file, and the lake, there before them, holds all but one (the %s first)', async (first) => {
      const h = await typed({ at, first, newest: 240, copy: copyOf(at, '5', { from }), lake: lake(old[5].t) })
      expect(below(h).filter((b) => b.lk !== true).map((b) => b.t), 'NON-VACUITY: one that nothing vouches for').toEqual([old[5].t])
      expect(below(h).at(-1).lk, 'NON-VACUITY: ...and the candle next to the copy is the lake\'s').toBe(true)
      expect([h.shows(), h.why()]).toEqual([false, 'ext-hours'])
    })
    it.each(FIRST)('from the lake alone (the %s first)', async (first) => {
      const h = await typed({ at, first, newest: 200, copy: copyOf(at, '5', { from }), lake: lake(null) })
      expect(below(h).length, 'NON-VACUITY').toBeGreaterThan(200)
      expect(below(h).every((b) => b.lk === true), 'NON-VACUITY').toBe(true)
      expect([h.shows(), h.why(), h.s().localHoleFrom]).toEqual([true, null, null])
    })
  })
})
