// ⭐⭐ (2026-12-22) WHAT THE CHART DRAWS OF AN EARNINGS READ ON A WEEK AND A MONTH, HELD FOR THE DOOR'S OWN CHECK.
//
// The door's check has a port of this placement (`api/services/door_chart_reads.py`). On a weekly and a monthly chart the
// rule is `placeFinancial`'s: a figure lands on the bar whose LAST SESSION is on or after the day it is known from, and the
// days since a report are counted to that last session. This file runs one script per read through the chart's own path
// (`computeFor`) on one small set of daily facts, and writes and holds `tests/fixtures/door_chart_reads_weekly_monthly_parity.json`
// (`WRITE_FINANCIAL_WM=1`); `tests/test_door_chart_reads_weekly_monthly.py` places the same facts and must agree bar for bar.
// The reads are the catalogue's own: every one whose field carries a `charts` list. Every number below is worked by hand.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { computeFor, columnErrors } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { FINANCIAL_KEY, financialChartsOf, financialReadOf } from './pineFinancial'
import { FORMULA_DATA_READS } from './ast/parse.js'
import CATALOG from './pineDataCatalog.json'
import './jsLane/install.js'

const FILE = path.resolve(process.cwd(), '../tests/fixtures/door_chart_reads_weekly_monthly_parity.json')
const iso = (ms) => new Date(ms).toISOString().slice(0, 10)
const dayNum = (d) => Date.parse(`${d}T00:00:00Z`) / 86400000
const bar = (t, i) => ({ t, o: 100 + i, h: 103 + i, l: 99 + i, c: 101 + i, v: 1000 })
// weeks stamped on their Friday (the store's stamp), Fri 10 Jan to Fri 5 Dec 2025; months on their 1st
const WEEKS = Array.from({ length: 48 }, (_, i) => bar(iso(Date.UTC(2025, 0, 10 + 7 * i)), i))
const MONTHS = Array.from({ length: 12 }, (_, i) => bar(iso(Date.UTC(2025, i, 1)), i))
const BARS = { W: WEEKS, M: MONTHS }
// Wednesday 3 December 2025, noon in New York: the week of 1 to 5 December and the month of December are still being
// made. The chart reads the day off the clock (`deriveDaysSince`), so the clock is set, never a value handed in.
const TODAY = '2025-12-03'
const NOW = Date.UTC(2025, 11, 3, 17, 0)
const P = (periodEnd, knownFrom, publicAt) => ({ publicAt, knownFrom, periodEnd, v: dayNum(periodEnd), method: 'direct', staleFrom: null })
// THE DAILY FACTS, five reports (the day each was made, the session it is known from):
//   A  Thu  6 Feb, after the close   known Fri  7 Feb, the last session of its week
//   B  Thu 17 Apr, after the close   known Mon 21 Apr (18 April was Good Friday: the week ended on the report's day)
//   C  Thu  3 Jul, before the open   known Thu  3 Jul, a 13:00 close and the last session of its week (4 July)
//   D  Fri 31 Oct, after the close   known Mon  3 Nov: the last session of a week and of a month
//   E  Fri 28 Nov, before the open   known Fri 28 Nov, a 13:00 close and the last session of a week and of a month
const REPORTS = [P('2025-02-06', '2025-02-07', 1), P('2025-04-17', '2025-04-21', 2), P('2025-07-03', '2025-07-03', 3),
  P('2025-10-31', '2025-11-03', 4), P('2025-11-28', '2025-11-28', 5)]
const ok = (points) => ({ state: 'ok', knownFrom: points[0].knownFrom, points })
const FIELDS = { 'UCT_EARNINGS_DAYS_SINCE:D': ok(REPORTS), 'UCT_LATEST_EARNINGS_DAYS_SINCE:D': ok([REPORTS[4]]),
  'UCT_EARNINGS_GAP_PCT:D': ok(REPORTS.map((p) => ({ ...p, v: 0 }))) }
const DOC = { status: 'available', symbol: 'COST', rev: '1', financial: { schema: 'uct.pine-financial/v1', symbol: 'COST',
  family: 'financial', familyState: 'ok', state: 'ready', refreshedAt: 1, fields: FIELDS } }
const ctx = (tf) => ({ tf, symbol: { ticker: 'COST', exchange: 'NASDAQ' }, newestBarIsForming: false,
  exchangeOf: () => 'NASDAQ', secondary: new Map([[FINANCIAL_KEY, DOC]]) })
// ⛔ the reads are never restated here: the chart's own symbol's reads whose catalogue field names its charts
const LISTED = Object.entries(CATALOG.families.financial.fields).filter(([, s]) => s && Array.isArray(s.charts)).map(([name]) => name)
const READS = Object.entries(FORMULA_DATA_READS)
  .filter(([t, r]) => r.family === 'financial' && t.endsWith('-D0') && LISTED.includes(r.field)).map(([t]) => t).sort()
const script = (id) => ({ id: `u_wm_${id}`, name: 'read', version: 1,
  compute: { kind: 'script', fn: `script:u_wm_${id}`, rev: 1, data: [id],
    source: `indicator({ data: ['${id}'], outputs: { v: {}, mid: {} }, compute(bar) { return { v: bar.data('${id}'), mid: (bar.high + bar.low) / 2 } } })` },
  outputs: [{ key: 'v', type: 'line' }, { key: 'mid', type: 'line' }] })
