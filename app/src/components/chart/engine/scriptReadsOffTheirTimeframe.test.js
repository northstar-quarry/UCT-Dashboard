// ⭐⭐ (2026-12-22, scoring run X056) A DATA READ THIS CHART'S TIMEFRAME DOES NOT SERVE NEVER STOPS THE WHOLE INDICATOR.
//
// COST weekly: one marker read the earnings days-since read, served on a daily chart only, and the indicator drew nothing,
// its own pane (which never uses it) included. Two halves:
//   (a) a DAYS-SINCE read needs no daily bar: the last report known by a week's or a month's end is one date, so it is
//       placed there and counted to that end;
//   (b) a read that truly needs daily bars (the move across a report), or any on a chart of 2 weeks, is blank and named.
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { computeFor, columnErrors, externalReadNotices } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane, timeframeReadSentence } from './scriptColumns'
import { financialDecision, OTHER_SYMBOL_REFUSAL } from './otherSymbols.js'
import { FINANCIAL_KEY, deriveDaysSince, financialChartsOf, financialReadOf } from './pineFinancial'
import { FORMULA_DATA_READS } from './ast/parse.js'
import { applyPatch } from '../builder/authoring/applyPatch'
import './jsLane/install.js'

const iso = (ms) => new Date(ms).toISOString().slice(0, 10)
const dayNum = (d) => Date.parse(`${d}T00:00:00Z`) / 86400000
const bar = (t, i) => ({ t, o: 100 + i, h: 103 + i, l: 99 + i, c: 101 + i, v: 1000 })
// weeks stamped on their Friday, Fri 10 Jan 2025 on; 18 April 2025 was Good Friday, so that week ended on Thursday 17
const WEEKS = Array.from({ length: 30 }, (_, i) => bar(iso(Date.UTC(2025, 0, 10 + 7 * i)), i))
const MONTHS = Array.from({ length: 8 }, (_, i) => bar(iso(Date.UTC(2025, i, 1)), i))
const P = (periodEnd, knownFrom, publicAt) => ({ publicAt, knownFrom, periodEnd, v: dayNum(periodEnd), method: 'direct', staleFrom: null })
// after the close Thu 6 Feb (known Fri 7), before the open Thu 17 Apr (known that day), after the close Fri 11 Jul (known Mon 14)
const REPORTS = [P('2025-02-06', '2025-02-07', 1), P('2025-04-17', '2025-04-17', 2), P('2025-07-11', '2025-07-14', 3)]
const field = { state: 'ok', knownFrom: REPORTS[0].knownFrom, points: REPORTS }
const DOC = { status: 'available', symbol: 'COST', rev: '1', financial: { schema: 'uct.pine-financial/v1', symbol: 'COST',
  family: 'financial', familyState: 'ok', state: 'ready', refreshedAt: 1,
  fields: { 'UCT_EARNINGS_DAYS_SINCE:D': field, 'UCT_EARNINGS_GAP_PCT:D': { ...field, points: REPORTS.map((p) => ({ ...p, v: 0 })) } } } }
const ctx = (tf) => ({ tf, symbol: { ticker: 'COST', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => 'NASDAQ',
  secondary: new Map([[FINANCIAL_KEY, DOC]]) })
const script = (id, data, outputs, body) => ({ id, name: 'Weekly close and reports', version: 1,
  compute: { kind: 'script', fn: `script:${id}`, rev: 1, data,
    source: `indicator({ data: ${JSON.stringify(data)}, outputs: { ${outputs.map((k) => `${k}: {}`).join(', ')} }, compute(bar) { ${body} } })` },
  outputs: outputs.map((key) => ({ key, type: 'line' })) })
const EARN = script('u_offtf', ['EV-FRD-D0'], ['mid', 'er', 'since', 'days'],
  'const e = bar.earnings(); return { mid: (bar.high + bar.low) / 2, er: e.reported, since: e.barsSince, days: e.daysSince }')
const GAP = script('u_offtf_gap', ['EV-FRG-D0'], ['mid', 'g'], "return { mid: (bar.high + bar.low) / 2, g: bar.data('EV-FRG-D0') }")
const vals = (c) => Array.from(c || [], (v) => (Number.isFinite(v) ? v : null))
const said = (def, cols) => externalReadNotices(def, cols)
const marked = (bars, col) => bars.filter((_, i) => col[i] === 1).map((b) => b.t)

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())

