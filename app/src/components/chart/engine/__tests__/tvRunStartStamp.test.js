// WHERE TRADINGVIEW'S RUN STARTS ON THIS CHART, AND EVERY DOUBT THAT REFUSES IT (`tvRunStartStamp.js`).
import { describe, it, expect, beforeEach } from 'vitest'
import {
  tvRunStartStampOf, tvRunStartFor, countDoubt, opensItsBlock, isUsListed, TV_START_WHY, __resetTvRunStarts,
} from '../tvRunStartStamp'
import { TV_INTRADAY_CAP_BOUNDS } from '../tvRunStart'
import { sessionBars, at } from './tvFirstBarChart'

const SPY = { sym: 'SPY', exchange: 'NYSE Arca', extended: true, tf: '5' }
// 2026-06-22 is a Monday. To the morning of 11-23 it is TradingView's own start of SPY 5m (tvRunStartCaptures.json).
const LONG = sessionBars('2026-06-01', '2026-11-20', 5, true)
const stamp = (bars, more = {}) => tvRunStartStampOf({ ...SPY, bars, ...more })

describe('the start of a chart that holds it', () => {
  it('is the first bar of the week that holds the 20,000th newest bar, as TradingView captured it', () => {
    const s = stamp(LONG)
    expect(s.proven).toBe(true)
    expect(s.t).toBe(at('2026-06-22T08:00:00Z'))
    expect(s.why).toBe('')
  })
  it('regular hours count regular bars only', () => {
    const s = stamp(sessionBars('2025-11-03', '2026-12-10', 5, false), { extended: false })
    expect(s.proven).toBe(true)
    expect(s.t).toBe(at('2025-12-01T14:30:00Z'))         // the SPY regular-hours capture of 2026-12-10
  })
  it('15 minutes: the month; 30 and 60 minutes: the year', () => {
    expect(stamp(sessionBars('2025-07-01', '2026-11-20', 15, true), { tf: '15' }).t).toBe(at('2025-08-01T08:00:00Z'))
    expect(stamp(sessionBars('2023-11-01', '2026-11-20', 30, true), { tf: '30' }).t).toBe(at('2024-01-02T09:00:00Z'))
    expect(stamp(sessionBars('2020-11-02', '2026-11-20', 60, true), { tf: '60' }).t).toBe(at('2021-01-04T09:00:00Z'))
  })
  it('a daily chart asks no such question', () => {
    expect(stamp([{ t: '2026-01-02' }], { tf: 'D' })).toBeNull()
  })
  it('a young listing starts at its own first bar', () => {
    const young = sessionBars('2026-09-01', '2026-11-20', 5, true)
    expect(stamp(young, { listDate: '2026-09-01' })).toMatchObject({ proven: true, t: young[0].t, rule: 'whole-history' })
    expect(stamp(young, { listDate: '2026-08-31' }).proven).toBe(false)
  })
})

