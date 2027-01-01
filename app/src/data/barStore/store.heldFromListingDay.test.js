// A COPY THAT BEGINS ON THE LISTING DAY IS WHOLE WHEN THE HISTORY LAKE HOLDS NOTHING OLDER, NAMED BY THE PACK OR NOT (2027-01-01, the
// chart-speed sprint), through the real store, the real prefetch facade, the real lake feed and the real lake source. Measured on
// the goal runs of 2026-12-30 and 31: five of 69 clicks with a wide view open waited 75 to 200 ms (MYMK, STRD, DSAC, IBGK, USLV) for
// a server that had nothing more to say. Their packs name no first bar (three are cut at the pack's 1,000 rows), so
// store.heldFromListing.test.js's rule was silent. Two words end that wait here, and both are needed:
//   the device's: the first day of the ticker's whole DAILY series;   the lake's: its index, already read by this page.
//   LD1 (red first) the server's answer from the listing day on: covered at 5m and 1h, at any width, and nothing is asked for it
//   LD2 ⛔ fails safe: no index read, none there, unreadable, without the series, without its start, old, read on another day
//   LD3 ⛔ the lake holds an earlier company's bars (LSCP, SSS, BPACU; 189 of 5,128 tickers listed since June 2023): its own rows;
//       an index that cuts them off itself (`from`): covered
//   LD4 ⛔ a copy that begins later (cut short), within that day after the lake's first bar, or earlier: its own rows
//   LD5 ⛔ a hole marked in the copy: its own rows
//   LD6 the device's word is the symbol's (a 5m copy speaks for the 1h chart), and the newest one counts
//   LD7 the extended-hours view: its rows, as before
//   LD8 the ways back: `uct.press.listingDay` = '0', the server's chart-speed kill, the device store's; the other rule's key is its own
//   LD9 (red first) the press itself: the prepare a wide view waits for reports at once and asks nothing; with '0' it asks and waits;
//       an index that is not in the page yet (a click on a row far away) ends the wait when it comes, before the server's answer
//   LD10 the word for the press record (prefetch.byListingDay): only where nothing else lets the copy through
//   LD11 what the lake is asked (historyFeed.lakeFrom): the first second of the key's own series; a daily key, a dated window: nothing
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { createHistoryFeed } from './historyFeed'
import { createHistorySource } from '../historyLake/source'
import { keyOf, ACTION } from './types'
import { COVER_ROWS } from './coverRows'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'
import { __resetChartSpeedForTests, CHART_SPEED_COOKIE, DEVICE_STORE_COOKIE, deviceStoreKilledNow } from '../../lib/chartSpeed'
import { PRESS_LISTING_DAY_KEY, PRESS_WHOLE_NAME_KEY, __setPressListingDayForTests, __setPressWholeNameForTests } from '../../components/chart/pressSwitch'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const NIGHT = Date.UTC(2026, 10, 19, 2, 0)                     // Wed 2026-11-18 21:00 ET
const LISTED = '2026-11-16'
const at = (day, min) => Date.UTC(2026, 10, day, 14, 30) / 1000 + min * 60
const row = (t, i) => ({ t, o: 5 + i / 100, h: 5.1 + i / 100, l: 4.9 + i / 100, c: 5.05 + i / 100, v: 100 + i })
/** The regular sessions of Mon 16 to Wed 18 November: every bar since the listing. */
const since = (min, n) => [16, 17, 18].flatMap((d) => Array.from({ length: n }, (_, i) => at(d, i * min))).map(row)
const ROWS = { 5: since(5, 78), 60: since(60, 7) }
const FIRST = at(16, 0)
const WIDE = 7399
const through = Date.UTC(2026, 10, 19) / 1000
/** The pack's copy: its newest rows only, no name of the series; `listedOn`: the day the daily series begins. */
const copyOf = (rows, over = {}) => ({ rows, n: rows.length, through, savedAt: through * 1000, lastT: rows[rows.length - 1].t, wholeFrom: null, rthWholeFrom: null, rthListed: false, listedOn: LISTED, ...over })
const piece = (first, over = {}) => ({ first, last: at(18, 385), bars: 500, bytes: 10, crc: 1, ...over })
const indexOf = (first = FIRST, over = {}) => ({ v: 1, symbol: 'THIN', splits: [], splits_as_of: '2026-11-17', series: { 5: { '2026Q4': piece(first) }, 60: { 2026: piece(first) } }, ...over })
const cookie = (name, value) => { document.cookie = value === null ? `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/` : `${name}=${value}; path=/` }
const reload = () => { __resetChartSpeedForTests(); __setPressListingDayForTests(null); __setPressWholeNameForTests(null) }

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NIGHT) })
afterEach(() => {
  vi.useRealTimers()
  for (const k of [PRESS_LISTING_DAY_KEY, PRESS_WHOLE_NAME_KEY]) localStorage.removeItem(k)
  for (const c of [CHART_SPEED_COOKIE, DEVICE_STORE_COOKIE]) cookie(c, null)
  reload()
})

