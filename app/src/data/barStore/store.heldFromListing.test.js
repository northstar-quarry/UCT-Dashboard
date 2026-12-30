// A COPY THAT REACHES BACK TO THE LISTING IS WHOLE, WHOEVER'S ROWS IT HOLDS (2026-12-30, the chart-speed sprint), through the real
// store (registry + reducer + persist) and the real prefetch facade, as store.deviceRthWhole.test.js does for the device's own
// copy. Measured on the four goal runs of 2026-12-28 and 29: 64 charts of late presses were short copies of a series the pack
// names whole, and 55 of them held the SERVER'S answer, for which the name did not count: the switch waited 90 to 490 ms for the
// history lake to say that there is nothing older. The three groups of those rows are WN1/WN2, WN3 and WN4:
//   WN1 (red first) the device's copy, then the server's answer: the view is covered, at 5m and at 1h, in the very wake the answer gives
//   WN2 (red first) the server's answer first, the device's copy after it (refused: 'answered'): covered
//   WN3 (red first) pre-market rows of the listing day in front of the named bar: covered
//   WN4 ⛔ the answer starts LATER than the named bar (cut short: JUDO, SAC-U, BRZX, HYGU): its own rows
//   WN5 ⛔ a regular-session row EARLIER than the named bar: the name is out of date, its own rows
//   WN6 ⛔ a symbol not known to be listed that day: its own rows. The pack names what the SERVER can serve, and the lake may hold
//       older bars (QSEAU 5m, 2026-12-29: 40 candles, then 77 on screen 171 ms later, a judged fault; PAII-WS 543 -> 652 rows)
//       ...and a later copy that names the series WITHOUT the listing takes the word back (a night's pack on an open page); one that
//       names nothing leaves it
//   WN7 the extended-hours view: its rows, as before
//   WN8 a saved copy of an earlier visit that reaches back to the listing: covered
//   WN10 (red first) the press itself: the prepare a held switch waits for reports at once while the lake is still loading; without
//       the listing it waits for the lake, as before
//   WN11 ⛔ a copy that reaches back to the listing with a hole marked in it: its own rows
//   WN9 the ways back: `uct.press.wholeName` = '0', the server's chart-speed kill, the device store's kill; the device's own copy
//       keeps its own rule
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf, ACTION } from './types'
import { COVER_ROWS } from './coverRows'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'
import { __resetChartSpeedForTests, deviceStoreKilledNow, CHART_SPEED_COOKIE, DEVICE_STORE_COOKIE } from '../../lib/chartSpeed'
import { PRESS_WHOLE_NAME_KEY, __setPressWholeNameForTests } from '../../components/chart/pressSwitch'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const NIGHT = Date.UTC(2026, 10, 19, 2, 0)                 // Wed 2026-11-18 21:00 ET (after the build)
const OPEN = Date.UTC(2026, 10, 18, 14, 30) / 1000         // that session's 09:30 ET
const row = (t, i) => ({ t, o: 5 + i / 100, h: 5.1 + i / 100, l: 4.9 + i / 100, c: 5.05 + i / 100, v: 100 + i })
const ROWS = Array.from({ length: 78 }, (_, i) => row(OPEN + i * 300, i))
const HOURS = Array.from({ length: 14 }, (_, i) => row(OPEN - 86400 * (i < 7 ? 1 : 0) + (i % 7) * 3600, i)).sort((a, b) => a.t - b.t)
const BY_TF = { 5: ROWS, 60: HOURS }
const VIEW = { showExtended: false }
const through = Date.UTC(2026, 10, 19) / 1000
const copyOf = (rows, listed = true, named = true) => ({ rows, n: rows.length, through, savedAt: through * 1000, lastT: rows[rows.length - 1].t, wholeFrom: null, rthWholeFrom: named ? rows[0].t : null, rthListed: listed })
const cookie = (name, value) => { document.cookie = value === null ? `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/` : `${name}=${value}; path=/` }
const reload = () => { __resetChartSpeedForTests(); __setPressWholeNameForTests(null) }

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NIGHT) })
afterEach(() => { vi.useRealTimers(); localStorage.removeItem(PRESS_WHOLE_NAME_KEY); cookie(CHART_SPEED_COOKIE, null); cookie(DEVICE_STORE_COOKIE, null); reload() })

