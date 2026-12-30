// THE DAILY CHART OF A TICKER THAT HAS NOT TRADED TODAY, FROM THE DEVICE'S COPY (2026-12-29; quietDaily.js, pressSwitch `quietDaily`).
// Through the real store (registry + reducer + persist + network), a fake device and a server that answers when told.
// Thu 2026-12-10 11:00 ET; the copy ends Wed 12-09 and carries the device's word that the server holds no row of 12-10.
//   QD1 the switch off: refused as before (status:provisional, dailyCopyRefused), whatever the witnesses say
//   QD2 'two': shown with the pack or a price row without an open beside the word; never on the word alone, a marked row, a
//       witness that saw a trade
//   QD3 'word': the word alone shows it
//   QD4 the word goes with its copy: three minutes on, a copy that does not carry it, a refused copy, an answered key: refused
//   QD5 the record (`quietSeen`): what the rule would have done with the switch off, and the server's later answer against it;
//       nothing for a copy that holds today, an answered key, an intraday chart, a W without the word
//   QD7 a copy that ends days earlier (a unit, a warrant): the same rule, once the build named it whole through the previous session
//       (`day_ok`); in the session and after its close; without the name, with another day's, or with the switch off: refused
//   QD6 the page's own witnesses are the ones asked (the price store, what its last answer left out, the today pack)
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf, ACTION } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'
import { __setPressDayMarkForTests } from '../../components/chart/pressSwitch'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
const page = vi.hoisted(() => ({ rows: {}, leftOutAt: null, pack: { usable: false, date: '', bar: null } }))
vi.mock('../../hooks/livePriceStore', async (orig) => ({ ...(await orig()), getSnapshot: () => page.rows, leftOutAt: () => page.leftOutAt }))
vi.mock('../../lib/todayPackClient', async (orig) => ({ ...(await orig()), todayPackUsable: () => page.pack.usable, todayPackDate: () => page.pack.date, getTodayBar: () => page.pack.bar }))

const NOW = Date.UTC(2026, 11, 10, 16, 0)
const day = (d) => Date.UTC(2026, 11, d) / 1000
const days = (last, n = 700) => {
  const out = []
  for (let t = day(last); out.length < n; t -= 86400) { const w = new Date(t * 1000).getUTCDay(); if (w !== 0 && w !== 6) out.unshift({ t, o: 50, h: 51, l: 49, c: 50.5, v: 1000 }) }
  return out
}
const copy = (rows, over = {}) => ({ rows, n: rows.length, through: NOW / 1000 - 60, savedAt: NOW - 60_000, formingT: null, lastT: rows.at(-1).t, wholeFrom: rows[0].t, noDayRow: '2026-12-10', of: {}, ...over })

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW); localStorage.clear()
  Object.assign(page, { rows: {}, leftOutAt: null, pack: { usable: false, date: '', bar: null } }) })
afterEach(() => { vi.useRealTimers(); localStorage.clear(); __setPressDayMarkForTests(null) })

const NONE = { price: 'none', pack: 'none' }
function boot({ mode = 'off', says = NONE, own = false } = {}) {
  const cur = { D: null, W: null }
  let answer = null
  const request = vi.fn(() => new Promise((res) => { answer = res }))
  const device = { peek: () => null, read: async (_s, tf) => cur[tf] ?? null, packsHere: () => true }
  const io = { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} }
  const store = createBarStore({ request, device, io, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: null })
  const seen = { says }
  const pf = createPrefetch({ store, tickerMeta: () => {}, now: () => Date.now(), seedable: () => false, quietMode: () => mode, ...(own ? {} : { quietWitnesses: () => seen.says }) })
  const land = async (c, tf = 'D') => {
    cur[tf] = c
    const key = keyOf({ sym: 'QUIT', tf })
    store.registry.getSnapshot(key); store.registry.acquire(key)
    await store.persist.refreshDevice(key, { urgent: true, newer: true })
    await vi.advanceTimersByTimeAsync(30)
    return key
  }
  /** Both of the switch's questions, which must agree: may it be shown? */
  const shows = () => {
    const v = pf.deviceVerdict('QUIT', 'D'), refused = pf.dailyCopyRefused('QUIT', 'D')
    expect(v.paints, 'the switch and the chart rule disagree').toBe(!refused)
    return v.paints ? v.reason : `no:${v.reason}`
  }
  return { store, pf, land, shows, seen, answer: (body) => answer(body) }
}

