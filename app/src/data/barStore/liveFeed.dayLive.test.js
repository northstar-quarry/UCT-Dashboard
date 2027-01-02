// ⭐ (2027-01-01) THE RUNNING CANDLE OF A DAILY, WEEKLY OR MONTHLY CHART KEEPS UP WITH ITS DAY (`uct.dayLive` = '1'; liveFeed header, reducer `_olderDay`).
// A chart left and opened again within seconds stood still until its next question, up to five minutes; and a chart that stays open never got the
// volume right again that its first answer had missed. The real store, network and live feed on a made-up market: one trade a second (an open as heavy
// as a busy name's), its minutes sent as the stream sends them, and a server that reads the day so far every ten seconds, as the real one does.
//   L1 (red with the switch off) left for 1 or 5 s, D, W and M: the candle goes with the very next trade, whatever the answer says
//   L2 left for ten minutes: the range and the volume of the absence are healed by the first answer, though the stream's candle is newer by then
//   L3 (red with the switch off) the volume of a chart that stays open: near the truth after each answer, and never above it
//   L4 a PC whose clock is wrong, and a page whose estimate of the server's time is 4 s off: never above the truth
//   L5 what one minute adds, step by step (`foldMinute`)
//   L6 off by default: stands still and stays short, as before
//   L7 an answer that changes only the rows before it leaves the count where it was
//   L8 the stream silent, the price feed's own day volume moving the candle, with readings that dip and recover: nothing is counted twice
//   L9 (red before 2027-01-02) a quiet name, opened again when its last minute is over: its newest price, whatever comes first; the official close in
//      the evening and the next morning
//   L10 a minute's last trades that come after the next one began; what stamp a frame gives the candle
//   L11 a PC whose clock is so wrong that the page never believes the server's
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { foldMinute, foldAnchor, FOLD_CUT_MARGIN_MS } from './liveFeed'
import { keyOf } from './types'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { __resetLiveSoonForTests } from './liveSoonSwitch'
import { noteServerDate, serverNow, __resetServerClockForTests } from '../../lib/serverClock'

const OPEN = Date.UTC(2026, 10, 10, 14, 30) / 1000                 // Tue 2026-11-10 09:30 ET
const LABEL = { D: '2026-11-10', W: '2026-11-13', M: '2026-11-01' }
const OLD = { D: ['2026-11-06', '2026-11-09'], W: ['2026-10-30', '2026-11-06'], M: ['2026-09-01', '2026-10-01'] }
const io = { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} }

// ── the market: one trade a second, `P[i]` its price and `V[i]` its size, i seconds after the open; the peak and the low of the first hour lie in an absence ──
const N = 5400, P = [], V = []
for (let i = 0; i < N; i++) {
  const spike = i === 2100 ? 9 : i === 2200 ? -9 : 0
  P.push(+(100 + 3 * Math.sin(i / 700) + Math.sin(i / 37) / 5 + spike).toFixed(2))
  V.push(Math.round(i < 60 ? 400_000 - 4000 * i : i < 600 ? 160_000 * Math.exp(-(i - 60) / 400) + 15_000 : 20_000))
}
const agg = (from, to) => { let h = -Infinity, l = Infinity, v = 0; for (let i = from; i <= to; i++) { h = Math.max(h, P[i]); l = Math.min(l, P[i]); v += V[i] } return { o: P[from], h, l, c: P[to], v } }
/** The day after its trade `i`. */
const truth = (i) => agg(0, i)

let stores = [], slow = 0                                          // (`slow`: how many seconds the PC's clock is behind)
const pc = () => Date.now() / 1000, sec = () => Math.round(pc() + slow - OPEN)
const run = (ms) => vi.advanceTimersByTimeAsync(ms)
beforeEach(() => { vi.useFakeTimers(); slow = 0; localStorage.clear(); localStorage.setItem('uct.barsHistory.enabled', '0'); localStorage.setItem('uct.dayLive', '1'); __resetLiveSoonForTests(); __resetServerClockForTests({ wall: () => Date.now() }) })
afterEach(() => { for (const off of stores.splice(0)) off(); vi.useRealTimers(); localStorage.clear(); __resetLiveSoonForTests(); __resetServerClockForTests() })

