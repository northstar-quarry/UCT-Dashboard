// ⛔⛔ (2026-12-30, the referee's run ETHGO1230R: ZNB D drawn with 113 of its 124 candles eight times too high) WHERE THE DEVICE'S COPY
// OF A CHART AND ONE SAVED IN THIS BROWSER DISAGREE ON THE PRICES, NEITHER IS DRAWN BEFORE THE SERVER HAS ANSWERED (persist.js
// `_disputeOf`; the reducer's half: reducer.priceDispute.test.js; the switch: pressSwitch `uct.press.priceDispute`). Through the real
// store (registry, reducer, persist, network) and the real prefetch, a fake device, a fake IndexedDB read and a fake server.
//
// THE THREE REAL CASES. In 4,317 presses of that day the two met on two price bases three times, all three on a daily chart:
//   ZNB   18:30:10Z  the DEVICE right: a reverse split 1 for 8 (12-11); the saved copy (4,129 rows, no stamp of any answer) had every
//                    candle before it eight times too high
//   ITUB  12:46:22Z  the device WRONG: the saved copy (6,252 rows, no stamp) was the server's
//   MPT   12:14:09Z  the device WRONG: the saved copy (5,853 rows, stamped b1:MPT:D:plain) was the server's
// So no rule that lets one of the two win ("the device's", "the saved one", "the stamped one", "the newer") draws all three right.
// (By how much the device's two were off is not in the records: a small step and a large one are both tried here.)
//   Z1 typed: both copies land while the name is typed, whichever first; at the press neither is drawn; the answer is, and it is right
//   Z2 the switch off: the saved copy is drawn, as before (ZNB: wrong)
//   Z3 NO ANSWER: offline, or the server refuses for 10 s: nothing of either copy is drawn, the entry carries the error the chart
//      says ("Failed to load chart for ZNB", with Retry: StockChart showFatalError), and the page asks on by itself until it is answered
//   Z4 the short ask of an entry that held the whole history (30 rows), answered after both copies went: the whole page is the chart
//   I1 intraday: the same on 5m, 15m, 30m and 1h
//   P1 a weekly / monthly saved copy a rule holds back as older than the device's build: it still disagrees, neither is drawn
//   P2 a chart a member sees: what is drawn stays
//   P3 a copy that is not fresh, or not of this basis but the device's own: no witness, as before
//   P4 the tester's trail names it
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { createRegistry } from './registry'
import { createPersist } from './persist'
import { keyOf, ACTION } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'
import { fullBarsFor } from '../../utils/barsBackfill'
import { __setPressPriceDisputeForTests } from '../../components/chart/pressSwitch'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const unix = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 1000
const label = (t) => new Date(t * 1000).toISOString().slice(0, 10)
const CLOSED = new Set(['2026-11-26', '2026-11-27', '2026-12-25'])
/** The newest `n` sessions up to `last` (weekdays; the holidays and the half day of these weeks are left out). */
function days(n, last) {
  const out = []
  for (const d = new Date(`${last}T00:00:00Z`); out.length < n; d.setUTCDate(d.getUTCDate() - 1)) {
    const iso = d.toISOString().slice(0, 10)
    if (d.getUTCDay() % 6 && !CLOSED.has(iso)) out.unshift(iso)
  }
  return out
}
/** A candle at `t` as the server has it, its prices x `k` (its volume by 1 / `k`, as a split changes both). */
const row = (t, k = 1) => { const i = Math.round(t / 300) % 23, o = 13 + i / 8; return { t, o: o * k, h: (o + 0.25) * k, l: (o - 0.5) * k, c: (o + 0.125) * k, v: Math.round((900000 + (Math.round(t / 300) % 1000)) / k) } }
const right = (b) => Math.abs(b.c / row(b.t).c - 1) < 0.001
const all = (s) => [...(s?.bars ?? []), ...(s?.developing ? [s.developing] : [])]

