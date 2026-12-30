// ⭐ THE ANSWER FIRST, THEN A LATER CANDLE (2026-12-29; liveFeed `_answerFirst`). Since a chart's pair no longer waits for the
// pool to settle, its live frames can land before the chart's own answer. On a copy read before a roll they opened a later
// candle over the bars the copy lacks, or shut its half-formed one as it stood, and the copy then read as current and was
// painted so (independent review of #6811, finding 1).
// Real store, network, pool and facade; a held fake server; a stream that answers as production does (on connect the finals
// of the last 15 minutes, oldest first, then the running candle; `only`: the newest candle alone, as for a pair the edge has).
//   A1  (red first) read before the roll (a minute .. hours before; 1m .. 60m; regular and extended hours): until its answer
//       the copy has no hole and no wrong closed candle, and is never called displayable while it lacks a closed one; with
//       the answer it is whole, running candle included, in the same task
//   A2  a copy of the running candle moves with the FIRST live frame, before its answer: nothing waits that need not
//   A3  (red first) the same, over random times, timeframes, sessions, answer and connect times
//   A4  (red first) the answer is a delta the store refuses for a new history: not an answer, the full read behind it is
//   B1  a row ahead the stream already keeps current waits for nothing
//   B2  no answer: a chart on screen waits ANSWER_FIRST_MS at most for what follows its copy, as it always was; B3 a failed one: not at all
//   B4  the chart leaves while its frames wait: none lands
//   B5  (red first) a tick of a later candle waits too; one of the copy's own candle does not
//   B6  (red first) a daily bar folds the minutes into the answer's bar, never into the older copy's
//   B7  (red first) a second chart that changes the key's session before the answer changes nothing; after it, no wait
//   B8  (red first) a candle only the price ticks opened is not one the copy has: a live frame of it waits
//   B9  (red first) a hidden chart waits for its answer however long it takes; shown before it, LATER_FIRST_MS from then
//   B10 the switch off (liveSoonSwitch): nothing waits, exactly as before this change
//   B11 (red first) refused for a new history, in single steps; B12 (red first) a press on a hidden chart: 4 s from the press
// ...and a chart on the live stream before the press (prefetch.liveAhead / tailAhead: its name still being typed):
//   E1  (red first) the press finds the running candle: it is there with the answer's first look, no connect to wait for
//   E2  random times, timeframes, sessions, leads, answers: never a hole, never a wrong closed candle, from the first letter on
// ...and HOW A STREAM JOINS A COPY (`_place`; review of #6845: a roll between the answer and the stream's first frame):
//   F1  (red first) the closed candle is never painted half-formed; F2 the stream's own final closes the gap with no request
//   F3  (red first) a hidden chart the same; B18 on screen everything lands at once, as it always did
//   B13 (red first) what does not follow the copy waits, and lands right behind the final in between; B14 (red first) what
//       follows it needs no answer; B14b (red first) what the server's proof does not say; B15 a hole in between, in the session
//       or outside it; B22 a row a price tick closed as it stood; B26 (red first) the copy's own candle told again
//   B16 (red first) while frames wait the stream vouches for nothing on the copy; B19 once joined it carries it, until a break
//   B17 opened while a candle waits: the chart's own answer, LATER_FIRST_MS at most; B21 a tick the same; B24 a press
//   B20 (red first) a row ahead leaves out what does not follow; B23 one the stream keeps current goes on when its name is told;
//       B25 (red first) one whose copy is not there yet: a candle alone is no chart
// ...and THE ANSWER OVER A SECOND LATE, the chart on screen (2026-12-30; `_atMost`): what follows its copy lands after ANSWER_FIRST_MS
//   (B2), what does not waits on for the answer, LATER_FIRST_MS in all
//   C1  (red first) never a hole, never a wrong closed candle before the answer; whole with it; C2 the same over random times
//   C3  the switch `uct.wholeFirst` = 0: one second for both, as before; C4 a daily chart: one second, as before
//   B27 (red first, 2026-12-30) the same for a name still being typed; the chart that takes it over has the candle with its first look;
//       B28 its off switch, `uct.shortProof` = 0: with the server's answer, as before; B29 a chart that changes its session goes on
//   B30 (red first) pressed, left, pressed again: the first press's wait is over with it
// ...and RIGHT AFTER 09:30, over a copy of yesterday or of the pre-market:
//   O1  (red first) a regular chart has its candle as if the hours it does not show were there, an extended one waits for them; O3 the
//       same over a copy the browser saved, with the store's marks; O2 what the session itself lacks waits; O4 two charts, one extended;
//       O5 the session's last minute as price ticks left it
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { installFakeBarsServer, OPEN } from './testing/fakeBarsServer'
import { bucketStartUnix } from '../../components/chart/barTime'
import { bucketEndUnix } from '../../components/chart/liveBuckets'
import { inExtendedSession } from './extendedSession'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { ANSWER_FIRST_MS, LATER_FIRST_MS } from './liveFeed'
import { ACTION } from './types'
import { LIVE_SOON_KEY, SHORT_PROOF_KEY, WHOLE_FIRST_KEY, __resetLiveSoonForTests } from './liveSoonSwitch'
import * as pool from '../../lib/barsStreamManager'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const at = (h, m, s = 0) => (OPEN + ((h * 60 + m) - (9 * 60 + 30)) * 60 + s) * 1000
const hhmm = (t) => { const m = Math.round((t - OPEN) / 60 + 570); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}` }
const tick = (ms) => vi.advanceTimersByTimeAsync(ms)
const secs = () => Date.now() / 1000

// ── one truth for the server and the stream: a candle that is still forming has fewer trades than when it closes ──
const CLOSED = { o: 10, h: 11, l: 9, c: 10.5, v: 100 }
const forming = () => ({ o: 10, h: 10.2, l: 9.9, c: 10.1 + (Math.floor(Date.now() / 100) % 50) / 1000, v: 40 })
/** The day so far, `k` minutes after the open. */
const today = () => { const k = Math.floor((secs() - OPEN) / 60); return { o: 10, h: 10 + k / 10, l: 10 - k / 10, c: 10 + k / 100, v: 1000 * k } }
/** The grid of a pair: 60m bars start on the half hour in the regular session, on the hour in extended hours. */
const gridOf = (session) => ({ session })

class Stream {
  static all = []
  static rtt = 100
  static only = false                                          // on connect the newest candle alone (the edge, for a pair it already has)
  static again = null                                          // ms after a roll: the vendor's own minute bar, the closed candle once more
  constructor(url) {
    this.url = url; this.listeners = {}; this.onopen = null; this.onerror = null; this.closed = false
    Stream.all.push(this)
    setTimeout(() => { if (!this.closed) { this.onopen?.(); this._start() } }, Stream.rtt)
  }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn) }
  close() { this.closed = true }
  _emit(data) { (this.listeners.bar || []).forEach((fn) => fn({ data: JSON.stringify(data) })) }
  _start() {
    const p = new URL(this.url, 'http://x').searchParams
    const session = p.get('session') === 'eth' ? 'eth' : 'rth'
    const pairs = [p.get('bars'), p.get('ahead')].filter(Boolean).join(',').split(',').map((k) => k.split(':'))
    const sent = new Map(), again = new Map()
    const send = (sym, tf, t, bar, final) => this._emit({ sym, tf, rev: Math.round(Date.now()), final, t_s: t, ...(tf === '60' ? { session } : {}), bar: { t: t * 1000, ...bar, ...(final ? { final: true } : {}) } })
    const step = (first) => {
      if (this.closed) return
      for (const [sym, tf] of pairs) {
        const grid = gridOf(session)
        const cur = bucketStartUnix(Math.floor(secs()), tf, grid)
        const from = first ? (Stream.only ? cur : secs() - 15 * 60) : sent.get(sym + tf)
        const done = []
        for (let t = cur; done.length < 20;) {
          t = bucketStartUnix(t - 1, tf, grid)
          const end = bucketEndUnix(t, tf, grid)
          if (first && !Stream.only ? end < from : t < from) break
          if (inExtendedSession(t)) done.unshift(t)
        }
        for (const t of done) send(sym, tf, t, CLOSED, true)
        const prev = bucketStartUnix(cur - 1, tf, grid)
        if (Stream.again != null && Date.now() >= cur * 1000 + Stream.again && again.get(sym + tf) !== prev) {
          if (!first && inExtendedSession(prev)) send(sym, tf, prev, CLOSED, true)      // (one who connects later gets none)
          again.set(sym + tf, prev)
        }
        if (inExtendedSession(cur)) send(sym, tf, cur, forming(), false)
        sent.set(sym + tf, cur)
      }
      setTimeout(() => step(false), 100)
    }
    step(true)
  }
}

// (a name of its own for every chart: the page's memory keeps a copy from one test to the next)
let nth = 0
const name = () => { const n = nth++; return 'T' + [n / 676, n / 26, n].map((x) => String.fromCharCode(65 + Math.floor(x) % 26)).join('') }

function boot({ stream = pool, extended = false, modeFor } = {}) {
  const server = installFakeBarsServer({ modeFor: modeFor ?? (() => 'ok') })
  const held = globalThis.fetch
  globalThis.fetch = (...a) => held(...a).then((r) => {
    const json = r.json
    const part = (b, tf) => (b && typeof b.t === 'number' && bucketEndUnix(b.t, tf, {}) > secs() ? { ...b, ...forming() } : b)
    // (its 60m grid as the real one names it, bar_contract.grid_for: the fake server says the clock's for every timeframe)
    const grid = (b) => (b.tf === '60' && b.contract && !/[?&]session=eth/.test(String(a[0])) ? { grid: 'rth-tv', cache_key: `b1:${b.ticker}:60:rth-tv` } : {})
    // (its daily answer has no running day: the real one has)
    const daily = (b) => ({ ...b, bars: [{ t: '2026-11-09', ...CLOSED }, { t: '2026-11-10', ...today() }], contract: 1, grid: 'plain', cache_key: `b1:${b.ticker}:D:plain`,
      series_rev: Date.now(), history_rev: 1, complete_through: null, developing: { t: '2026-11-10', ...today(), rev: Date.now() } })
    const out = { ...r, json: async () => { const b = await json(); if (b?.tf === 'D' && !b.sealed) return daily(b); return Array.isArray(b?.bars) ? { ...b, ...grid(b), bars: b.bars.map((x) => part(x, b.tf)), developing: part(b.developing, b.tf) } : b }, clone: () => out }
    return out
  })
  const prices = fakePrices(), candle = fakeCandle()
  const store = createBarStore({ stream, pushEnabled: () => true, candle, prices, history: null, device: null, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn() })
  const pf = createPrefetch({ store, tickerMeta: () => {}, extended: () => extended, visible: () => true, random: () => 0, deepNeighbors: () => false })
  const answer = async () => { for (const c of server.open()) c.respond(); await server.flush(); await tick(0) }
  const serve = async (ms) => { for (let t = 0; t < ms; t += 10) { await tick(10); await answer() } }
  const session = extended ? 'eth' : 'rth'
  return { server, store, pf, prices, candle, answer, serve, session, key: (sym, tf) => pf.keyFor(sym, tf) }
}

/** What is wrong with the copy of `key` as it stands: closed candles that are missing between its first and its newest one,
 *  or that differ from the server's; `lacks`: the closed candles after its newest one. */
function faults(w, key, tf) {
  const s = w.store.peek(key)
  const grid = gridOf(w.session)
  const rows = s?.bars || []
  const dev = s?.developing
  const now = secs()
  const have = new Map(rows.map((b) => [b.t, b]))
  const newest = Math.max(rows.length ? rows.at(-1).t : -Infinity, dev ? dev.t : -Infinity)
  const missing = [], wrong = [], lacks = []
  if (!rows.length) return { missing, wrong, lacks, rows: 0 }
  for (let t = rows[0].t; bucketEndUnix(t, tf, grid) <= now; t = bucketEndUnix(t, tf, grid)) {
    if (!inExtendedSession(t)) continue
    if (t > newest) { lacks.push(hhmm(t)); continue }
    if (dev && dev.t === t) continue                           // still its forming one: the chart draws no forming bar of a closed bucket
    const b = have.get(t)
    if (!b) missing.push(hhmm(t))
    else if (b.c !== CLOSED.c || b.h !== CLOSED.h || b.l !== CLOSED.l || b.v !== CLOSED.v) wrong.push(`${hhmm(t)} c${b.c} v${b.v} ${b.src}`)
  }
  return { missing, wrong, lacks, rows: rows.length }
}

let db
beforeAll(() => { db = installFakeIndexedDB() })
beforeEach(() => {
  db._clear(); vi.useFakeTimers()
  localStorage.setItem('barspack.version', 'test'); localStorage.removeItem('uct.liveSoon'); localStorage.removeItem(WHOLE_FIRST_KEY); __resetLiveSoonForTests()
  Stream.all = []; Stream.rtt = 100; Stream.only = false; Stream.again = null; globalThis.EventSource = Stream
  vi.stubGlobal('requestAnimationFrame', (cb) => setTimeout(() => cb(0), 16)); vi.stubGlobal('cancelAnimationFrame', (id) => clearTimeout(id))
  pool._resetForTests()
})
afterEach(() => { pool._resetForTests(); vi.unstubAllGlobals(); vi.useRealTimers(); localStorage.removeItem('barspack.version'); for (const k of [LIVE_SOON_KEY, SHORT_PROOF_KEY, WHOLE_FIRST_KEY]) localStorage.removeItem(k); __resetLiveSoonForTests() })

/** `sym` was read at `visited`; at `now` a hidden chart takes it again on a busy pool (its last letter was typed), the answer
 *  takes `tail` ms. `look(ms)` is called every 10 ms until the answer, and `at(ms)` runs on. */
async function takenAgain({ tf, visited, now, tail, rtt = 100, extended = false, look = () => {}, modeFor, before = () => {}, ahead = 0, ask = 'liveAhead', aheadTail = Infinity, only = false, again = null, hidden = true }) {
  const sym = name(), other = name()
  vi.setSystemTime(visited)
  Stream.rtt = rtt; Stream.only = only; Stream.again = again
  const w = boot({ extended, modeFor })
  const key = w.key(sym, tf)
  w.store.subscribe(w.key(other, tf), () => {}, { session: w.session }); await w.serve(300)
  w.pf.prefetchBars([sym], tf, { urgent: true }); await w.serve(200)
  expect(w.store.peek(key)?.restSeen, 'NON-VACUITY: the server answered it before').toBe(true)
  const held = w.store.peek(key).developing?.t
  vi.setSystemTime(now); before(); await w.serve(1500)
  pool.subscribe('ZZ', '5', {})(); await tick(60)              // the pool has just been busy, as it is on every board
  if (ahead) {                                                 // (`ask`: its name is being typed, `ahead` ms before the chart takes it)
    w.pf[ask](sym, tf, { showExtended: extended, lane: 'typed' })
    for (let t = 0; t < ahead; t += 10) { if (t === aheadTail) await w.answer(); look(w, key, sym, t - ahead); await tick(10) }
  }
  const t0 = Date.now()
  const off = w.store.subscribe(key, () => {}, { hidden, session: w.session })
  const ms = () => Date.now() - t0
  while (ms() < tail) { look(w, key, sym, ms()); await tick(10) }
  const connected = Stream.all.some((e) => !e.closed && new URL(e.url, 'http://x').searchParams.get('bars')?.split(',').includes(`${sym}:${tf}`))
  await w.answer()
  return { w, key, sym, off, held, t0, ms, connected, end: () => { off(); w.store.dispose?.() } }
}

describe('A a chart taken again: its answer first, then its later candles', () => {
  const CASES = [
    ['1m, the minute before', { tf: '1', visited: at(10, 3, 40), now: at(10, 4, 30) }],
    ['1m, four minutes before', { tf: '1', visited: at(10, 0, 30), now: at(10, 4, 30) }],
    ['1m, 40 minutes before (the stream sends the last 15)', { tf: '1', visited: at(10, 0, 30), now: at(10, 41, 30) }],
    ['5m, the bar before', { tf: '5', visited: at(10, 4, 10), now: at(10, 6, 0) }],
    ['5m, 40 minutes before', { tf: '5', visited: at(10, 4, 10), now: at(10, 47, 0) }],
    ['15m, two hours before', { tf: '15', visited: at(10, 4, 10), now: at(12, 3, 0) }],
    ['60m, the bar before', { tf: '60', visited: at(10, 4, 10), now: at(10, 41, 0) }],
    ['5m in extended hours, read just after the close', { tf: '5', visited: at(16, 10, 30), now: at(17, 6, 0), extended: true }],
    ['1m in extended hours, the minute before', { tf: '1', visited: at(17, 5, 30), now: at(17, 6, 20), extended: true }],
    ['60m in extended hours, three hours before', { tf: '60', visited: at(14, 5, 30), now: at(17, 6, 20), extended: true }],
  ]
  for (const [name, o] of CASES) {
    for (const tail of [90, 420, 1700]) {
      it(`A1 ${name}; the answer takes ${tail} ms`, async () => {
        const seen = []
        const g = await takenAgain({ ...o, tail, look: (w, key, sym, ms) => {
          const f = faults(w, key, o.tf)
          if (f.missing.length || f.wrong.length) seen.push({ ms, ...f })
          if (f.lacks.length && !(o.extended && o.tf === '60') && w.pf.peekDisplayable(sym, o.tf)) seen.push({ ms, displayable: true, ...f })
        } })
        if (tail > 200) expect(g.connected, 'NON-VACUITY: its pair was on the stream before the answer').toBe(true)
        expect(seen.slice(0, 2), `before its answer, ${seen.length} times`).toEqual([])
        const s = g.w.store.peek(g.key)
        const cur = bucketStartUnix(Math.floor(secs()), o.tf, gridOf(g.w.session))
        expect(faults(g.w, g.key, o.tf)).toMatchObject({ missing: [], wrong: [], lacks: [] })
        expect(s.developing?.t, 'the running candle comes with the answer').toBe(cur)
        const c = s.developing.c
        await g.w.serve(500)                                   // and the live frames go on from there
        expect(faults(g.w, g.key, o.tf)).toMatchObject({ missing: [], wrong: [], lacks: [] })
        expect(g.w.store.peek(g.key).developing).toMatchObject({ t: cur, src: 'push' })
        expect(g.w.store.peek(g.key).developing.c).not.toBe(c)
        g.end()
      })
    }
  }

  it('A2 a copy of the running candle moves with the first live frame, long before its answer', async () => {
    let moved = null
    const g = await takenAgain({ tf: '5', visited: at(10, 5, 20), now: at(10, 7, 0), tail: 900, look: (w, key, _sym, ms) => {
      if (moved == null && w.store.peek(key).developing?.src === 'push') moved = ms
    } })
    // 30 ms of gather, the paint, 100 ms to connect
    expect(moved).toBeGreaterThan(0)
    expect(moved).toBeLessThanOrEqual(180)
    g.end()
  })

  for (const [name, o] of [CASES[2], CASES[5]]) {
    for (const full of [60, 300, 900]) {
      it(`A4 (red first) ${name}; its answer is refused for a new history, and the full read takes ${full} ms more`, async () => {
        let mode = 'ok'
        const seen = []
        const look = (w, key, sym, ms) => {
          const f = faults(w, key, o.tf)
          if (f.missing.length || f.wrong.length || (f.lacks.length && w.pf.peekDisplayable(sym, o.tf))) seen.push({ ms, ...f })
        }
        const g = await takenAgain({ ...o, tail: 250, look, modeFor: () => mode, before: () => { mode = 'rev:2' } })
        expect(g.w.store.peek(g.key), 'NON-VACUITY: it was refused').toMatchObject({ needsFull: true, invalidatedFor: 'history_rev' })
        for (const end = g.ms() + full; g.ms() < end;) { look(g.w, g.key, g.sym, g.ms()); await tick(10) }
        expect(seen.slice(0, 2), `before the full read, ${seen.length} times`).toEqual([])
        await g.w.answer()
        expect(g.w.store.peek(g.key).needsFull).toBe(false)
        expect(faults(g.w, g.key, o.tf)).toMatchObject({ missing: [], wrong: [], lacks: [] })
        expect(g.w.store.peek(g.key).developing?.t).toBe(bucketStartUnix(Math.floor(secs()), o.tf, gridOf(g.w.session)))
        await g.w.serve(300)
        expect(faults(g.w, g.key, o.tf)).toMatchObject({ missing: [], wrong: [], lacks: [] })
        expect(g.w.store.peek(g.key).developing).toMatchObject({ src: 'push' })
        g.end()
      })
    }
  }

  it('A3 random times, timeframes, sessions, answers and connections: never a hole, never a wrong closed candle', async () => {
    let seed = 20261229
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
    const pick = (a) => a[Math.floor(rnd() * a.length)]
    const bad = []
    let early = 0, late = 0
    for (let i = 0; i < 60; i++) {
      const extended = rnd() < 0.5
      const tf = pick(['1', '1', '5', '5', '15', '30', '60'])
      const now = at(extended ? 10 + Math.floor(rnd() * 9) : 10 + Math.floor(rnd() * 5), Math.floor(rnd() * 60), Math.floor(rnd() * 60))
      const visited = Math.max(at(9, 36), now - pick([20, 70, 200, 900, 2700, 9000]) * 1000)
      const o = { tf, extended, now, visited, tail: 40 + (rnd() < 0.2 ? 0 : Math.floor(rnd() * 200) * 10), rtt: 40 + Math.floor(rnd() * 200), only: rnd() < 0.5, again: pick([null, 300, 800]) }
      const tell = (f, more) => bad.push(JSON.stringify({ i, ...o, now: hhmm(now / 1000), visited: hhmm(visited / 1000), ...more, ...f }))
      const g = await takenAgain({ ...o, look: (w, key, sym, ms) => {
        const f = faults(w, key, tf)
        if (f.missing.length || f.wrong.length) tell(f, { ms })
        else if (f.lacks.length && !(extended && tf === '60') && w.pf.peekDisplayable(sym, tf)) tell(f, { ms, displayable: true })
      } })
      if (g.connected) early++; else late++
      const f = faults(g.w, g.key, tf)
      if (f.missing.length || f.wrong.length || f.lacks.length) tell(f, { with: 'the answer' })
      await g.w.serve(300)
      const f2 = faults(g.w, g.key, tf)
      if (f2.missing.length || f2.wrong.length) tell(f2, { after: 300 })
      g.end(); pool._resetForTests()
      if (bad.length > 5) break
    }
    expect(bad.slice(0, 3)).toEqual([])
    expect(early, 'NON-VACUITY: the stream came first').toBeGreaterThan(15)
    expect(late).toBeGreaterThan(0)
  }, 60_000)
})

describe('C the answer over a second late, the chart on screen', () => {
  const CASES = [
    ['1m, the minute before', { tf: '1', visited: at(10, 3, 40), now: at(10, 4, 30) }],
    ['1m, 40 minutes before', { tf: '1', visited: at(10, 0, 30), now: at(10, 41, 30) }],
    ['5m, the bar before', { tf: '5', visited: at(10, 4, 10), now: at(10, 6, 0) }],
    ['15m, two hours before', { tf: '15', visited: at(10, 4, 10), now: at(12, 3, 0) }],
    ['5m in extended hours, read just after the close', { tf: '5', visited: at(16, 10, 30), now: at(17, 6, 0), extended: true }],
  ]
  const play = async (o) => {
    const seen = []
    const g = await takenAgain({ ...o, hidden: false, look: (w, key, _sym, ms) => { const f = faults(w, key, o.tf); if (f.missing.length || f.wrong.length) seen.push({ ms, ...f }) } })
    const s = g.w.store.peek(g.key), after = faults(g.w, g.key, o.tf)
    return { g, seen, s, after }
  }

  for (const [name, o] of CASES) {
    for (const only of [false, true]) {
      it(`C1 (red first) ${name}${only ? ', the stream sends the running candle alone' : ''}`, async () => {
        const { g, seen, s, after } = await play({ ...o, only, tail: 2500 })
        expect(g.connected, 'NON-VACUITY: its pair was on the stream before the answer').toBe(true)
        expect(seen.slice(0, 2), `before its answer, ${seen.length} times`).toEqual([])
        expect(after).toMatchObject({ missing: [], wrong: [], lacks: [] })
        expect(s.developing?.t, 'the running candle comes with the answer').toBe(bucketStartUnix(Math.floor(secs()), o.tf, gridOf(g.w.session)))
        g.end()
      })
    }
  }

  it('C2 random times, timeframes, sessions and answers of 1.1 to 3.9 s', async () => {
    let seed = 20261230
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
    const pick = (a) => a[Math.floor(rnd() * a.length)]
    const bad = []
    for (let i = 0; i < 40 && bad.length < 5; i++) {
      const extended = rnd() < 0.5
      const now = at(extended ? 10 + Math.floor(rnd() * 9) : 10 + Math.floor(rnd() * 5), Math.floor(rnd() * 60), Math.floor(rnd() * 60))
      const o = { tf: pick(['1', '1', '5', '5', '15', '30', '60']), extended, now, visited: Math.max(at(9, 36), now - pick([20, 70, 200, 900, 2700, 9000]) * 1000),
        tail: 1100 + Math.floor(rnd() * 280) * 10, rtt: 40 + Math.floor(rnd() * 200), only: rnd() < 0.5, again: pick([null, 300, 800]) }
      const { g, seen, after } = await play(o)
      if (seen.length || after.missing.length || after.wrong.length || after.lacks.length) bad.push(JSON.stringify({ i, ...o, now: hhmm(now / 1000), visited: hhmm(o.visited / 1000), seen: seen[0], after }))
      g.end(); pool._resetForTests()
    }
    expect(bad.slice(0, 3)).toEqual([])
  }, 60_000)
})

describe('E a chart on the live stream before the press', () => {
  it('E1 (red first) the running candle moves from the first moment: there is no connect to wait for', async () => {
    const first = async (ahead) => {
      let moved = null
      const g = await takenAgain({ tf: '5', visited: at(10, 5, 20), now: at(10, 7, 0), tail: 400, ahead, look: (w, key, _s, ms) => {
        if (moved == null && ms >= 0 && w.store.peek(key).developing?.src === 'push') moved = ms
      } })
      expect(faults(g.w, g.key, '5')).toMatchObject({ missing: [], wrong: [], lacks: [] })
      g.end(); pool._resetForTests()
      return moved
    }
    expect(await first(0), 'NON-VACUITY: without it there is').toBeGreaterThan(100)
    expect(await first(250)).toBe(0)
  })

  it('E1b (red first) on 1m, a copy a minute old and its tail asked with the name: whole and moving at the press itself', async () => {
    const atPress = async (o) => {
      let seen = null
      const g = await takenAgain({ tf: '1', visited: at(10, 3, 40), now: at(10, 4, 30), tail: 60, ...o, look: (w, key, sym, ms) => {
        if (ms === 0) seen = { ...faults(w, key, '1'), running: w.store.peek(key).developing?.t === Math.floor(secs() / 60) * 60, src: w.store.peek(key).developing?.src, shows: !!w.pf.peekDisplayable(sym, '1') }
      } })
      g.end(); pool._resetForTests()
      return seen
    }
    expect(await atPress({}), 'NON-VACUITY: without it there is nothing to show yet').toMatchObject({ running: false, shows: false })
    expect(await atPress({ ahead: 300, ask: 'tailAhead', aheadTail: 200 })).toMatchObject({ missing: [], wrong: [], lacks: [], running: true, src: 'push', shows: true })
  })

  it('E2 random times, leads, answers: never a hole, never a wrong closed candle, from the first letter on', async () => {
    let seed = 20261230
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
    const pick = (a) => a[Math.floor(rnd() * a.length)]
    const bad = []
    let before = 0
    for (let i = 0; i < 60; i++) {
      const extended = rnd() < 0.5
      const tf = pick(['1', '1', '5', '5', '15', '30', '60'])
      const now = at(extended ? 10 + Math.floor(rnd() * 9) : 10 + Math.floor(rnd() * 5), Math.floor(rnd() * 60), pick([Math.floor(rnd() * 60), 57, 58, 59]))
      const visited = Math.max(at(9, 36), now - pick([20, 70, 200, 900, 2700, 9000]) * 1000)
      const ahead = 10 + Math.floor(rnd() * 300) * 10
      const o = { tf, extended, now, visited, tail: 40 + Math.floor(rnd() * 120) * 10, rtt: 40 + Math.floor(rnd() * 200), ahead, ask: pick(['liveAhead', 'tailAhead']), aheadTail: pick([Infinity, 100, 300, 900]), only: rnd() < 0.5, again: pick([null, 300, 800]) }
      const tell = (f, more) => bad.push(JSON.stringify({ i, ...o, now: hhmm(now / 1000), visited: hhmm(visited / 1000), ...more, ...f }))
      const g = await takenAgain({ ...o, look: (w, key, sym, ms) => {
        const f = faults(w, key, tf)
        if (f.missing.length || f.wrong.length) tell(f, { ms })
        else if (f.lacks.length && !(extended && tf === '60') && w.pf.peekDisplayable(sym, tf)) tell(f, { ms, displayable: true })
        if (ms === 0 && Stream.all.some((e) => !e.closed && e.url.includes(`${sym}:${tf}`))) before++
      } })
      const f = faults(g.w, g.key, tf)
      if (f.missing.length || f.wrong.length || f.lacks.length) tell(f, { with: 'the answer' })
      await g.w.serve(700)                                     // through the regroup that comes with the quiet
      const f2 = faults(g.w, g.key, tf)
      if (f2.missing.length || f2.wrong.length) tell(f2, { after: 700 })
      g.end(); pool._resetForTests()
      if (bad.length > 5) break
    }
    expect(bad.slice(0, 3)).toEqual([])
    expect(before, 'NON-VACUITY: on the stream before the chart took it').toBeGreaterThan(40)
  }, 60_000)
})

describe('F a roll between the answer and the first frame of the stream', () => {
  // `sym`, read at 10:03:40, is told 150 ms before 10:05: its tail is answered 50 ms later (10:04 still forming), and its
  // stream is there 100 ms after the roll, with the newest candle alone
  const roll = (o) => takenAgain({ tf: '1', visited: at(10, 3, 40), now: at(10, 5, 0) - 1560 - 150, rtt: 250, only: true, ask: 'tailAhead', aheadTail: 50, ...o })
  const newest = (w, key) => hhmm(w.store.peek(key).developing?.t ?? w.store.peek(key).bars.at(-1).t)
  const asks = (w, sym) => w.server.calls.filter((c) => c.q.sym === sym).length

  it('F1 (red first) the closed candle is never shown half-formed: the copy is behind, the press asks, and both are whole', async () => {
    const bad = []
    let press = null
    const g = await roll({ ahead: 750, tail: 60, look: (w, key, sym, ms) => {
      const f = faults(w, key, '1'), shows = w.pf.peekDisplayable(sym, '1')
      if (f.missing.length || f.wrong.length || (f.lacks.length && shows)) bad.push({ ms, ...f })
      if (ms === 0) press = { delivering: pool.getStatus(sym, '1').delivering, shows, newest: newest(w, key) }
    } })
    expect(bad.slice(0, 2), `${bad.length} times`).toEqual([])
    expect(press).toEqual({ delivering: true, shows: false, newest: '10:04' })
    expect(faults(g.w, g.key, '1')).toMatchObject({ missing: [], wrong: [], lacks: [] })
    expect(newest(g.w, g.key), 'the running candle comes with the answer').toBe('10:05')
    g.end()
  })

  it('F2 the stream\'s own final of the candle in between closes the gap with no request: the press finds both', async () => {
    const bad = []
    let told = null, press = null
    const g = await roll({ again: 400, ahead: 750, tail: 60, look: (w, key, sym, ms) => {
      const f = faults(w, key, '1')
      if (f.missing.length || f.wrong.length) bad.push({ ms, ...f })
      if (ms === -600) told = asks(w, sym)
      if (ms === 0) press = { ...f, shows: w.pf.peekDisplayable(sym, '1'), newest: newest(w, key), src: w.store.peek(key).developing?.src, asked: asks(w, sym) - told }
    } })
    expect(bad.slice(0, 2), `${bad.length} times`).toEqual([])
    expect(press).toMatchObject({ missing: [], wrong: [], lacks: [], shows: true, newest: '10:05', src: 'push', asked: 0 })
    g.end()
  })

  it('F3 (red first) a hidden chart the same; shown, what waits lands at once', async () => {
    const g = await roll({ ahead: 0, tail: 50 })
    const bad = []
    for (let i = 0; i < 40; i++) { await tick(10); const f = faults(g.w, g.key, '1'); if (f.missing.length || f.wrong.length) bad.push(f) }
    expect(pool.getStatus(g.sym, '1').delivering, 'NON-VACUITY: its stream delivers').toBe(true)
    expect([bad.slice(0, 2), newest(g.w, g.key)]).toEqual([[], '10:04'])
    g.off.setHidden(false)
    expect(newest(g.w, g.key)).toBe('10:05')
    g.end()
  })
})

describe('B what waits, and until when', () => {
  const NOW = at(10, 4, 30), CUR = Math.floor(NOW / 60000) * 60
  /** A copy of `sym` read a minute before, on a stream this test sends itself. */
  async function copy(o = {}) {
    const sym = name()
    vi.setSystemTime(o.visited ?? at(10, 3, 40))
    const stream = fakeStream()
    const w = boot({ stream, ...o })
    const key = w.key(sym, o.tf ?? '1')
    w.pf.prefetchBars([sym], o.tf ?? '1', { urgent: true }); await w.serve(200)
    expect(w.store.peek(key)?.restSeen).toBe(true)
    vi.setSystemTime(o.now ?? NOW); await tick(0)
    let rev = 0                                                // (the server's clock never gives two frames the same)
    const send = (t, bar, final = false, tf = o.tf ?? '1') => stream.emit(sym, tf, { sym, tf, rev: rev = Math.max(rev + 1, Date.now()), final, t_s: t, bar: { t: t * 1000, ...bar, ...(final ? { final: true } : {}) } })
    const last = () => { const s = w.store.peek(key); return s.developing ? { t: s.developing.t, c: s.developing.c } : { t: s.bars.at(-1).t, c: s.bars.at(-1).c, closed: true } }
    return { ...w, stream, sym, key, send, last }
  }

  it('B1 a row ahead the stream already keeps current waits for nothing', async () => {
    const w = await copy()
    w.store.watchLive(w.key)
    w.send(CUR - 60, CLOSED, true)                             // the stream closed its minute for it
    w.store.subscribe(w.key, () => {})
    w.send(CUR, { ...forming(), c: 10.17 })
    expect(w.last()).toEqual({ t: CUR, c: 10.17 })
    w.store.dispose?.()
  })

  it('B2 no answer: the wait is over after ANSWER_FIRST_MS, and nothing that came meanwhile is lost', async () => {
    const w = await copy()
    w.store.subscribe(w.key, () => {})
    w.send(CUR - 60, CLOSED, true)
    w.send(CUR, { ...forming(), c: 10.17 })
    expect(w.last()).toEqual({ t: CUR - 60, c: CLOSED.c, closed: true })   // its own candle is closed with the server's values
    await tick(ANSWER_FIRST_MS - 1)
    expect(w.last().t).toBe(CUR - 60)
    await tick(1)
    expect(w.last()).toEqual({ t: CUR, c: 10.17 })
    w.send(CUR, { ...forming(), c: 10.18 })
    expect(w.last()).toEqual({ t: CUR, c: 10.18 })
    w.store.dispose?.()
  })

  it('B9 (red first) a hidden chart waits for its answer however long it takes; shown before it, LATER_FIRST_MS from then', async () => {
    const w = await copy()
    const off = w.store.subscribe(w.key, () => {}, { hidden: true })
    for (let i = 0; i < 40; i++) { w.send(CUR, { ...forming(), c: 10.1 + i / 1000 }); await tick(100) }   // 4 s of frames
    expect(w.last().t).toBe(CUR - 60)
    off.setHidden(false)
    await tick(LATER_FIRST_MS - 1)
    expect(w.last().t).toBe(CUR - 60)
    await tick(1)
    expect(w.last()).toEqual({ t: CUR, c: 10.139 })
    w.store.dispose?.()
  })

  it('B3 a failed answer ends the wait at once', async () => {
    let mode = 'ok'
    const w = await copy({ modeFor: () => mode })
    mode = 'fail'
    w.store.subscribe(w.key, () => {})
    w.send(CUR, { ...forming(), c: 10.17 })
    expect(w.last().t).toBe(CUR - 60)
    await tick(10); await w.answer()
    expect(w.last()).toEqual({ t: CUR, c: 10.17 })
    const sym = name(), key = w.pf.keyFor(sym, '1')                  // ...a chart's very first one too (its entry still waits for a full read)
    w.store.subscribe(key, () => {})
    w.stream.emit(sym, '1', { sym, tf: '1', rev: Date.now(), final: false, t_s: CUR, bar: { t: CUR * 1000, ...forming(), c: 10.17 } })
    expect(w.store.peek(key)).toMatchObject({ needsFull: true, developing: null })
    await tick(10); await w.answer()
    expect(w.store.peek(key).developing).toMatchObject({ t: CUR, c: 10.17 })
    w.store.dispose?.()
  })

  it('B11 (red first) an answer refused for a new history is none: the later candle waits for the full read behind it', async () => {
    for (const o of [{ hidden: true }, {}]) {                    // a hidden chart, one on screen
      let mode = 'ok'
      const w = await copy({ modeFor: () => mode })
      mode = 'rev:2'                                           // (at the open the gap fills raise it)
      w.store.subscribe(w.key, () => {}, o)
      w.send(CUR, { ...forming(), c: 10.17 })
      await tick(10); await w.answer()
      expect(w.store.peek(w.key)).toMatchObject({ needsFull: true, invalidatedFor: 'history_rev' })
      expect(w.last().t).toBe(CUR - 60)
      w.send(CUR, { ...forming(), c: 10.18 })
      expect(w.last().t).toBe(CUR - 60)
      await w.serve(50)                                        // the full read
      expect(w.store.peek(w.key).needsFull).toBe(false)
      expect(w.last().t).toBe(CUR)
      expect(faults(w, w.key, '1')).toMatchObject({ missing: [], wrong: [], lacks: [] })
      w.send(CUR, { ...forming(), c: 10.19 })
      expect(w.last()).toEqual({ t: CUR, c: 10.19 })
      w.store.dispose?.()
    }
  })

  it('B12 (red first) a press on a hidden chart whose answer does not come waits LATER_FIRST_MS from the press', async () => {
    const w = await copy()
    w.stream.want = vi.fn()
    w.store.subscribe(w.key, () => {}, { hidden: true })
    w.send(CUR, { ...forming(), c: 10.17 })
    await tick(2 * LATER_FIRST_MS)
    expect(w.last().t).toBe(CUR - 60)                          // nobody asked for it
    w.pf.prepareForDisplay(w.sym, '1', {}).catch(() => {})
    await tick(LATER_FIRST_MS - 1)
    expect(w.last().t).toBe(CUR - 60)
    await tick(1)
    expect(w.last()).toEqual({ t: CUR, c: 10.17 })
    expect(w.stream.want).not.toHaveBeenCalled()               // (its chart asked for the stream when it subscribed)
    w.store.dispose?.()
  })

  it('C3 the switch off: one second for what does not follow too, as before', async () => {
    localStorage.setItem(WHOLE_FIRST_KEY, '0'); __resetLiveSoonForTests()
    for (const press of [false, true]) {
      const w = await copy()
      if (press) w.store.watchEarly(w.key); else w.store.subscribe(w.key, () => {})
      w.send(CUR, { ...forming(), c: 10.17 })
      if (press) w.pf.prepareForDisplay(w.sym, '1', {}).catch(() => {})
      await tick(ANSWER_FIRST_MS - 1)
      expect(w.last().t, String(press)).toBe(CUR - 60)
      await tick(1)
      expect(w.last(), String(press)).toEqual({ t: CUR, c: 10.17 })
      w.store.dispose?.()
    }
  })

  it('C4 a daily chart keeps its one second', async () => {
    const w = await copy({ tf: 'D', now: at(24 + 10, 5) })     // its copy ends with yesterday: today's bar does not follow it
    w.stream.st.delivering = false                             // the price ticks move the day until the stream does
    w.store.subscribe(w.key, () => {})
    const yesterday = w.last()
    w.prices.set(w.sym, 10.4, { trade_ts: Date.now() })
    expect(w.last(), 'it waits').toEqual(yesterday)
    await tick(ANSWER_FIRST_MS)
    w.prices.set(w.sym, 10.41, { trade_ts: Date.now() })
    expect(w.last().c, 'one second, no more').toBe(10.41)
    expect(w.last().t).toBeGreaterThan(yesterday.t)
    w.store.dispose?.()
  })

  it('B4 the chart leaves while its frames wait: none lands, then or later', async () => {
    const w = await copy()
    const off = w.store.subscribe(w.key, () => {})
    w.send(CUR, { ...forming(), c: 10.17 })
    off()
    await w.serve(ANSWER_FIRST_MS + 50)
    expect(w.store.peek(w.key)?.developing?.c ?? null).not.toBe(10.17)
    w.store.dispose?.()
  })

  it('B5 (red first) a tick of a later candle waits for the answer too; one of the copy\'s own candle does not', async () => {
    const w = await copy()
    w.stream.st.delivering = false                             // the price ticks move the candle until the stream does
    w.store.subscribe(w.key, () => {})
    w.prices.set(w.sym, 10.3, { trade_ts: (CUR - 60) * 1000 + 50_000 })
    expect(w.last()).toEqual({ t: CUR - 60, c: 10.3 })
    w.prices.set(w.sym, 10.4, { trade_ts: NOW })
    expect(w.last()).toEqual({ t: CUR - 60, c: 10.3 })
    await tick(10); await w.answer()
    expect(w.last().t).toBe(CUR)
    expect(w.store.peek(w.key).bars.at(-1)).toMatchObject({ t: CUR - 60, c: CLOSED.c, v: CLOSED.v })
    w.prices.set(w.sym, 10.41, { trade_ts: Date.now() })
    expect(w.last()).toEqual({ t: CUR, c: 10.41 })
    w.store.dispose?.()
  })

  it('B6 (red first) a daily bar folds the minutes into the answer\'s bar, never into the older copy\'s', async () => {
    const w = await copy({ tf: 'D' })
    const day = () => { const d = w.store.peek(w.key).developing; return [d.h, d.l, d.c, d.v].map((x) => Math.round(x * 100) / 100) }
    w.store.subscribe(w.key, () => {})
    expect(day()).toEqual([13.3, 6.7, 10.33, 33000])           // the day as it was at 10:03
    w.send(CUR, { o: 10, h: 10.5, l: 10, c: 10.42, v: 5 }, false, '1')
    expect(day()).toEqual([13.3, 6.7, 10.33, 33000])           // never 10:04's price on 10:03's high, low and volume
    await tick(10); await w.answer(); await tick(20)
    w.send(CUR, { o: 10, h: 10.5, l: 10, c: 10.43, v: 6 }, false, '1')
    expect(day()).toEqual([13.4, 6.6, 10.43, 34000])
    w.store.dispose?.()
  })

  it('B7 (red first) a second chart that brings the extended hours before the answer changes nothing; after it, no wait', async () => {
    const w = await copy()
    w.store.subscribe(w.key, () => {}, { session: 'rth' })
    w.store.subscribe(w.key, () => {}, { session: 'eth' })
    w.send(CUR, { ...forming(), c: 10.17 })
    expect(w.last().t).toBe(CUR - 60)
    await tick(10); await w.answer()
    expect(w.last().t).toBe(CUR)
    expect(faults(w, w.key, '1')).toMatchObject({ missing: [], wrong: [], lacks: [] })
    w.store.dispose?.()

    const x = await copy()
    x.store.subscribe(x.key, () => {}, { session: 'rth' })
    await tick(10); await x.answer()
    x.store.subscribe(x.key, () => {}, { session: 'eth' })
    x.send(CUR, CLOSED, true)
    x.send(CUR + 60, { ...forming(), c: 10.19 })
    expect(x.last()).toEqual({ t: CUR + 60, c: 10.19 })
    x.store.dispose?.()

    const y = await copy()                                     // one chart that changes it: still LATER_FIRST_MS at most
    const off = y.store.subscribe(y.key, () => {}, { session: 'rth' })
    off.retune({ session: 'eth' })
    y.send(CUR, { ...forming(), c: 10.17 })
    expect(y.last().t).toBe(CUR - 60)
    await tick(LATER_FIRST_MS - 1)
    expect(y.last().t).toBe(CUR - 60)
    await tick(1)
    expect(y.last()).toEqual({ t: CUR, c: 10.17 })
    y.store.dispose?.()
  })

  it('B10 the switch off: nothing waits, exactly as before this change', async () => {
    localStorage.setItem(LIVE_SOON_KEY, '0'); __resetLiveSoonForTests()
    const w = await copy()
    w.store.subscribe(w.key, () => {})
    w.send(CUR, { ...forming(), c: 10.17 })
    expect(w.last()).toEqual({ t: CUR, c: 10.17 })
    w.store.dispose?.()
  })

  const WHOLE = { missing: [], wrong: [], lacks: [] }
  const breaks = (w) => { for (const s of w.stream.subsOf(`${w.sym}:1`)) s.onReconnect?.(null) }

  it('B13 (red first) a name on the stream ahead: a candle that does not follow its copy waits, and lands right behind the final in between', async () => {
    const w = await copy()                                     // read at 10:03:40: what traded in the rest of that minute is missing
    w.store.watchEarly(w.key)
    w.send(CUR, { ...forming(), c: 10.17 })
    w.send(CUR, { ...forming(), c: 10.18 })
    expect(w.last().t).toBe(CUR - 60)
    w.send(CUR - 120, CLOSED, true)                            // an older one again closes nothing
    expect(w.last().t).toBe(CUR - 60)
    w.send(CUR - 60, CLOSED, true)
    expect(w.last()).toEqual({ t: CUR, c: 10.18 })
    expect(faults(w, w.key, '1')).toMatchObject(WHOLE)
    w.send(CUR, { ...forming(), c: 10.19 })
    expect(w.last()).toEqual({ t: CUR, c: 10.19 })
    w.store.dispose?.()
  })

  it('B14 (red first) what follows its copy needs no answer: behind a closed candle, and behind minutes the server says nobody traded in', async () => {
    for (const [mode, held] of [['closed', CUR - 60], ['thin:3', CUR - 240]]) {
      const w = await copy({ visited: at(10, 4, 20), modeFor: () => mode })
      expect(w.last(), mode).toMatchObject({ t: held, closed: true })
      w.store.watchEarly(w.key)
      const n = w.server.calls.length
      w.send(CUR, { ...forming(), c: 10.17 })
      expect(w.last(), mode).toEqual({ t: CUR, c: 10.17 })
      expect(w.server.calls.length - n).toBe(0)
      w.store.dispose?.()
    }
  })

  it('B14b (red first) ...but the candle that closed right before the answer may not be in it, nor what came after its proof', async () => {
    // the server's proof: just past the roll, or inside the minute that closed; and a tail it could not verify
    for (const [mode, visited] of [['proof:1:1', at(10, 4, 1)], ['proof:1:7', at(10, 4, 7)], ['proof:1:-20', at(10, 4, 5)], ['lag-unverified:61', at(10, 4, 1)]]) {
      const w = await copy({ visited, modeFor: () => mode })
      expect(w.last(), mode).toMatchObject({ t: CUR - 120, closed: true })
      w.store.watchEarly(w.key)
      w.send(CUR, { ...forming(), c: 10.17 })
      expect(w.last().t, mode).toBe(CUR - 120)
      w.send(CUR - 60, CLOSED, true)
      expect(w.last(), mode).toEqual({ t: CUR, c: 10.17 })
      expect(faults(w, w.key, '1')).toMatchObject(WHOLE)
      w.store.dispose?.()
    }
  })

  it('B14c (red first) a quiet name, read a candle ago: the rest of that minute is not known, so its next one waits for the answer', async () => {
    const w = await copy({ visited: at(10, 4, 20), now: at(10, 5, 30), modeFor: () => 'thin:3' })
    w.store.watchEarly(w.key)
    w.send(CUR + 60, { ...forming(), c: 10.17 })
    expect(w.last()).toMatchObject({ t: CUR - 240, closed: true })
    w.pf.tailAhead(w.sym, '1', { showExtended: false, lane: 'typed' }); await tick(10); await w.answer()
    expect(w.last()).toEqual({ t: CUR + 60, c: 10.17 })
    w.store.dispose?.()
  })

  it('B26 (red first) two candles are missing: neither the copy\'s own one told again nor the first of the two lets in what waits behind both', async () => {
    for (const hold of ['watchEarly', 'watchLive']) {          // a chart not opened yet, a row ahead
      const w = await copy({ now: at(10, 5, 30), modeFor: () => 'closed' })        // read at 10:03:40: closed through 10:02
      w.stream.st.live.set(`${w.sym}:1`, at(10, 3, 30))
      w.store[hold](w.key)
      const running = (c) => { w.send(CUR + 60, { ...forming(), c }); return [w.last().t, w.store.live.pushLiveSince(w.key)] }
      w.send(CUR - 180, CLOSED, true)                          // (one the copy has already: it says nothing of the two)
      expect(running(10.17), hold).toEqual([CUR - 120, null])
      w.send(CUR - 120, CLOSED, true)
      expect(running(10.18), hold).toEqual([CUR - 120, null])
      w.send(CUR - 60, CLOSED, true)
      expect(running(10.19), hold).toEqual([CUR - 60, null])
      w.send(CUR, CLOSED, true)
      expect(running(10.2), hold).toEqual([CUR + 60, at(10, 3, 30)])
      expect(w.last().c).toBe(10.2)
      expect(faults(w, w.key, '1')).toMatchObject(WHOLE)
      w.store.dispose?.()
    }
  })

  it('B15 minutes are missing in between, in the session or after it: the candle waits for the answer', async () => {
    for (const [visited, now, extended] of [[at(10, 2, 10), NOW, false], [at(17, 2, 10), at(17, 4, 30), true]]) {
      const w = await copy({ visited, now, extended, modeFor: () => 'closed' })
      const cur = Math.floor(now / 60000) * 60
      w.store.watchEarly(w.key)
      w.send(cur, { ...forming(), c: 10.17 })
      expect(w.last(), String(extended)).toMatchObject({ t: cur - 180, closed: true })
      w.pf.tailAhead(w.sym, '1', { showExtended: extended, lane: 'typed' }); await tick(10); await w.answer()
      expect(w.last()).toEqual({ t: cur, c: 10.17 })
      expect(faults(w, w.key, '1')).toMatchObject(WHOLE)
      w.store.dispose?.()
    }
  })

  it('B16 (red first) while its frames wait the stream vouches for nothing on the copy, whatever it delivers', async () => {
    const w = await copy()
    w.stream.st.live.set(`${w.sym}:1`, at(10, 3, 30))          // (another chart's: the pair has been on the stream since then)
    w.store.watchEarly(w.key)
    expect(w.store.live.pushLiveSince(w.key)).toBe(at(10, 3, 30))
    w.send(CUR, { ...forming(), c: 10.17 })
    expect(w.store.live.pushLiveSince(w.key)).toBe(null)
    expect(w.pf.peekDisplayable(w.sym, '1'), 'painted without the running candle, the one before it half-formed').toBe(false)
    w.send(CUR - 60, CLOSED, true)
    expect(w.store.live.pushLiveSince(w.key)).toBe(at(10, 3, 30))
    expect(w.pf.peekDisplayable(w.sym, '1')).toBe(true)
    w.store.dispose?.()
  })

  it('B17 the chart opens and a candle does not follow: it waits for the chart\'s own answer, LATER_FIRST_MS at most', async () => {
    const open = async (before) => {
      const w = await copy()
      w.store.watchEarly(w.key)
      if (before) w.send(CUR, { ...forming(), c: 10.17 })
      w.store.subscribe(w.key, () => {})                       // on screen
      if (!before) w.send(CUR, { ...forming(), c: 10.17 })
      expect(w.last().t, String(before)).toBe(CUR - 60)
      return w
    }
    for (const before of [true, false]) {
      const a = await open(before)
      await tick(10); await a.answer()
      expect(a.last().t).toBe(CUR)
      expect(faults(a, a.key, '1')).toMatchObject(WHOLE)
      a.store.dispose?.()
      const b = await open(before)
      await tick(LATER_FIRST_MS - 1)
      expect(b.last().t).toBe(CUR - 60)
      await tick(1)
      expect(b.last()).toEqual({ t: CUR, c: 10.17 })
      b.store.dispose?.()
    }
  })

  it('B18 on screen, its answer in: the first candle lands at once whatever is missing, as it always did; hidden, once it is shown', async () => {
    for (const hidden of [false, true]) {
      const w = await copy()
      const off = w.store.subscribe(w.key, () => {}, { hidden })
      await tick(10); await w.answer()                         // whole, at 10:04
      vi.setSystemTime(at(10, 5, 1)); await tick(0)
      w.send(CUR + 60, { ...forming(), c: 10.31 })
      expect(w.last().t, String(hidden)).toBe(hidden ? CUR : CUR + 60)
      off.setHidden(false)
      expect(w.last()).toEqual({ t: CUR + 60, c: 10.31 })
      w.store.dispose?.()
    }
  })

  it('B19 joined, the stream carries a hidden copy through a roll as on screen; after a break it has to join again', async () => {
    const w = await copy()
    w.store.subscribe(w.key, () => {}, { hidden: true })
    await tick(10); await w.answer()
    w.send(CUR, { ...forming(), c: 10.3 })
    vi.setSystemTime(at(10, 5, 1)); await tick(0)
    w.send(CUR + 60, { ...forming(), c: 10.31 })
    expect(w.last()).toEqual({ t: CUR + 60, c: 10.31 })
    breaks(w)
    vi.setSystemTime(at(10, 6, 1)); await tick(0)
    w.send(CUR + 120, { ...forming(), c: 10.32 })
    expect(w.last().t).toBe(CUR + 60)
    w.send(CUR + 60, CLOSED, true)
    expect(w.last()).toEqual({ t: CUR + 120, c: 10.32 })
    w.store.dispose?.()
  })

  it('B20 (red first) a row ahead: a candle that does not follow is left out, and the copy is behind; the final or the answer in between, and it goes on', async () => {
    const w = await copy()
    const at1 = (h, m, s) => { vi.setSystemTime(at(h, m, s)); return tick(0) }
    w.stream.st.live.set(`${w.sym}:1`, at(10, 3, 30))
    w.store.watchLive(w.key)
    w.send(CUR - 120, CLOSED, true)                            // (an older one again joins nothing)
    w.send(CUR, { ...forming(), c: 10.17 })
    expect([w.last().t, w.store.live.pushLiveSince(w.key), w.pf.peekDisplayable(w.sym, '1')]).toEqual([CUR - 60, null, false])
    w.send(CUR - 60, CLOSED, true)
    w.send(CUR, { ...forming(), c: 10.18 })
    expect([w.last(), w.store.live.pushLiveSince(w.key)]).toEqual([{ t: CUR, c: 10.18 }, at(10, 3, 30)])
    await at1(10, 5, 1)
    w.send(CUR + 60, { ...forming(), c: 10.19 })               // joined: through a roll as on screen
    expect(w.last()).toEqual({ t: CUR + 60, c: 10.19 })
    breaks(w); await at1(10, 6, 1)
    w.send(CUR + 120, { ...forming(), c: 10.2 })
    expect(w.last().t).toBe(CUR + 60)
    const off = w.store.subscribe(w.key, () => {}, { hidden: true })   // a chart opens on it: like any other, behind its answer
    w.send(CUR + 120, { ...forming(), c: 10.21 })
    expect(w.last().t).toBe(CUR + 60)
    expect(w.store.live.pushLiveSince(w.key)).toBe(null)
    w.send(CUR + 120, { ...forming(), c: 10.215 })             // (its own later candle, as the row's before it)
    await tick(10); await w.answer()
    expect(w.last().t).toBe(CUR + 120)
    expect(faults(w, w.key, '1')).toMatchObject(WHOLE)
    expect(w.store.live.pushLiveSince(w.key), 'what the row had left out is here').toBe(at(10, 3, 30))
    w.send(CUR + 120, { ...forming(), c: 10.22 })
    off()
    expect(w.store.live.pushLiveSince(w.key)).toBe(at(10, 3, 30))
    await at1(10, 7, 1)                                        // it leaves: the row goes on from where the chart was
    w.send(CUR + 180, { ...forming(), c: 10.23 })
    expect(w.last()).toEqual({ t: CUR + 180, c: 10.23 })
    w.store.dispose?.()

    localStorage.setItem(LIVE_SOON_KEY, '0'); __resetLiveSoonForTests()
    const x = await copy()                                     // the switch off: as before
    x.store.watchLive(x.key)
    x.send(CUR, { ...forming(), c: 10.17 })
    expect(x.last()).toEqual({ t: CUR, c: 10.17 })
    x.store.dispose?.()
  })

  it('B21 the chart opens, its own answer on its way: a tick of a candle that does not follow is left out', async () => {
    const w = await copy()
    w.stream.st.delivering = false
    w.store.watchEarly(w.key)
    w.store.subscribe(w.key, () => {})
    w.prices.set(w.sym, 10.4, { trade_ts: NOW })
    expect(w.last().t).toBe(CUR - 60)
    await tick(10); await w.answer()
    expect(faults(w, w.key, '1')).toMatchObject(WHOLE)
    w.prices.set(w.sym, 10.41, { trade_ts: Date.now() })
    expect(w.last()).toEqual({ t: CUR, c: 10.41 })
    w.store.dispose?.()
  })

  it('B22 a candle a price tick closed as it stood is not complete: the stream\'s next one waits for its final', async () => {
    const w = await copy()
    w.stream.st.delivering = false
    w.store.subscribe(w.key, () => {}, { hidden: true })
    await tick(10); await w.answer()                           // 10:04 so far
    vi.setSystemTime(at(10, 5, 1)); await tick(0)
    w.prices.set(w.sym, 10.3, { trade_ts: Date.now() })        // the stream is quiet: a tick closes 10:04 as it stood, and opens 10:05
    w.stream.st.delivering = true
    w.send(CUR + 60, { ...forming(), c: 10.31 })
    expect(w.last()).toEqual({ t: CUR + 60, c: 10.3 })
    w.send(CUR, CLOSED, true)
    expect(w.last()).toEqual({ t: CUR + 60, c: 10.31 })
    expect(faults(w, w.key, '1')).toMatchObject(WHOLE)
    w.store.dispose?.()
  })

  it('B23 a row ahead the stream keeps current, then its name is told: it goes on through a roll, and joins again after a break', async () => {
    const w = await copy()
    w.store.watchLive(w.key)
    w.send(CUR - 60, CLOSED, true); w.send(CUR, { ...forming(), c: 10.17 })
    w.store.watchEarly(w.key)
    vi.setSystemTime(at(10, 5, 1)); await tick(0)
    w.send(CUR + 60, { ...forming(), c: 10.18 })
    expect(w.last()).toEqual({ t: CUR + 60, c: 10.18 })
    breaks(w)
    vi.setSystemTime(at(10, 6, 1)); await tick(0)
    w.send(CUR + 120, { ...forming(), c: 10.19 })
    expect(w.last().t).toBe(CUR + 60)
    w.store.dispose?.()
  })

  it('B25 (red first) a row ahead whose copy is not there yet: a candle alone is no chart; with the copy it goes on', async () => {
    const w = await copy(), other = name(), key = w.pf.keyFor(other, '1', { showExtended: false })
    const send = (c, t = CUR) => w.stream.emit(other, '1', { sym: other, tf: '1', rev: Date.now(), final: false, t_s: t, bar: { t: t * 1000, ...forming(), c } })
    w.store.watchLive(key)
    send(10.17)
    expect(w.store.peek(key)?.developing ?? null).toBe(null)
    w.pf.prefetchBars([other], '1', { urgent: true }); await w.serve(200)
    send(10.18)
    expect(w.store.peek(key).developing).toMatchObject({ t: CUR, c: 10.18 })
    expect(faults(w, key, '1')).toMatchObject(WHOLE)
    vi.setSystemTime(at(10, 5, 1)); await tick(0)
    send(10.19, CUR + 60)                                      // the answer brought it up: the stream carries it from there
    expect(w.store.peek(key).developing).toMatchObject({ t: CUR + 60, c: 10.19 })
    w.store.dispose?.()
  })

  // a name being typed: the stream's first frame, THEN the browser's copy, then the chart that takes it over. -> the candle it has at once
  async function frameBeforeCopy(w, { to, proven, read = true }) {
    const closed = [CUR - 240, CUR - 180, CUR - 120, CUR - 60].filter((t) => t <= to).map((t) => ({ t, ...CLOSED }))
    const sym = name(), key = w.pf.keyFor(sym, '1')
    w.store.watchEarly(key)
    w.stream.emit(sym, '1', { sym, tf: '1', rev: Date.now(), final: false, t_s: CUR, bar: { t: CUR * 1000, ...forming(), c: 10.17 } })
    expect(w.store.peek(key)?.developing ?? null, 'a candle alone is no chart').toBe(null)
    if (read) w.store.registry.dispatch(key, { type: ACTION.IDB_HIT, payload: { bars: closed, saved_at: proven * 1000, verified_through: proven } })
    w.store.subscribe(key, () => {}, { hidden: true })
    const got = w.store.peek(key)?.developing ?? null
    expect(w.store.peek(key).restSeen, 'NON-VACUITY: no answer').toBe(false)
    await tick(10); await w.answer()
    expect(w.store.peek(key).developing?.t, 'with the answer').toBe(CUR)
    expect(faults(w, key, '1')).toMatchObject(WHOLE)
    return got
  }

  it('B27 (red first) the first frame of a name being typed came before the browser\'s copy was read: the chart has it at once, no answer needed', async () => {
    const w = await copy()
    expect(await frameBeforeCopy(w, { to: CUR - 60, proven: CUR + 10 })).toMatchObject({ t: CUR, c: 10.17, src: 'push' })
    expect(await frameBeforeCopy(w, { to: CUR - 120, proven: CUR - 20 }), 'CONTROL: a minute is missing before it').toBe(null)
    expect(await frameBeforeCopy(w, { read: false }), 'CONTROL: no copy at all').toBe(null)
    w.store.dispose?.()
  })

  it('B28 `uct.shortProof` = 0: such a frame comes with the server\'s answer, as before', async () => {
    localStorage.setItem(SHORT_PROOF_KEY, '0'); __resetLiveSoonForTests()
    const w = await copy()
    expect(await frameBeforeCopy(w, { to: CUR - 60, proven: CUR + 10 })).toBe(null)
    w.store.dispose?.()
  })

  it('B29 a hidden chart, answered, changes its session while an early ask holds it too: it goes on, what waits lands, `uct.shortProof` or not', async () => {
    for (const off of [false, true]) {
      if (off) localStorage.setItem(SHORT_PROOF_KEY, '0')
      __resetLiveSoonForTests()
      const w = await copy()
      const chart = w.store.subscribe(w.key, () => {}, { hidden: true })
      w.store.watchEarly(w.key)
      await tick(10); await w.answer()                         // whole, at 10:04
      vi.setSystemTime(at(10, 5, 1)); await tick(0)
      w.send(CUR + 60, { ...forming(), c: 10.31 })
      expect(w.last().t, 'NON-VACUITY: it waits').toBe(CUR)
      chart.retune({ session: 'eth' })
      expect(w.last(), String(off)).toEqual({ t: CUR + 60, c: 10.31 })
      w.store.dispose?.()
    }
  })

  it('B30 (red first) pressed, left, and pressed again a second later: the wait of the first press is over with it, the second one has its own', async () => {
    const w = await copy()
    const sym = name(), key = w.pf.keyFor(sym, '1')
    const frame = (c) => w.stream.emit(sym, '1', { sym, tf: '1', rev: Date.now(), final: false, t_s: CUR, bar: { t: CUR * 1000, ...forming(), c } })
    const candle = () => w.store.peek(key)?.developing?.c ?? null
    w.store.watchEarly(key)                                    // the pointer rests on its row
    const left = w.store.subscribe(key, () => {})              // pressed; the browser's copy is still being read
    frame(10.17)
    await tick(700); left()
    await tick(ANSWER_FIRST_MS - 700)                          // (the first press's second)
    const off = w.store.subscribe(key, () => {})               // pressed again
    expect(candle(), 'a candle alone is no chart').toBe(null)
    await tick(ANSWER_FIRST_MS - 1); frame(10.2)
    expect(candle(), 'nor for the whole second').toBe(null)
    await tick(1)
    expect(candle(), 'its own second is over: as it always did').toBe(10.2)
    off()
    // ...and the same, answered inside that second: whole with it
    const back = w.store.subscribe(key, () => {})
    await tick(10); await w.answer()
    expect(faults(w, key, '1')).toMatchObject(WHOLE)
    back(); w.store.dispose?.()
  })

  describe('right after 09:30, over a copy of yesterday or of the pre-market (2026-12-30)', () => {
    const NEXT = 24, NINE30 = at(NEXT + 9, 30) / 1000
    /** When does the stream's candle at `t` land, no answer coming: 'at once' (its name was told before the press), 'at once' or
     *  'after a second' (pressed alone), 'waits'; and the two marks of a gap it leaves. */
    const opened = async ({ tf = '1', visited, now }, view, t) => {
      const when = []
      let marks = null
      for (const told of [true, false]) {
        const w = await copy({ tf, visited, now })
        const landed = () => { const d = w.store.peek(w.key).developing; return d?.t === t && d.c === 10.17 }
        if (told) w.store.watchEarly(w.key, { session: view })
        w.store.subscribe(w.key, () => {}, { session: view })
        w.send(t, { ...forming(), c: 10.17 })
        const atOnce = landed()
        await tick(ANSWER_FIRST_MS)
        when.push(atOnce ? 'at once' : landed() ? 'after a second' : 'waits')
        const s = w.store.peek(w.key)
        if (landed()) marks = [s.liveGapFrom ?? null, s.extGapFrom ?? null]
        await w.answer(); await tick(10); await w.answer()
        expect(w.store.peek(w.key).developing?.t, 'with the answer').toBe(t)
        expect(faults(w, w.key, tf)).toMatchObject(WHOLE)
        w.store.dispose?.()
      }
      return { when, marks }
    }
    const SOON = ['at once', 'after a second'], WAITS = ['waits', 'waits']
    it.each([
      ['1', 'yesterday\'s, after the close', at(16, 30, 20), at(NEXT + 9, 30, 20)],
      ['1', 'today\'s, at 08:15', at(NEXT + 8, 15, 20), at(NEXT + 9, 30, 20)],
      ['5', 'today\'s, at 08:17', at(NEXT + 8, 17, 20), at(NEXT + 9, 33)],
      ['30', 'yesterday\'s, after the close', at(18, 10, 20), at(NEXT + 9, 51)],
    ])('O1 (red first) %s min, the copy %s: a regular chart has the candle, an extended one waits for what it lacks', async (tf, _, visited, now) => {
      expect(await opened({ tf, visited, now }, 'rth', NINE30)).toEqual({ when: SOON, marks: [null, null] })
      expect((await opened({ tf, visited, now }, 'eth', NINE30)).when).toEqual(WAITS)
      localStorage.setItem(WHOLE_FIRST_KEY, '0'); __resetLiveSoonForTests()
      expect((await opened({ tf, visited, now }, 'rth', NINE30)).when, 'uct.wholeFirst = 0: as before').toEqual(['after a second', 'after a second'])
    })
    it.each([
      ['yesterday\'s, at 14:00', at(14, 0, 30), at(NEXT + 9, 30, 20), NINE30],
      ['yesterday\'s, in the last minute', at(15, 59, 30), at(NEXT + 9, 30, 20), NINE30],
      ['yesterday\'s, after the close; the 09:30 candle is missing', at(16, 30, 20), at(NEXT + 9, 31, 20), NINE30 + 60],
      ['yesterday\'s, after the close; before the open', at(16, 30, 20), at(NEXT + 8, 20, 20), at(NEXT + 8, 20) / 1000],
    ])('O2 what the session itself lacks waits on: the copy %s', async (_, visited, now, t) => {
      expect((await opened({ visited, now }, 'rth', t)).when).toEqual(WAITS)
    })
    it('O5 the session\'s last minute as price ticks left it, finals of the stream behind it: it is not whole, so 09:30 waits', async () => {
      const w = await copy({ visited: at(15, 58, 30), now: at(15, 59, 30) })
      const off = w.store.subscribe(w.key, () => {})
      await tick(10); await w.answer()                         // the answer of 15:59:30: half of the last minute
      const close = at(16, 0) / 1000
      w.stream.st.delivering = false
      vi.setSystemTime(at(16, 0, 5)); await tick(0)
      w.candle.tick(w.sym, 10.3, at(16, 0, 5)); await tick(0)
      w.stream.st.delivering = true
      vi.setSystemTime(at(16, 2, 5)); await tick(0)
      w.send(close + 60, CLOSED, true)
      off()
      const rows = w.store.peek(w.key).bars, last = rows.find((b) => b.t === close - 60)
      expect([last.fin === true, last.v < CLOSED.v, rows.at(-1).t, rows.at(-1).fin], 'NON-VACUITY: half of 15:59, then the final of 16:01').toEqual([false, true, close + 60, true])
      vi.setSystemTime(at(NEXT + 9, 30, 20)); await tick(0)
      w.store.watchEarly(w.key)
      w.store.subscribe(w.key, () => {})
      w.send(NINE30, { ...forming(), c: 10.17 })
      expect(w.store.peek(w.key).developing?.t ?? null).not.toBe(NINE30)
      await tick(10); await w.answer(); await tick(10); await w.answer()
      expect(w.store.peek(w.key).developing?.t, 'with the answer').toBe(NINE30)
      expect(faults(w, w.key, '1')).toMatchObject(WHOLE)
      w.store.dispose?.()
    })
    it('O4 two charts of one ticker, one of them extended: what waits, waits for both', async () => {
      for (const extendedFirst of [true, false]) {
        const w = await copy({ visited: at(16, 30, 20), now: at(NEXT + 9, 30, 20) })
        const views = extendedFirst ? ['eth', 'rth'] : ['rth', 'eth']
        w.store.watchEarly(w.key, { session: views[0] })
        w.store.subscribe(w.key, () => {}, { session: views[1] })
        w.send(NINE30, { ...forming(), c: 10.17 })
        expect(w.store.peek(w.key).developing?.t, views[0]).not.toBe(NINE30)
        await tick(10); await w.answer(); await tick(10); await w.answer()
        expect(w.store.peek(w.key).developing?.t).toBe(NINE30)
        expect(faults(w, w.key, '1')).toMatchObject(WHOLE)
        w.store.dispose?.()
      }
    })
    it('O3 (red first) over a copy the browser saved: whole for a regular view, and the store tells an extended one what is missing', async () => {
      const w = await copy()
      vi.setSystemTime(at(NEXT + 9, 30, 20)); await tick(0)
      const close = at(16, 0) / 1000, bars = [4, 3, 2, 1].map((n) => ({ t: close - n * 60, ...CLOSED }))
      for (const [proven, whole] of [[close + 30, true], [close - 30, false]]) {     // (saved at 16:00:30, and in the last minute)
        const sym = name(), key = w.pf.keyFor(sym, '1')
        w.store.watchEarly(key)
        w.store.registry.dispatch(key, { type: ACTION.IDB_HIT, payload: { bars: whole ? bars : bars.slice(0, 3), saved_at: proven * 1000, verified_through: proven } })
        w.stream.emit(sym, '1', { sym, tf: '1', rev: Date.now(), final: false, t_s: NINE30, bar: { t: NINE30 * 1000, ...forming(), c: 10.17 } })
        w.store.subscribe(key, () => {})
        const s = w.store.peek(key)
        expect(s.restSeen, 'NON-VACUITY: no answer').toBe(false)
        expect(s.developing?.t ?? null, String(whole)).toBe(whole ? NINE30 : null)
        if (whole) expect([s.liveGapFrom ?? null, s.extGapFrom], 'regular, extended').toEqual([null, close])
      }
      w.store.dispose?.()
    })
  })

  it('B24 a press on a name whose candle waits: LATER_FIRST_MS from the press, whatever the network does', async () => {
    const w = await copy()
    w.store.watchEarly(w.key)
    w.send(CUR, { ...forming(), c: 10.17 })
    await tick(2 * LATER_FIRST_MS)
    expect(w.last().t).toBe(CUR - 60)
    w.pf.prepareForDisplay(w.sym, '1', {}).catch(() => {})
    await tick(LATER_FIRST_MS - 1)
    expect(w.last().t).toBe(CUR - 60)
    await tick(1)
    expect(w.last()).toEqual({ t: CUR, c: 10.17 })
    w.store.dispose?.()
  })

  it('B8 (red first) a candle only the price ticks opened is not one the copy has from the server: its live frame waits', async () => {
    const w = await copy()
    w.stream.st.delivering = false
    const off = w.store.subscribe(w.key, () => {})
    await tick(10); await w.answer()                           // whole, at 10:04
    vi.setSystemTime(at(10, 5, 1)); await tick(0)
    w.prices.set(w.sym, 10.3, { trade_ts: Date.now() })        // the stream is quiet: a tick closes 10:04 as it stood, and opens 10:05
    expect(w.last()).toEqual({ t: CUR + 60, c: 10.3 })
    expect(w.store.peek(w.key).bars.at(-1).t).toBe(CUR)
    expect(w.store.peek(w.key).bars.at(-1).v).not.toBe(CLOSED.v)
    off(); await tick(0)
    w.stream.st.delivering = true
    w.store.subscribe(w.key, () => {})
    w.send(CUR + 60, { ...forming(), c: 10.31 })
    expect(w.last()).toEqual({ t: CUR + 60, c: 10.3 })
    await tick(10); await w.answer()
    expect(faults(w, w.key, '1')).toMatchObject({ missing: [], wrong: [], lacks: [] })
    expect(w.last().t).toBe(CUR + 60)
    w.store.dispose?.()
  })
})