/** The real store over a device that holds `copies` ({tf: copy}); `late`: its reads answer only when `land()` is called. */
function boot(copies, { late = false, io = {}, history = null, request = () => new Promise(() => {}) } = {}) {
  const waiting = []
  const of = (s, t) => (s === 'THIN' ? copies[t] ?? null : null)
  const device = {
    peek: (s, t) => (late ? null : of(s, t)),
    read: (s, t) => (late ? new Promise((r) => { waiting.push(() => r(of(s, t))) }) : Promise.resolve(of(s, t))),
  }
  const store = createBarStore({
    request, device,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {}, ...io },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
    history,
  })
  return { store, pf: createPrefetch({ store, tickerMeta: () => {}, extended: () => false }), land: () => { for (const f of waiting.splice(0)) f() } }
}
const settle = () => vi.advanceTimersByTimeAsync(20)
const count = (s) => s.bars.length + (s.developing ? 1 : 0)
const answer = (b, key, tf, bars) => b.store.registry.dispatch(key, { type: ACTION.REST_FULL, key, gen: b.store.registry.getSnapshot(key).gen, payload: { ticker: 'THIN', tf, bars } })
/** The server's answer `bars` first, the device's `copy` offered after it: what the regular-hours view counts. */
async function answeredFirst(bars, copy, tf = '5', view = VIEW) {
  memClear(); fakeDb._clear()
  const b = boot({ [tf]: copy }, { late: true })
  const key = keyOf({ sym: 'THIN', tf })
  void b.pf.deviceWarm('THIN', tf)
  await settle()
  answer(b, key, tf, bars)
  const before = b.pf.heldRows('THIN', tf, view)
  b.land()
  await settle()
  // (NON-VACUITY: the entry is the server's, and holds its rows alone)
  expect(b.store.peek(key).source).toBe('rest')
  expect(count(b.store.peek(key))).toBe(bars.length)
  return { ...b, key, before, rows: b.pf.heldRows('THIN', tf, view) }
}