const vals = (c) => Array.from(c || [], (v) => (Number.isFinite(v) ? v : null))

function placed(tf) {
  const out = {}
  for (const id of READS) {
    const cols = computeFor(script(id), BARS[tf], {}, ctx(tf))
    expect(columnErrors(cols), `${id} ${tf}`).toEqual({})
    expect(vals(cols.mid)).toEqual(BARS[tf].map((b) => (b.h + b.l) / 2))          // CONTROL: the script ran on every bar
    out[id] = vals(cols.v)
  }
  return out
}
const build = () => ({
  _: "What the chart draws of the catalogue's chart-listed earnings reads on a weekly and a monthly chart. Written and "
    + 'held by app/src/components/chart/engine/financialWeeklyMonthlyParity.test.js (WRITE_FINANCIAL_WM=1); '
    + 'tests/test_door_chart_reads_weekly_monthly.py places the same facts with the door\'s port.',
  symbol: 'COST', today: TODAY, reads: READS, fields: FIELDS, bars: BARS, placed: { W: placed('W'), M: placed('M') } })
const at = (tf, id, t, got) => got.placed[tf][id][BARS[tf].findIndex((b) => b.t === t)]

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => { resetScriptColumns(); vi.useFakeTimers({ now: NOW, toFake: ['Date'] }) })
afterEach(() => { vi.useRealTimers() })

describe('earnings reads on a weekly and a monthly chart: the chart\'s answer, held for the door\'s check', () => {
  it('the reads are the catalogue\'s: the two day counts listed for weeks and months, and the gap listed for days', () => {
    expect(READS.length).toBeGreaterThanOrEqual(3)
    const on = (code) => READS.filter((t) => financialChartsOf(financialReadOf(t)).includes(code))
    expect(on('W')).toEqual(on('M'))
    expect(on('W').length).toBeGreaterThanOrEqual(2)
    expect(READS.filter((t) => !on('W').includes(t)).length).toBeGreaterThanOrEqual(1)
  })

  it('⭐⭐ a week: each report lands on the week whose LAST session knows it, counted to that session', () => {
    const got = build()
    const d = (t) => at('W', 'EV-FRD-D0', t, got)
    expect([d('2025-01-31'), d('2025-02-07'), d('2025-02-14')]).toEqual([null, 1, 8])     // A, known on the Friday
    expect([d('2025-04-18'), d('2025-04-25')]).toEqual([70, 8])   // Good Friday: counted to Thu 17, B not known yet
    expect([d('2025-06-27'), d('2025-07-04'), d('2025-07-11')]).toEqual([71, 0, 8])       // C: the short Thursday is the week's last
    expect([d('2025-10-31'), d('2025-11-07')]).toEqual([120, 7])  // D after Friday's close: the next week's
    expect([d('2025-11-21'), d('2025-11-28')]).toEqual([21, 0])   // E before the open of the week's last, short, session
    expect(d('2025-12-05')).toBe(5)                               // the week being made: to today, Wed 3 Dec
  })

  it('⛔ CONTROL: once that week is over it is counted to its Friday, so the 5 above is the clock\'s', () => {
    vi.setSystemTime(Date.UTC(2025, 11, 8, 17, 0))
    expect(at('W', 'EV-FRD-D0', '2025-12-05', build())).toBe(7)
  })

  it('⭐⭐ a month: the same rule, to the month\'s last session and never its 1st', () => {
    const got = build()
    const d = (t) => at('M', 'EV-FRD-D0', t, got)
    expect([d('2025-01-01'), d('2025-02-01'), d('2025-03-01')]).toEqual([null, 22, 53])
    expect([d('2025-04-01'), d('2025-07-01')]).toEqual([13, 28])  // B to Wed 30 Apr, C to Thu 31 Jul
    expect([d('2025-10-01'), d('2025-11-01'), d('2025-12-01')]).toEqual([120, 0, 5])      // D is November's, and E replaces it there
    const l = (t) => at('M', 'EV-FRL-D0', t, got)
    expect([l('2025-10-01'), l('2025-11-01'), l('2025-12-01')]).toEqual([null, 0, 5])
  })

  it('⛔ a read the catalogue lists for days only is blank on every bar of both, and the rest of the script draws', () => {
    const got = build()
    for (const tf of ['W', 'M']) {
      for (const id of READS.filter((t) => !financialChartsOf(financialReadOf(t)).includes(tf))) {
        expect(got.placed[tf][id].every((v) => v === null), `${id} ${tf}`).toBe(true)
      }
    }
    expect(got.placed.W['EV-FRG-D0'].length).toBe(WEEKS.length)
  })

  it('the committed fixture IS the chart\'s answer (regenerate with WRITE_FINANCIAL_WM=1)', () => {
    const got = JSON.parse(JSON.stringify(build()))
    if (process.env.WRITE_FINANCIAL_WM === '1') fs.writeFileSync(FILE, `${JSON.stringify(got)}\n`)
    expect(JSON.parse(fs.readFileSync(FILE, 'utf8'))).toEqual(got)
  })
})