/**
 * A page with a store at second `at` of the session. `known`: it has heard the server's clock, `off` s late; `early`: it had read its own before that.
 * The server reads the day at every tenth second and has it a second later; `fresh`: this very moment; `lag`: from the second
 * answer on so many seconds ago, and a row before it moves with each.
 */
function page(tf, at, { known = true, off = 0, early = false, fresh = false, lag = 0 } = {}) {
  vi.setSystemTime((OPEN + at - slow) * 1000)
  if (early) serverNow()
  if (known) noteServerDate(new Date(Date.now() + (slow - off) * 1000).toUTCString(), { sentAt: Date.now() - 20, receivedAt: Date.now() })
  const stream = fakeStream(), prices = fakePrices(), asked = []
  const store = createBarStore({
    stream, candle: fakeCandle(), prices, pushEnabled: () => true, history: null, device: null, io, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
    request: async () => {
      await run0(40)
      const i = fresh ? sec() : Math.max(0, Math.floor((sec() - 1) / 10) * 10 - (asked.length ? lag : 0)), rev = (OPEN + i + 1) * 1000, t = LABEL[tf], d = truth(i)
      asked.push(i)
      const old = OLD[tf].map((x) => ({ t: x, o: 99, h: 101, l: 98, c: 100, v: 5e6 + (lag ? asked.length : 0) }))
      return {
        ticker: 'ZZLIVE', tf, bars: [...old, { t, ...d }], contract: 1, grid: 'plain', session: null, cache_key: `b1:ZZLIVE:${tf}:plain`, series_rev: rev, history_rev: 5,
        newest_bar_is_forming: true, verified_through: null, sealed_through: null, complete_through: null, developing: { t, ...d, rev },
      }
    },
  })
  const key = keyOf({ sym: 'ZZLIVE', tf, session: 'rth' })
  const open = () => { const off = store.subscribe(key, () => {}, { session: 'rth' }); stores.push(off); return off }
  /** `n` seconds, each with its trade; `each(day)` after it. */
  const trade = async (n, each = null) => {
    for (let k = 0; k < n; k++) {
      await run(1000)
      const i = sec(), m = Math.floor(i / 60) * 60
      stream.emit('ZZLIVE', '1', { sym: 'ZZLIVE', tf: '1', t_s: OPEN + m, bar: { t: (OPEN + m) * 1000, ...agg(m, i), final: false, trade_ts: (OPEN + i) * 1000 }, rev: (OPEN + i) * 1000 + 3 })
      each?.(truth(i))
    }
  }
  return { store, stream, prices, open, trade, asked, candle: () => store.getSnapshot(key).developing, rows: () => store.getSnapshot(key).bars }
}
const run0 = (ms) => new Promise((r) => setTimeout(r, ms))
const short = (x, day) => 1 - x.v / day.v

describe('left and opened again', () => {
  it.each(['D', 'W', 'M'].flatMap((tf) => [1, 5].map((away) => [tf, away])))('L1 %s, %i s later: the candle goes with the next trade', async (tf, away) => {
    const w = page(tf, 1800), other = w.open()
    await w.trade(65)
    other()
    await w.trade(away)
    w.open()
    await w.trade(90, (day) => {
      const x = w.candle()
      expect([x.c, x.h, x.l]).toEqual([day.c, day.h, day.l])
      expect(x.v).toBeLessThanOrEqual(day.v)
    })
    expect(w.asked.length).toBe(2)                                  // (each opening its own question, and none more)
    expect(short(w.candle(), truth(sec()))).toBeLessThan(0.01)
  })

  it('L2 ten minutes later: what the absence made is there with the first answer', async () => {
    const w = page('D', 1800), other = w.open()
    await w.trade(65)
    other()
    await run(600_000)                                              // (the high and the low of the day, and nobody listening)
    expect(w.candle().h).toBeLessThan(truth(sec()).h)
    w.open()
    await w.trade(3)
    const day = truth(sec()), x = w.candle()
    expect([x.h, x.l, x.c]).toEqual([day.h, day.l, day.c])
    expect(x.v).toBeLessThanOrEqual(day.v)
    expect(short(x, day)).toBeLessThan(0.01)
  })
})

