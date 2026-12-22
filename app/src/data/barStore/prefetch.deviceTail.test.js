// ⭐⭐ (2026-12-21, the regular-hours sweeps of 12-21: in a minute's first 4 s 83% of 1m symbol switches took over 250 ms, ten
// held `behind:proof-short` to the 4 s hang guard) THE MINUTE THAT JUST CLOSED, FROM THE DEVICE, UNDER A HELD ANSWER THAT
// LACKS IT (prefetch `_deviceTailJoin` / `_deviceTailWatch`). The switch asked, the server's answer came back without the
// minute that had just closed (bars-api stores it 3.3-6.4 s after the roll in the regular session), and the device's own
// feed, which has that minute ~3.5 s in, could no longer join: the answer held the key. While the switch is held
// (recheckBehind: every look of the hold) the device's copy is looked at, and its closed rows past the answer's newest one
// are added as the minute feed's finals. The switch's own rule then shows the chart: one paint, the closed minute in it.
//   T1 (red first) the device holds the minute at the look: it is the entry's newest closed row, the switch's rule reads the
//      copy current, the watcher is woken, and NO request was made
//   T2 (red first) the device gets it later (its early file landing): looked at every DEVICE_TAIL_LOOK_MS through the worker
//      (`newerThan` the copy held, the background lane), joined the moment a look finds it
//   T3 the watch ends DEVICE_TAIL_WATCH_MS after the switch's last look, and at DEVICE_TAIL_LOOKS_MAX looks
//   T4 a minute the device says did not trade is not a hole: the bar after it joins (the device is complete through the roll)
//   T5 the server keeps the last word: its own row of that minute replaces the joined one; an answer STILL without the
//      minute (the chart's own first ask, bars-api not there yet) leaves the joined bar in place: it never pops out
//   T6 a forming bar the answer left for a closed minute is closed by the device's bar of that minute
// Each of these REFUSES, the entry untouched and still behind (the hold stands exactly as before):
//   R1 the device copy is not complete through the roll (the frame's stamp: this symbol's minute is not vouched for)
//   R2 a row the two hold of today differs (a value; a row only one of them holds)
//   R3 the answer holds no row of today's session (no anchor)        R4 more than DEVICE_TAIL_ROWS_MAX rows past the anchor
//   R5 an extended view, a 5m key                                    R6 a chart is on the key
//   R7 a kill was seen                                               R8 no server answer holds the key (a saved copy)
//   R9 a forming bar of a closed minute the device has no bar for    R10 outside the regular session
//   R11 a device row past the anchor that is not a closed minute (the current one)
//   R12 the store holds the key for a full re-read (newestBarWhy 'reread')
// (review of #5783)
//   T7 (C1, red first) the entry holds a FORMING bar of M-1 stamped PAST its end, the device's tail is [M-1, M]: both are the
//      device's bars, value for value (the reducer's older-final path would have closed M-1 with the partial values)
//   T7b (C1) whatever the reducer answers, a row that is not the device's, value for value, is never counted as joined
//   T5b (C2) the server's row replaces the joined bar BY ITS REVISION: a smaller volume, other prices at an equal volume
//   T5c the switch's own re-ask, in flight at the join and landing after it still without the minute: the bar stays
//   T5d an answer whose rows were written BEFORE the minute closed (a partial bar of it) does not replace the joined bar:
//       its revision is its minute's end, not less
//   T8 (C4) ONE device read in flight per watch; a copy refused against this answer is not built into rows again until the
//      copy's stamp or the answer changes
// Real store, registry, reducer and prefetch; a fake device source; synthetic prices.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch, DEVICE_TAIL_LOOK_MS, DEVICE_TAIL_WATCH_MS, DEVICE_TAIL_LOOKS_MAX, DEVICE_TAIL_ROWS_MAX } from './prefetch'
import { ACTION } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
const kill = { seen: false }
vi.mock('../../lib/chartSpeed', async (orig) => ({ ...(await orig()), deviceStoreKillSeen: () => kill.seen }))

