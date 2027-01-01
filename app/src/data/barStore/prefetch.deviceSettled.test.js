// A DEVICE COPY THE HISTORY FILES JOINED, WITH THE MARKET CLOSED (2026-12-31, `uct.press.offHours`; prefetch `_deviceSettled`). The device says
// up to which minute its copy is complete, and a switch shows it on that word, whatever its newest candle. Once the lake's older candles
// had joined it, a name whose last trade was hours before the close counted as short of it, and the switch waited for the server. The real
// store and facade over a fake device; the lake joins as the network joins it (ACTION.LAKE_HIT). All prices are synthetic.
//   S1 every timeframe, in the evening, after midnight, before the open, over a weekend and a holiday, with extended hours too: shown, nothing
//      asked. CONTROL: with the switch off, and under the server's kill, it waits
//   S2 ...and the server's answer that lands later changes no candle and adds none
//   S3 never with anything amiss on the entry; in the session only on the device's word (2027-01-01, `uct.press.deviceWord`), by the clock with that off
//   S5 in the session, too: not under a stamp older than two minutes or short of the newest closed bucket, not with a newest candle that is not the
//      device's own, not under the server's kill
//   S4 never with a newest candle that is not the device's own (the lake's, a saved answer's), nor once the server has answered short of the
//      close, nor for a copy that ends before it or holds one session of an extended chart
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch, deviceRefusalOf } from './prefetch'
import { keyOf, ACTION } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { et, steady, rowsOf, answerOf } from './testing/quietMarket'
import { memClear } from '../../utils/barsMemCache'
import { _resetExtHours } from '../deviceStore/extHours'
import { __resetChartSpeedForTests } from '../../lib/chartSpeed'
import { __setPressDeviceWordForTests, __setPressOffHoursForTests } from '../../components/chart/pressSwitch'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const SYM = 'THIN', KILL = 'uct_chart_speed'
const WED = '2026-11-18', THU = '2026-11-19', FRI = '2026-11-20', NYE = '2026-12-31'
/** the two sessions before it */
const BEFORE = { [THU]: ['2026-11-17', WED], [FRI]: [WED, THU], [NYE]: ['2026-12-29', '2026-12-30'] }
const day = (iso, to = [15, 59]) => steady(et(iso, 9, 30), et(iso, ...to))
/** All that traded up to 14:10 of `last`, the newest session. */
const trades = (last) => [...BEFORE[last].flatMap((d) => day(d)), ...day(last, [14, 10])]
const TFS = ['1', '5', '15', '30', '60']

let fakeDb, open = []
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers() })
afterEach(() => {
  for (const s of open.splice(0)) s.dispose()
  vi.useRealTimers(); _resetExtHours(); __setPressOffHoursForTests(null); __setPressDeviceWordForTests(null)
  document.cookie = `${KILL}=; Max-Age=0; path=/`; __resetChartSpeedForTests()
})

/** The device's copy of THIN (the session before `last` and `last`, up to 14:10, complete through `through`) is held at `at`, and `lake` has
 *  joined it: the two older sessions, unless said otherwise. `saved`: a saved answer that joined it first. */
