// AN INDEX'S HELD COPY AGAINST ITS SOURCE (2026-12-30, `uct.press.indexClock`; the rule: indexFeed.js; in the switch: prefetch.indexClock.test.js)
//   IF1 the server's own numbers: how long it answers from the copy it holds
//   IF2 random copies and moments: one shown at once lacks no candle its source has finished and holds none half-made, unless the server would answer
//       with that very copy (its own rule, written out here); whether the name's lateness is known here (VIX, RUT) or not
//   IF3 ...and one is asked again only where the answer would add a candle, finish one, or the day has just closed: no press waits for what it has
//   IF4 a day that is DONE stays so until the next session, at its source's own time (RUT: 09:45): nothing is added to it or changed
//   IF5 whose copies it judges: an index's own answers only
import { describe, it, expect, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createIndexFeed, daySettleMs, dayAgainMs, dayOpensMs, dayGoodMs, INDEX_KEPT_S, INDEX_LATE_S, INDEX_NAMES } from './indexFeed'
import { parseKey, keyOf } from './types'
import { bucketStartUnix, isRthBar } from '../../components/chart/barTime'
import { bucketEndUnix } from '../../components/chart/liveBuckets'
import { et, steady, rowsOf } from './testing/quietMarket'
import { __setPressIndexClockForTests } from '../../components/chart/pressSwitch'

const THU = '2026-11-19', FRI = '2026-11-20', MON = '2026-11-23'
/** Unix s that name's source has a trade in: every minute of its session, on both days. */
const market = (from, to) => [THU, FRI].flatMap((d) => steady(et(d, ...from), et(d, ...to)))
const NAMES = {
  SPX: { trades: market([9, 30], [15, 59]), late: 0 },
  VIX: { trades: market([4, 0], [16, 14]), late: 900 },
  RUT: { trades: market([9, 30], [15, 59]), late: 900 },
  DJX: { trades: market([9, 30], [15, 59]), late: 900 },   // (15 minutes late in this test alone, and not in INDEX_LATE_S)
}
const VIEWS = [['1', true], ['1', false], ['5', true], ['15', true], ['15', false], ['30', true], ['60', true], ['60', false]]
const clock = { now: 0 }
const gridOf = (p) => (p.grid === 'clock' ? { grid: 'clock' } : undefined)
const feed = createIndexFeed({
  now: () => clock.now * 1000, clockHours: gridOf, startOf: (t, p) => bucketStartUnix(t, p.tf, gridOf(p)), endOf: (t, p) => bucketEndUnix(t, p.tf, gridOf(p)),
  sessionOpen: (ms, ext) => [THU, FRI, MON].map((d) => (ext ? et(d, 4) : et(d, 9, 30))).filter((t) => t <= ms / 1000 && ms / 1000 < t + 20 * 3600).at(-1) ?? null,
})
const keyOn = (sym, tf, ext) => parseKey(keyOf({ sym, tf, session: ext ? 'eth' : 'rth' }))
/** The rows its source has at `at`: VIX's early and late ones in the regular-hours answer too, as the server sends them. */
const rowsAt = (sym, tf, ext, at) => rowsOf(NAMES[sym].trades, ext && tf === '60' ? '60e' : tf, { upto: at - NAMES[sym].late, rth: false })
/** The copy the store holds of an answer sent at `sent` from what the server read at `read` (api/index_bars.py: a candle forming then and over since is
 *  withheld; bar_contract.py: one still open is `developing`). */