const et = (iso, hh, mm, ss = 0) => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d, hh + 5, mm, ss) / 1000 }
const DAY = '2026-12-08'                                   // a Tuesday
const ROLL = et(DAY, 10, 30)                                // 10:30:00 ET: the 10:29 minute has just closed
const NOW = ROLL + 2
const M = ROLL - 60                                         // the minute that just closed (its start)
const OPEN = et(DAY, 9, 30)
const row = (t, i = 0) => ({ t, o: 10 + (i % 7) / 100, h: 10.2 + (i % 7) / 100, l: 9.9, c: 10.1 + (i % 5) / 100, v: 100 + i })
/** Monday's regular session, and today's minutes 09:30 .. `through` (inclusive, a minute's start). */
const session = (through) => {
  const out = []
  for (let t = et('2026-12-07', 9, 30), i = 0; t < et('2026-12-07', 16, 0); t += 60, i++) out.push(row(t, i))
  for (let t = OPEN, i = 0; t <= through; t += 60, i++) out.push(row(t, 500 + i))
  return out
}
const RTH = { showExtended: false }

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); kill.seen = false; vi.useFakeTimers(); vi.setSystemTime(NOW * 1000) })
afterEach(() => { vi.useRealTimers() })

/**
 * A page whose server answer of ACTV 1m ends at `answerThrough` (default: the minute BEFORE the one that just closed, as
 * bars-api answers in a roll's first seconds), proof short of the roll; and a device source whose copy is `dev.rows`,
 * complete through `dev.through` (default: the same rows plus the minute that just closed, through the roll).
 */
