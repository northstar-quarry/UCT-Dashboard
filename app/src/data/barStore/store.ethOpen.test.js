// THE OPEN ON AN EXTENDED COPY (2026-12-31, eth lane). Two pages go through 09:30 New York with the same made-up trades, the same stream and the same
// server; one of them has the device's extended copy, the other only the server's answers. Judged against the trades themselves, moment by moment:
//   P1 a server that answers at once: from its answer on no candle of the page with the copy is wrong, old or missing
//   P2 a server that takes 6 s: from the moment the other page has a chart, the page with the copy draws nothing worse
//   P3 no server, and the chart was seen for half a second five minutes before, long enough for one trade: a candle that closed a minute or more
//      before the press is right in the first picture and stays so (reducer.js `_applyLocal`, store.deviceTickedAgain.test.js)
// What a first picture may lack until the answer: the last minute of a candle that closed less than 2.5 s before the press (the turn rule), as with
// the regular copies. The names: ACT trades all day, REG from 09:30 on, THIN now and then, LATE has a print of 09:29:50 that is heard at 09:30:21.
// (deviceStore/engine.ethOpen.test.js judges the copies themselves, minute by minute, against the server's rows.)
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf, DEV_SRC } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { et, wordOf } from './testing/quietMarket'
import { memClear } from '../../utils/barsMemCache'
import { _resetExtHours } from '../deviceStore/extHours'
import { setViewShowExtended } from '../../utils/viewSession'
import { etMinuteOfDay, etDateOf } from '../../components/chart/barTime'
import { isHolidayISO } from '../../utils/marketSession'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const FRI = '2026-11-20'
const T = (h, m = 0, s = 0) => et(FRI, h, m, s)
const STEP = { 1: 60, 5: 300, 15: 900, 30: 1800, '60e': 3600 }
const TFS = ['1', '5', '15', '30', '60']
const seriesOf = (tf) => (tf === '60' ? '60e' : tf)
const startOf = (t, tf) => Math.floor(t / STEP[seriesOf(tf)]) * STEP[seriesOf(tf)]
const cents = (x) => Math.round(x * 100) / 100

// ── the market: a name is its trades { t: traded at, at: heard at, p, v } ───────────────────────────────────────────────────────────────
const OFFS = [0.4, 2.1, 14.6, 27.3, 41.9, 56.2]
const wiggle = (i) => ((i * 7919) % 101) / 101 - 0.5
function minuteOf(t0, k) {
  const open = t0 >= T(9, 30)
  return OFFS.map((o, i) => ({ t: t0 + o, at: t0 + o, p: cents(open ? 22 + wiggle(k * 6 + i) * 1.2 + (t0 === T(9, 30) && i === 0 ? -0.9 : 0) : 20 + wiggle(k * 6 + i) * 0.3), v: open ? 5000 + i : 100 + i }))
}
const every = (from, to) => { const out = []; for (let t = from, k = 0; t <= to; t += 60, k++) out.push(...minuteOf(t, k)); return out }
const at = (list) => list.map(([h, m, s, p, v = 100]) => ({ t: T(h, m, s), at: T(h, m, s), p, v }))
const END = T(10, 6)
const NAMES = {
  ACT: every(T(4), END),
  REG: every(T(9, 30), END),
  THIN: at([[8, 7, 12, 20.1], [9, 2, 31, 20.2], [9, 21, 44, 20.15], [9, 33, 5, 21.9], [9, 33, 40, 21.7], [9, 52, 10, 22.3], [10, 4, 20, 22.1]]),
  // a print of 09:29:50 that is heard at 09:30:21, far outside its candle
  LATE: [...every(T(4), END), { t: T(9, 29, 50.2), at: T(9, 30, 21), p: 24, v: 900 }].sort((a, b) => a.at - b.at),
}
const fold = (ticks) => {
  if (!ticks.length) return null
  const by = [...ticks].sort((a, b) => a.t - b.t)
  return { o: by[0].p, h: Math.max(...by.map((x) => x.p)), l: Math.min(...by.map((x) => x.p)), c: by[by.length - 1].p, v: by.reduce((n, x) => n + x.v, 0) }
}
/** The candles of a name, from the trades heard by `heard` and traded before `below`. */
function candles(name, tf, { heard = Infinity, below = Infinity, from = -Infinity } = {}) {
  const by = new Map()
  for (const x of NAMES[name]) {
    if (x.at > heard || x.t >= below || x.t < from) continue
    const k = startOf(x.t, tf)
    if (!by.has(k)) by.set(k, [])
    by.get(k).push(x)
  }
  return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([t, list]) => ({ t, ...fold(list) }))
}
/** 720 candles or more of both sessions, before today. */
const _past = {}
function past(tf) {
  if (_past[tf]) return _past[tf]
  const step = STEP[seriesOf(tf)], days = []
  let n = 0
  for (let noon = T(12) - 86400; n < 720; noon -= 86400) {
    const day = etDateOf(noon), dow = new Date(`${day}T12:00:00Z`).getUTCDay()
    if (dow === 0 || dow === 6 || isHolidayISO(day)) continue
    const four = noon - (etMinuteOfDay(noon) - 240) * 60, rows = []
    for (let t = four; t < four + 16 * 3600; t += step) rows.push({ t, o: 20, h: 20.2, l: 19.8, c: 20.1, v: 1000 })
    days.unshift(rows)
    n += rows.length
  }
  return (_past[tf] = days.flat())
}