describe('(a) the days since a report, on a chart of weeks or months', () => {
  it('⭐⭐ THE CASE: a weekly chart draws the pane, and marks the week each report became known in', () => {
    const cols = computeFor(EARN, WEEKS, {}, ctx('W'))
    expect(columnErrors(cols)).toEqual({})
    expect(vals(cols.mid)).toEqual(WEEKS.map((b) => (b.h + b.l) / 2))
    // a report after Friday's close belongs to the NEXT week: known on the Monday
    expect(marked(WEEKS, vals(cols.er))).toEqual(['2025-02-07', '2025-04-18', '2025-07-18'])
    expect(vals(cols.since)[WEEKS.findIndex((b) => b.t === '2025-02-28')]).toBe(3)
    expect(said(EARN, cols)).toEqual([])
  })

  it('⭐ each week counts to its last session: a week that ended on Thursday counts to the Thursday', () => {
    const got = new Map(financialDecision('EV-FRD-D0', { ...ctx('W'), chartBars: WEEKS }).series.map((r) => [r.t, r.c]))
    expect(got.get('2025-01-31')).toBe(undefined)            // before the first report known: no value, never a 0
    expect(got.get('2025-02-07')).toBe(1)
    expect(got.get('2025-04-11')).toBe(64)
    expect(got.get('2025-04-18')).toBe(0)                    // Good Friday: the week's last session is the report's own day
    expect(got.get('2025-07-11')).toBe(85)                   // the report of that evening is not known yet
    expect(got.get('2025-07-18')).toBe(7)
  })

  it('⭐ a monthly chart, counted to the month\'s last session, never to its 1st', () => {
    const cols = computeFor(EARN, MONTHS, {}, ctx('M'))
    expect(marked(MONTHS, vals(cols.er))).toEqual(['2025-02-01', '2025-04-01', '2025-07-01'])
    const days = vals(cols.days)
    expect(days.slice(0, 3)).toEqual([null, 22, 53])         // Fri 28 Feb and Mon 31 Mar, from 6 Feb
  })

  it('⭐ the latest report alone (`EV-FRL-D0`): the weeks and months since it, and no value before it', () => {
    const latest = { status: 'available', symbol: 'COST', rev: '1', financial: { ...DOC.financial,
      fields: { 'UCT_LATEST_EARNINGS_DAYS_SINCE:D': { ...field, knownFrom: REPORTS[2].knownFrom, points: [REPORTS[2]] } } } }
    const on = (tf, bars) => new Map(financialDecision('EV-FRL-D0', { ...ctx(tf), secondary: new Map([[FINANCIAL_KEY, latest]]), chartBars: bars }).series.map((r) => [r.t, r.c]))
    const w = on('W', WEEKS)
    expect([w.get('2025-07-11'), w.get('2025-07-18'), w.get('2025-07-25')]).toEqual([NaN, 7, 14])   // known to have no value, never a count
    const m = on('M', MONTHS)
    expect([m.get('2025-06-01'), m.get('2025-07-01'), m.get('2025-08-01')]).toEqual([NaN, 20, 49])   // to Thu 31 Jul, Fri 29 Aug
  })

  it('⛔ a chart that starts mid-quarter marks no report on its first bar', () => {
    const late = WEEKS.slice(7)                               // Fri 28 Feb: 22 days after the report
    expect(marked(late, vals(computeFor(EARN, late, {}, ctx('W')).er))).toEqual(['2025-04-18', '2025-07-18'])
  })

  it('⭐ the week still being made counts to today, as the daily chart does; a finished one to its end', () => {
    const rows = () => [{ t: '2025-07-18', c: dayNum('2025-07-11') }, { t: '2025-07-25', c: dayNum('2025-07-11') }]
    expect(deriveDaysSince(rows(), 'W', '2025-07-22').map((r) => r.c)).toEqual([7, 11])
    expect(deriveDaysSince(rows(), 'W', '2025-07-27').map((r) => r.c)).toEqual([7, 14])
    expect(deriveDaysSince([{ t: '2025-07-01', c: dayNum('2025-07-11') }], 'M', '2025-07-22')[0].c).toBe(11)
  })

  it('today is New York\'s day, not UTC\'s: at 21:30 on Tuesday 22 July there it is still the 22nd', () => {
    vi.useFakeTimers({ now: Date.UTC(2025, 6, 23, 1, 30), toFake: ['Date'] })
    try { expect(deriveDaysSince([{ t: '2025-07-25', c: dayNum('2025-07-11') }], 'W')[0].c).toBe(11) } finally { vi.useRealTimers() }
  })

  it('a host that says the day (`ctx.today`) is read before the clock', () => {
    const latest = { status: 'available', symbol: 'COST', rev: '1', financial: { ...DOC.financial,
      fields: { 'UCT_LATEST_EARNINGS_DAYS_SINCE:D': { ...field, knownFrom: REPORTS[2].knownFrom, points: [REPORTS[2]] } } } }
    const on = (today) => financialDecision('EV-FRL-D0', { ...ctx('W'), ...(today ? { today } : {}), secondary: new Map([[FINANCIAL_KEY, latest]]),
      chartBars: WEEKS }).series.find((r) => r.t === '2025-07-25').c
    expect([on('2025-07-22'), on(null)]).toEqual([11, 14])
  })
})

