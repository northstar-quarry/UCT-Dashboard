// ⭐⭐ (2026-12-22) `bar.earnings()` ON A CHART BELOW A DAY: WHERE A REPORT LANDS, FROM A RUN.
//
// The writer's row for `bar.earnings()` (`jsLane/helperTable.json`) says "Below a day a report lands one session later".
// That clause was first written from a test's name. This file is the run it stands on: one script, through the chart's
// own path (`computeFor`), on 60 minute bars and on the same sessions' daily bars, with one report before the open and
// one after the close. Below a day a data read is the last FINISHED day on each bar (`dailyReadSupply.js`), so a report
// the daily chart marks on session S is first seen on the first bar of the session after S, in both cases.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { computeFor, columnErrors } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { dailyReadSupplyFor } from './dailyReadSupply.js'
import { frameKey } from './mtfProjection.js'
import { SOURCE_STATUS } from './secondaryBars.js'
import { FINANCIAL_KEY } from './pineFinancial'
import HELPERS from './jsLane/helperTable.json'
import './jsLane/install.js'

const dayNum = (d) => Date.parse(`${d}T00:00:00Z`) / 86400000
// ten sessions, Monday 5 to Friday 16 January 2026 (no holiday among them)
const DAYS = ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09', '2026-01-12', '2026-01-13', '2026-01-14', '2026-01-15', '2026-01-16']
const DAILY = DAYS.map((t, j) => ({ t, o: 100 + j, h: 102 + j, l: 99 + j, c: 100 + j + 0.5, v: 5000 }))
// seven 60 minute bars a session, 09:30 to 15:30 New York (EST = UTC-5)
const HOURS = DAYS.flatMap((d, j) => Array.from({ length: 7 }, (_, k) =>
  ({ t: Date.parse(`${d}T14:30:00Z`) / 1000 + k * 3600, o: 100 + j, h: 102 + j, l: 99 + j, c: 100 + j + 0.5, v: 700 })))
const dayOf = (b) => (typeof b.t === 'string' ? b.t : new Date(b.t * 1000).toISOString().slice(0, 10))
const P = (periodEnd, knownFrom, publicAt) => ({ publicAt, knownFrom, periodEnd, v: dayNum(periodEnd), method: 'direct', staleFrom: null })
// BEFORE THE OPEN on Wednesday 7 January: known from its own session. AFTER THE CLOSE on Monday 12: known from Tuesday 13.
const BEFORE_OPEN = '2026-01-07'
const AFTER_CLOSE = '2026-01-12'
const REPORTS = [P(BEFORE_OPEN, '2026-01-07', 1), P(AFTER_CLOSE, '2026-01-13', 2)]
const DOC = { status: 'available', symbol: 'COST', rev: '1', financial: { schema: 'uct.pine-financial/v1', symbol: 'COST',
  family: 'financial', familyState: 'ok', state: 'ready', refreshedAt: 1,
  fields: { 'UCT_EARNINGS_DAYS_SINCE:D': { state: 'ok', knownFrom: REPORTS[0].knownFrom, points: REPORTS } } } }
const secondary = new Map([[FINANCIAL_KEY, DOC]])
const symbol = { ticker: 'COST', exchange: 'NASDAQ' }
const EARN = { id: 'u_below_day', name: 'Reports', version: 1,
  compute: { kind: 'script', fn: 'script:u_below_day', rev: 1, data: ['EV-FRD-D0'],
    source: "indicator({ data: ['EV-FRD-D0'], outputs: { er: {}, days: {} }, compute(bar) { const e = bar.earnings(); return { er: e.reported, days: e.daysSince } } })" },
  outputs: [{ key: 'er', type: 'line' }, { key: 'days', type: 'line' }] }
const vals = (c) => Array.from(c || [], (v) => (Number.isFinite(v) ? v : null))
const ctxDaily = () => ({ tf: 'D', symbol, newestBarIsForming: false, exchangeOf: () => 'NASDAQ', secondary })
const ctxHour = () => {
  const frames = new Map([[frameKey('D', 'COST'), { status: SOURCE_STATUS.AVAILABLE, bars: DAILY, newestBarIsForming: false }]])
  const daily = dailyReadSupplyFor(EARN, frames, 'COST', '60', {}, { secondary, symbol })
  return { tf: '60', symbol, newestBarIsForming: false, exchangeOf: () => 'NASDAQ', secondary, dailyFrame: daily.frame, frames: { D: daily.frame } }
}
/** `{session: {marked: which of its bars are marked as a report (0 = its first), days: the day counts read on it}}` */
function bySession(bars, cols) {
  const er = vals(cols.er)
  const days = vals(cols.days)
  const out = {}
  bars.forEach((b, i) => {
    const s = (out[dayOf(b)] = out[dayOf(b)] || { n: 0, marked: [], days: new Set() })
    if (er[i] === 1) s.marked.push(s.n)
    s.n += 1
    s.days.add(days[i])
  })
  return Object.fromEntries(Object.entries(out).map(([d, s]) => [d, { marked: s.marked, days: [...s.days] }]))
}
const markedSessions = (got) => Object.keys(got).filter((d) => got[d].marked.length)

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())

describe('bar.earnings() below a day: a report is seen one session after the daily chart marks it', () => {
  it('⛔ CONTROL, the daily chart: before the open on its own session, after the close on the next', () => {
    const cols = computeFor(EARN, DAILY, {}, ctxDaily())
    expect(columnErrors(cols)).toEqual({})
    const got = bySession(DAILY, cols)
    expect(markedSessions(got)).toEqual(['2026-01-07', '2026-01-13'])
    expect(got['2026-01-07'].days).toEqual([0])
    expect(got['2026-01-13'].days).toEqual([1])
  })

  it('⭐⭐ THE RUN, 60 minute bars: each is marked once, on the first bar of the session after that', () => {
    const cols = computeFor(EARN, HOURS, {}, ctxHour())
    expect(columnErrors(cols)).toEqual({})
    const got = bySession(HOURS, cols)
    // before the open on Wed 7: nothing on Wed 7 itself; the first bar of Thu 8, and no other bar
    expect(got[BEFORE_OPEN]).toEqual({ marked: [], days: [null] })
    expect(got['2026-01-08'].marked).toEqual([0])
    // after the close on Mon 12: nothing on Mon 12 or on Tue 13 (the daily chart's bar); the first bar of Wed 14
    expect(got[AFTER_CLOSE].marked).toEqual([])
    expect(got['2026-01-13'].marked).toEqual([])
    expect(got['2026-01-14'].marked).toEqual([0])
    expect(markedSessions(got)).toEqual(['2026-01-08', '2026-01-14'])
    // the day count is the last finished day's, the same on every bar of a session: Thu 8 reads Wed 7's 0
    expect(got['2026-01-08'].days).toEqual([0])
    expect(got['2026-01-13'].days).toEqual([5])               // Mon 12's count from Wed 7: the new report not seen yet
    expect(got['2026-01-14'].days).toEqual([1])               // Tue 13's count from Mon 12
  })

  it('the writer\'s row says exactly that, and no more', () => {
    const rows = Object.values(HELPERS).filter(Array.isArray).flat().filter((r) => Array.isArray(r) && r[0] === 'earnings()')
    expect(rows.length).toBe(1)
    expect(rows[0][2].endsWith('Below a day a report lands one session later')).toBe(true)
  })
})