describe('the quiet daily chart', () => {
  it('QD1 the switch off: refused, whatever the witnesses say', async () => {
    const w = boot({ says: { price: 'no-open', pack: 'lacks' } })
    const key = await w.land(copy(days(9)))
    expect([w.store.peek(key).source, w.store.peek(key).status], 'NON-VACUITY: the device copy holds the key').toEqual(['device', 'provisional'])
    expect(w.shows()).toBe('no:status:provisional')
    w.store.dispose()
  })

  it('QD2 the word and a second witness', async () => {
    const w = boot({ mode: 'two' })
    await w.land(copy(days(9)))
    for (const [says, shown] of [
      [{ price: 'none', pack: 'lacks' }, 'quiet'], [{ price: 'closed', pack: 'lacks' }, 'quiet'], [{ price: 'no-open', pack: 'none' }, 'quiet'],
      [NONE, 'no:status:provisional'], [{ price: 'closed', pack: 'none' }, 'no:status:provisional'], [{ price: 'left-out', pack: 'none' }, 'no:status:provisional'],
      [{ price: 'open', pack: 'lacks' }, 'no:status:provisional'], [{ price: 'no-open', pack: 'has' }, 'no:status:provisional'],
    ]) { w.seen.says = says; expect(w.shows(), JSON.stringify(says)).toBe(shown) }
    w.store.dispose()
  })

  it('QD3 the word alone', async () => {
    const w = boot({ mode: 'word' })
    await w.land(copy(days(9)))
    expect(w.shows()).toBe('quiet')
    w.seen.says = { price: 'open', pack: 'none' }
    expect(w.shows(), 'a price row that saw a trade ends it').toBe('no:status:provisional')
    w.store.dispose()
  })

  it('QD4 the word lives and dies with its copy', async () => {
    const on = () => boot({ mode: 'two', says: { price: 'none', pack: 'lacks' } })
    const a = on()
    await a.land(copy(days(9)))
    expect(a.shows(), 'CONTROL').toBe('quiet')
    vi.setSystemTime(NOW + 120_000)
    expect(a.shows(), 'the copy is three minutes old').not.toBe('quiet')
    vi.setSystemTime(NOW)
    await a.land(copy(days(9), { noDayRow: null, through: NOW / 1000 - 30 }))
    expect(a.shows(), 'a newer copy without the word').toBe('no:status:provisional')
    a.store.dispose()
    const b = on()
    await b.land(copy(days(8)))
    expect(b.shows(), 'a copy that lacks the previous session').not.toBe('quiet')
    b.store.dispose()
    // (a copy the store refuses, on another price basis than the saved rows it lands on: its word goes with it)
    const c = on()
    const key = keyOf({ sym: 'QUIT', tf: 'D' })
    c.store.registry.dispatch(key, { type: ACTION.IDB_HIT, key, payload: { sym: 'QUIT', bars: days(8, 90), saved_at: NOW - 3600e3 } })
    const before = c.store.peek(key)
    expect(before.source, 'NON-VACUITY: a saved copy').toBe('idb')
    await c.land(copy(days(9, 91).map((x) => ({ ...x, o: x.o * 2, h: x.h * 2, l: x.l * 2, c: x.c * 2 }))))
    expect(c.store.peek(key).bars.some((b) => b.c > 60), 'NON-VACUITY: refused').toBe(false)   // (nor are the saved rows held: prefetch.priceDispute.test.js)
    expect(c.store.peek(key).deviceRows === true).toBe(false)
    expect(c.store.persist.deviceNoDayOf(key), 'the refused copy’s word stayed').toBe(null)
    c.store.dispose()
  })

  it('QD7 a copy that ends days earlier, named whole through the previous session', async () => {
    const says = { price: 'none', pack: 'lacks' }
    for (const [name, mode, over, shown] of [
      ['named', 'two', { dayOk: '2026-12-09' }, 'quiet'], ['not named', 'two', {}, 'no:status:provisional'],
      ['named for the day before', 'two', { dayOk: '2026-12-08' }, 'no:status:provisional'], ['named, the switch off', 'off', { dayOk: '2026-12-09' }, 'no:status:provisional'],
      ['named, no word of today', 'two', { dayOk: '2026-12-09', noDayRow: null }, 'no:status:provisional'],
    ]) {
      memClear(); fakeDb._clear()
      const w = boot({ mode, says })
      const key = await w.land(copy(days(2), over))
      expect(w.store.peek(key).bars.at(-1).t, 'NON-VACUITY: it ends on 12-02').toBe(day(2))
      expect(w.shows(), name).toBe(shown)
      if (name === 'named') {
        expect(w.pf.quietSeen('QUIT', 'D')).toMatchObject({ last: '2026-12-02', whole: '2026-12-09', byWord: true, byTwo: true })
        w.seen.says = { price: 'open', pack: 'lacks' }
        expect(w.shows(), 'it traded').toBe('no:status:provisional')
        w.seen.says = NONE
        expect(w.shows(), 'no second witness').toBe('no:status:provisional')
      }
      w.store.dispose()
    }
    // after the close, before the next build
    const evening = Date.UTC(2026, 11, 10, 22, 30)
    vi.setSystemTime(evening); memClear(); fakeDb._clear()
    const w = boot({ mode: 'two', says })
    await w.land(copy(days(2), { dayOk: '2026-12-09', through: evening / 1000 - 60, savedAt: evening - 60_000 }))
    expect(w.shows()).toBe('quiet')
    w.store.dispose()
    // the build's mark switched off (pressSwitch `dayMark`): a copy that ends earlier is refused again, one that ends yesterday is not
    __setPressDayMarkForTests(false)
    vi.setSystemTime(NOW)
    for (const [last, shown] of [[2, 'no:status:provisional'], [9, 'quiet']]) {
      memClear(); fakeDb._clear()
      const x = boot({ mode: 'two', says })
      await x.land(copy(days(last), { dayOk: '2026-12-09' }))
      expect(x.shows(), `ends on 12-${last}`).toBe(shown)
      x.store.dispose()
    }
  })

  it('QD5 the record, with the switch off, and the server’s answer against it', async () => {
    for (const [last, wrong] of [[9, false], [10, true]]) {
      memClear(); fakeDb._clear(); vi.setSystemTime(NOW)
      const w = boot({ says: { price: 'left-out', pack: 'lacks' } })
      const key = await w.land(copy(days(9)))
      const sub = vi.spyOn(w.store.registry, 'subscribe')
      const q = w.pf.quietSeen('QUIT', 'D')
      expect(sub, 'the record subscribed to the entry: a chart holding it, to the store').not.toHaveBeenCalled()
      expect(q).toMatchObject({ word: '2026-12-10', age: 60, price: 'left-out', pack: 'lacks', last: '2026-12-09', byWord: true, byTwo: true, mode: 'off', src: 'device', wrong: null })
      w.store.ensure(key, { priority: 'visible' })
      await vi.advanceTimersByTimeAsync(200)
      w.answer({ ticker: 'QUIT', tf: 'D', bars: days(last).map((b) => ({ ...b, t: new Date(b.t * 1000).toISOString().slice(0, 10) })) })
      await vi.advanceTimersByTimeAsync(3000)
      expect(w.store.peek(key).restSeen, 'NON-VACUITY: answered').toBe(true)
      expect([q.wrong, q.answer?.last]).toEqual([wrong, `2026-12-${last === 9 ? '09' : '10'}`])
      expect(w.pf.quietSeen('QUIT', 'D'), 'an answered key is no such press').toBe(null)
      w.store.dispose()
    }
  })

  it('QD5 nothing for a copy that holds today, an intraday chart, a week without the word; a week with it', async () => {
    const w = boot({ says: { price: 'none', pack: 'lacks' } })
    await w.land(copy(days(10), { noDayRow: null, formingT: day(10) }))
    expect(w.pf.quietSeen('QUIT', 'D')).toBe(null)
    expect(w.pf.quietSeen('QUIT', '5')).toBe(null)
    const weeks = Array.from({ length: 60 }, (_, i) => ({ t: day(11) - (59 - i) * 7 * 86400, o: 50, h: 51, l: 49, c: 50.5, v: 1000 }))
    await w.land(copy(weeks, { noDayRow: null, formingT: day(11) }), 'W')
    expect(w.pf.quietSeen('QUIT', 'W')).toBe(null)
    await w.land(copy(weeks, { formingT: day(11), through: NOW / 1000 - 30 }), 'W')
    expect(w.pf.quietSeen('QUIT', 'W')).toMatchObject({ word: '2026-12-10', last: '2026-12-11', byTwo: true })
    w.store.dispose()
  })

  it('QD6 the page’s own witnesses', async () => {
    const w = boot({ mode: 'two', own: true })
    await w.land(copy(days(9)))
    const seen = () => { const q = w.pf.quietSeen('QUIT', 'D'); return [q.price, q.pack, w.shows()] }
    expect(seen()).toEqual(['none', 'none', 'no:status:provisional'])
    page.pack = { usable: true, date: '2026-12-10', bar: null }
    expect(seen()).toEqual(['none', 'lacks', 'quiet'])
    page.leftOutAt = NOW - 2000
    expect(seen()).toEqual(['left-out', 'lacks', 'quiet'])
    page.rows = { QUIT: { price: 50, day_open: 50, fetched_at_ms: NOW - 1000 } }
    expect(seen()).toEqual(['open', 'lacks', 'no:status:provisional'])
    w.store.dispose()
  })
})