describe('(b) a read the timeframe truly cannot serve: blank, named, and the rest draws', () => {
  it('⭐⭐ the move across a report on a weekly chart', () => {
    const cols = computeFor(GAP, WEEKS, {}, ctx('W'))
    expect(columnErrors(cols)).toEqual({})
    expect(vals(cols.mid)).toEqual(WEEKS.map((b) => (b.h + b.l) / 2))
    expect(vals(cols.g).every((v) => v === null)).toBe(true)
    expect(said(GAP, cols)).toEqual([{ code: OTHER_SYMBOL_REFUSAL.FINANCIAL_TIMEFRAME, reason: timeframeReadSentence('EV-FRG-D0', 'W') }])
    expect(timeframeReadSentence('EV-FRG-D0', 'W')).toMatch(/\(`EV-FRG-D0`\) is not served on a weekly chart \(daily charts only\), so it is left blank; the rest of this indicator still draws$/)
  })

  it('⭐ a chart of two weeks: named, and "a report?" has no answer there, never "no"', () => {
    const two = WEEKS.filter((_, i) => i % 2 === 1)
    const cols = computeFor(EARN, two, {}, ctx('2W'))
    expect(vals(cols.mid)).toEqual(two.map((b) => (b.h + b.l) / 2))
    expect(vals(cols.er).every((v) => v === null)).toBe(true)
    expect(said(EARN, cols).map((n) => n.reason)).toEqual([timeframeReadSentence('EV-FRD-D0', '2W')])
    expect(timeframeReadSentence('EV-FRD-D0', '2W')).toContain('is not served on this timeframe (daily, weekly and monthly charts only)')
  })

  it('⭐ `bar.earnings().gap` on a weekly chart is blank and named; a script that never asks it is told nothing', () => {
    const def = script('u_offtf_eg', ['EV-FRD-D0'], ['er', 'g'], 'const e = bar.earnings(); return { er: e.reported, g: e.gap }')
    const cols = computeFor(def, WEEKS, {}, ctx('W'))
    expect(marked(WEEKS, vals(cols.er)).length).toBe(3)
    expect(vals(cols.g).every((v) => v === null)).toBe(true)
    expect(said(def, cols).map((n) => n.reason)).toEqual([timeframeReadSentence('EV-FRG-D0', 'W')])
  })

  it('⛔ CONTROL: the read is still placed only where it is served, by one list', () => {
    expect(financialChartsOf(financialReadOf('EV-FRD-D0'))).toEqual(['D', 'W', 'M'])
    expect(financialChartsOf(financialReadOf('EV-FRL-D0'))).toEqual(['D', 'W', 'M'])
    expect(financialChartsOf(financialReadOf('EV-FRG-D0'))).toEqual(['D'])
    expect(financialDecision('EV-FRG-D0', { ...ctx('W'), chartBars: WEEKS }).code).toBe(OTHER_SYMBOL_REFUSAL.FINANCIAL_TIMEFRAME)
    expect(financialDecision('EV-FRD-D0', { ...ctx('5'), chartBars: WEEKS }).code).toBe(OTHER_SYMBOL_REFUSAL.FINANCIAL_TIMEFRAME)
  })

  it('⛔ CONTROL: a daily chart keeps its gap, its marks and its silence', () => {
    const days = Array.from({ length: 60 }, (_, i) => iso(Date.UTC(2025, 0, 13 + i))).filter((d) => ![0, 6].includes(new Date(d).getUTCDay())).map(bar)
    const def = script('u_offtf_d', ['EV-FRD-D0'], ['er', 'g'], 'const e = bar.earnings(); return { er: e.reported, g: e.gap }')
    const cols = computeFor(def, days, {}, ctx('D'))
    expect(marked(days, vals(cols.er))).toEqual(['2025-02-07'])
    expect(vals(cols.g)[days.length - 1]).toBeCloseTo(0, 6)
    expect(said(def, cols)).toEqual([])
  })
})