/** The real store beside a lake that serves `index` (a document, a Response, or null: 404) and a device that holds `copies` ({tf: copy}). */
function boot({ index = indexOf(), copies = {}, lag = 0, request = () => new Promise(() => {}) } = {}) {
  const asked = [], sent = []
  const fetch = async (url) => {
    asked.push(url)
    if (lag) await new Promise((r) => { setTimeout(r, lag) })
    if (!String(url).includes('/index/') || index === null) return new Response('{}', { status: 404 })
    return index instanceof Response ? index : new Response(JSON.stringify(index), { status: 200 })
  }
  const req = (...a) => { sent.push(a[0]); return request(...a) }
  const of = (s, t) => (s === 'THIN' ? copies[t] ?? null : null)
  const store = createBarStore({
    request: req, device: { peek: of, read: (s, t) => Promise.resolve(of(s, t)) },
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
    history: createHistoryFeed({ source: createHistorySource({ fetch }) }),
  })
  return { store, pf: createPrefetch({ store, tickerMeta: () => {}, extended: () => false }), asked, sent, copies }
}
const settle = (ms = 20) => vi.advanceTimersByTimeAsync(ms)
const key = (tf) => keyOf({ sym: 'THIN', tf })
const answer = (b, tf, bars, more = {}) => b.store.registry.dispatch(key(tf), { type: ACTION.REST_FULL, key: key(tf), gen: b.store.registry.getSnapshot(key(tf)).gen, payload: { ticker: 'THIN', tf, bars, ...more } })
const rows = (b, tf, upTo = COVER_ROWS, showExtended = false) => b.pf.heldRows('THIN', tf, { showExtended, upTo })
/** A page on which the device has offered its `copy` (and then `later`, a newer one), the server has answered `bars`, and the lake's
 *  index is read (`prime`: as the rows around a selection have theirs read). */
async function page({ tf = '5', bars = ROWS[tf], copy = copyOf(bars.slice(-5)), later = null, prime = true, ...o } = {}) {
  memClear(); fakeDb._clear()
  const b = boot({ copies: copy ? { [tf]: copy } : {}, ...o })
  if (copy) await b.pf.deviceWarm('THIN', tf)
  await settle()
  if (later) { b.copies[tf] = later; await b.store.persist.refreshDevice(key(tf)); await settle() }
  answer(b, tf, bars)
  if (prime) { b.store.primeLake(key(tf)); await settle() }
  // (NON-VACUITY: the entry is the server's, and holds its rows)
  expect([b.store.peek(key(tf)).source, b.store.peek(key(tf)).bars.length]).toEqual(['rest', bars.length])
  return b
}

