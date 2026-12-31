// A COPY THE SERVER REFUSED IS READ AGAIN AS A FIRST VISIT READS IT (2026-12-31, network `_refusedUnseen`).
// The extended 1h chart of a busy ticker opened again the same day waited 1 to 4 s: the ticker's history_rev had risen since the copy was
// saved, so the server's `since=` answer refused it whole; it was then asked again as deep as it had been held, and that answer waited for its
// older rows too, so that nothing vanishes from a chart on screen. Nobody was looking at this one.
//   F1  hidden: the small ask, then ONE read of a first visit's size; the answer stands at once, no older window asked, and not one row of
//       the refused copy is left;
//   F2  ...the older rows may come when it is shown already: in front only, the newest rows stay the very same, the chart never gets shorter;
//   F3  no chart at all (a typed ticker's read ahead): the same;
//   F4  CONTROL on screen: the whole rule as before (as deep as held, the older window with it, never fewer bars than it had);
//   F5  shown while the answer is on its way: it lands under the whole rule, the chart never shrinks;
//   F6  the switch off: as before;
//   F7  CONTROL the same history: the copy stands, nothing is read twice;
//   F8  CONTROL a copy the server had answered on this page: as before (network.riseNeverShrinks.test.js E1);
//   F9  CONTROL a daily copy: as before;
//   F10 the server only FILLED IN candles, further back than a first visit's answer reaches: none of them is missing after it;
//   F11 CONTROL ...and where the answer reaches them, every row of the copy stays;
//   F12 the page shows its timeframe zoomed out: as before (a first visit's bars do not fill that view).
//   F13 its older rows are asked from the history files at once, while it is still hidden; the answer does not wait for them.
// The same ticker again a little later, with the page's memory and the disk: store.refusedReturn.test.js.
// Synthetic prices only.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork, barsCountFor, SHOWN_DEPTH_QUIET_MS } from './network'
import { keyOf, ACTION } from './types'
import { COVER_ROWS } from './coverRows'
import { etUnix } from './__fixtures__/seededSeries'
import { isHolidayISO } from '../../utils/marketSession'
import { __setPressRefusedCopyForTests } from '../../components/chart/pressSwitch'
import { noteMemberView, memberViewSpan, VIEW_LOOKBACK_ROWS, __resetPageViewForTests } from '../../components/chart/paintLog'

const NOW = etUnix('2026-11-24', 9 * 60 + 20) * 1000            // Tue 09:20 ET: the extended session runs
const K = keyOf({ sym: 'SIM', tf: '60', session: 'eth' })
/** the extended hours' 1h candles (04:00 to 19:00 ET) of the 330 calendar days before, oldest first; the last one is 08:00 today */
const TIMES = (() => {
  const out = []
  for (let d = 330; d >= 0; d--) {
    const day = new Date(Date.UTC(2026, 10, 24 - d)); const wd = day.getUTCDay()
    const iso = day.toISOString().slice(0, 10)
    if (wd === 0 || wd === 6 || isHolidayISO(iso)) continue
    for (let h = 4; h < (d ? 20 : 9); h++) out.push(etUnix(iso, h * 60))
  }
  return out
})()
const OLD = 50.1, NEW = 50.2                                    // the close of the copy's rows, and of the server's since its history changed
const rows = (ts, c) => ts.map((t) => ({ t, o: 50, h: 51, l: 49, c, v: 100 }))
const FIRST = barsCountFor(K, { session: 'eth' })               // what a first visit asks
const HELD = FIRST + 900                                        // the copy held more than that
const FILLED = 20                                               // ...and lacks candles the server has since filled in: why its history changed
const held = (at) => TIMES.slice(-HELD - FILLED).filter((_, i) => i < at || i >= at + FILLED)
const heldTimes = held(100)
const meta = (rev) => ({ contract: 1, grid: 'eth-clock', session: 'eth', cache_key: 'b1:SIM:60:eth-clock', series_rev: 3000 + rev, history_rev: rev,
  adj_basis: 'A', history_epoch: 1, complete_through: TIMES.at(-1) + 3600, verified_through: Math.floor(NOW / 1000) - 5, tail_status: 'verified' })

let calls
const param = (u, k) => new URL(u, 'https://x.test').searchParams.get(k)
const kinds = () => calls.map((u) => (param(u, 'to') ? 'to' : param(u, 'since') ? 'since' : Number(param(u, 'bars'))))