// ── the server ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** /api/bars with both sessions at `s`: a minute is stored 5.5 s after it ends, for every name together; the running candle is live. */
function answer(name, tf, s) {
  const landed = Math.floor((s - 5.5) / 60) * 60, roll = startOf(s, tf)
  const bars = [...past(tf), ...candles(name, tf, { heard: s - 5, below: landed }).filter((b) => b.t < roll)]
  const dev = candles(name, tf, { heard: s - 0.2, from: roll })[0] || null
  const own = NAMES[name].reduce((m, x) => (x.t < landed ? Math.max(m, Math.floor(x.t / 60) * 60 + 60) : m), 0)
  const proven = Math.min(landed, Math.max(own, s - 30))
  return {
    ticker: name, tf, bars, contract: 1, grid: 'eth-clock', session: 'eth', cache_key: `b1:${name}:${tf}:eth-clock`, series_rev: Math.floor(s * 1000), history_rev: 1,
    verified_through: proven, complete_through: bars[bars.length - 1].t + STEP[seriesOf(tf)], tail_status: proven >= roll ? 'verified' : 'unverified',
    ...(proven >= roll ? {} : { retry_after: 4 }), developing: dev ? { ...dev, rev: Math.floor(s * 1000) } : null,
  }
}

// ── a page ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
let fakeDb, open = []
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers() })
afterEach(() => { for (const s of open.splice(0)) s.dispose(); vi.useRealTimers(); _resetExtHours(); setViewShowExtended(false) })

/**
 * One page opens (name, tf) at `press` and is followed for `follow` s. `copy`: this browser holds the extended packs. `lag`: the device has a
 * minute that long after it ended. `serverS`: how long an answer takes; `down`: none before that moment. `push`: the bars stream delivers.
 */