describe('every doubt is refused, in plain words', () => {
  it('the bar is older than the history held, or is the oldest bar held', () => {
    const short = LONG.slice(-15000)
    expect(stamp(short)).toMatchObject({ proven: false, t: null, rule: 'short' })
    expect(stamp(short).why).toMatch(/older than the history loaded here, which starts on [A-Z][a-z]{2} \d+, 2026\.$/)
    const first = LONG.findIndex((b) => b.t === at('2026-06-22T08:00:00Z'))
    expect(stamp(LONG.slice(first)).rule).toBe('short')
    expect(stamp(LONG.slice(first - 1)).proven).toBe(true)
  })
  it('the count falls near the edge of a week: refused on both sides of it, never a week early or late', () => {
    const [lo, hi] = TV_INTRADAY_CAP_BOUNDS
    const monday = LONG.findIndex((b) => b.t === at('2026-06-22T08:00:00Z'))
    const held = (after) => LONG.slice(0, monday + after)
    for (const n of [lo, 20000, hi - 1]) expect(stamp(held(n)).rule, `${n}`).toBe('edge')
    expect(stamp(held(lo - 1)).t).toBe(at('2026-06-15T08:00:00Z'))
    expect(stamp(held(hi + 100)).t).toBe(at('2026-06-22T08:00:00Z'))
    expect(stamp(held(20000)).why).toBe(TV_START_WHY.edge({ chunk: 'week' }))
  })
  it('a thin name: the slots its bars leave empty widen the count until two starts are possible', () => {
    const thin = sessionBars('2025-11-03', '2026-11-20', 5, true, (t, i) => i % 3 === 0 && i > 0)
    expect(stamp(thin)).toMatchObject({ proven: false, rule: 'count' })
    // the reason is the gaps, not the depth, also where the chart holds little more than the count
    expect(stamp(thin.slice(-20800)).why).toMatch(/too many gaps/)
  })
  it('a trading day missing from our bars counts in full', () => {
    const gone = (t) => t >= at('2026-08-10T04:00:00Z') && t < at('2026-08-15T04:00:00Z')
    const bars = LONG.filter((b) => !gone(b.t))
    expect(countDoubt(bars.map((b) => b.t), '5', true, bars.length - 20024)).toBe(5 * 192)
    expect(stamp(bars).proven).toBe(false)
  })
  it('holidays and half days are not gaps', () => {
    const bars = sessionBars('2025-11-24', '2026-01-09', 5, true).map((b) => b.t)
    expect(countDoubt(bars, '5', true, 0)).toBe(0)
  })
  it('a first bar that is not the opening slot of its block', () => {
    const late = LONG.filter((b) => b.t !== at('2026-06-22T08:00:00Z'))
    expect(stamp(late)).toMatchObject({ proven: false, rule: 'count' })
    expect(opensItsBlock(at('2025-09-02T08:00:00Z'), 'month', true)).toBe(true)      // 1 September 2025 is a holiday
    expect(opensItsBlock(at('2025-09-03T08:00:00Z'), 'month', true)).toBe(false)
    expect(opensItsBlock(at('2026-06-22T13:30:00Z'), 'week', false)).toBe(true)
  })
  it('bars outside the session, a replay, an unmeasured timeframe, another kind of symbol', () => {
    const night = [...LONG, { t: at('2026-11-21T02:00:00Z'), o: 1, h: 1, l: 1, c: 1, v: 1 }]
    expect(stamp(night).rule).toBe('view')
    const nights = LONG.flatMap((b) => (new Date(b.t * 1000).getUTCHours() === 8 ? [{ ...b, t: b.t - 7200 }, b] : [b]))
    expect(countDoubt(nights.map((b) => b.t), '5', true, nights.length - 20024)).toBeGreaterThan(1000)
    expect(stamp(nights).proven).toBe(false)
    expect(stamp(LONG, { cut: true }).rule).toBe('view')
    expect(stamp(sessionBars('2026-06-01', '2026-11-20', 10, true), { tf: '10' }).rule).toBe('timeframe')
    expect(stamp(LONG, { exchange: null }).rule).toBe('exchange')
    expect(stamp(LONG, { exchange: 'OTC' }).rule).toBe('symbol')
    for (const [sym, ex, type] of [['BTCUSD', 'NASDAQ'], ['I:SPX', 'NYSE'], ['NDX', 'NASDAQ GIDS'], ['XYZ', 'NYSE', 'Index']]) {
      expect(isUsListed(sym, ex, type), sym).toBe(false)
    }
    for (const ex of ['NASDAQ Global Select', 'NYSE', 'NYSE Arca', 'NYSE American', 'Cboe BZX']) expect(isUsListed('BRK.B', ex)).toBe(true)
  })
  it('no sentence holds an engine word', () => {
    for (const say of Object.values(TV_START_WHY)) {
      expect(say({ from: LONG[0].t, chunk: 'week' })).not.toMatch(/\b(run|lane|cap|chunk|slot|stamp|curtain|guard|bar by bar|proven|population)\b|`|:/i)
    }
  })
})

describe('the latch: a start does not move while its bar is held', () => {
  const now = Date.parse('2026-11-20T18:00:00Z')
  const upTo = (iso, from = 0) => LONG.slice(from).filter((b) => b.t <= at(iso))
  const ask = (bars, more = {}, when = now) => tvRunStartFor({ ...SPY, bars, ...more }, when)
  beforeEach(() => __resetTvRunStarts())
  // on 11-13 the 20,000th newest bar is in the week of 06-15; a week later it is in the week of 06-22
  const before = upTo('2026-11-13T20:00:00Z')

  it('asked afresh, the start moves by a week; latched, a new bar does not move it', () => {
    expect(stamp(before).t).toBe(at('2026-06-15T08:00:00Z'))
    const first = ask(before)
    expect(first.t).toBe(at('2026-06-15T08:00:00Z'))
    expect(ask(LONG)).toBe(first)                        // the very same stamp: nothing downstream recomputes
  })
  it('a scroll back does not move it', () => {
    const cut = LONG.findIndex((b) => b.t === at('2026-06-08T08:00:00Z'))
    const first = ask(before.slice(cut))
    expect(ask(LONG).t).toBe(first.t)
  })
  it('a reload does not move it that day; the next day asks again', () => {
    const first = ask(before)
    __resetTvRunStarts({ reload: true })
    expect(ask(LONG).t).toBe(first.t)
    __resetTvRunStarts({ reload: true })
    expect(ask(LONG, {}, now + 86400000).t).toBe(at('2026-06-22T08:00:00Z'))
  })
  it('it lets go once the chart no longer holds the bar', () => {
    ask(before)
    const after = LONG.findIndex((b) => b.t === at('2026-06-15T08:00:00Z')) + 1
    expect(ask(LONG.slice(after)).t).toBe(at('2026-06-22T08:00:00Z'))
  })
  it('each session and symbol has its own, and a replay does not lose it', () => {
    const first = ask(before)
    expect(ask(before, { sym: 'QQQ', exchange: 'NASDAQ' })).not.toBe(first)
    expect(ask(before, { cut: true }).proven).toBe(false)
    expect(ask(LONG)).toBe(first)
  })
  it('a refused start is not worked out again on a tick', () => {
    const short = LONG.slice(-15000)
    expect(ask(short.slice())).toBe(ask(short.slice()))
  })
})