describe('a copy that begins on the listing day, the lake holding nothing older', () => {
  it('LD1 (red first) the server\'s answer from that day on: covered at any width, and nothing is asked for it', async () => {
    for (const tf of ['5', '60']) {
      const b = await page({ tf, prime: false })
      expect([tf, rows(b, tf), rows(b, tf, WIDE), b.asked.length], 'the index is not here yet').toEqual([tf, ROWS[tf].length, ROWS[tf].length, 0])
      b.store.primeLake(key(tf))
      await settle()
      const n = b.asked.length
      expect(b.asked.filter((u) => u.includes('/index/')).length).toBe(1)
      expect([tf, rows(b, tf), rows(b, tf, WIDE)]).toEqual([tf, COVER_ROWS, WIDE])
      expect([b.asked.length, b.sent.length]).toEqual([n, 0])
    }
  })

  const no = (over) => indexOf(FIRST, over)
  it.each([
    ['the lake has none of the symbol', null],
    ['the read failed', new Response('', { status: 503 })],
    ['another symbol\'s', no({ symbol: 'OTHER' })],
    ['it is no index', new Response('<html>', { status: 200 })],
    ['it has not this series', no({ series: { 15: { 2026: piece(FIRST) } } })],
    ['the series is empty', no({ series: { 5: {} } })],
    ['the series names no start', no({ series: { 5: { '2026Q4': piece(undefined) } } })],
    ['its stamp is more than a week old', no({ splits_as_of: '2026-11-10' })],
    ['it has no stamp', no({ splits_as_of: undefined })],
  ])('LD2 fails safe: %s', async (_, index) => {
    expect(rows(await page({ index }), '5')).toBe(234)
  })

  it('LD2b an index read on another day no longer speaks', async () => {
    const b = await page()
    expect(rows(b, '5')).toBe(COVER_ROWS)
    vi.setSystemTime(Date.UTC(2026, 10, 19, 4, 59))            // 23:59 in New York
    expect(rows(b, '5')).toBe(COVER_ROWS)
    vi.setSystemTime(Date.UTC(2026, 10, 19, 5, 1))
    expect(rows(b, '5')).toBe(234)
  })

  it('LD3 the lake holds older bars, an earlier company\'s: its own rows; an index that cuts them off itself: covered', async () => {
    const old = Date.UTC(2003, 8, 10, 13, 30) / 1000
    expect(rows(await page({ index: indexOf(old) }), '5')).toBe(234)
    expect(rows(await page({ index: no({ series: { 5: { '2003Q3': piece(old, { last: old + 900 }), '2026Q4': piece(FIRST) } } }) }), '5')).toBe(234)
    expect(rows(await page({ index: no({ series: { 5: { '2026Q4': piece(old, { from: FIRST }) } } }) }), '5')).toBe(COVER_ROWS)
  })

  it('LD4 a copy that begins later, within that day after the lake\'s first bar, or earlier: its own rows', async () => {
    for (const from of [1, 77, 78, 200]) expect([from, rows(await page({ bars: ROWS[5].slice(from) }), '5')]).toEqual([from, 234 - from])
    const pre = row(FIRST - 300, 0)                             // (pre-market rows of the listing day, in the lake and in the copy: covered)
    expect(rows(await page({ bars: [pre, ...ROWS[5]], index: indexOf(pre.t) }), '5')).toBe(COVER_ROWS)
    expect(rows(await page({ index: indexOf(pre.t) }), '5'), 'the lake has one the copy lacks').toBe(234)
    const before = row(at(13, 385), 0)                          // a regular bar of the Friday before: the daily series is out of date
    expect(rows(await page({ bars: [before, ...ROWS[5]], index: indexOf(before.t) }), '5')).toBe(235)
  })

  it('LD5 a copy with a hole marked in it: its own rows', async () => {
    for (const hole of [true, false]) {
      memClear(); fakeDb._clear()
      const b = boot({ copies: { 5: copyOf(ROWS[5].slice(0, 100), { through: ROWS[5][99].t + 300 }) } })
      const saved = ROWS[5].filter((_, i) => !hole || i < 120 || i >= 130)
      b.store.registry.getSnapshot(key('5'))
      b.store.registry.dispatch(key('5'), { type: ACTION.IDB_HIT, key: key('5'), payload: { sym: 'THIN', bars: saved, ...(hole ? { repair_from: saved[119].t } : {}) } })
      await b.pf.deviceWarm('THIN', '5')
      b.store.primeLake(key('5'))
      await settle()
      expect([b.store.peek(key('5')).localHoleFrom, rows(b, '5')]).toEqual(hole ? [saved[119].t, 224] : [null, COVER_ROWS])
    }
  })

  it('LD6 the device\'s word: none, or not known, and nothing is covered; the newest one counts; one timeframe\'s copy speaks for the others', async () => {
    for (const listedOn of [null, undefined, '2026-11-13', '2026-11-17']) expect([listedOn, rows(await page({ copy: copyOf(ROWS[5].slice(-5), { listedOn }) }), '5')]).toEqual([listedOn, 234])
    expect(rows(await page({ copy: null }), '5')).toBe(234)
    for (const [listedOn, want] of [[null, 234], ['2025-03-03', 234], [undefined, COVER_ROWS]]) {
      const b = await page({ later: copyOf(ROWS[5].slice(-5), { listedOn, through: through + 300 }) })
      expect([listedOn, rows(b, '5')]).toEqual([listedOn, want])
    }
    const b = await page()
    answer(b, '60', ROWS[60])
    expect(rows(b, '60')).toBe(COVER_ROWS)
  })

  it('LD7 the extended-hours view counts the rows it holds', async () => {
    expect(rows(await page(), '5', COVER_ROWS, true)).toBe(234)
  })

  it('LD8 the ways back: the browser\'s key, the server\'s kill, the device store\'s kill; the other rule\'s key is its own', async () => {
    const set = (k, v) => { localStorage.setItem(k, v); reload() }
    set(PRESS_LISTING_DAY_KEY, '0')
    expect(rows(await page(), '5')).toBe(234)
    expect(rows(await page({ copy: copyOf(ROWS[5], { rthWholeFrom: FIRST, rthListed: true }) }), '5'), 'a series the pack names').toBe(COVER_ROWS)
    set(PRESS_LISTING_DAY_KEY, '1')
    set(PRESS_WHOLE_NAME_KEY, '0')
    const b = await page()
    expect(rows(b, '5')).toBe(COVER_ROWS)
    cookie(CHART_SPEED_COOKIE, '0'); reload()
    expect(rows(b, '5'), 'the server\'s kill').toBe(234)
    cookie(CHART_SPEED_COOKIE, null); reload()
    expect(rows(b, '5')).toBe(COVER_ROWS)
    cookie(DEVICE_STORE_COOKIE, '0')
    expect(deviceStoreKilledNow(), 'the page did not see the kill').toBe(true)
    expect(rows(b, '5'), 'the device store\'s kill').toBe(234)
  })

  it('LD9 (red first) the prepare a wide view waits for: at once, nothing asked; switched off it asks the server and waits', async () => {
    const reported = async (o = {}) => {
      const body = { ticker: 'THIN', tf: '60', bars: ROWS[60], contract: 1, grid: 'rth-tv', session: 'rth', cache_key: 'b1:THIN:60:rth-tv', series_rev: 7000, history_rev: 7,
        verified_through: through, complete_through: through, tail_status: 'current', developing: null, held_from: Date.UTC(2003, 8, 10, 13, 30) / 1000 }
      const b = await page({ tf: '60', ...o, request: () => new Promise((r) => { setTimeout(() => r(body), 180) }) })
      if (o.lag) await settle(5 * o.lag)
      let got = null
      const t0 = Date.now()
      void b.pf.prepareForDisplay('THIN', '60', { showExtended: false, need: WIDE }).then((out) => { got = [out, Date.now() - t0] })
      await settle(6000)
      return [...got, b.sent.length]
    }
    const [out, ms, asked] = await reported()
    expect([out, ms < 50, asked]).toEqual(['current', true, 0])
    const far = await reported({ prime: false, lag: 30 })
    expect([far[0], far[1] >= 30, far[1] < 150], `the index came 30 ms after the press: ${far[1]} ms`).toEqual(['current', true, true])
    localStorage.setItem(PRESS_LISTING_DAY_KEY, '0'); reload()
    const off = await reported()
    expect([off[1] >= 180, off[2] >= 1], 'NON-VACUITY: nothing was waited for').toEqual([true, true])
  })

  it('LD10 the record\'s word: said where the listing day alone lets a short copy through', async () => {
    const word = (b, need, showExtended = false) => b.pf.byListingDay('THIN', '5', { showExtended, need })
    const b = await page()
    expect([word(b, WIDE), word(b, COVER_ROWS), word(b, 234), word(b, WIDE, true)]).toEqual([true, true, false, false])
    expect(word(await page({ prime: false }), WIDE)).toBe(false)
    expect(word(await page({ copy: copyOf(ROWS[5], { rthWholeFrom: FIRST, rthListed: true }) }), WIDE), 'the pack names it').toBe(false)
    answer(b, '5', ROWS[5], { series_from: FIRST })
    expect(word(b, WIDE), 'the server says that this is all').toBe(false)
    expect(b.pf.byListingDay('OTHER', '5', { showExtended: false, need: WIDE })).toBe(false)
  })

  it('LD11 the lake\'s word is the key\'s own series, and none for a daily key or a dated window', async () => {
    const source = createHistorySource({ fetch: async () => new Response(JSON.stringify(indexOf(FIRST, { series: { 5: { '2026Q4': piece(FIRST) }, 60: { 2026: piece(FIRST + 3600) } } })), { status: 200 }) })
    const feed = createHistoryFeed({ source })
    const at11 = (o) => feed.lakeFrom(keyOf({ sym: 'THIN', ...o }))
    expect([at11({ tf: '5' }), at11({ tf: '60' })]).toEqual([null, null])
    await source.loadIndex('THIN')
    expect([at11({ tf: '5' }), at11({ tf: '60' }), at11({ tf: '15' }), at11({ tf: 'D' })]).toEqual([FIRST, FIRST + 3600, null, null])
    expect(at11({ tf: '5', window: { to: at(18, 0) } })).toBe(null)
    expect(feed.lakeFrom(keyOf({ sym: 'OTHER', tf: '5' }))).toBe(null)
  })
})
