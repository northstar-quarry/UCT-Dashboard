// ⛔⛔ (2026-12-10, the extended-hours sweep: about 20 switches of 717 froze 4 s, nearly all quiet names before the open) ONLY
// THE NEWEST CLOSED BAR OF A QUIET NAME'S ANSWER IS UNPROVED (prefetch.onlyNewestUnproven). The server's proof of "no trade"
// trails its clock by 30 s (bars_live_store LIVE_LATE_S), so for 30 s after each bar closes such an answer says `unverified`
// and reads behind the clock. Measured on production 10:53:21Z: FTI 1m, newest bar 16:00 the day before, verified_through
// 10:52:51; verified nine seconds later.
//   R1 the cause, pinned: the prepare reports it ('authoritative'), and peekDisplayable still refuses it
//   R2 only its newest bar is unproved: true · R3 5m the same · R4 a proof two bars short: false · R5 none: false
//   R6 a saved copy, no server answer: false · R7 a failed answer: false
//   (review of #4554: never a bar that pops in after the paint)
//   G1 the name is PRINTING (its newest row is the bar just before the missing one) in some bars but not all (one gap in the
//      last ten), 2.5 s after the roll: false; past TAIL_LAG_WINDOW_MS, true · G1b CONTROL the quiet name at that same instant: true
//   G2 the session's first bar is the missing one: false; the next one, true
//   G3 the missing bar goes in before a forming one, or the copy has a live gap: false
//   G4 no prepare spent its roll hold on this answer (a saved / lake / device copy reported first): the same rules
//   G5 (the owner: never a staged newest bar) a name that prints in EVERY bar, 20 s after the roll: refused, no time limit;
//      once the bar is proved, shown as ever
//   G6 the session's first ten bars count as every bar (the overnight gap is no gap); G6b on an extended view the regular
//      open starts a new session · G6c CONTROL past them, one gap makes it sparse
//   G7 the store 20 s late at 09:45 (the market's 09:44 minute has not landed): refused, for a name that misses one minute in
//      ten and for one that prints every other minute; landed, both are released
//   D1 a dated window is asked for the rows its view draws
//   R8 a dated window, read once: nothing older is coming once answered; not while it is `filling`
// Real store, network, persist and facade; synthetic prices.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch, RECHECK_MS, RULE_A_MARGIN_MS } from './prefetch'
import { COVER_ROWS } from './coverRows'
import { TAIL_LAG_WINDOW_MS } from '../../utils/marketSession'
import { ACTION } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'
import { __setPressTurnForTests } from '../../components/chart/pressSwitch'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const et = (iso, hh, mm, ss = 0) => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d, hh + 5, mm, ss) / 1000 }
const NOW = et('2026-12-08', 5, 50, 21)                          // Tue 05:50:21 ET: pre-market, 21 s after the 1m and 5m rolls
const CLOSE = et('2026-12-07', 15, 59)                          // its last trade: Monday's last regular minute
const rowsOf = (n, stepS, last) => Array.from({ length: n }, (_, i) => ({ t: last - (n - 1 - i) * stepS, o: 10, h: 10.2, l: 9.9, c: 10.1, v: 100 }))

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW * 1000) })
afterEach(() => { vi.useRealTimers(); __setPressTurnForTests(null) })