/** A saved copy (history 5) deeper than a first visit, a server at history `rev`, and every picture the entry showed. */
function world({ rev = 6, gate = null, toAnswers = true, answered = false, lake = false, files = true, filledAt = null } = {}) {
  calls = []
  const c = rev === 5 || filledAt != null ? OLD : NEW, heldTimes = held(filledAt ?? 100)
  const claim = filledAt == null ? {} : { history_changed_from: TIMES.at(-HELD - FILLED + filledAt), history_changed_since: 5, history_change_kind: 'additive' }
  const request = vi.fn(async (url) => {
    calls.push(url)
    if (param(url, 'to')) return toAnswers ? { ...meta(rev), ...claim, bars: rows(TIMES.filter((t) => t < TIMES.at(-FIRST) + 86400), c) } : new Promise(() => {})
    if (param(url, 'since')) return { ...meta(rev), ...claim, bars: rows(TIMES.filter((t) => t > Number(param(url, 'since'))), c) }
    if (gate) await gate.promise
    return { ...meta(rev), ...claim, bars: rows(TIMES.slice(-Number(param(url, 'bars'))), c) }
  })
  const history = { prime: vi.fn(), olderBars: vi.fn(async (_k, before) => ({ bars: lake ? rows(TIMES.filter((t) => t <= before), c) : [] })) }
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  registry.acquire(K)
  const cut = heldTimes.length - 300
  registry.dispatch(K, { type: answered ? ACTION.REST_FULL : ACTION.IDB_HIT, key: K, payload: { ...meta(5), bars: rows(heldTimes.slice(-300), OLD), ...(answered ? {} : { sealed_spans: [[heldTimes[cut], TIMES.at(-1) + 3600]] }) } })
  registry.dispatch(K, { type: ACTION.SCROLL_BACK, key: K, gen: registry.getSnapshot(K).gen, payload: { ...meta(5), bars: rows(heldTimes.slice(0, cut), OLD) } })
  const s0 = registry.getSnapshot(K)
  const seen = []
  registry.subscribe(K, () => { const s = registry.getSnapshot(K); seen.push({ n: s.bars.length, rev: s.historyRev, first: s.bars[0]?.t, tail: s.bars.slice(-50) }) })
  const net = createNetwork({ registry, request, ...(files ? { history } : {}), isHidden: () => false, onVisible: () => () => {} })
  return { registry, net, history, seen, s0, snap: () => registry.getSnapshot(K) }
}
const start = (w, hidden) => w.net.start(K, { session: 'eth', hidden })
const tick = (ms = 50) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); __setPressRefusedCopyForTests(null) })
afterEach(() => { vi.useRealTimers(); __setPressRefusedCopyForTests(null) })

/** the answer of a first visit stands, whole and alone: the server's rows only */
const asAFirstVisit = (w) => {
  const s = w.snap()
  expect(s).toMatchObject({ historyRev: 6, needsFull: false, restSeen: true, stagedRise: null })
  expect(s.bars.length).toBe(FIRST)
  expect(s.bars.filter((b) => b.c !== NEW).length, 'a row of the refused copy is still there').toBe(0)
  expect(s.bars.at(-1).t).toBe(TIMES.at(-1))
}