describe('the volume of a chart that stays open', () => {
  it.each([[60, 0.11, 0.02], [95, 0.11, 0.02], [300, 0.05, 0.02], [3625, 0.01, 0.01]])('L3 opened %i s after the open', async (at, first, later) => {
    const w = page('D', at); w.open()
    await w.trade(1)
    let worst = 0, worstLater = 0
    await w.trade(1500, (day) => {
      const x = w.candle()
      expect(x.v).toBeLessThanOrEqual(day.v)
      expect([x.h, x.l, x.c]).toEqual([day.h, day.l, day.c])
      if (sec() > at + 60) worst = Math.max(worst, short(x, day))
      if (sec() > at + 660) worstLater = Math.max(worstLater, short(x, day))      // (two more answers)
    })
    expect(worst).toBeLessThan(first)
    expect(worstLater).toBeLessThan(later)
  })

  it.each([50, -50].flatMap((behind) => [60, 95].flatMap((at) => [[behind, at, true], [behind, at, false]])))(
    'L4 a PC %i s behind, opened %i s after the open, the server\'s time known: %s', async (behind, at, known) => {
      slow = behind
      const w = page('D', at, { known }); w.open()
      await w.trade(1)
      await w.trade(700, (day) => { const x = w.candle(); expect(x.v).toBeLessThanOrEqual(day.v); if (known) expect(x.c).toBe(day.c) })
      expect(short(w.candle(), truth(sec()))).toBeLessThan(known ? 0.03 : 0.12)
    })

  it('L4b the page\'s estimate 4 s late, an answer read this very moment, in the first seconds of a minute', async () => {
    const w = page('D', 62, { off: 4, fresh: true }); w.open()
    await w.trade(1)
    await w.trade(200, (day) => expect(w.candle().v).toBeLessThanOrEqual(day.v))
    expect(short(w.candle(), truth(sec()))).toBeLessThan(0.05)
  })

  it('L4c a PC 50 s fast that had read its own clock before it heard the server\'s: counted from the answer on, not from a minute later', async () => {
    slow = -50
    const w = page('D', 95, { early: true }); w.open()
    expect(serverNow() / 1000 - OPEN).toBeCloseTo(145, 0)           // (the clock that never goes back is held there)
    await w.trade(50, (day) => expect(w.candle()?.v ?? 0).toBeLessThanOrEqual(day.v))
    expect(short(w.candle(), truth(sec()))).toBeLessThan(0.08)
  })
})

it('L5 what one minute adds to the base', () => {
  const min = (k) => OPEN + 60 * k, arrived = (OPEN + 600 + 30) * 1000, cut = arrived + FOLD_CUT_MARGIN_MS
  const st = { base: { t: Date.UTC(2026, 10, 10) / 1000, o: 100, h: 102, l: 98, c: 101, v: 5000 }, anchor: foldAnchor(arrived), cut, minutes: new Map(), rev: null }
  const v = (k, vol, ts) => foldMinute(st, { t: min(k), o: 101, h: 101, l: 100, c: 100.5, v: vol, ts }, 'D', 1).bar.v
  expect(v(9, 900, (min(10) - 1) * 1000)).toBe(5000)                // a minute before the arrival's: the base has it
  expect(v(10, 300, arrived - 200)).toBe(5000)                      // the running one, up to now
  expect(v(10, 450, cut - 1)).toBe(5000)                            // ...and up to the margin: the base may have it
  expect(v(10, 500, cut)).toBe(5000)
  expect(v(10, 620, cut + 1)).toBe(5000)                            // the first frame from after it: nobody knows what of the 620 is newer
  expect(v(10, 700, cut + 900)).toBe(5080)                          // what it grows by from there is new
  expect(v(10, 650, cut + 300)).toBe(5030)                          // (an older frame, late: less, never more)
  expect(v(10, 760, null)).toBe(5140)                               // (a frame without a time: the minute's rule stands)
  expect(v(11, 40, (min(11) + 2) * 1000)).toBe(5180)                // the next minute began after the margin: all of it
  expect(v(8, 5000, cut + 5000)).toBe(5180)                         // (a minute long over, corrected: never)
  expect(v(10, 400, cut - 50)).toBe(5040)                           // (a frame from before the margin, later still: it takes nothing away from the base)
  const old = { ...st, cut: null, minutes: new Map() }               // (no cut: the anchor alone, two minutes after the arrival's)
  expect(foldMinute(old, { t: min(11), h: 101, l: 100, c: 100.5, v: 40, ts: (min(11) + 2) * 1000 }, 'D', 1).bar.v).toBe(5000)
  expect(foldMinute(old, { t: min(12), h: 101, l: 100, c: 100.5, v: 40, ts: (min(12) + 2) * 1000 }, 'D', 1).bar.v).toBe(5040)
})