async function page({ name, tf, press, copy, lag = 8, serverS = 0.09, down = 0, push = true, follow = 100, before = 0, stay = 4, join = 0 }) {
  memClear(); fakeDb._clear()
  vi.setSystemTime(Math.round((press - 1 - before) * 1000))
  _resetExtHours({ on: copy, account: copy })
  setViewShowExtended(true)
  const now = () => Date.now() / 1000
  const through = () => Math.floor((now() - lag) / 60) * 60
  const cache = new Map()
  const hit = () => {
    const thr = through()
    const rows = [...past(tf), ...candles(name, tf, { heard: thr + 2, below: thr })]
    const last = rows[rows.length - 1].t
    return { rows, n: rows.length, through: thr, savedAt: thr * 1000, formingT: tf !== '1' && last + STEP[seriesOf(tf)] > thr ? last : null, lastT: last, wholeFrom: null, eth: true }
  }
  const slot = `e${tf}`
  const trades = NAMES[name].map((x) => [x.t, x.p])
  const device = {
    tails: async (syms, sl) => syms.map((s) => (copy && s === name ? wordOf(trades, sl, through()) : null)),
    peek: (s, t) => { const c = cache.get(t); return copy && s === name && t === slot && c && now() - c.at < 20 ? c.hit : null },
    read: async (s, t, { newerThan = null } = {}) => {
      if (!copy || s !== name || t !== slot) return null
      const c = cache.get(t)
      if (c && now() - c.at < 20 && !(Number.isFinite(newerThan) && !(c.hit.through > newerThan))) return c.hit
      const h = hit()
      cache.set(t, { hit: h, at: now() })
      return h
    },
  }
  const stream = fakeStream(), prices = fakePrices(), candle = fakeCandle()
  let since = Infinity                                         // when this visit's chart was asked for
  stream.st.delivering = push && !join
  const on = () => { stream.st.delivering = push && now() >= since + join; return stream.st.delivering }
  const store = createBarStore({
    request: (url) => new Promise((resolve, reject) => {
      const t0 = now()
      const wait = Math.max(serverS, down ? down - t0 : 0)
      setTimeout(() => (String(url).startsWith('/api/bars/') ? resolve(answer(name, tf, now() - Math.min(0.05, serverS / 2))) : reject(new Error('not in this rail'))), wait * 1000)
    }),
    device, history: null, pushEnabled: () => push,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream, candle, prices, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  open.push(store)
  const pf = createPrefetch({ store, tickerMeta: () => {}, extended: () => true, visible: () => true, deviceSource: () => device })
  const key = keyOf({ sym: name, tf, session: 'eth' })
  const step = STEP[seriesOf(tf)]
  if (push) stream.st.live.set(`${name}:${tf}`, (press - 1200) * 1000)

  // what is heard from the press on: every trade 0.15 s after it, a candle's last word 1.2 s after its end
  const events = []
  for (const x of NAMES[name]) if (x.at + 0.15 > press - before && x.at < press + follow) events.push([x.at + 0.15, () => heard(x)])
  if (push) for (let e = startOf(press - before, tf); e <= press + follow; e += step) if (e + 1.2 > press - before) events.push([e + 1.2, () => ended(e - step)])
  events.sort((a, b) => a[0] - b[0])
  const frame = (t, row, final) => stream.emit(name, tf, { sym: name, tf, t_s: t, bar: { t: t * 1000, ...row, final }, final, rev: Date.now() })
  function heard(x) {
    if (!on()) { prices.set(name, x.p, { trade_ts: x.t * 1000, updated_at: now() }); candle.tick(name, x.p, x.t * 1000, Date.now()); return }
    const t = startOf(x.t, tf), row = candles(name, tf, { heard: now(), from: t, below: t + step })[0]
    if (row) { const { t: _t, ...r } = row; frame(t, r, t + step <= now() - 1.2) }
  }
  function ended(t) { if (!on()) return; const row = candles(name, tf, { heard: now(), from: t, below: t + step })[0]; if (row) { const { t: _t, ...r } = row; frame(t, r, true) } }

  const go = async (to) => {
    while (events.length && events[0][0] <= to) { const [t, fn] = events.shift(); await vi.advanceTimersByTimeAsync(Math.max(0, Math.round(t * 1000 - Date.now()))); fn() }
    await vi.advanceTimersByTimeAsync(Math.max(0, Math.round(to * 1000 - Date.now())))
  }
  let drawn = false, left = false                              // left: the first visit's running candle was made or moved by a trade
  const draw = () => {
    const s = store.peek(key)
    drawn ||= pf.peekDisplayable(name, tf, { showExtended: true }) || !!s?.restSeen
    if (!drawn) return { t: now(), rows: null, seen: false, src: null }
    if (!s || s.bars.length < 100) return { t: now(), rows: null, seen: false, src: null }          // (a running candle alone is not a chart)
    const map = new Map(s.bars.slice(-12).map((b) => [b.t, { ...b, shut: true }]))
    if (s.developing) map.set(s.developing.t, { ...s.developing, shut: false })
    return { t: now(), rows: map, seen: !!s.restSeen, src: s.source, n: s.bars.length }
  }
  if (before) {      // the page showed this very chart some minutes ago, for four seconds
    await go(press - before)
    since = now()
    const off = store.subscribe(key, () => {}, { session: 'eth', priority: 'urgent' })
    await go(press - before + stay)
    const d = store.peek(key)?.developing
    left = d?.ticked === true || d?.src === DEV_SRC.TICK
    off()
    since = Infinity
  }
  await go(press)
  drawn = false
  pf.peekDisplayable(name, tf, { showExtended: true })
  await vi.advanceTimersByTimeAsync(6)
  const shown = pf.peekDisplayable(name, tf, { showExtended: true })
  const first = draw()
  since = now()
  store.subscribe(key, () => {}, { session: 'eth', priority: 'urgent' })
  const seen = [first]
  for (const s of [0.05, 0.2, 0.5, 1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 60, 62, 65, 70, 80, 90, 99]) if (s < follow) { await go(press + s); seen.push(draw()) }
  store.dispose()
  open = open.filter((s) => s !== store)
  return { shown, seen, left }
}

// ── the comparison ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** How old is what this row says? 0: it is the newest; seconds: it was the truth until so long ago; 'never': it never was; 'no trade'. */
function ageOf(name, tf, row, t) {
  const start = row.t, list = NAMES[name].filter((x) => startOf(x.t, tf) === start && x.at <= t)
  if (!list.length) return 'no trade'
  for (let k = list.length; k > 0; k--) {
    const f = fold(list.slice(0, k))
    if (['o', 'h', 'l', 'c'].every((q) => Math.abs(f[q] - row[q]) < 1e-6)) return k === list.length ? 0 : Math.round((t - list[k].at) * 10) / 10
  }
  return 'never'
}
const hm = (t) => { const m = etMinuteOfDay(t); return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:${String(Math.floor(t % 60)).padStart(2, '0')}` }
function judge(name, tf, snap) {
  const out = new Map()
  if (!snap.rows) return null
  const step = STEP[seriesOf(tf)], from = startOf(T(9), tf)
  const due = new Set(NAMES[name].filter((x) => x.at <= snap.t && x.t >= from).map((x) => startOf(x.t, tf)))
  const newest = Math.max(...snap.rows.keys()), oldest = Math.min(...snap.rows.keys())            // (the last 12 candles are looked at)
  for (const t of due) if (!snap.rows.has(t) && t > oldest) out.set(t, { age: t < newest ? 'hole' : 'missing', since: Math.round((snap.t - NAMES[name].find((x) => startOf(x.t, tf) === t && x.at <= snap.t).at) * 10) / 10, shut: t + step <= snap.t })
  for (const [t, r] of snap.rows) if (t >= from) out.set(t, { age: ageOf(name, tf, r, snap.t), shut: t + step <= snap.t, row: [r.o, r.h, r.l, r.c] })
  return out
}
const worse = (a, b) => {
  if (!a) return false
  const rank = (x) => (!x ? 0 : x.age === 'never' || x.age === 'no trade' || x.age === 'hole' ? 1e6 : x.age === 'missing' ? 1e3 + x.since : x.age)
  return rank(a) > rank(b) + 1 && rank(a) > 2.5
}

const PRESSES = [['09:28:58', T(9, 28, 58)], ['09:30:01', T(9, 30, 1)], ['09:30:09', T(9, 30, 9)], ['09:30:45', T(9, 30, 45)], ['09:31:02', T(9, 31, 2.4)], ['09:35:01', T(9, 35, 1)], ['10:00:03', T(10, 0, 3)]]
/** ...and for a chart seen before: five minutes earlier a trade is heard 0.25 s after the press, in the midst of a 5, a 15 and a 30 / 60-minute candle. */
const AGAIN = [['09:37:02', T(9, 37, 2)], ['09:48:02', T(9, 48, 2)], ['10:03:02', T(10, 3, 2)]]
const JOIN = 0.6                                               // the stream takes a chart over so long after it was asked for
const wrong = (x) => x.age === 'never' || x.age === 'no trade' || x.age === 'hole' || (x.shut && typeof x.age === 'number' && x.age > 2.5)
/** What the page with the copy draws that is wrong, or (`both`) worse than what the page without it draws at that moment. */
async function compare(name, tf, how, presses = PRESSES) {
  const found = []
  let shown = 0, left = 0
  for (const [label, press] of presses) {
    const o = { name, tf, press, push: true, join: JOIN, ...how }
    const A = await page({ ...o, copy: true }), B = await page({ ...o, copy: false })
    if (A.shown) shown++
    if (A.left) left++
    A.seen.forEach((snap, i) => {
      if (i === 0 && !A.shown) return                           // (held, not shown: the switch waits)
      const a = judge(name, tf, snap), b = judge(name, tf, B.seen[i])
      for (const [t, x] of a || []) {
        if (!(b ? worse(x, b.get(t)) : wrong(x))) continue
        const after = Math.round((snap.t - press) * 100) / 100
        found.push({ both: !!b, after, closedFor: press - t - STEP[seriesOf(tf)], text: `${label} +${after}s: ${hm(t)} ${x.shut ? 'closed' : 'running'} ${x.age}` })
      }
    })
  }
  return { shown, left, texts: (keep) => found.filter(keep).map((e) => e.text) }
}

describe.each(Object.keys(NAMES))('%s', (name) => {
  it.each(TFS)('P1 %sm, a server that answers at once', async (tf) => {
    const r = await compare(name, tf, { serverS: 0.09 })
    expect(r.shown, 'NON-VACUITY: the copy was drawn').toBeGreaterThan(name === 'THIN' ? 0 : 3)
    expect(r.texts((e) => e.after >= 0.15)).toEqual([])
  }, 60_000)

  it.each(TFS)('P2 %sm, a server that takes 6 s', async (tf) => {
    const r = await compare(name, tf, { serverS: 6 })
    expect(r.texts((e) => e.both)).toEqual([])
  }, 60_000)

  it.each(TFS)('P3 %sm, no answer, seen for half a second 5 minutes before', async (tf) => {
    const r = await compare(name, tf, { serverS: 600, before: 300, stay: 0.5 }, AGAIN)
    // (1m: the copy is a minute behind at that moment, and a trade beyond a gap waits for the server: nothing is left behind)
    expect([r.shown, r.left], 'NON-VACUITY: drawn from the copy; a trade was heard in the first visit').toEqual([3, name === 'THIN' || tf === '1' ? 0 : 3])
    expect(r.texts((e) => e.closedFor >= 68)).toEqual([])
  }, 60_000)
})