describe('a saved copy of another history, refused by the server', () => {
  it('the copy: deeper than a first visit, sealed, unanswered', () => {
    const { s0 } = world()
    expect(TIMES.length).toBeGreaterThan(HELD)
    expect(s0.bars.length).toBe(HELD)
    expect(s0).toMatchObject({ historyRev: 5, restSeen: false, needsFull: false, depthFloor: HELD })
  })

  it('F1: hidden: one read of a first visit\'s size, and its answer stands at once', async () => {
    const w = world({ toAnswers: false })
    start(w, true)
    await tick()
    expect(kinds()).toEqual(['since', FIRST])
    asAFirstVisit(w)
  })

  /** the history files answer only once `open` is called */
  const lateFiles = (w) => {
    let open; const gate = new Promise((r) => { open = r }), read = w.history.olderBars.getMockImplementation()
    w.history.olderBars.mockImplementation(async (...a) => { await gate; return read(...a) })
    return open
  }

  it('F2: ...the older rows come once it is shown: in front only, and it never gets shorter', async () => {
    const w = world({ toAnswers: false, lake: true }), open = lateFiles(w)
    const chart = start(w, true)
    await tick()
    asAFirstVisit(w)
    const at = w.seen.length - 1, tail = w.snap().bars.slice(-50)
    chart.setHidden(false)
    await tick()
    asAFirstVisit(w)
    open()
    await tick(SHOWN_DEPTH_QUIET_MS + 5_000)
    expect(w.history.olderBars, 'the older rows were never asked for').toHaveBeenCalled()
    const s = w.snap()
    expect(s.bars.length, 'the older rows did not come').toBeGreaterThan(HELD)
    expect(s.bars.slice(-FIRST).map((b) => b.t)).toEqual(TIMES.slice(-FIRST))
    const after = w.seen.slice(at)
    for (let i = 1; i < after.length; i++) {
      expect(after[i].n, 'the chart got shorter').toBeGreaterThanOrEqual(after[i - 1].n)
      expect(after[i].first).toBeLessThanOrEqual(after[i - 1].first)
      expect(after[i].tail.map((b) => [b.t, b.c]), 'the newest candles moved').toEqual(tail.map((b) => [b.t, b.c]))
    }
  })

  it('F3: no chart at all (a read ahead): the same', async () => {
    const w = world({ toAnswers: false })
    w.history.olderBars.mockImplementation(() => new Promise(() => {}))   // the history files never answer
    w.net.fetchOnce(K, { session: 'eth' })
    await tick()
    expect(w.snap()).toMatchObject({ needsFull: true, invalidatedFor: 'restored_seal' })
    let told = false
    w.net.fetchOnce(K, { session: 'eth', full: true }).then(() => { told = true })
    await tick()
    expect(kinds()).toEqual(['since', FIRST])
    expect(told, 'the caller waits for the older rows').toBe(true)
    asAFirstVisit(w)
  })

  it('F4: CONTROL on screen: as deep as held, the older window with it, never fewer bars', async () => {
    const w = world({ files: false })   // (no history files: a shown chart's own background depth would ask between these)
    start(w, false)
    await tick()
    expect(kinds().slice(0, 3)).toEqual(['since', HELD, 'to'])
    expect(Math.min(...w.seen.map((x) => x.n))).toBeGreaterThanOrEqual(HELD)
    expect(w.snap().historyRev).toBe(6)
  })

  it('F5: shown while the answer is on its way: it never shrinks', async () => {
    const gate = {}; gate.promise = new Promise((r) => { gate.open = r })
    const w = world({ gate })
    const chart = start(w, true)
    await tick()
    expect(kinds()).toEqual(['since', FIRST])
    chart.setHidden(false)
    gate.open()
    await tick()
    expect(kinds()).toContain('to')
    expect(Math.min(...w.seen.map((x) => x.n))).toBeGreaterThanOrEqual(HELD)
    expect(w.snap().historyRev).toBe(6)
  })

  it('F6: the switch off: as before', async () => {
    __setPressRefusedCopyForTests(false)
    const w = world()
    start(w, true)
    await tick()
    expect(kinds().slice(0, 3)).toEqual(['since', HELD, 'to'])
  })

  it('F7: CONTROL the same history: the copy stands, nothing is read twice', async () => {
    const w = world({ rev: 5 })
    start(w, true)
    await tick()
    expect(kinds()).toEqual(['since'])
    expect(w.snap()).toMatchObject({ historyRev: 5, needsFull: false, restSeen: true })
    expect(w.snap().bars.length).toBeGreaterThanOrEqual(HELD)
    expect(w.history.olderBars, 'F13 is for a refused copy only').not.toHaveBeenCalled()
  })

  it('F8: CONTROL a copy the server had answered on this page: as deep as held', async () => {
    const w = world({ answered: true })
    start(w, true)
    await tick()
    expect(kinds().slice(0, 3)).toEqual(['since', HELD, 'to'])
  })

  it('F9: CONTROL a daily copy: as deep as held', async () => {
    localStorage.setItem('uct.barsHistory.enabled', '0')
    try {
      const D = keyOf({ sym: 'SIM', tf: 'D' })
      const days = []
      for (let d = 1; days.length < 1200; d++) { const iso = new Date(Date.UTC(2026, 10, 24 - d)); if (iso.getUTCDay() % 6 && !isHolidayISO(iso.toISOString())) days.unshift(iso.toISOString().slice(0, 10)) }
      const m = (rev) => ({ contract: 1, grid: 'plain', cache_key: 'b1:SIM:D:plain', series_rev: rev, history_rev: rev, adj_basis: 'A' })
      const asked = []
      const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
      registry.acquire(D)
      registry.dispatch(D, { type: ACTION.IDB_HIT, key: D, payload: { ...m(5), bars: rows(days.slice(-900), OLD), sealed_spans: [[Date.parse(days.at(-900)) / 1000, Date.parse('2026-11-24') / 1000]] } })
      registry.dispatch(D, { type: ACTION.SCROLL_BACK, key: D, gen: registry.getSnapshot(D).gen, payload: { ...m(5), bars: rows(days.slice(0, -900), OLD) } })
      registry.dispatch(D, { type: ACTION.REST_DELTA, key: D, gen: registry.getSnapshot(D).gen, payload: { ...m(6), bars: rows(days.slice(-1), NEW) } })
      const { needsFull, invalidatedFor, depthFloor } = registry.getSnapshot(D)
      expect({ needsFull, invalidatedFor, depthFloor }).toEqual({ needsFull: true, invalidatedFor: 'restored_seal', depthFloor: 1200 })
      const net = createNetwork({ registry, isHidden: () => false, onVisible: () => () => {},
        request: async (url) => { asked.push(url); return { ...m(6), bars: rows(days.slice(-Number(param(url, 'bars'))), NEW) } } })
      net.start(D, { hidden: true })
      await tick()
      expect(Number(param(asked[0], 'bars'))).toBeGreaterThanOrEqual(1200)
    } finally { localStorage.removeItem('uct.barsHistory.enabled') }
  })

  it('F13: its older rows are asked at once, while it is hidden, and nothing waits for them', async () => {
    const w = world({ toAnswers: false, lake: true }), open = lateFiles(w)
    start(w, true)
    await tick()
    expect(w.history.olderBars, 'not asked while it is hidden').toHaveBeenCalled()
    asAFirstVisit(w)                                              // the files have not answered: the answer stands without them
    expect(kinds()).toEqual(['since', FIRST])
    const tail = w.snap().bars.map((b) => b.t)
    open()
    await tick(5_000)
    const s = w.snap()
    expect(s.bars.length, 'the older rows did not join').toBeGreaterThan(HELD)
    expect(s.bars.slice(-FIRST).map((b) => b.t)).toEqual(tail)
    expect(s.bars.filter((b) => b.c !== NEW).length).toBe(0)
  })

  /** the server's candles from the oldest one held on that are not there */
  const missing = (s) => { const have = new Set(s.bars.map((b) => b.t)); return TIMES.filter((t) => t >= s.bars[0].t && !have.has(t)).length }
  it('F10: candles filled in further back than the answer reaches: none is missing after it', async () => {
    const w = world({ toAnswers: false, filledAt: 100 })
    expect(missing(w.s0), 'NON-VACUITY: the copy lacks them').toBe(FILLED)
    start(w, true)
    await tick()
    expect(kinds()).toEqual(['since', FIRST])
    expect(w.snap()).toMatchObject({ historyRev: 6, needsFull: false, restSeen: true })
    expect(missing(w.snap())).toBe(0)
  })

  it('F11: CONTROL ...where the answer reaches them, the copy stays', async () => {
    const w = world({ toAnswers: false, filledAt: HELD + FILLED - 400 })
    expect(missing(w.s0), 'NON-VACUITY: the copy lacks them').toBe(FILLED)
    start(w, true)
    await tick()
    expect(kinds()).toEqual(['since', FIRST])
    expect(w.snap()).toMatchObject({ historyRev: 6, needsFull: false, restSeen: true })
    expect(w.snap().bars.length).toBe(HELD + FILLED)
    expect(missing(w.snap())).toBe(0)
  })

  it.each([['60', COVER_ROWS - VIEW_LOOKBACK_ROWS, FIRST], ['60', COVER_ROWS - VIEW_LOOKBACK_ROWS + 1, HELD], ['5', 2000, FIRST]])('F12: a %s-minute chart on the page shows %i bars: %i asked', async (tf, span, asked) => {
    const member = {}
    noteMemberView(member, span, { tf })
    try {
      const w = world({ toAnswers: false })
      start(w, true)
      await tick()
      expect(kinds().slice(0, 2)).toEqual(['since', asked])
      expect(memberViewSpan(member)).toBe(span)
    } finally { __resetPageViewForTests() }
  })
})