describe('L6 off, as it is by default', () => {
  beforeEach(() => { localStorage.removeItem('uct.dayLive'); __resetLiveSoonForTests() })
  it('opened again after a second the candle stands still', async () => {
    const w = page('D', 1800), other = w.open()
    await w.trade(65)
    other()
    await w.trade(1)
    w.open()
    await w.trade(1)
    const still = w.candle().c
    await w.trade(60)
    expect(w.candle().c).toBe(still)
    expect(truth(sec()).c).not.toBe(still)
  })
  it('the volume stays short', async () => {
    const w = page('D', 60); w.open()
    await w.trade(1501)
    expect(w.asked.length).toBe(6)
    expect(short(w.candle(), truth(sec()))).toBeGreaterThan(0.15)
  })
  it('an old minute told again gives the candle its stamp, as before', async () => {
    const w = quiet('D', [[5, 100, 900], [2990, 101, 50]], [{ i: 3000, rev: 3000 }], 3070); w.open()
    await run(100)
    w.told(2990, 3070.1)
    expect(w.candle()).toMatchObject({ src: 'push', rev: (OPEN + 3070.1) * 1000 })
  })
})

it('L7 an answer that says less of the running day, and something new of an old row: every trade after it counts as before', async () => {
  const w = page('D', 1795, { lag: 60 }); w.open()
  await w.trade(120)
  const before = { ...w.candle() }, asked = w.asked.length, row = w.rows()[0].v, from = sec()
  await w.trade(300, () => expect(w.candle().v).toBe(before.v + agg(from + 1, sec()).v))
  expect([w.asked.length - asked, w.rows()[0].v - row]).toEqual([1, 1])
})

it('L8 the stream silent: the price feed\'s day volume, its dips and recoveries', async () => {
  const w = page('D', 1795), say = (i, lag = 0) => w.prices.set('ZZLIVE', P[i], { volume: truth(i - lag).v, trade_ts: (OPEN + i) * 1000 })
  say(1795)
  w.open()
  await w.trade(65, () => say(sec()))
  const made = w.candle()
  expect([made.src, made.ticked ?? false]).toEqual(['push', false])
  w.stream.st.delivering = false
  for (let k = 1; k <= 30; k++) {
    await run(1000)
    say(sec(), k % 4 === 0 ? 6 : 0)
    const x = w.candle(), day = truth(sec())
    expect(x.ticked, `second ${k}`).toBe(true)
    expect(x.c).toBe(day.c)
    expect(x.v, `second ${k}`).toBeLessThanOrEqual(day.v)
    expect(x.v).toBeGreaterThanOrEqual(made.v)
  }
  expect(w.candle().v).toBeGreaterThan(made.v)
  w.stream.st.delivering = true
  await w.trade(60, (day) => { const x = w.candle(); expect(x.v).toBeLessThanOrEqual(day.v); expect(x.c).toBe(day.c) })
})