const EXT = { showExtended: true }
function page({ tf = '1', vt = NOW - 30, fail = false, extra = {}, last = null, drop = () => false } = {}) {
  const step = Number(tf) * 60
  const end = last ?? CLOSE - (CLOSE % step)
  const request = vi.fn(async (url) => {
    if (fail) throw Object.assign(new Error('500'), { status: 500 })
    return { ticker: 'QUIET', tf, bars: /[?&]since=/.test(String(url)) ? [] : rowsOf(COVER_ROWS + 100, step, end).filter((b) => !drop(b.t)), contract: 1, grid: 'eth-clock',
      session: 'eth', cache_key: `b1:QUIET:${tf}:eth-clock`, series_rev: 7000, history_rev: 7, verified_through: vt,
      complete_through: null, tail_status: 'unverified', retry_after: 4, developing: null, ...extra }
  })
  const store = createBarStore({
    request, history: null,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const pf = createPrefetch({ store, tickerMeta: () => {} })
  return { pf, store, request }
}
async function prepared(o = {}) {
  const w = page(o)
  let out = 'PENDING'
  w.pf.prepareForDisplay('QUIET', o.tf || '1', { ...EXT, need: COVER_ROWS }).then((x) => { out = x })
  await vi.advanceTimersByTimeAsync(1500)
  return { ...w, out: () => out, newest: () => w.pf.onlyNewestUnproven('QUIET', o.tf || '1', EXT) }
}

describe("a quiet name's answer inside the 30 s the server's proof trails", () => {
  it('R1 the cause: reported, covering the view, and refused by peekDisplayable', async () => {
    const w = await prepared()
    expect(w.out()).toBe('authoritative')   // (the server answered and has nothing newer)
    expect(w.pf.heldRows('QUIET', '1', { ...EXT, answered: true })).toBeGreaterThanOrEqual(COVER_ROWS)
    expect(w.pf.peekDisplayable('QUIET', '1', EXT)).toBe(false)
  })
  it('R2 only its newest closed bar is unproved', async () => { expect((await prepared()).newest()).toBe(true) })
  it('R3 the same on 5m', async () => { expect((await prepared({ tf: '5' })).newest()).toBe(true) })
  it('R4 CONTROL a proof two bars short: more than one bar could still land', async () => {
    const w = await prepared({ vt: NOW - 21 - 61 })             // the newest closed 1m bar opened at NOW - 21 - 60
    expect(w.out(), 'non-vacuity: reported').toBe('authoritative')
    expect(w.newest()).toBe(false)
  })
  it('R5 CONTROL no proof at all', async () => {
    const w = await prepared({ vt: null })
    expect(w.newest()).toBe(false)
    expect(w.pf.newestBarWhy('QUIET', '1', EXT)).toBe('no-proof')
  })
  it('R6 CONTROL a saved copy, no server answer', async () => {
    const w = page()
    const k = w.pf.keyFor('QUIET', '1', EXT)
    w.store.registry.dispatch(k, { type: ACTION.IDB_HIT, key: k, payload: { bars: rowsOf(700, 60, CLOSE), cache_key: 'b1:QUIET:1:eth-clock', history_rev: 7, series_rev: 900, verified_through: NOW } })
    expect(w.store.peek(k).bars.length, 'non-vacuity: the copy is held').toBe(700)
    expect(w.pf.onlyNewestUnproven('QUIET', '1', EXT)).toBe(false)
  })
  it('R7 CONTROL a failed answer', async () => { expect((await prepared({ fail: true })).newest()).toBe(false) })
})

describe('a bar that could pop in after the paint is never risked', () => {
  const ROLL = NOW - 21                                        // the newest closed 1m bar ended here (05:50:00 ET)
  const MISSING = ROLL - 60
  const at = (sec) => vi.setSystemTime(sec * 1000)
  it('G1 a name that prints in some bars, inside the lag of the bar that just closed: false; past it, true', async () => {
    at(ROLL + 1)
    const w = await prepared({ last: MISSING - 60, vt: MISSING + 31, drop: (t) => t === MISSING - 10 * 60 })   // the tenth back
    expect(w.out(), 'non-vacuity: reported').toBe('authoritative')
    expect(w.pf.peekDisplayable('QUIET', '1', EXT), 'non-vacuity: a bar behind').toBe(false)
    expect(w.newest(), 'the 05:49 bar would pop in').toBe(false)
    expect(w.pf.newestBarWhy('QUIET', '1', EXT)).toBe('printing')
    await vi.advanceTimersByTimeAsync(TAIL_LAG_WINDOW_MS)
    expect(w.newest()).toBe(true)
  })
  it('G1b CONTROL the quiet name (no bar since yesterday) at that same instant', async () => {
    at(ROLL + 1)
    expect((await prepared({ vt: ROLL - 29 })).newest()).toBe(true)
  })
  it("G2 the session's first bar is the one missing: false; the next one, true", async () => {
    const OPENED = et('2026-12-08', 4, 0)
    at(OPENED + 65)                                           // 04:01:05: the first bar (04:00) has just closed
    const w = await prepared({ vt: OPENED + 35 })
    expect(w.pf.newestBarWhy('QUIET', '1', EXT)).toBe('open')
    at(OPENED + 125)
    expect((await prepared({ vt: OPENED + 95 })).newest()).toBe(true)
  })
  it('G3 the missing bar goes in before a forming one, or the copy has a live gap: false', async () => {
    const w = await prepared()
    const s = w.store.peek(w.pf.keyFor('QUIET', '1', EXT))
    const held = (o) => { vi.spyOn(w.store, 'peek').mockReturnValue({ ...s, ...o }); return w.newest() }
    expect(held({}), 'CONTROL').toBe(true)
    expect(held({ developing: { t: ROLL, o: 10, h: 10, l: 10, c: 10, v: 1 } }), 'inserted before the forming bar').toBe(false)
    expect(held({ liveGapFrom: MISSING })).toBe(false)
  })
  it('G4 an answer no roll hold was spent on: a printing name is still refused, a quiet one released', async () => {
    // (the rule once the bar has had its time, and with `uct.press.turn` off; its first seconds: prefetch.turn.test.js)
    __setPressTurnForTests(false)
    at(ROLL + 1)
    for (const [o, want] of [[{ last: MISSING - 60, vt: MISSING + 31 }, false], [{ vt: ROLL - 29 }, true]]) {
      const w = page(o)
      await w.store.ensure(w.pf.keyFor('QUIET', '1', EXT), { session: 'eth', until: [] })
      expect(w.pf.onlyNewestUnproven('QUIET', '1', EXT)).toBe(want)
    }
  })
  it('G5 a name that prints in every bar, 20 s after the roll: refused, with no time limit; proved, it shows', async () => {
    at(ROLL + 20)
    const w = await prepared({ last: MISSING - 60, vt: MISSING + 31, drop: (t) => t === MISSING - 11 * 60 })   // (a gap before the ten is none of theirs)
    expect(w.pf.newestBarWhy('QUIET', '1', EXT)).toBe('active')
    at(ROLL + 50)
    expect(w.newest(), 'the 05:49 bar would pop in').toBe(false)
    at(ROLL + 20)
    const proved = await prepared({ last: MISSING - 60, vt: ROLL + 12, extra: { tail_status: 'verified' } })
    expect(proved.pf.peekDisplayable('QUIET', '1', EXT), 'the server proved the bar empty').toBe(true)
  })
  it("G6 the session's first ten bars count as every bar, the overnight gap none", async () => {
    const OPENED = et('2026-12-08', 4, 0)
    at(OPENED + 6 * 60 + 20)                                  // 04:06:20: rows 04:00-04:04, the 04:05 bar unproved
    const w = await prepared({ last: OPENED + 4 * 60, vt: OPENED + 5 * 60 + 50, drop: (t) => t > CLOSE + 3600 && t < OPENED })
    expect(w.pf.newestBarWhy('QUIET', '1', EXT)).toBe('active')
    expect(w.store.peek(w.pf.keyFor('QUIET', '1', EXT)).bars.at(-6).t, 'NON-VACUITY: the sixth row back is yesterday').toBeLessThanOrEqual(CLOSE + 3600)
  })
  it('G6b the regular open starts a new session on an extended view', async () => {
    const RTH = et('2026-12-08', 9, 30)
    at(RTH + 6 * 60 + 20)
    const thinPre = (t) => t < RTH && t % 420 !== 0           // one pre-market print every seven minutes
    expect((await prepared({ last: RTH + 4 * 60, vt: RTH + 5 * 60 + 50, drop: thinPre })).pf.newestBarWhy('QUIET', '1', EXT)).toBe('active')
  })
  it('G6c CONTROL past the first ten, one gap makes it sparse: released past the lag', async () => {
    const OPENED = et('2026-12-08', 4, 0)
    at(OPENED + 13 * 60 + 20)                                 // 04:13:20: the 04:12 bar unproved, 04:06 never printed
    expect((await prepared({ last: OPENED + 11 * 60, vt: OPENED + 12 * 60 + 50, drop: (t) => t === OPENED + 6 * 60 })).newest()).toBe(true)
  })
  it("G7 the store is late at the open: no name is shown until the market's last minute has landed", async () => {
    const RTH = et('2026-12-08', 9, 30)
    const minute = (m) => RTH + m * 60
    const names = {
      'misses one minute in ten': { last: minute(13), drop: (t) => t === minute(8) },
      'prints every other minute': { last: minute(12), drop: (t) => t >= RTH && (t - RTH) % 120 !== 0 },
    }
    for (const [name, o] of Object.entries(names)) {
      at(minute(15) + 8.5)                                    // 09:45:10 once prepared; the 09:44 bar is the one unproved
      const late = await prepared({ ...o, vt: minute(14) })   // the stream's newest whole minute is 09:43: proved to 09:44:00
      expect(late.newest(), `${name}: its 09:44 bar would pop in`).toBe(false)
      expect(late.pf.newestBarWhy('QUIET', '1', EXT), name).toBe('proof-short')
      at(minute(15) + 8.5)
      expect((await prepared({ ...o, vt: minute(15) - 20 })).newest(), `${name}, the minute landed`).toBe(true)
    }
  })
  it('D1 a dated window is asked for the rows its view draws; a live key is asked as before', async () => {
    const barsAsked = async (opts) => {
      const w = page()
      w.pf.prepareForDisplay('QUIET', '1', { ...EXT, ...opts })
      await vi.advanceTimersByTimeAsync(1500)
      return Number(/[?&]bars=(\d+)/.exec(String(w.request.mock.calls[0][0]))[1])
    }
    expect(await barsAsked({ viewWindow: { to: CLOSE }, need: 6000 })).toBe(6000)
    // (the edge's copy is shared: members zoomed a little apart ask one URL)
    for (const need of [6001, 6400, 7000]) expect(await barsAsked({ viewWindow: { to: CLOSE }, need }), `${need} rows`).toBe(7000)
    // (2026-12-10) a regular-hours view draws 390 of the day's 960 minutes: it asks that many more rows
    expect(await barsAsked({ viewWindow: { to: CLOSE }, need: 6400, showExtended: false }), 'regular hours').toBe(16000)
    expect(await barsAsked({ need: 6000 }), 'CONTROL').toBeLessThan(2000)
  })
})

// (the follow-up of #4554) when a switch held on its newest closed bar looks again (recheckBehind), and what it costs
describe('a held switch looks again when its newest bar is due', () => {
  const ROLL = NOW - 21
  const at = (sec) => vi.setSystemTime(Math.round(sec * 1000))
  const next = (w) => w.pf.recheckBehind('QUIET', '1', EXT)
  // ⭐ (2026-12-15, the live sweep's hangs) WHILE THE HOLD STANDS, not only in the first seconds after the close (TSHA 1m, held
  // `behind:active` 10.9 s after the close with its answer in 83 ms), and the look at the instant a rule of the clock turns
  it("K1 a second after the last answer while the hold stands, sooner at the instants the clock's rules turn", async () => {
    const w = await prepared({ vt: ROLL - 60 })               // the market's minute has not landed
    expect(w.pf.newestBarWhy('QUIET', '1', EXT), 'non-vacuity: held').toBe('proof-short')
    for (const age of [0.2, 2.4, 4.2, 4.35, 5.6, 8, 21]) { at(ROLL + age); expect(next(w), `at ${age}`).toEqual({ inMs: RECHECK_MS, ask: true }) }
    at(ROLL + 1.2); expect(next(w), 'rule a turns (RULE_A_MARGIN_MS)').toEqual({ inMs: RULE_A_MARGIN_MS - 1200, ask: true })
    at(ROLL + 7.9); expect(next(w), "the server's lag window ends (TAIL_LAG_WINDOW_MS)").toEqual({ inMs: TAIL_LAG_WINDOW_MS - 7900, ask: true })
  })
  it("K1b the other refusals ('active') too, at any age: TSHA's 10.9 s after the close", async () => {
    // (the rule once the bar has had its time, and with `uct.press.turn` off; its first seconds: prefetch.turn.test.js)
    __setPressTurnForTests(false)
    const w = await prepared({ last: ROLL - 120, vt: ROLL - 20 })   // the name prints every bar; the store lacks the newest
    at(ROLL + 2.4)
    expect(w.pf.newestBarWhy('QUIET', '1', EXT), 'non-vacuity').toBe('active')
    expect(next(w), 'at 2.4').toEqual({ inMs: RECHECK_MS, ask: true })
    at(ROLL + 10.9)
    expect(w.pf.newestBarWhy('QUIET', '1', EXT), 'still held').toBe('active')
    expect(next(w), 'stranded to the hang guard').toEqual({ inMs: RECHECK_MS, ask: true })
  })
  it("K2 'printing' (the store's 8 s lag): asked, and looked at again the moment the lag is over; then null, asked on", async () => {
    at(ROLL + 5)
    const w = await prepared({ last: ROLL - 120, vt: ROLL - 20, drop: (t) => t === ROLL - 11 * 60 })
    expect(w.pf.newestBarWhy('QUIET', '1', EXT)).toBe('printing')
    expect(next(w)).toEqual({ inMs: RECHECK_MS, ask: true })
    at(ROLL + 7.6)
    expect(next(w)).toEqual({ inMs: 400, ask: true })
    at(ROLL + 8.1)
    expect(w.pf.newestBarWhy('QUIET', '1', EXT), 'non-vacuity').toBe(null)
    expect(next(w)).toEqual({ inMs: RECHECK_MS, ask: true })
  })
  it('K3 CONTROL nothing to wait for: no answer, no proof, or the session over; a null reason (only the newest bar unproved) is asked', async () => {
    at(ROLL + 1)
    const nul = await prepared({ vt: ROLL - 29 })
    expect(nul.pf.newestBarWhy('QUIET', '1', EXT), 'non-vacuity').toBe(null)
    expect(next(nul), 'a null reason: its proof is due (AGYS `behind:unknown`)').toMatchObject({ ask: true })
    expect(next(page()), 'no answer').toBe(null)
    expect(next(await prepared({ vt: null })), 'no proof').toBe(null)
    at(et('2026-12-07', 20, 0) + 1)
    const over = await prepared({ vt: et('2026-12-07', 19, 58) })
    expect(over.pf.newestBarWhy('QUIET', '1', EXT), 'non-vacuity').toBe('proof-short')
    expect(next(over), 'the session is over').toBe(null)
  })
  it("K3b CONTROL 'gap': the re-ask starts after the missing bar and cannot bring it", async () => {
    at(ROLL + 0.5)
    const w = await prepared({ vt: ROLL - 29 })
    const s = w.store.peek(w.pf.keyFor('QUIET', '1', EXT))
    vi.spyOn(w.store, 'peek').mockReturnValue({ ...s, liveGapFrom: ROLL - 60 })
    expect(w.pf.newestBarWhy('QUIET', '1', EXT), 'non-vacuity').toBe('gap')
    expect(next(w)).toBe(null)
  })
  it('K5 two linked charts on one key ask once between them, and one leaving does not take the answer from the other', async () => {
    at(ROLL + 0.5)
    const extra = {}
    const w = await prepared({ vt: ROLL - 60, extra })
    const n = w.request.mock.calls.length
    extra.verified_through = ROLL - 27
    at(ROLL + 2.9)
    const body = await w.request.getMockImplementation()('/api/bars/QUIET?tf=1&since=1')
    let land = null
    w.request.mockImplementationOnce((_u, o) => new Promise((resolve, reject) => {
      land = resolve
      o?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
    }))
    const left = new AbortController()
    const a = w.pf.recheckTail('QUIET', '1', { ...EXT, signal: left.signal })
    const b = w.pf.recheckTail('QUIET', '1', { ...EXT, signal: new AbortController().signal })
    await vi.advanceTimersByTimeAsync(20)
    expect(w.request.mock.calls.length - n, 'one request between them').toBe(1)
    left.abort()
    land(body)
    await Promise.all([a, b])
    expect(w.request.mock.calls.length - n).toBe(1)
    expect(w.newest(), 'the chart that stayed lost its answer').toBe(true)
  })
  it('K4 the re-ask is one request, the newest row on, and its proof releases the switch', async () => {
    at(ROLL + 0.5)
    const extra = {}
    const w = await prepared({ vt: ROLL - 60, extra })
    const n = w.request.mock.calls.length
    extra.verified_through = ROLL - 27                          // the market's minute has landed
    at(ROLL + 2.9)
    await w.pf.recheckTail('QUIET', '1', EXT)
    expect(w.request.mock.calls.length - n, 'more than one request').toBe(1)
    expect(String(w.request.mock.calls.at(-1)[0]), 'the whole page was read again').toMatch(new RegExp(`[?&]since=${CLOSE - 1}(&|$)`))
    expect(w.newest()).toBe(true)
  })
  it('K6 TERM-033: an ABORTED re-ask resolves null and logs nothing; a real failure resolves null and is logged', async () => {
    const w = page()
    const abortErr = () => Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const fo = vi.spyOn(w.store.network, 'fetchOnce')
      // (a) the request rejected with an AbortError, its signal not (yet) aborted: the error's name decides
      fo.mockRejectedValueOnce(abortErr())
      await expect(w.pf.recheckTail('QUIET', '1', { ...EXT, signal: new AbortController().signal })).resolves.toBeNull()
      // (b) the member left: the signal is aborted, whatever the rejection says
      const left = new AbortController(); left.abort()
      fo.mockRejectedValueOnce(new Error('torn down'))
      await expect(w.pf.recheckTail('QUIET', '1', { ...EXT, signal: left.signal })).resolves.toBeNull()
      expect(fo, 'NON-VACUITY: both asks reached the network and rejected').toHaveBeenCalledTimes(2)
      expect(warn.mock.calls.filter((c) => String(c[0]).includes('recheckTail')), 'an abort is not a failure').toEqual([])
      // CONTROL: a real failure is logged with its cause
      fo.mockRejectedValueOnce(new Error('tail down'))
      await expect(w.pf.recheckTail('QUIET', '1', EXT)).resolves.toBeNull()
      expect(warn.mock.calls.filter((c) => /recheckTail.*tail down/.test(String(c[0])))).toHaveLength(1)
    } finally {
      warn.mockRestore()
    }
  })
})

describe('R8 a chart at a past date: its window is read once', () => {
  const W = { ...EXT, viewWindow: { to: CLOSE } }
  const ask = async (extra) => {
    const w = page({ extra })
    expect(w.pf.nothingOlder('QUIET', '1', W), 'CONTROL: before any answer').toBe(false)
    w.pf.prepareForDisplay('QUIET', '1', { ...W, need: 6000 })
    await vi.advanceTimersByTimeAsync(1500)
    expect(w.pf.heldRows('QUIET', '1', { ...W, upTo: 6000 }), 'NON-VACUITY: answered, and short of the 6,000-row view').toBe(COVER_ROWS + 100)
    return w.pf.nothingOlder('QUIET', '1', W)
  }
  it('answered: nothing older is coming, however wide the view', async () => { expect(await ask()).toBe(true) })
  it('CONTROL `filling` (the server still fetching it): more is coming', async () => { expect(await ask({ filling: true })).toBe(false) })
})