function page({ answerThrough = M - 60, bars = null, extra = {}, tf = '1', sess = RTH, steady = undefined } = {}) {
  const state = { bars: bars ?? session(answerThrough), since: [], rev: 7000 }
  const answerOf = (url) => ({
    ticker: 'ACTV', tf, bars: /[?&]since=/.test(String(url)) ? state.since : state.bars, contract: 1, grid: 'eth-clock',
    session: sess.showExtended ? 'eth' : 'rth', cache_key: `b1:ACTV:${tf}:eth-clock`, series_rev: state.rev, history_rev: 7,
    verified_through: M, complete_through: null, tail_status: 'unverified', retry_after: 4, developing: null, ...extra,
  })
  const request = vi.fn(async (url) => answerOf(url))
  const store = createBarStore({
    request, history: null,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const dev = { rows: session(M), through: ROLL, formingT: null, built: 0 }
  // (`rows` is built when it is read, as the device source's hit does: `dev.built` counts it)
  const hit = () => (dev.rows ? { n: dev.rows.length, through: dev.through, formingT: dev.formingT, lastT: dev.rows[dev.rows.length - 1].t, savedAt: dev.through * 1000,
    get rows() { dev.built++; return dev.rows } } : null)
  const src = { peek: vi.fn(() => hit()), read: vi.fn(async () => hit()) }
  const pf = createPrefetch({ store, tickerMeta: () => {}, extended: () => sess.showExtended === true, deviceSource: () => src, ...(steady ? { steady } : {}) })
  const key = pf.keyFor('ACTV', tf, sess)
  const answer = async () => { await store.ensure(key, { session: sess.showExtended ? 'eth' : 'rth', until: [] }) }
  const last = () => { const b = store.peek(key).bars; return b[b.length - 1] }
  const look = () => pf.recheckBehind('ACTV', tf, sess)
  return { pf, store, request, dev, src, key, answer, last, look, state, sess, tf, answerOf }
}
/** An answered page, behind the clock by the minute that just closed (NON-VACUITY checked), its requests counted. */
async function held(o = {}) {
  const w = page(o)
  await w.answer()
  expect(w.store.peek(w.key).restSeen, 'NON-VACUITY: the server answered').toBe(true)
  if (o.behind !== false) expect(w.pf.peekDisplayable('ACTV', w.tf, w.sess), 'NON-VACUITY: behind the clock').toBe(false)
  w.asked = w.request.mock.calls.length
  return w
}
const untouched = (w, before) => {
  expect(w.store.peek(w.key), 'the entry is untouched').toBe(before)
  expect(w.pf.deviceTailStats().joins).toBe(0)
}

describe('the minute that just closed joins a held answer from the device', () => {
  it('T1 the device holds it at the look: the newest closed row, current by the switch\'s rule, the watcher woken, no request', async () => {
    const w = await held()
    expect(w.pf.newestBarWhy('ACTV', '1', RTH), 'the hold the sweeps recorded').toBe('proof-short')
    expect(w.last().t).toBe(M - 60)
    const wake = vi.fn()
    const off = w.pf.watch('ACTV', '1', RTH, wake)
    w.look()
    expect(w.last().t, 'never in the look\'s own task').toBe(M - 60)
    await vi.advanceTimersByTimeAsync(0)
    const want = w.dev.rows[w.dev.rows.length - 1]
    expect(w.last()).toMatchObject({ t: M, o: want.o, h: want.h, l: want.l, c: want.c, v: want.v, src: 'final' })
    expect(w.store.peek(w.key).developing ?? null).toBe(null)
    expect(w.pf.peekDisplayable('ACTV', '1', RTH), 'the switch\'s own rule shows it').toBe(true)
    expect(wake, 'the watcher is woken by the store').toHaveBeenCalled()
    expect(w.request.mock.calls.length, 'no request').toBe(w.asked)
    expect(w.src.read, 'the client\'s cache held it: no worker read').not.toHaveBeenCalled()
    expect(w.pf.deviceTailStats()).toMatchObject({ watches: 1, looks: 1, joins: 1, rows: 1, watching: 0 })
    w.look()                                                         // current now: there is no bar to bring, nothing is watched
    await vi.advanceTimersByTimeAsync(DEVICE_TAIL_LOOK_MS)
    expect(w.pf.deviceTailStats()).toMatchObject({ watches: 1, looks: 1, watching: 0 })
    expect(w.src.peek.mock.calls.every((c) => c[0] === 'ACTV' && c[1] === '1'), 'the regular-hours 1m copy').toBe(true)
    off()
  })

  it('T2 the device gets it later: looked at every DEVICE_TAIL_LOOK_MS through the worker, joined when a look finds it', async () => {
    const w = await held()
    const full = w.dev.rows
    w.dev.rows = full.slice(0, -1)                                   // the device lacks the minute too (its early file is not in)
    w.dev.through = M
    w.look()
    await vi.advanceTimersByTimeAsync(0)
    expect(w.last().t).toBe(M - 60)
    expect(w.src.read.mock.calls, 'one worker read, newer than the copy held, on the background lane').toEqual([['ACTV', '1', { newerThan: M }]])
    await vi.advanceTimersByTimeAsync(2 * DEVICE_TAIL_LOOK_MS)
    expect(w.src.read.mock.calls.length).toBe(3)
    expect(w.last().t, 'NON-VACUITY: still short').toBe(M - 60)
    w.dev.rows = full                                                // the early file lands on the device
    w.dev.through = ROLL
    await vi.advanceTimersByTimeAsync(DEVICE_TAIL_LOOK_MS)
    expect(w.last().t).toBe(M)
    expect(w.pf.peekDisplayable('ACTV', '1', RTH)).toBe(true)
    expect(w.request.mock.calls.length, 'no request').toBe(w.asked)
    const reads = w.src.read.mock.calls.length
    await vi.advanceTimersByTimeAsync(10 * DEVICE_TAIL_LOOK_MS)
    expect(w.src.read.mock.calls.length, 'joined: the watch is over').toBe(reads)
    expect(w.pf.deviceTailStats().watching).toBe(0)
  })

  it('T2b the worker\'s answer is looked at the moment it lands, not a look later', async () => {
    const w = await held()
    const full = w.dev.rows
    w.dev.rows = full.slice(0, -1)
    w.dev.through = M
    w.src.read.mockImplementationOnce(async () => { w.dev.rows = full; w.dev.through = ROLL; return null })
    w.look()
    await vi.advanceTimersByTimeAsync(0)
    expect(w.last().t, 'joined in the read\'s own continuation').toBe(M)
    await vi.advanceTimersByTimeAsync(5 * DEVICE_TAIL_LOOK_MS)
    expect(w.src.read).toHaveBeenCalledTimes(1)
  })

  it('T3 the watch ends DEVICE_TAIL_WATCH_MS after the switch\'s last look, and at DEVICE_TAIL_LOOKS_MAX looks', async () => {
    const w = await held()
    w.dev.rows = w.dev.rows.slice(0, -1)
    w.dev.through = M
    w.look()
    await vi.advanceTimersByTimeAsync(DEVICE_TAIL_WATCH_MS + 5 * DEVICE_TAIL_LOOK_MS)
    const n = w.src.read.mock.calls.length
    expect(n, 'NON-VACUITY: it looked').toBeGreaterThan(3)
    expect(n).toBeLessThanOrEqual(Math.ceil(DEVICE_TAIL_WATCH_MS / DEVICE_TAIL_LOOK_MS) + 1)
    await vi.advanceTimersByTimeAsync(20 * DEVICE_TAIL_LOOK_MS)
    expect(w.src.read.mock.calls.length, 'nothing after the watch').toBe(n)
    expect(w.pf.deviceTailStats().watching).toBe(0)
    // the switch looks again: watched again (a new watch)
    w.look()
    await vi.advanceTimersByTimeAsync(0)
    expect(w.src.read.mock.calls.length).toBe(n + 1)
    expect(w.pf.deviceTailStats()).toMatchObject({ watches: 2, watching: 1 })
    // ...and on a steady clock that stands still (the page's clock being corrected) one watch still ends: its looks are bounded
    const still = await held({ steady: () => 5000 })
    still.dev.rows = still.dev.rows.slice(0, -1)
    still.dev.through = M
    still.look()
    await vi.advanceTimersByTimeAsync(3 * DEVICE_TAIL_LOOKS_MAX * DEVICE_TAIL_LOOK_MS)
    expect(still.pf.deviceTailStats()).toMatchObject({ watches: 1, looks: DEVICE_TAIL_LOOKS_MAX, watching: 0 })
  })

  it('T4 a minute the device says did not trade: the bar after it joins', async () => {
    const w = await held({ answerThrough: M - 120 })
    w.dev.rows = w.dev.rows.filter((r) => r.t !== M - 60)            // no 10:28 bar on the device, complete through the roll
    w.look()
    await vi.advanceTimersByTimeAsync(0)
    const b = w.store.peek(w.key).bars
    expect(b.slice(-2).map((r) => r.t)).toEqual([M - 120, M])
    expect(w.pf.deviceTailStats()).toMatchObject({ joins: 1, rows: 1 })
  })

  it('T4b the two minutes that closed since the answer both join (DEVICE_TAIL_ROWS_MAX)', async () => {
    expect(DEVICE_TAIL_ROWS_MAX).toBe(2)
    const w = await held({ answerThrough: M - 120 })
    w.look()
    await vi.advanceTimersByTimeAsync(0)
    expect(w.store.peek(w.key).bars.slice(-3).map((r) => r.t)).toEqual([M - 120, M - 60, M])
    expect(w.pf.deviceTailStats()).toMatchObject({ joins: 1, rows: 2 })
    expect(w.pf.peekDisplayable('ACTV', '1', RTH)).toBe(true)
  })

  it('T5 the server keeps the last word: its own row of that minute replaces the joined one', async () => {
    const w = await held()
    w.look()
    await vi.advanceTimersByTimeAsync(0)
    expect(w.last()).toMatchObject({ t: M, src: 'final' })
    // the chart's own ask, answered while bars-api still lacks the minute: the joined bar stays (no bar pops out)
    const joined = w.last()
    w.state.since = [w.state.bars[w.state.bars.length - 1]]
    await w.store.ensure(w.key, { session: 'rth', until: [] })
    expect(w.request.mock.calls.length, 'NON-VACUITY: the server was asked again').toBeGreaterThan(w.asked)
    expect(w.last(), 'still the joined bar').toMatchObject({ t: M, v: joined.v, c: joined.c, src: 'final' })
    expect(w.pf.peekDisplayable('ACTV', '1', RTH)).toBe(true)
    const server = { ...row(M, 559), v: 4242 }
    w.state.since = [w.state.bars[w.state.bars.length - 1], server]
    await w.store.ensure(w.key, { session: 'rth', until: [] })
    expect(w.last()).toMatchObject({ t: M, v: 4242 })
    expect(w.last().src, 'the server\'s row').not.toBe('final')
  })

  it('T6 a forming bar the answer left for the closed minute is closed by the device\'s bar of it', async () => {
    // the answer was built just BEFORE the roll (the minute in progress as its forming bar, stamped then) and landed after it
    const partial = { t: M, o: 10, h: 10.05, l: 9.99, c: 10.01, v: 7 }
    const w = await held({ extra: { developing: partial, series_rev: (ROLL - 2) * 1000 }, behind: false })
    const s0 = w.store.peek(w.key)
    expect(s0.developing, 'NON-VACUITY: the entry holds a forming bar of the minute that closed').toMatchObject({ t: M, v: 7 })
    expect(w.pf.peekDisplayable('ACTV', '1', RTH), 'NON-VACUITY: behind (a partial bar of a closed minute is not the minute)').toBe(false)
    w.look()
    await vi.advanceTimersByTimeAsync(0)
    const want = w.dev.rows[w.dev.rows.length - 1]
    expect(w.last()).toMatchObject({ t: M, o: want.o, h: want.h, l: want.l, v: want.v, c: want.c })
    expect(w.store.peek(w.key).developing ?? null, 'no partial bar left').toBe(null)
    // (C3) the closed bar is never left called forming (`fromFeed`, minuteFeed's flag)
    const nf = w.store.peek(w.key).newestForming
    expect(!!nf && nf.t === M && nf.forming === true, 'a closed bar called forming').toBe(false)
    expect(w.pf.peekDisplayable('ACTV', '1', RTH)).toBe(true)
  })

  it('T7 a forming bar of M-1 stamped PAST its end and a tail of two: both are the device\'s bars, value for value', async () => {
    // the answer's newest closed row is M-2; it left a forming M-1 written a second after M-1 closed (a late seal)
    const partial = { t: M - 60, o: 10, h: 10.05, l: 9.99, c: 10.01, v: 7 }
    const w = await held({ answerThrough: M - 120, extra: { developing: partial }, behind: false })
    w.state.rev = (M + 1) * 1000
    await w.answer()
    const s0 = w.store.peek(w.key)
    expect(s0.developing, 'NON-VACUITY: a forming bar of M-1').toMatchObject({ t: M - 60, v: 7 })
    expect(s0.developing.rev, 'NON-VACUITY: stamped at or after its minute\'s end').toBeGreaterThanOrEqual(M * 1000)
    expect(s0.bars[s0.bars.length - 1].t, 'NON-VACUITY: the newest closed row is M-2').toBe(M - 120)
    expect(w.pf.peekDisplayable('ACTV', '1', RTH), 'NON-VACUITY: behind').toBe(false)
    w.look()
    await vi.advanceTimersByTimeAsync(0)
    const [a, b] = w.dev.rows.slice(-2)
    const got = w.store.peek(w.key).bars.slice(-2)
    expect(got[0]).toMatchObject({ t: M - 60, o: a.o, h: a.h, l: a.l, c: a.c, v: a.v })
    expect(got[1]).toMatchObject({ t: M, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v })
    expect(a.v, 'NON-VACUITY: the device\'s M-1 is not the partial one').not.toBe(7)
    expect(w.store.peek(w.key).developing ?? null).toBe(null)
    expect(w.pf.peekDisplayable('ACTV', '1', RTH)).toBe(true)
    expect(w.pf.deviceTailStats()).toMatchObject({ joins: 1, rows: 2 })
  })

  it('T7b whatever the reducer answers, a row that is not the device\'s is never counted as joined', async () => {
    const w = await held()
    const real = w.store.registry.feed.bind(w.store.registry)
    // a store that takes the final and answers with OTHER values in that bucket (what the older-final path did)
    const feed = vi.spyOn(w.store.registry, 'feed').mockImplementation((key, action) => {
      const next = real(key, action)
      const bars = next.bars.slice()
      bars[bars.length - 1] = { ...bars[bars.length - 1], v: 7 }
      return { ...next, bars }
    })
    w.look()
    await vi.advanceTimersByTimeAsync(0)
    expect(feed, 'NON-VACUITY: the row was offered').toHaveBeenCalledTimes(1)
    expect(w.pf.deviceTailStats()).toMatchObject({ joins: 0, rows: 0 })
    feed.mockRestore()
  })

  it('T5b the server\'s row replaces the joined bar by its revision: a smaller volume, other prices at an equal volume', async () => {
    for (const change of [(r) => ({ ...r, v: 3 }), (r) => ({ ...r, c: r.c - 0.07, l: r.l - 0.2 })]) {
      const w = await held()
      w.look()
      await vi.advanceTimersByTimeAsync(0)
      const joined = w.last()
      expect(joined).toMatchObject({ t: M, src: 'final' })
      // bars-api has stored the minute by now: its row, written 4 s after the roll (the series' revision is that write)
      const server = change({ t: M, o: joined.o, h: joined.h, l: joined.l, c: joined.c, v: joined.v })
      w.state.rev = (ROLL + 4) * 1000
      w.state.since = [w.state.bars[w.state.bars.length - 1], server]
      vi.setSystemTime((ROLL + 5) * 1000)
      await w.store.ensure(w.key, { session: 'rth', until: [] })
      expect(w.last()).toMatchObject({ t: M, o: server.o, h: server.h, l: server.l, c: server.c, v: server.v })
      expect(w.last().src, 'the server\'s row').not.toBe('final')
    }
  })

  it('T5d an answer written BEFORE the minute closed (a partial bar of it still in flight) does not replace the joined bar', async () => {
    const w = await held()
    w.look()
    await vi.advanceTimersByTimeAsync(0)
    const joined = w.last()
    expect(joined).toMatchObject({ t: M, src: 'final' })
    // an answer built two seconds before the roll, landing now: its newest row is the minute as it stood then
    w.state.rev = (ROLL - 2) * 1000
    w.state.since = [w.state.bars[w.state.bars.length - 1], { t: M, o: joined.o, h: joined.h, l: joined.l, c: joined.c - 0.03, v: 7 }]
    await w.store.ensure(w.key, { session: 'rth', until: [] })
    expect(w.request.mock.calls.length, 'NON-VACUITY: the server was asked again').toBeGreaterThan(w.asked)
    expect(w.last(), 'the closed bar, not the partial one').toMatchObject({ t: M, v: joined.v, c: joined.c })
    expect(w.pf.peekDisplayable('ACTV', '1', RTH)).toBe(true)
  })

  it('T5c the switch\'s own re-ask, in flight at the join and landing after it still without the minute: the bar stays', async () => {
    const w = await held()
    let land
    const gate = new Promise((r) => { land = r })
    w.request.mockImplementationOnce(async (url) => { await gate; return w.answerOf(url) })
    w.state.since = [w.state.bars[w.state.bars.length - 1]]              // bars-api still lacks the minute
    const asked = w.pf.recheckTail('ACTV', '1', RTH)                      // the hold's re-ask leaves...
    await vi.advanceTimersByTimeAsync(0)
    expect(w.request.mock.calls.length, 'NON-VACUITY: the re-ask is in flight').toBe(w.asked + 1)
    w.look()
    await vi.advanceTimersByTimeAsync(0)
    const joined = w.last()
    expect(joined, 'NON-VACUITY: joined while it was in flight').toMatchObject({ t: M, src: 'final' })
    land()                                                              // ...and lands after the join
    await asked
    await vi.advanceTimersByTimeAsync(0)
    expect(w.last()).toMatchObject({ t: M, v: joined.v, c: joined.c, src: 'final' })
    expect(w.pf.peekDisplayable('ACTV', '1', RTH)).toBe(true)
  })

  it('T8 one device read in flight per watch; a refused copy is not built into rows again until its stamp or the answer changes', async () => {
    // (a) the worker is busy (its answer does not come): the looks go on, the read is not asked again
    const a = await held()
    a.dev.rows = a.dev.rows.slice(0, -1)
    a.dev.through = M
    let answer
    a.src.read.mockImplementation(() => new Promise((r) => { answer = r }))
    a.look()
    await vi.advanceTimersByTimeAsync(5 * DEVICE_TAIL_LOOK_MS)
    expect(a.pf.deviceTailStats().looks, 'NON-VACUITY: it kept looking').toBeGreaterThanOrEqual(5)
    expect(a.src.read, 'one read in flight').toHaveBeenCalledTimes(1)
    answer(null)                                                        // ...it answers: the next look may ask again
    await vi.advanceTimersByTimeAsync(DEVICE_TAIL_LOOK_MS)
    expect(a.src.read).toHaveBeenCalledTimes(2)
    // (b) a copy that does not agree with the answer: its rows are built ONCE, however many looks
    const wrong = (rows) => rows.map((r) => (r.t === M - 300 ? { ...r, v: r.v + 1 } : r))
    const b = await held()
    const good = b.dev.rows
    b.dev.rows = wrong(good)
    b.dev.built = 0
    b.look()
    await vi.advanceTimersByTimeAsync(4 * DEVICE_TAIL_LOOK_MS)
    expect(b.pf.deviceTailStats().looks, 'NON-VACUITY').toBeGreaterThanOrEqual(4)
    expect(b.dev.built, 'built and walked once').toBe(1)
    expect(b.last().t).toBe(M - 60)
    // ...again when the copy's stamp moves (the device applied a minute): now it agrees, and joins
    b.dev.rows = good
    b.dev.through = ROLL + 1
    b.look()
    await vi.advanceTimersByTimeAsync(DEVICE_TAIL_LOOK_MS)
    expect(b.dev.built, 'the copy changed: judged again').toBe(2)
    expect(b.last().t, '...and joined').toBe(M)
    // (c) ...and again when the ANSWER changes (the same copy against other rows)
    const c = await held()
    c.dev.rows = wrong(c.dev.rows)
    c.dev.built = 0
    c.look()
    await vi.advanceTimersByTimeAsync(2 * DEVICE_TAIL_LOOK_MS)
    expect(c.dev.built).toBe(1)
    const s0 = c.store.peek(c.key)
    const tail = c.state.bars[c.state.bars.length - 1]
    c.state.rev = (ROLL + 3) * 1000
    c.state.since = [{ ...tail, v: tail.v + 5 }]                        // the server restates its newest row
    await c.store.ensure(c.key, { session: 'rth', until: [] })
    expect(c.store.peek(c.key), 'NON-VACUITY: the answer changed the entry').not.toBe(s0)
    c.look()
    await vi.advanceTimersByTimeAsync(DEVICE_TAIL_LOOK_MS)
    expect(c.dev.built, 'the answer changed: judged again').toBe(2)
  })
})

describe('...and refuses, the entry untouched, when a rule does not hold', () => {
  const tried = async (w) => {
    const before = w.store.peek(w.key)
    w.look()
    await vi.advanceTimersByTimeAsync(3 * DEVICE_TAIL_LOOK_MS)
    untouched(w, before)
    expect(w.request.mock.calls.length, 'no request').toBe(w.asked)
    return before
  }
  it('R1 the device copy is not complete through the roll', async () => {
    const a = await held()
    a.dev.through = ROLL - 1                                          // the minute's bar is there, the stamp does not vouch for it
    await tried(a)
    expect(a.pf.deviceTailStats().looks, 'NON-VACUITY: it looked').toBeGreaterThan(0)
  })
  it('R2 a row the two hold of today differs: a value, or a row only one of them holds', async () => {
    for (const change of [
      (rows) => rows.map((r) => (r.t === M - 300 ? { ...r, v: r.v + 1 } : r)),
      (rows) => rows.map((r) => (r.t === OPEN ? { ...r, c: r.c + 0.01 } : r)),
      (rows) => rows.filter((r) => r.t !== M - 600),                 // the device lacks a bar the answer has
      (rows) => rows.filter((r) => r.t !== M - 60),                  // ...its newest one (the anchor)
      (rows) => rows.filter((r) => r.t !== OPEN),                    // ...today's first one (the far end of what they share)
    ]) {
      const w = await held()
      w.dev.rows = change(w.dev.rows)
      await tried(w)
    }
    for (const lacks of [M - 600, OPEN]) {                           // the answer lacks a bar the device has (inside; the first)
      const w = await held({ bars: session(M - 60).filter((r) => r.t !== lacks) })
      await tried(w)
    }
    // CONTROL: Monday's rows are not compared (the device's seed and the answer may differ in depth)
    const c = await held()
    c.dev.rows = c.dev.rows.filter((r) => r.t >= OPEN)
    c.look()
    await vi.advanceTimersByTimeAsync(0)
    expect(c.last().t).toBe(M)
  })
  it('R3 the answer holds no row of today\'s session: no anchor', async () => {
    const w = await held({ bars: session(OPEN - 60) })
    w.dev.rows = [...session(OPEN - 60), row(M, 559)]
    await tried(w)
  })
  it('R4 more than DEVICE_TAIL_ROWS_MAX rows past the anchor', async () => {
    const w = await held({ answerThrough: M - 180 })
    await tried(w)
  })
  it('R5 an extended view, a 5m key', async () => {
    const ext = await held({ sess: { showExtended: true } })
    await tried(ext)
    // 5m: the 10:25 bucket has just closed too; the answer ends at 10:20, the device holds 10:25 through the roll
    const fives = session(M).filter((r) => r.t % 300 === 0)
    expect(fives[fives.length - 1].t, 'NON-VACUITY: the bucket that just closed').toBe(ROLL - 300)
    const five = await held({ tf: '5', bars: fives.slice(0, -1) })
    five.dev.rows = fives
    await tried(five)
    expect(five.src.peek, 'never looked at').not.toHaveBeenCalled()
    expect(ext.pf.deviceTailStats().watches + five.pf.deviceTailStats().watches, 'never watched').toBe(0)
  })
  it('R6 a chart is on the key', async () => {
    const w = await held()
    const off = w.store.subscribe(w.key, () => {}, { session: 'rth' })
    const before = w.store.peek(w.key)
    w.look()
    await vi.advanceTimersByTimeAsync(0)
    expect(w.store.peek(w.key).bars, 'no row added').toBe(before.bars)
    expect(w.pf.deviceTailStats()).toMatchObject({ watches: 0, joins: 0 })
    off()
  })
  it('R7 a kill was seen', async () => {
    const w = await held()
    kill.seen = true
    await tried(w)
    expect(w.pf.deviceTailStats().watches).toBe(0)
  })
  it('R8 no server answer holds the key (a saved copy alone)', async () => {
    const w = page()
    w.store.registry.dispatch(w.key, { type: ACTION.IDB_HIT, key: w.key, payload: { bars: session(M - 60), cache_key: 'b1:ACTV:1:eth-clock', history_rev: 7, series_rev: 900, verified_through: M } })
    expect(w.store.peek(w.key).bars.length, 'NON-VACUITY: the copy is held').toBeGreaterThan(100)
    w.asked = w.request.mock.calls.length
    await tried(w)
    expect(w.pf.deviceTailStats().watches).toBe(0)
  })
  it('R9 a forming bar of a closed minute the device has no bar for', async () => {
    const partial = { t: M - 60, o: 10, h: 10.05, l: 9.99, c: 10.01, v: 7 }
    const w = await held({ answerThrough: M - 120, extra: { developing: partial, newest_bar_is_forming: true }, behind: false })
    expect(w.store.peek(w.key).developing?.t, 'NON-VACUITY').toBe(M - 60)
    w.dev.rows = w.dev.rows.filter((r) => r.t !== M - 60)             // the device says 10:28 did not trade
    await tried(w)
  })
  it('R10 outside the regular session', async () => {
    const w = await held()
    vi.setSystemTime(et(DAY, 16, 0, 2) * 1000)
    w.dev.through = et(DAY, 16, 0)
    await tried(w)
    expect(w.pf.deviceTailStats().watches).toBe(0)
  })
  it('R11 a device row past the anchor that is not a closed minute', async () => {
    const w = await held()
    w.dev.rows = [...w.dev.rows.slice(0, -1), row(ROLL, 560)]         // only the minute in progress past the anchor
    w.dev.through = ROLL + 60
    await tried(w)
  })
  it('R12 the store holds the key for a full re-read', async () => {
    const w = await held()
    const s = w.store.peek(w.key)
    const peek = vi.spyOn(w.store, 'peek').mockReturnValue({ ...s, needsFull: true })
    expect(w.pf.newestBarWhy('ACTV', '1', RTH), 'NON-VACUITY').toBe('reread')
    w.look()
    await vi.advanceTimersByTimeAsync(3 * DEVICE_TAIL_LOOK_MS)
    peek.mockRestore()
    untouched(w, s)
    expect(w.pf.deviceTailStats().watches).toBe(0)
  })
})