// ── a quiet name ──
/**
 * `T`: its trades [second after the open, price, size], nothing in between. `told(i, at)`: the minute of second `i` as it stands, sent at second `at`: a
 * frame carries the moment it is SENT, and a chart that comes back hears the newest minute again with the stamp of now (server feed_protocol relay_bars).
 * `says`: what the questions are answered, in turn: `i` the period up to this second, `rev` when the server wrote it, `late` ms on the way, `c` the
 * official close, `over` the day is a finished row.
 */
function quiet(tf, T, says, start) {
  const upTo = (i, from = 0) => {
    const x = T.filter(([s]) => s >= from && s <= i)
    return { o: x[0][1], h: Math.max(...x.map((q) => q[1])), l: Math.min(...x.map((q) => q[1])), c: x.at(-1)[1], v: x.reduce((a, q) => a + q[2], 0) }
  }
  vi.setSystemTime((OPEN + start) * 1000)
  noteServerDate(new Date(Date.now()).toUTCString(), { sentAt: Date.now() - 20, receivedAt: Date.now() })
  const stream = fakeStream(), t = LABEL[tf]
  let n = 0
  const store = createBarStore({
    stream, candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => true, history: null, device: null, io, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
    request: async () => {
      const a = says[Math.min(n++, says.length - 1)]
      await run0(a.late ?? 40)
      const row = { ...upTo(a.i), ...(a.c ? { c: a.c } : {}) }, rev = (OPEN + a.rev) * 1000
      return {
        ticker: 'ZZQUIET', tf, bars: [...OLD[tf].map((x) => ({ t: x, o: 99, h: 101, l: 98, c: 100, v: 5e6 })), { t, ...row }], contract: 1, grid: 'plain', session: null,
        cache_key: `b1:ZZQUIET:${tf}:plain`, series_rev: rev, history_rev: 5, newest_bar_is_forming: !a.over, verified_through: null, sealed_through: null,
        complete_through: null, developing: a.over ? null : { t, ...row, rev },
      }
    },
  })
  const key = keyOf({ sym: 'ZZQUIET', tf, session: 'rth' })
  return {
    upTo, go: (s) => run((OPEN + s) * 1000 - Date.now()), asked: () => n,
    open: () => { const off = store.subscribe(key, () => {}, { session: 'rth' }); stores.push(off); return off },
    told: (i, at = i) => {
      const m = Math.floor(i / 60) * 60, x = T.filter(([s]) => s >= m && s <= i).at(-1)[0]
      stream.emit('ZZQUIET', '1', { sym: 'ZZQUIET', tf: '1', t_s: OPEN + m, bar: { t: (OPEN + m) * 1000, ...upTo(i, m), final: false, trade_ts: (OPEN + x) * 1000 }, rev: at == null ? null : Math.round((OPEN + at) * 1000) })
    },
    send: (m, bar, at) => stream.emit('ZZQUIET', '1', { sym: 'ZZQUIET', tf: '1', t_s: OPEN + m, bar: { t: (OPEN + m) * 1000, final: false, trade_ts: null, ...bar }, rev: Math.round((OPEN + at) * 1000) }),
    candle: () => store.getSnapshot(key).developing, rows: () => store.getSnapshot(key).bars,
  }
}