describe('a held copy that reaches back to the listing covers a regular-hours view', () => {
  it('WN1 (red first) the device\'s copy, then the server\'s answer: covered in the answer\'s own wake', async () => {
    for (const tf of ['5', '60']) {
      memClear(); fakeDb._clear()
      const b = boot({ [tf]: copyOf(BY_TF[tf]) })
      await b.pf.deviceWarm('THIN', tf)
      await settle()
      const key = keyOf({ sym: 'THIN', tf })
      const seen = []
      const off = b.pf.watch('THIN', tf, VIEW, () => { seen.push([b.store.peek(key).source, b.pf.heldRows('THIN', tf, VIEW)]) })
      answer(b, key, tf, BY_TF[tf])
      off()
      expect(b.store.persist.deviceRthWhole(key), 'the device\'s own rule spoke for the answer').toBe(false)
      expect(seen[0]).toEqual(['rest', COVER_ROWS])
      expect(b.pf.heldRows('THIN', tf, VIEW)).toBe(COVER_ROWS)
    }
  })

  it('WN2 (red first) the server\'s answer first, the device\'s copy refused after it: covered', async () => {
    for (const tf of ['5', '60']) {
      const r = await answeredFirst(BY_TF[tf], copyOf(BY_TF[tf]), tf)
      expect([tf, r.before, r.rows]).toEqual([tf, BY_TF[tf].length, COVER_ROWS])
    }
  })

  it('WN3 (red first) pre-market rows of the listing day in front of the named bar: covered', async () => {
    const pre = Array.from({ length: 5 }, (_, i) => row(OPEN - (5 - i) * 300, i))
    expect((await answeredFirst([...pre, ...ROWS], copyOf(ROWS))).rows).toBe(COVER_ROWS)
  })

  it('WN4 an answer that starts later than the named bar is cut short: its own rows', async () => {
    for (const from of [1, 60]) expect((await answeredFirst(ROWS.slice(from), copyOf(ROWS))).rows).toBe(78 - from)
    // months later, at the 1h (BRZX: 51 rows from 2026-09-23, the series starts 2026-06-03)
    const old = Array.from({ length: 7 }, (_, i) => row(Date.UTC(2026, 5, 3, 13, 30) / 1000 + i * 3600, i))
    expect((await answeredFirst(HOURS, copyOf([...old, ...HOURS]), '60')).rows).toBe(14)
  })

  it('WN5 a regular-session row earlier than the named bar: the name is out of date, its own rows', async () => {
    expect((await answeredFirst(ROWS, copyOf(ROWS.slice(1)))).rows).toBe(78)
  })

  it('WN6 a symbol not known to be listed that day: its own rows', async () => {
    expect((await answeredFirst(ROWS, copyOf(ROWS, false))).rows).toBe(78)
    expect((await answeredFirst(ROWS, { ...copyOf(ROWS), rthListed: undefined })).rows).toBe(78)
  })

  it('WN6b a later copy that names the series without the listing takes the word back; one that names nothing leaves it', async () => {
    for (const [later, want] of [[copyOf(ROWS, false), 78], [copyOf(ROWS, false, false), COVER_ROWS]]) {
      memClear(); fakeDb._clear()
      const copies = { 5: copyOf(ROWS) }
      const b = boot(copies)
      const key = keyOf({ sym: 'THIN', tf: '5' })
      await b.pf.deviceWarm('THIN', '5')
      await settle()
      copies[5] = { ...later, through: through + 60 }
      await b.store.persist.refreshDevice(key)
      await settle()
      answer(b, key, '5', ROWS)
      expect(b.store.peek(key).source).toBe('rest')
      expect(b.pf.heldRows('THIN', '5', VIEW)).toBe(want)
    }
  })

  it('WN7 the extended-hours view counts the rows it holds', async () => {
    expect((await answeredFirst(ROWS, copyOf(ROWS), '5', { showExtended: true })).rows).toBe(78)
  })

  it('WN8 a saved copy of an earlier visit that reaches back to the listing: covered; one that does not: its rows', async () => {
    for (const [saved, want] of [[ROWS.slice(0, 70), COVER_ROWS], [ROWS.slice(5, 70), 65]]) {
      memClear(); fakeDb._clear()
      // (the device's copy ends before the saved one, so the saved rows stay the entry's: a join would make them the device's)
      const copy = { ...copyOf(ROWS.slice(0, 60)), through: ROWS[59].t + 300 }
      const b = boot({ 5: copy }, { late: true, io: { idbGet: async () => ({ bars: saved, savedAt: NIGHT - 3600_000 }) } })
      const key = keyOf({ sym: 'THIN', tf: '5' })
      b.store.registry.getSnapshot(key)
      void b.store.persist.hydrate(key, { urgent: true })
      await settle()
      b.land()
      await vi.advanceTimersByTimeAsync(500)
      expect(b.store.peek(key).source).toBe('idb')
      expect(b.pf.heldRows('THIN', '5', VIEW)).toBe(want)
    }
  })

  it('WN11 a copy with a hole marked in it is not whole, though it reaches back to the listing', async () => {
    for (const hole of [true, false]) {
      memClear(); fakeDb._clear()
      const b = boot({ 5: { ...copyOf(ROWS.slice(0, 60)), through: ROWS[59].t + 300 } }, { late: true })
      const key = keyOf({ sym: 'THIN', tf: '5' })
      const saved = ROWS.slice(0, 70).filter((_, i) => !hole || i < 30 || i >= 40)
      b.store.registry.getSnapshot(key)
      b.store.registry.dispatch(key, { type: ACTION.IDB_HIT, key, payload: { sym: 'THIN', bars: saved, ...(hole ? { repair_from: saved[29].t } : {}) } })
      void b.pf.deviceWarm('THIN', '5')
      await settle()
      b.land()
      await settle()
      const s = b.store.peek(key)
      expect([s.source, s.localHoleFrom, s.bars[0].t]).toEqual(['idb', hole ? saved[29].t : null, OPEN])
      expect(b.pf.heldRows('THIN', '5', VIEW)).toBe(hole ? 60 : COVER_ROWS)
    }
  })

  it('WN10 (red first) the prepare a held switch waits for: at once with the listing, after the lake without it', async () => {
    const reported = async (listed) => {
      memClear(); fakeDb._clear()
      const olderBars = vi.fn(() => new Promise((r) => { setTimeout(() => r({ bars: [], exhausted: true }), 600) }))
      const body = { ticker: 'THIN', tf: '5', bars: ROWS, contract: 1, grid: 'eth-clock', session: 'rth', cache_key: 'b1:THIN:5:eth-clock', series_rev: 7000, history_rev: 7,
        verified_through: through, complete_through: through, tail_status: 'current', developing: null, held_from: ROWS[0].t }
      const request = () => new Promise((r) => { setTimeout(() => r(body), 80) })
      const b = boot({ 5: copyOf(ROWS, listed) }, { history: { olderBars }, request })
      await b.pf.deviceWarm('THIN', '5')
      await settle()
      const key = keyOf({ sym: 'THIN', tf: '5' })
      answer(b, key, '5', ROWS)
      expect(b.store.peek(key).source).toBe('rest')
      let at = null
      const t0 = Date.now()
      void b.pf.prepareForDisplay('THIN', '5', { showExtended: false, need: COVER_ROWS }).then((out) => { at = [out, Date.now() - t0] })
      await vi.advanceTimersByTimeAsync(6000)
      return at
    }
    const [out, ms] = await reported(true)
    expect([out, ms < 50]).toEqual(['current', true])
    const [, waited] = await reported(false)
    expect(waited, 'NON-VACUITY: nothing was waited for').toBeGreaterThanOrEqual(600)
  })

  it('WN9 the ways back: the browser\'s key, the server\'s kill, the device store\'s kill; the device\'s own copy keeps its rule', async () => {
    const own = async () => { memClear(); fakeDb._clear(); const b = boot({ 5: copyOf(ROWS) }); await b.pf.deviceWarm('THIN', '5'); await settle(); return b.pf.heldRows('THIN', '5', VIEW) }
    localStorage.setItem(PRESS_WHOLE_NAME_KEY, '0')
    reload()
    expect([(await answeredFirst(ROWS, copyOf(ROWS))).rows, await own()]).toEqual([78, COVER_ROWS])
    localStorage.setItem(PRESS_WHOLE_NAME_KEY, '1')
    cookie(CHART_SPEED_COOKIE, '0')
    reload()
    expect((await answeredFirst(ROWS, copyOf(ROWS))).rows, 'the server\'s kill').toBe(78)
    cookie(CHART_SPEED_COOKIE, null)
    reload()
    const r = await answeredFirst(ROWS, copyOf(ROWS))
    expect(r.rows).toBe(COVER_ROWS)
    cookie(DEVICE_STORE_COOKIE, '0')
    expect(deviceStoreKilledNow(), 'the page did not see the kill').toBe(true)
    expect(r.pf.heldRows('THIN', '5', VIEW), 'the device store\'s kill').toBe(78)
  })
})