async function held({ at, last = THU, tf = '5', ext = false, through = null, lake = null, saved = null }) {
  vi.setSystemTime(at * 1000)
  _resetExtHours({ on: ext, account: ext })
  const grid = tf === '60' && ext ? '60e' : tf, whole = through ?? et(last, ext ? 20 : 16)
  const rows = rowsOf(trades(last).filter(([t]) => t >= et(BEFORE[last][1], 0) && t < whole), grid)
  const copy = { rows, n: rows.length, through: whole, savedAt: whole * 1000, formingT: null, ...(ext ? { eth: true } : null) }
  const request = vi.fn(() => new Promise(() => {}))
  const store = createBarStore({
    request, device: { peek: () => null, read: async (s, slot) => (s === SYM && slot === (ext ? `e${tf}` : tf) ? copy : null) }, history: null,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  open.push(store)
  const key = keyOf({ sym: SYM, tf, session: ext ? 'eth' : 'rth' })
  let over = null
  const seen = Object.create(store)          // (the same store; `over`: fields of the entry said otherwise)
  seen.peek = (k) => { const s = store.peek(k); return s && over ? Object.freeze({ ...s, ...over }) : s }
  const pf = createPrefetch({ store: seen, tickerMeta: () => {}, extended: () => ext })
  const send = (type, payload) => store.registry.dispatch(key, { type, key, gen: store.registry.getSnapshot(key).gen, payload: { sym: SYM, ...payload } })
  const shows = (o = {}) => pf.peekDisplayable(SYM, tf, { showExtended: ext, ...o })
  pf.deviceWarm(SYM, tf, { showExtended: ext })
  await vi.advanceTimersByTimeAsync(30)
  expect(store.peek(key), 'NON-VACUITY: the device copy is held').toMatchObject({ source: 'device', deviceRows: true, restSeen: false, needsFull: true })
  const alone = shows()
  if (saved) send(ACTION.IDB_HIT, { bars: rowsOf(saved, grid), cache_key: `b1:${SYM}:5:eth-clock`, history_rev: 3, series_rev: 9000, saved_at: (at - 60) * 1000 })
  send(ACTION.LAKE_HIT, { bars: rowsOf(lake ?? BEFORE[last].flatMap((d) => day(d)), grid) })
  const s = store.peek(key)
  expect(s, 'NON-VACUITY: the lake joined, and the entry is named after it').toMatchObject({ source: 'lake', deviceRows: true, restSeen: false })
  expect(s.bars[0].t, 'NON-VACUITY: ...with older candles').toBe(rowsOf(day(BEFORE[last][0]), grid)[0].t)
  return { store, key, grid, request, send, shows, alone, s, newest: s.bars.at(-1), refusal: () => deviceRefusalOf(store.peek(key), { extended: ext, through: whole, nowMs: Date.now() }),
    rows: () => store.peek(key).bars.map((b) => [b.t, b.o, b.h, b.l, b.c, b.v]), amiss: (o) => { over = o } }
}

const REGULAR = [['17:00', THU, et(THU, 17)], ['22:05', THU, et(THU, 22, 5)], ['00:30', THU, et(FRI, 0, 30)], ['09:20', THU, et(FRI, 9, 20)], ['a Saturday', FRI, et('2026-11-21', 12)],
  ['a Monday, 03:00', FRI, et('2026-11-23', 3)], ["New Year's Day", NYE, et('2027-01-01', 12)], ['the Monday after it, 00:05', NYE, et('2027-01-04', 0, 5)]]
const EXTENDED = [['20:01', THU, et(THU, 20, 1)], ['00:30', THU, et(FRI, 0, 30)], ['a Saturday', FRI, et('2026-11-21', 12)], ['the Monday after New Year, 03:59', NYE, et('2027-01-04', 3, 59)]]

describe.each([['regular hours', false, REGULAR], ['extended hours', true, EXTENDED]])('S1 %s', (_, ext, moments) => {
  it.each(moments)('%s: shown with nothing asked, at every timeframe', async (_at, last, at) => {
    const got = []
    for (const tf of TFS) {
      const h = await held({ at, last, tf, ext })
      expect([h.alone, h.newest.t], 'NON-VACUITY: shown before the lake joined; the last trade was at 14:10').toEqual([true, rowsOf([[et(last, 14, 10), 1]], h.grid)[0].t])
      __setPressOffHoursForTests(false)
      const off = h.shows()
      __setPressOffHoursForTests(true)
      const on = h.shows()
      document.cookie = `${KILL}=0; path=/`; __resetChartSpeedForTests()
      const killed = h.shows()
      document.cookie = `${KILL}=; Max-Age=0; path=/`; __resetChartSpeedForTests()
      got.push([tf, off, on, killed, h.request.mock.calls.length])
    }
    // (under the kill the clock does not judge an extended 1h chart at all: `uct.press.extHour` is off with it)
    expect(got).toEqual(TFS.map((tf) => [tf, false, true, ext && tf === '60', 0]))
  })
})

it.each(TFS)('S2 %sm: the later answer changes no candle and adds none', async (tf) => {
  const at = et(THU, 22, 5)
  const h = await held({ at, tf })
  const shown = h.rows()
  h.send(ACTION.REST_FULL, answerOf(SYM, trades(THU), h.grid, at))
  expect(h.store.peek(h.key).restSeen, 'NON-VACUITY: answered').toBe(true)
  expect(h.rows()).toEqual(shown)
  expect(h.shows()).toBe(true)
})

describe('S3 as before', () => {
  /** [the switch off, on] */
  const both = (h) => [false, true].map((on) => { __setPressDeviceWordForTests(on); return h.shows() })
  it.each(TFS)('in the session, %sm: a fresh copy the lake joined, by the device\'s word; with that off by the clock', async (tf) => {
    const h = await held({ at: et(FRI, 11, 30, 20), tf, through: et(FRI, 11, 30) })
    expect([h.alone, h.refusal()], 'NON-VACUITY: the device rule passes it').toEqual([true, null])
    expect(both(h)).toEqual([false, true])
    expect(h.request).not.toHaveBeenCalled()
  })
  it('with extended hours the session runs from 04:00', async () => {
    const h = await held({ at: et(FRI, 5, 0, 20), ext: true, through: et(FRI, 5) })
    expect([h.alone, h.refusal()], 'NON-VACUITY: the device rule passes it').toEqual([true, null])
    expect(both(h)).toEqual([false, true])
  })
  const AMISS = { error: 'warming', pendingHistoryRev: 9, stagedRise: { rev: 9 }, liveGapFrom: et(THU, 14, 15), extGapFrom: et(THU, 16), localHoleFrom: et(THU, 10), keptFrom: et(THU, 14), awaitingClosed: et(THU, 15, 55), priceDispute: true, invalidatedFor: 'adj_basis', restSeen: true }
  it.each(Object.entries(AMISS))('the entry says %s: %j', async (field, value) => {
    const h = await held({ at: et(THU, 22, 5) })
    expect(h.shows(), 'NON-VACUITY').toBe(true)
    h.amiss({ [field]: value })
    expect(h.shows()).toBe(false)
    h.amiss({ invalidatedFor: 'device_newer' })
    expect(h.shows(), 'a newer device copy that took a saved one\'s place is no fault').toBe(true)
  })
})

describe('S4 waits for the server', () => {
  const at = et(THU, 22, 5), LATE = [et(THU, 15, 20), 10.5]
  it.each(['push', 'final', 'tick', 'rest'])('its newest candle came by %s', async (src) => {
    const h = await held({ at })
    h.amiss({ bars: [...h.s.bars.slice(0, -1), { ...h.newest, src }] })
    expect(h.shows()).toBe(false)
    h.amiss({ bars: [...h.s.bars.slice(0, -1), { ...h.newest }] })
    expect(h.shows(), 'NON-VACUITY: the same candle, the device\'s own').toBe(true)
  })
  it('the lake holds a candle the device lacks', async () => {
    const h = await held({ at, lake: [...trades(THU), LATE] })
    expect(h.newest, 'NON-VACUITY').toMatchObject({ t: et(THU, 15, 20), lk: true })
    expect([h.refusal(), h.shows()]).toEqual([null, false])
  })
  it('a saved answer holds a candle the device lacks', async () => {
    const h = await held({ at, saved: [...trades(THU).filter(([t]) => t >= et(WED, 0)), LATE] })
    expect(h.newest, 'NON-VACUITY').toMatchObject({ t: et(THU, 15, 20), rev: 9000 })
    expect([h.refusal(), h.shows()]).toEqual([null, false])
  })
  it('the server has answered, and proved it only up to 15:00', async () => {
    const h = await held({ at })
    h.send(ACTION.REST_FULL, answerOf(SYM, trades(THU), h.grid, at, { tail: 'unverified', over: { verified_through: et(THU, 15) } }))
    expect(h.store.peek(h.key), 'NON-VACUITY: answered, the device\'s mark still there').toMatchObject({ restSeen: true, deviceRows: true })
    expect(h.shows()).toBe(false)
  })
  it('the copy ends before the close', async () => {
    const h = await held({ at, through: et(THU, 15) })
    expect([h.refusal(), h.shows()]).toEqual(['stale', false])
  })
  it('an extended chart of a regular-hours copy', async () => {
    const h = await held({ at })
    expect([h.shows(), h.shows({ showExtended: true })]).toEqual([true, false])
  })
})

describe('S5 in the session', () => {
  const at = et(FRI, 11, 32, 20), through = et(FRI, 11, 32), LATE = [et(FRI, 9, 50), 10.5]
  it.each([['three minutes old', at, et(FRI, 11, 29)], ['110 s old and short of the newest closed bucket', et(FRI, 11, 30, 50), et(FRI, 11, 29)]])('the copy is %s', async (_, now, stamp) => {
    const h = await held({ at: now, through: stamp })
    expect([h.refusal(), h.shows()]).toEqual(['stale', false])
  })
  it('the lake, or a saved answer, holds a newer candle than the device', async () => {
    const lake = await held({ at, through, lake: [...trades(THU), LATE] })
    expect(lake.newest, 'NON-VACUITY').toMatchObject({ t: LATE[0], lk: true })
    expect([lake.refusal(), lake.shows()]).toEqual([null, false])
    const saved = await held({ at, through, saved: [...trades(THU).filter(([t]) => t >= et(WED, 0)), LATE] })
    expect(saved.newest, 'NON-VACUITY').toMatchObject({ t: LATE[0], rev: 9000 })
    expect([saved.refusal(), saved.shows()]).toEqual([null, false])
  })
  it('under the server\'s kill', async () => {
    const h = await held({ at, through })
    expect(h.shows(), 'NON-VACUITY').toBe(true)
    document.cookie = `${KILL}=0; path=/`; __resetChartSpeedForTests()
    expect(h.shows()).toBe(false)
  })
})