describe('L9 a quiet name, opened again when its last minute is over', () => {
  // looked at from 10:31:40, a trade at 10:32:05; the day's high and the newest trade (11:05:40) while nobody looks; back at 11:06:10, no trade since 11:06:00
  const T = [[5, 100, 900], [3400, 101, 100], [3725, 102, 100], [4500, 108, 300], [5740, 95, 200], [6300, 96, 50]]
  const visit = async (w) => {
    const off = w.open()
    await w.go(3725)
    w.told(3725)
    await w.go(3730)
    expect(w.candle().c).toBe(102)
    off()
  }
  const back = async (w, sent) => { await w.go(5770); w.open(); await run(300); w.told(5740, sent); await run(900) }

  it.each([['D', 5755], ['D', 5765], ['W', 5765], ['M', 5765]].flatMap(([tf, rev]) => [[tf, rev, 5770.3], [tf, rev, null]]))(
    '%s, an answer over a second late, written at %i, the last minute told again at %j: its newest price', async (tf, rev, sent) => {
      const w = quiet(tf, T, [{ i: 3690, rev: 3690 }, { i: 5750, rev, late: 1400 }], 3700)
      await visit(w)
      await back(w, sent)
      expect(w.candle().c).toBe(95)                                 // (the frame alone: nothing else is here yet)
      await run(1000)
      expect(w.candle()).toMatchObject({ h: 108, l: 95, c: 95, v: w.upTo(5770).v })
      await w.go(6300)
      w.told(6300)
      expect(w.candle()).toMatchObject({ h: 108, l: 95, c: 96, v: w.upTo(6300).v })
    })

  it.each(['W', 'M'].flatMap((tf) => [[tf, 5770.3], [tf, null]]))('%s, its row not written since before the last visit, the next answer too from before the frame (sent %j)', async (tf, sent) => {
    const w = quiet(tf, T, [{ i: 3690, rev: 3690 }, { i: 3690, rev: 3690 }, { i: 5750, rev: 5769 }], 3700)
    await visit(w)
    await back(w, sent)
    expect([w.asked(), w.candle().c]).toEqual([2, 95])
    await w.go(6200)
    expect(w.asked()).toBeGreaterThan(2)
    expect(w.candle()).toMatchObject({ h: 108, l: 95, c: 95, v: w.upTo(6200).v })
  })

  it('the server\'s own candle, its stamp half an hour old: a minute from before it came sets no price', async () => {
    // (a row is stamped when it is written, and holds what was known when it was read: here a trade the minute told again does not have)
    const w = quiet('D', [...T.slice(0, 5), [5762, 96, 50]], [{ i: 3690, rev: 3690 }, { i: 5765, rev: 3800 }], 3700)
    await visit(w)
    await back(w, 5770.3)
    expect(w.candle()).toMatchObject({ h: 108, l: 95, c: 96, v: w.upTo(5770).v })
  })

  // left at three in the afternoon; the last trade at 15:59:50, the official close a little higher, written at 16:10
  const E = [[5, 100, 900], [19790, 103, 100], [23390, 97, 400]], close = { h: 103, l: 97, c: 97.25, v: 1400 }
  const noon = async (w) => { const off = w.open(); await w.go(19790); w.told(19790); await w.go(19800); expect(w.candle().c).toBe(103); off() }
  // (a week and a month still run in the evening; the day is a finished row from the bell on)
  it.each(['W', 'M'].flatMap((tf) => [[tf, 40], [tf, 1400]]))('%s in the evening, the answer after %i ms: the official close', async (tf, late) => {
    const w = quiet(tf, E, [{ i: 19780, rev: 19780 }, { i: 23400, rev: 24000, c: 97.25, late }], 19700)
    await noon(w)
    await w.go(25200)
    w.open()
    await run(300)
    w.told(23390, 25200.3)
    await run(2000)
    expect(w.candle()).toMatchObject(close)
    await run(900_000)                                              // (and the answers after it say the same)
    expect(w.candle()).toMatchObject(close)
  })
  it.each(['W', 'M'].flatMap((tf) => [
    [tf, 'its row written by that very question', [{ i: 23400, rev: 19780, c: 97.25 }, { i: 23400, rev: 25200.2, c: 97.25 }]],
    [tf, 'a slow answer', [{ i: 23400, rev: 24000, c: 97.25, late: 1400 }]],
  ]))('%s in the evening, %s; the last minute told again, then by a new connection, whose first frame has no stamp: the official close', async (tf, _, says) => {
    const w = quiet(tf, E, [{ i: 19780, rev: 19780 }, ...says], 19700)
    await noon(w)
    await w.go(25200)
    w.open()
    await run(300)
    w.told(23390, 25200.3)
    await run(800)                                                  // (a frame waits for a slow answer, a second at most)
    w.told(23390, null)
    expect(w.candle().c).toBe(97)                                   // (the last trade: nothing newer has come)
    await run(400_000)
    expect(w.candle()).toMatchObject(close)
  })
  it.each([['in the evening', 25200, 24000], ['the next morning', 81000, 38400]].flatMap((x) => [[...x, 40], [...x, 1400]]))(
    'D %s (second %i, its row written at %i), the answer after %i ms: the finished day is the server\'s', async (_, at, rev, late) => {
      const w = quiet('D', E, [{ i: 19780, rev: 19780 }, { i: 23400, rev, c: 97.25, over: true, late }], 19700)
      await noon(w)
      await w.go(at)
      w.open()
      await run(300)
      w.told(23390, at + 0.3)
      await run(500)
      w.told(23390, null)
      await run(1500)
      expect(w.candle()).toBe(null)
      expect(w.rows().at(-1)).toMatchObject(close)
    })
  it('D left a moment before the bell with every trade counted, the evening\'s answer slow: the finished day is the server\'s, though it counts no more', async () => {
    const w = quiet('D', E, [{ i: 23300, rev: 23300 }, { i: 23400, rev: 24000, c: 97.25, over: true, late: 1400 }], 23300), off = w.open()
    await w.go(23390)
    w.told(23390)
    expect(w.candle()).toMatchObject({ c: 97, v: close.v })
    await w.go(23395)
    off()
    await w.go(25200)
    w.open()
    await run(300)
    w.told(23390, 25200.3)
    await run(800)
    w.told(23390, null)
    await run(1500)
    expect(w.candle()).toBe(null)
    expect(w.rows().at(-1)).toMatchObject(close)
  })
  it('a new connection\'s first frame, without a stamp and a trade behind: it changes nothing', async () => {
    const w = quiet('D', [[5, 100, 900], [3722, 101, 50], [3725, 102, 100]], [{ i: 3700, rev: 3700 }], 3700); w.open()
    await w.go(3725)
    w.told(3725)
    const now = w.candle()
    expect(now.c).toBe(102)
    w.told(3722, null)
    expect(w.candle()).toEqual(now)
  })
})