function held(sym, tf, ext, read, sent) {
  const p = keyOn(sym, tf, ext), end = (b) => feed0.endOf(b.t, p)
  let bars = rowsAt(sym, tf, ext, read), developing = null
  const last = bars.at(-1)
  if (last && end(last) > sent) { developing = last; bars = bars.slice(0, -1) } else if (last && end(last) > read) bars = bars.slice(0, -1)
  return { bars, developing, refreshedAt: read, restSeen: true, verifiedThrough: null, tailStatus: null, error: null, needsFull: false, pendingHistoryRev: null }
}
const feed0 = { endOf: (t, p) => bucketEndUnix(t, p.tf, gridOf(p)) }
/** The candles this view draws that the source has finished at `at`, and the copy `s` lacks or holds half-made. */
function wrong(sym, tf, ext, s, at) {
  const p = keyOn(sym, tf, ext), have = new Map([...s.bars, ...(s.developing ? [s.developing] : [])].map((b) => [b.t, b]))
  return rowsAt(sym, tf, ext, at).filter((b) => (ext || isRthBar(b.t)) && feed0.endOf(b.t, p) <= at - NAMES[sym].late)
    .filter((b) => { const h = have.get(b.t); return !h || h.c !== b.c || h.h !== b.h || h.l !== b.l || h.v !== b.v })
}
const newest = (s) => (s.developing ?? s.bars.at(-1)).t
const rng = (seed) => { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }
/** `n` random copies of a view, each looked at from a random moment after it. */
function* looks(sym, tf, ext, n, seed) {
  const r = rng(seed)
  for (let i = 0; i < n; i++) {
    const when = r(), at = Math.floor(when < 0.1 ? et(FRI, 9, 30) + r() * 1200 : when < 0.75 ? et(FRI, 9, 32) + r() * 6.4 * 3600 : et(FRI, 4, 1) + r() * 15.9 * 3600)
    const read = Math.floor(at - (r() < 0.6 ? r() * 700 : r() * 6 * 3600)), sent = Math.min(at, Math.floor(read + r() * INDEX_KEPT_S[tf]))
    const s = held(sym, tf, ext, read, sent)
    clock.now = at
    const p = keyOn(sym, tf, ext), ix = feed.copy(s, p)
    if (s.bars.length > 1) yield { s, p, ix, at, read, when: `read ${new Date((read - 18000) * 1000).toISOString().slice(5, 19)} looked at ${new Date((at - 18000) * 1000).toISOString().slice(5, 19)}` }
  }
}
/** Would the server answer a request at `at` from the copy it read at `read`, whose rows are `rows` (api/index_bars.py `_cached_series`: young, and neither
 *  its newest candle nor, before the close, the one after that has ended since)? */
function serverKeeps(rows, p, read, at) {
  const nxt = feed0.endOf(rows.at(-1).t, p), end = feed0.endOf(nxt, p), since = (t) => read < t && t <= at
  return at - read <= INDEX_KEPT_S[p.tf] && !since(nxt) && !(nxt < et(new Date((nxt - 18000) * 1000).toISOString().slice(0, 10), 16) && since(end))
}
afterEach(() => __setPressIndexClockForTests(null))

it('IF1 the server answers from the copy it holds as long as this says (api/index_bars.py `_TTL`)', () => {
  const py = readFileSync(path.resolve(process.cwd(), '../api/index_bars.py'), 'utf8')
  const said = /^_TTL = \{([\s\S]*?)\}/m.exec(py)[1]
  for (const [tf, s] of Object.entries(INDEX_KEPT_S)) expect([tf, Number(new RegExp(`"${tf}":\\s*(\\d+)`).exec(said)[1])]).toEqual([tf, s])
})

it('IF1b a day is final 45 minutes after the close for the names the server serves as an index, later than its own last correction; 5 for any other', () => {
  const py = readFileSync(path.resolve(process.cwd(), '../api/index_bars.py'), 'utf8')
  const names = [.../^INDEX_MAP = \{([\s\S]*?)^\}/m.exec(py)[1].matchAll(/^\s+"([A-Z]+)":/gm)].map((m) => m[1])
  expect([...(INDEX_NAMES ?? [])].sort()).toEqual(names.sort())
  expect(names.map(daySettleMs)).toEqual(names.map(() => 45 * 60_000))
  expect(['SPY', 'AAPL', 'VIXY', 'BRK.B'].map(daySettleMs)).toEqual([1, 1, 1, 1].map(() => 5 * 60_000))
  const again = Number(/^SETTLED_AFTER_CLOSE_S = (\d+) \* 60\b/m.exec(py)[1])
  expect(daySettleMs('SPX') / 60_000 - again, 'minutes left for the server to have read its source').toBeGreaterThanOrEqual(10)
  __setPressIndexClockForTests(false)
  expect(daySettleMs('SPX'), 'the index clock off').toBe(5 * 60_000)
})