// ⭐⭐ (2026-12-22, later) THE CATALOGUE'S LIST IS THE ONE LIST. The days-since reads were listed as daily and the chart
// added weeks and months to that list in code; the builder's gate and the writer's index read the catalogue and kept
// saying "daily". The catalogue lists all three now, and every reader below reads it.
describe('(c) one list: the catalogue\'s, for the chart, the builder\'s gate and the vocabulary', () => {
  const env = (ticker) => ({ contract: 'uct.authoring.patch/1', baseRevision: 0, assumptions: [],
    ops: [{ op: 'create', name: 'Since earnings', placement: 'pane',
      outputs: [{ key: 'd', label: 'Days', tree: { type: 'sym', value: ticker, args: [{ type: 'series', name: 'close' }] } }] }] })

  it('⭐ every financial read of the vocabulary is served on exactly the charts the chart places it on', () => {
    const fin = Object.entries(FORMULA_DATA_READS).filter(([, r]) => r.family === 'financial')
    expect(fin.length).toBeGreaterThan(100)
    for (const [ticker, r] of fin) expect([ticker, [...r.charts]]).toEqual([ticker, financialChartsOf(financialReadOf(ticker))])
    expect([...FORMULA_DATA_READS['EV-FRD-D0'].charts]).toEqual(['D', 'W', 'M'])
    expect([...FORMULA_DATA_READS['EV-FRL-D0'].charts]).toEqual(['D', 'W', 'M'])
    expect([...FORMULA_DATA_READS['EV-FRG-D0'].charts]).toEqual(['D'])
  })

  it('⭐ the builder\'s gate admits the days since a report on a weekly and a monthly chart; the gap stays daily, by name', () => {
    for (const tf of ['W', 'M', 'D']) {
      for (const ticker of ['EV-FRD-D0', 'EV-FRL-D0']) {
        const ok = applyPatch(null, env(ticker), { gateCtx: { tf, symbol: 'COST' } })
        expect(ok.status, `${ticker} ${tf} ${JSON.stringify(ok.errors)}`).toBe('applied')
      }
    }
    const gap = applyPatch(null, env('EV-FRG-D0'), { gateCtx: { tf: 'W', symbol: 'COST' } })
    expect(gap.status).not.toBe('applied')
    expect(JSON.stringify(gap.errors)).toContain('is served on a daily chart, not this weekly one')
    expect(applyPatch(null, env('EV-FRG-D0'), { gateCtx: { tf: 'D', symbol: 'COST' } }).status).toBe('applied')
  })

  it('⭐ an earlier report\'s day count (the same field) is placed on a weekly chart too', () => {
    const d = financialDecision('EV-FRD-DB1', { ...ctx('W'), chartBars: WEEKS })
    expect(d.code).toBe(undefined)
    const got = new Map(d.series.map((r) => [r.t, r.c]))
    expect(got.get('2025-04-18')).toBe(70)                   // the report before the latest: 6 Feb, to Thursday 17 Apr
    expect(got.get('2025-02-07')).toBe(undefined)            // one report known: none before it
  })
})