it('L10 a minute\'s last trades, told after the next minute began: they count at once, and the candle is as new as the newest minute', async () => {
  const w = quiet('D', [[5, 100, 900]], [{ i: 3000, rev: 3000 }], 3000); w.open()
  await w.go(3360)
  w.send(3300, { o: 101, h: 101, l: 101, c: 101, v: 100 }, 3359.5)
  w.send(3360, { o: 102, h: 102, l: 102, c: 102, v: 10 }, 3360.1)
  w.send(3300, { o: 101, h: 104, l: 101, c: 104, v: 150 }, 3360.2)  // (the minute before, whole)
  expect(w.candle()).toMatchObject({ h: 104, c: 102, v: 1060, rev: (OPEN + 3360.1) * 1000 })
  w.send(3300, { o: 101, h: 104, l: 101, c: 104, v: 160 }, 3700)    // (told again much later: no newer than it was)
  expect(w.candle()).toMatchObject({ h: 104, c: 102, v: 1070, rev: (OPEN + 3360.1) * 1000 })
  w.send(3660, { o: 103, h: 103, l: 103, c: 103, v: 5 }, 3700.5)
  expect(w.candle()).toMatchObject({ h: 104, c: 103, v: 1075, rev: (OPEN + 3700.5) * 1000 })
})

describe('L11 a clock so wrong that the page never believes the server\'s (serverClock OFFSET_MAX_MS)', () => {
  it('a quarter of an hour fast: from the second answer on the price goes with the trades', async () => {
    slow = -900
    const w = page('D', 1800, { known: false }); w.open()
    await w.trade(330)
    expect(w.asked.length).toBe(2)
    await w.trade(120, (day) => expect(w.candle().c).toBe(day.c))
  })
  it('a quarter of an hour slow: opened again and again, the volume is off by no more than after the first time', async () => {
    slow = 900
    const w = page('D', 1800, { known: false }); let off = w.open()
    await w.trade(20)
    const over = w.candle().v - truth(sec()).v
    for (let k = 0; k < 5; k++) { off(); await w.trade(2); off = w.open(); await w.trade(10) }
    expect(w.candle().v - truth(sec()).v).toBeLessThanOrEqual(over)
  })
})