it('IF1c it is asked for twice more, ten minutes after two of the server\'s own later reads, the second its last; never for any other name', () => {
  const py = readFileSync(path.resolve(process.cwd(), '../api/index_bars.py'), 'utf8')
  const [, from, to] = /^SETTLED_AGAIN_S = \{"D": tuple\(h \* 3600 for h in range\((\d+), (\d+)\)\)/m.exec(py).map(Number)
  const hours = Array.from({ length: to - from }, (_, k) => from + k), minutes = (dayAgainMs('SPX') ?? []).map((ms) => ms / 60_000)
  expect(minutes).toEqual([190, 370])
  for (const m of minutes) expect(hours, `${m} minutes after the close`).toContain((m - 10) / 60)
  expect(minutes.at(-1), 'the server\'s last').toBe(hours.at(-1) * 60 + 10)
  expect([...INDEX_NAMES].every((s) => dayAgainMs(s).length === 2)).toBe(true)
  expect(['SPY', 'AAPL', 'VIXY'].flatMap(dayAgainMs)).toEqual([])
  __setPressIndexClockForTests(false)
  expect(dayAgainMs('SPX'), 'the index clock off').toEqual([])
})

it('IF1d after the open the server may have no candle of today for as long as it keeps the bars it makes it from, and two minutes; VIX\'s and RUT\'s come late; 0 for any other name', () => {
  const py = readFileSync(path.resolve(process.cwd(), '../api/index_bars.py'), 'utf8')
  const tf = /^DEVELOPING_SOURCE_TF = "(\d+)"/m.exec(py)[1]
  for (const s of INDEX_NAMES) expect(dayOpensMs(s) / 1000 - (INDEX_LATE_S[s] ?? 0), s).toBe(INDEX_KEPT_S[tf] + 120)
  expect(['SPX', 'NDX', 'DJX', 'XSP', 'XND', 'VIX', 'RUT', 'SPY', 'IWM', 'VIXY'].map((s) => dayOpensMs(s) / 60_000)).toEqual([7, 7, 7, 7, 7, 22, 22, 0, 0, 0])
  __setPressIndexClockForTests(false)
  expect(dayOpensMs('SPX'), 'the index clock off').toBe(0)
})

it('IF1e after that its answer is good until the close for as long as the server keeps those bars, VIX\'s no longer; for ever for any other name, and with the index clock off or at `open`', () => {
  const py = readFileSync(path.resolve(process.cwd(), '../api/index_bars.py'), 'utf8')
  const tf = /^DEVELOPING_SOURCE_TF = "(\d+)"/m.exec(py)[1]
  for (const s of INDEX_NAMES) expect(dayGoodMs(s) / 1000, s).toBe(INDEX_KEPT_S[tf])
  expect(['SPX', 'VIX', 'SPY', 'AAPL', 'VIXY'].map((s) => dayGoodMs(s) / 60_000)).toEqual([5, 5, Infinity, Infinity, Infinity])
  for (const v of ['open', false]) { __setPressIndexClockForTests(v); expect([dayGoodMs('SPX'), dayOpensMs('SPX') > 0], String(v)).toEqual([Infinity, v === 'open']) }
})

describe.each(Object.keys(NAMES))('%s', (sym) => {
  it.each(VIEWS)('IF2, IF3 %s minutes, extended hours %s', (tf, ext) => {
    let shown = 0, asked = 0, idle = 0, same = 0
    for (const { s, p, ix, at, read, when } of looks(sym, tf, ext, 700, 7919 * Number(tf) + (ext ? 1 : 0))) {
      const n = feed.behind(ix, s, p, ext), bad = wrong(sym, tf, ext, s, at)
      if (n === 0) shown++; else asked++
      if (feed.same(ix, s, p, ext)) { same++; expect(serverKeeps(rowsAt(sym, tf, ext, read), p, read, at), `the server reads its source again, ${when}`).toBe(true) }
      else if (n === 0) expect(bad, `shown at once, ${when}`).toEqual([])
      if (n > 0 && !feed.done(ix, s, p, ext) && !bad.length && newest(s) === newest(held(sym, tf, ext, at, at))) {
        idle++
        // (not in the second its session opens: it has no trade yet)
        if (NAMES[sym].late === (INDEX_LATE_S[sym] ?? 0) && at - NAMES[sym].late !== et(FRI, 9, 30) && !(at >= et(FRI, 16))) expect.fail(`waits for what it has, ${when}`)
      }
    }
    expect([shown > 20, asked > 20, same > 10], `NON-VACUITY: ${shown} shown, ${same} of them the server's own copy, ${asked} asked, ${idle} for what it had`).toEqual([true, true, true])
  })
  it.each(VIEWS)('IF4 %s minutes, extended hours %s: a day that is over', (tf, ext) => {
    const p = keyOn(sym, tf, ext)
    const open = ext && sym === 'VIX' ? et(FRI, 4, 15) : et(FRI, 9, 30)
    const until = open === et(FRI, 9, 30) ? open + (INDEX_LATE_S[sym] ?? 0) : open   // (by its source's time, where the page knows it is late)
    let first = null
    for (let read = et(THU, 15, 50); read < et(THU, 18); read += 20) {
      const s = held(sym, tf, ext, read, read), ix = (clock.now = read + 1, feed.copy(s, p))
      const done = feed.done(ix, s, p, ext)
      if (!done) { expect(first, 'once done, always').toBe(null); continue }
      first ??= read
      for (const at of [et(THU, 19), et(THU, 23, 50), et(FRI, 2), until - 1]) {
        clock.now = at
        expect([feed.done(ix, s, p, ext), wrong(sym, tf, ext, s, at)], new Date(at * 1000).toISOString()).toEqual([true, []])
      }
      clock.now = open + 60 * Number(tf) + 900
      expect(feed.done(ix, s, p, ext), 'the next session is on').toBe(false)
      expect(feed.behind(ix, s, p, ext), '...and the copy behind it').toBeGreaterThan(0)
    }
    expect(first, 'NON-VACUITY').not.toBe(null)
  })
})

it('IF5 not judged: the switch off, a name the server judges, an answer without the time, a coin, a window, a copy no answer confirmed, an error, a read or a correction due', () => {
  clock.now = et(FRI, 11)
  const p = keyOn('SPX', '5', true), s = held('SPX', '5', true, et(FRI, 10, 59), et(FRI, 10, 59))
  expect(feed.copy(s, p)).toEqual({ at: et(FRI, 10, 59), late: 0 })
  expect(feed.copy(s, keyOn('VIX', '5', true)).late).toBe(900)
  for (const o of [{ refreshedAt: null }, { verifiedThrough: 1 }, { tailStatus: 'current' }, { tailStatus: 'unverified' }, { restSeen: false }, { error: 'x' }, { needsFull: true }, { pendingHistoryRev: 3 }, { bars: [] }]) {
    expect(feed.copy({ ...s, ...o }, p), JSON.stringify(o).slice(0, 40)).toBe(null)
  }
  for (const [k, why] of [[keyOn('BTCUSD', '5', true), 'a coin'], [keyOn('SPX', 'D', false), 'a day'], [{ ...p, window: 'x' }, 'a window'], [null, 'no key']]) {
    expect(feed.copy(s, k), why).toBe(null)
  }
  // (VIX's 1h bars were the clock's hours until 2026-12-31, and may be again after a way back of the server: judged by the copy's own candles)
  for (const sym of ['SPX', 'VIX']) {
    const k = keyOn(sym, '60', false), at = et(FRI, 10, 59), of = (slot) => ({ ...held(sym, '60', false, at, at), bars: rowsOf(NAMES[sym].trades, slot, { upto: et(FRI, 9) }) })
    expect([feed.copy(of('60'), k) !== null, feed.copy(of('60e'), k)], `${sym} by the regular hour: its hours from the open, the clock's hours`).toEqual([true, null])
  }
  __setPressIndexClockForTests(false)
  expect(feed.copy(s, p)).toBe(null)
})