const REV = 1798025580092
const CASES = [
  { sym: 'ZNB', at: Date.UTC(2026, 11, 30, 18, 30, 10), n: 4129, last: '2026-12-30', saved: (iso) => (iso < '2026-12-11' ? 8 : 1), device: () => 1, savedIsRight: false },
  ...[1.03, 4].flatMap((k) => [
    { sym: 'ITUB', at: Date.UTC(2026, 11, 30, 12, 46, 22), n: 6252, last: '2026-12-29', saved: () => 1, device: (iso) => (iso < '2026-12-15' ? k : 1), savedIsRight: true, off: k },
    { sym: 'MPT', at: Date.UTC(2026, 11, 30, 12, 14, 9), n: 5853, last: '2026-12-29', saved: () => 1, device: (iso) => (iso < '2026-12-15' ? k : 1), savedIsRight: true, off: k, stamped: true },
  ]),
]
const ORDERS = ['device first', 'saved first']
const EACH = CASES.flatMap((c) => ORDERS.map((order) => [`${c.sym}${c.off ? ` (the device's off by ${c.off})` : ''}, ${order}`, c, order]))

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); __setPressPriceDisputeForTests(true) })
afterEach(() => { vi.useRealTimers(); __setPressPriceDisputeForTests(null) })

// A long saved copy is built a chunk a task (persist `_buildAhead`; historyLake `nextTask`, a real MessageChannel turn), which fake timers
// never drive: each step of fake time lets those turns run too.
const realTurn = () => new Promise((r) => { const ch = new MessageChannel(); ch.port1.onmessage = () => { ch.port1.close(); r() }; ch.port2.postMessage(0) })
async function pass(ms) {
  const n = Math.min(ms, 200)
  for (let i = 1, gone = 0; i <= n; i++) { const to = Math.round((ms * i) / n); await realTurn(); await vi.advanceTimersByTimeAsync(to - gone); await realTurn(); gone = to }
}

/** The device source: `read` answers after `delayMs` (and `peek` from then on). */
function fakeDevice(rows, { sym, tf, through, delayMs = 0, ...more }) {
  let cached = false
  const hit = () => ({ rows, n: rows.length, through, savedAt: through * 1000, lastT: rows.at(-1).t, ...more })
  return {
    peek: vi.fn((s, t) => (cached && s === sym && t === tf ? hit() : null)),
    read: vi.fn((s, t) => new Promise((resolve) => setTimeout(() => { if (s !== sym || t !== tf) { resolve(null); return } cached = true; resolve(hit()) }, delayMs))),
  }
}
/** The server: its rows right, every answer `ms` after the ask; until `down` ms after `from` it refuses each (`how`). */
function fakeServer({ sym, tf, rows, ms = 120, from = 0, down = 0, how = 'offline', extra = {} }) {
  const asked = []
  const wire = tf === 'D' ? rows.map((b) => ({ ...b, t: label(b.t) })) : rows
  const request = vi.fn((url) => new Promise((resolve, reject) => {
    asked.push(String(url))
    setTimeout(() => {
      if (Date.now() < from + down) { reject(how === 'offline' ? new TypeError('Failed to fetch') : Object.assign(new Error('HTTP 500'), { status: 500 })); return }
      if (String(url).startsWith('/api/bars-history/')) {
        const sealed = wire.filter((b) => b.t <= '2026-12-29')
        resolve({ ticker: sym, tf, sealed: true, last_sealed: '2026-12-29', bars: sealed }); return
      }
      const n = Number(/[?&]bars=(\d+)/.exec(url)?.[1] || 600)
      const since = decodeURIComponent(/[?&]since=([^&]+)/.exec(url)?.[1] ?? '')
      const cut = !since ? null : tf === 'D' && /^\d+$/.test(since) ? label(+since) : tf === 'D' ? since : +since
      resolve({ ticker: sym, tf, contract: 1, cache_key: `b1:${sym}:${tf}:${tf === 'D' ? 'plain' : 'rth'}`, history_rev: REV + 1, series_rev: 9001, developing: null,
        ...(cut != null ? { delta: true, bars: wire.filter((b) => b.t >= cut) } : { bars: wire.slice(-n) }), ...extra })
    }, ms)
  }))
  return { request, asked }
}
function boot({ sym, tf, device, record, idbMs, request }) {
  const io = {
    idbGet: vi.fn(() => new Promise((r) => setTimeout(() => r(record), idbMs))),
    idbGetHistoryEntry: async () => null, idbPutMonotonic: vi.fn(async () => {}), memPutMonotonic: vi.fn(),
  }
  const store = createBarStore({
    request, device, io, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: null,
  })
  return { store, io, device, key: keyOf({ sym, tf }), pf: createPrefetch({ store, tickerMeta: () => {}, extended: () => false }) }
}
/** The name typed (both copies land, `order`), then the press. The server answers 120 ms after it is asked. */
async function typed(c, order, { down = 0, how } = {}) {
  vi.setSystemTime(c.at)
  const list = days(c.n + (c.last === '2026-12-30' ? 1 : 0), c.last)
  const deviceRows = list.slice(-500).map((iso) => row(unix(iso), c.device(iso)))
  const inSession = c.last === '2026-12-30'
  const record = { bars: list.filter((iso) => iso <= '2026-12-29').map((iso) => ({ ...row(unix(iso), c.saved(iso)), t: iso })), savedAt: c.at - 5 * 3600_000,
    ...(c.stamped ? { meta: { v: 1, key: keyOf({ sym: c.sym, tf: 'D' }), cacheKey: `b1:${c.sym}:D:plain`, historyRev: REV, seriesRev: 9000 } } : {}) }
  const server = fakeServer({ sym: c.sym, tf: 'D', rows: list.map((iso) => row(unix(iso))), from: c.at, down, how })
  const w = boot({ sym: c.sym, tf: 'D', record, idbMs: order === 'device first' ? 40 : 0, request: server.request,
    device: fakeDevice(deviceRows, { sym: c.sym, tf: 'D', delayMs: order === 'device first' ? 0 : 40,
      through: inSession ? Math.floor(c.at / 1000) - 20 : unix('2026-12-29') + 86400, ...(inSession ? { formingT: unix('2026-12-30') } : {}) }) })
  const states = []
  const dispatch = w.store.registry.dispatch
  w.store.registry.dispatch = (...a) => { const out = dispatch(...a); if (a[0] === w.key) states.push(w.store.peek(w.key)); return out }
  w.pf.warmTypedCandidates([c.sym], 'D', { showExtended: false })
  await pass(50)
  const met = w.store.peek(w.key)
  const run = { done: false, v: undefined }
  const ctl = new AbortController()
  w.pf.prepareForDisplay(c.sym, 'D', { need: 124, showExtended: false, signal: ctl.signal }).then((v) => { run.done = true; run.v = v })
  return { ...w, states, met, run, ctl, server, end: () => { ctl.abort(); w.store.dispose() } }
}

describe('the three real cases, a daily chart typed', () => {
  it.each(EACH)('Z1 %s: neither is drawn; the answer is, and every candle of it is right', async (_, c, order) => {
    const w = await typed(c, order)
    expect([w.met.priceDispute, all(w.met).length], 'both copies have landed, and the two are apart').toEqual([true, 0])
    expect(w.states.some((s) => s?.bars.length > 100), 'NON-VACUITY: a copy was held before the other landed').toBe(true)
    if (order === 'device first') expect(w.io.memPutMonotonic, 'the saved one goes to no other reader of this page').not.toHaveBeenCalled()
    await pass(60)                         // the press; the server has not answered yet
    expect([w.run.done, all(w.store.peek(w.key)).length], 'the switch waits').toEqual([false, 0])
    expect(w.server.asked.length, 'and has asked').toBeGreaterThan(0)
    const from = w.states.length
    await pass(1500)
    const s = w.store.peek(w.key)
    expect([w.run.done, s.restSeen, !!s.priceDispute], `the switch shows the answer (${w.run.v})`).toEqual([true, true, false])
    expect(all(s).length).toBeGreaterThanOrEqual(124)
    expect(all(s).filter((b) => !right(b)).length, 'candles on other prices').toBe(0)
    for (const x of w.states.slice(from)) expect(all(x).filter((b) => !right(b)).length, 'at any moment after the press').toBe(0)
    w.end()
  })

  it.each(EACH)('Z2 %s, the switch off: the saved copy is the chart, as before', async (_, c, order) => {
    __setPressPriceDisputeForTests(false)
    const w = await typed(c, order)
    expect(w.met.source).toBe('idb')
    expect(w.met.bars.length).toBeGreaterThan(c.n - 5)
    const wrong = all(w.met).slice(-124).filter((b) => !right(b)).length
    if (c.savedIsRight) expect(wrong).toBe(0)
    else expect(wrong, 'ZNB as it was drawn').toBeGreaterThan(105)
    expect(!!w.met.priceDispute).toBe(false)
    w.end()
  })
})

describe('no answer at all', () => {
  it.each(CASES.slice(0, 3).flatMap((c) => ['offline', 'refused'].map((how) => [`${c.sym}, ${how}`, c, how])))('Z3 %s for 10 s: nothing of either copy, the error is there to say, and the page asks on', async (_, c, how) => {
    const w = await typed(c, 'device first', { down: 10_000, how })
    expect(w.met.priceDispute, 'NON-VACUITY').toBe(true)
    await pass(4000)                       // the hand-off's own limit: the chart is shown as it is
    const off = w.store.subscribe(w.key, () => {})
    w.pf.peekDisplayable(c.sym, 'D', { showExtended: false })      // (every look a press or a chart makes at the copies)
    w.pf.holdsBars(c.sym, 'D', { showExtended: false })
    w.pf.deviceWarm(c.sym, 'D')
    await pass(5500)
    for (const s of w.states.slice(w.states.indexOf(w.met))) expect(all(s).length, 'candles of a copy').toBe(0)
    const s = w.store.peek(w.key)
    expect([s.restSeen, s.priceDispute, !!s.error], 'what the chart says it with').toEqual([false, true, true])
    const asks = w.server.asked.length
    expect(asks, 'asked again by itself').toBeGreaterThan(2)
    await pass(25_000)                     // the server is back
    const done = w.store.peek(w.key)
    expect([done.restSeen, done.error, !!done.priceDispute]).toEqual([true, null, false])
    expect(all(done).length).toBeGreaterThanOrEqual(124)
    expect(all(done).filter((b) => !right(b)).length).toBe(0)
    off()
    w.end()
  })
})

describe('a short ask that was made for the entry as it was', () => {
  it('Z4 the device\'s whole history held, 30 rows asked, the saved copy lands: the whole page is the chart, never the 30', async () => {
    const c = CASES[0]
    vi.setSystemTime(c.at)
    const list = days(400, '2026-12-30')
    const server = fakeServer({ sym: 'ZNB', tf: 'D', rows: list.map((iso) => row(unix(iso))), from: c.at })
    const deviceRows = list.map((iso) => row(unix(iso)))
    const record = { bars: list.filter((iso) => iso <= '2026-12-29').map((iso) => ({ ...row(unix(iso), c.saved(iso)), t: iso })), savedAt: c.at - 5 * 3600_000 }
    const w = boot({ sym: 'ZNB', tf: 'D', record, idbMs: 60, request: server.request,
      device: fakeDevice(deviceRows, { sym: 'ZNB', tf: 'D', through: Math.floor(c.at / 1000) - 20, formingT: unix('2026-12-30'), wholeFrom: deviceRows[0].t }) })
    const answered = []
    const dispatch = w.store.registry.dispatch
    w.store.registry.dispatch = (...a) => { const out = dispatch(...a); const s = w.store.peek(w.key); if (a[0] === w.key && s?.restSeen) answered.push(s.bars.length); return out }
    w.pf.warmTypedCandidates(['ZNB'], 'D', { showExtended: false })
    await pass(10)
    expect(w.store.peek(w.key)?.source, 'NON-VACUITY: the device\'s copy is held').toBe('device')
    const ctl = new AbortController()
    w.pf.ensure(w.key, { depth: fullBarsFor('D'), cover: 300, priority: 'visible', signal: ctl.signal, warm: false, local: false }).catch(() => {})
    await pass(20)
    const first = server.asked.filter((u) => u.startsWith('/api/bars/')).slice()
    await pass(40)
    expect(first.length, 'NON-VACUITY: 30 rows are what was asked').toBe(1)
    expect(first[0]).toMatch(/[?&]bars=30\b/)
    expect(w.store.peek(w.key).priceDispute, 'NON-VACUITY: the saved copy landed while it was out').toBe(true)
    await pass(1500)
    const s = w.store.peek(w.key)
    expect([s.restSeen, all(s).length >= 300, all(s).filter((b) => !right(b)).length], `asked first: ${first.join(' ')}`).toEqual([true, true, 0])
    expect(Math.min(...answered), 'no answered moment with the few rows alone').toBeGreaterThan(100)
    ctl.abort()
    w.store.dispose()
  })
})

describe('intraday', () => {
  const SAT = Date.UTC(2026, 11, 19, 20, 50)                      // Sat 2026-12-19 15:50 ET: Friday's session is whole
  const FRI = '2026-12-18'
  const session = (iso, mins) => Array.from({ length: Math.ceil(390 / mins) }, (_, i) => unix(iso) + 14.5 * 3600 + i * mins * 60)
  it.each(['5', '15', '30', '60'].flatMap((tf) => ORDERS.map((o) => [`${tf}m, ${o}`, tf, o])))('I1 %s: neither is drawn, the answer is', async (_, tf, order) => {
    vi.setSystemTime(SAT)
    const ts = days(20, FRI).flatMap((d) => session(d, +tf))
    const close = unix(FRI) + 21 * 3600
    const server = fakeServer({ sym: 'ZNB', tf, rows: ts.map((t) => row(t)), from: SAT,
      extra: { grid: tf === '60' ? 'rth-tv' : 'eth-clock', session: 'rth', cache_key: `b1:ZNB:${tf}:${tf === '60' ? 'rth-tv' : 'eth-clock'}`, verified_through: close, complete_through: close, tail_status: 'verified' } })
    const w = boot({ sym: 'ZNB', tf, idbMs: order === 'device first' ? 40 : 0, request: server.request,
      record: { bars: ts.map((t) => row(t, t < unix('2026-12-11') ? 8 : 1)), savedAt: SAT - 6 * 3600_000 },
      device: fakeDevice(ts.map((t) => row(t)), { sym: 'ZNB', tf, delayMs: order === 'device first' ? 0 : 40, through: unix(FRI) + 86400 }) })
    w.pf.warmTypedCandidates(['ZNB'], tf, { showExtended: false })
    await pass(50)
    const met = w.store.peek(w.key)
    expect([met.priceDispute, all(met).length]).toEqual([true, 0])
    const ctl = new AbortController()
    w.pf.prepareForDisplay('ZNB', tf, { need: 100, showExtended: false, signal: ctl.signal }).catch(() => {})
    await pass(60)
    expect(all(w.store.peek(w.key)).length, 'nothing before the answer').toBe(0)
    await pass(1500)
    const s = w.store.peek(w.key)
    expect([s.restSeen, all(s).length >= 100, all(s).filter((b) => !right(b)).length]).toEqual([true, true, 0])
    ctl.abort()
    w.store.dispose()
  })
})

// ── persist alone: the copies that never reach a rule of the reducer's, and who sees the key ─────────────────────────
const DAY = 86400
const EVENING = Date.UTC(2026, 11, 23, 0, 5)                        // Tue 2026-12-22 19:05 ET
const stepOf = (tf, i, n) => (tf === 'W' ? Date.UTC(2026, 11, 21) / 1000 - (n - 1 - i) * 7 * DAY : tf === 'M' ? Date.UTC(2026, 11 - (n - 1 - i), 1) / 1000 : unix('2026-12-22') - (n - 1 - i) * DAY)
const series = (tf, k = 1, n = 30) => Array.from({ length: n }, (_, i) => row(stepOf(tf, i, n), k))
function rig(tf, { k = 8, savedAt = Date.UTC(2026, 11, 20, 12), built = Date.UTC(2026, 11, 22, 8), through = Date.UTC(2026, 11, 23) / 1000, shown = null, door = 'mem', first = 'device', stamped = true } = {}) {
  const key = keyOf({ sym: 'ZNB', tf })
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const rows = series(tf)
  const hit = { rows, n: rows.length, through, savedAt: through * 1000, formingT: tf === 'D' ? null : rows.at(-1).t, lastT: rows.at(-1).t, wholeFrom: rows[0].t, ...(tf === 'D' ? null : { historyRev: REV }), builtAt: built }
  const record = { bars: series(tf, k), savedAt, meta: { v: 1, key, ...(stamped ? { cacheKey: `b1:ZNB:${tf}:x`, historyRev: REV + 5, seriesRev: 9000 } : null) } }
  let mem = null, give = false
  const io = { memPeekEntry: () => mem, memPutMonotonic: vi.fn(), idbGet: async () => (door === 'idb' ? record : null), idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => null, idbPutHistory: async () => null }
  const device = { peek: vi.fn(() => (give ? hit : null)), read: vi.fn(async () => (give ? hit : null)) }
  const persist = createPersist({ registry, io, device, idle: (fn) => fn(), lastInput: () => 0, skewKnown: () => true, onScreen: () => true, shown: shown ?? (() => false) })
  const landDevice = () => { give = true; persist.hydrateMem(key) }
  const landSaved = async () => { if (door === 'mem') { mem = record; persist.hydrateMem(key) } else await persist.hydrate(key) }
  const now = () => registry.peek(key)
  return { key, registry, persist, io, now, landDevice, landSaved, async both() {
    if (first === 'device') { landDevice(); const held = now(); await landSaved(); return held }
    await landSaved(); const held = now(); landDevice(); return held
  } }
}

describe('persist: the doors and who sees the key', () => {
  beforeEach(() => { vi.setSystemTime(EVENING) })
  const DOORS = [['mem', 'device'], ['idb', 'device'], ['mem', 'saved']]

  it.each(['W', 'M'].flatMap((tf) => DOORS.map(([door, first]) => [`${tf}, ${first} first, saved in ${door}`, tf, door, first])))('P1 %s: a saved copy older than the device\'s build still disagrees: neither is drawn', async (_, tf, door, first) => {
    const w = rig(tf, { door, first })
    const held = await w.both()
    expect(held?.bars.length, 'NON-VACUITY: the first is held').toBeGreaterThan(20)
    expect([w.now().priceDispute, all(w.now()).length]).toEqual([true, 0])
    expect(w.io.memPutMonotonic, 'the saved one goes to no other reader').not.toHaveBeenCalled()
    // the same prices: the device's candles, as before
    const same = rig(tf, { door, first, k: 1 })
    await same.both()
    expect([!!same.now().priceDispute, all(same.now()).length]).toEqual([false, 30])
  })

  it.each(['D', 'W'])('P2 %s on a chart a member sees: what is drawn stays, whichever came first', async (tf) => {
    for (const [door, first] of DOORS) {
      const w = rig(tf, { door, first, shown: () => true })
      const held = await w.both()
      expect(all(held).length, 'NON-VACUITY').toBeGreaterThan(20)
      expect([!!w.now().priceDispute, w.now().source, all(w.now()).map((b) => b.c)], `${first} first, ${door}`).toEqual([false, held.source, all(held).map((b) => b.c)])
    }
  })

  it('P3 a device copy that is not fresh is no witness against a saved one', async () => {
    const w = rig('D', { first: 'saved', through: Date.UTC(2026, 11, 18) / 1000, stamped: false })
    const held = await w.both()
    expect(all(held).length, 'NON-VACUITY').toBe(30)
    expect([!!w.now().priceDispute, w.now().source, all(w.now()).map((b) => b.c)]).toEqual([false, held.source, all(held).map((b) => b.c)])
  })
})

describe("P4 the tester's trail", () => {
  beforeEach(() => { localStorage.setItem('uct.deviceStore.diag', '1') })
  afterEach(() => { localStorage.removeItem('uct.deviceStore.diag') })
  it.each(ORDERS)('%s: names the dispute, and the copy it was with', async (order) => {
    const c = CASES.find((x) => x.stamped)                        // MPT: its saved copy is stamped
    const w = await typed(c, order)
    expect(w.met.priceDispute, 'NON-VACUITY').toBe(true)
    const trail = w.pf.deviceTrailOf(c.sym, 'D', { showExtended: false })
    const at = trail.find((x) => x.why === (order === 'device first' ? 'replaced:idb/price_dispute' : 'disputed'))
    expect(at, JSON.stringify(trail.map((x) => x.why))).toBeTruthy()
    expect(at.saved).toMatchObject({ source: 'idb', deviceRows: false, n: c.n, last: unix('2026-12-29'), cacheKey: 'b1:MPT:D:plain', historyRev: REV })
    w.end()
  })
})
