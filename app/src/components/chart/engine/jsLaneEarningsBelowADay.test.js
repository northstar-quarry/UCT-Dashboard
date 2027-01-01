// ⭐⭐ (2026-12-31) `bar.earnings()` ON A CHART BELOW A DAY. The read itself is the last FINISHED day's there, so its fall was seen
// a session late, on a premarket bar where those are shown: an anchor "at the earnings that gapped up" began a day late, or never,
// and the gap was that bar's own. The host hands the sessions the reports became known in, and the report is on the first
// regular bar of its session. One table of cases holds the chart and the server (tests/test_js_reports_below_a_day.py).
import { beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { reportSessions, REPORTS_KEY } from './scriptColumns.js'
import { FINANCIAL_KEY } from './pineFinancial'

const root = path.resolve(process.cwd(), process.cwd().endsWith('app') ? '..' : '.')
const FIX = JSON.parse(fs.readFileSync(path.join(root, 'tests/fixtures/js_reports_below_a_day.json'), 'utf8'))
const bars = FIX.bars.map((b) => ({ t: Date.parse(`${b.t}:00-05:00`) / 1000, o: b.o, h: Math.max(b.o, b.c), l: Math.min(b.o, b.c), c: b.c, v: 1000 }))
// what the read itself holds on these bars: the last finished day's count
const LATE = [94, 94, 94, 94, 95, 95, 95, 95, 1, 1, 1]
const PROGRAM = `indicator({ name: 'e', data: ['EV-FRD-D0'], outputs: { rep: { type: 'value' }, since: { type: 'value' }, gap: { type: 'value' }, days: { type: 'value' } },
  compute(bar) { const e = bar.earnings(); return { rep: e.reported ? 1 : 0, since: e.barsSince, gap: e.gap, days: e.daysSince } } })`
let Q
beforeAll(async () => { Q = await loadSandbox() })
const run = (n = bars.length, held = { known: FIX.known, on: FIX.on }) => {
  const r = runScript(Q, PROGRAM, { bars: bars.slice(0, n), inputs: {}, data: { 'EV-FRD-D0': LATE.slice(0, n), ...(held ? { [REPORTS_KEY]: held } : {}) } })
  if (r.error) throw new Error(JSON.stringify(r.error))
  const col = (k) => Array.from(r.columns[k], (v) => (Number.isFinite(v) ? Math.round(v * 1e6) / 1e6 : null))
  return { rep: col('rep'), since: col('since'), gap: col('gap'), days: col('days') }
}

describe('bar.earnings() below a day', () => {
  it('⭐ is on the first regular bar of the reaction session, with that session\'s own gap', () => {
    const r = run()
    expect(r.rep).toEqual(FIX.reported)
    expect(r.since).toEqual(FIX.barsSince)
    expect(r.gap).toEqual(FIX.gap)
    expect(r.days).toEqual(FIX.daysSince)
  })
  it('⛔ reads nothing ahead: every bar says the same when the chart ends on it', () => {
    const whole = run()
    for (let n = 1; n <= bars.length; n += 1) for (const k of Object.keys(whole)) expect(run(n)[k], `${k} ${n}`).toEqual(whole[k].slice(0, n))
  })
  it('CONTROL: with no list handed it is where the read falls, a session late', () => {
    expect(run(bars.length, null).rep).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0])
  })
  it("⭐ an average move after reports ({ base: 'before' }) runs from the last regular close before the reaction", () => {
    const src = `indicator({ data: ['EV-FRD-D0'], outputs: { n: { type: 'value' }, avg: { type: 'value' } }, compute(bar) {
      bar.set('ev', bar.earnings().reported && bar.earnings().gap > 0); const s = bar.ta.eventStats('ev', 0, { base: 'before' }); return { n: s.count, avg: s.avgPct } } })`
    const r = runScript(Q, src, { bars, inputs: {}, data: { 'EV-FRD-D0': LATE, [REPORTS_KEY]: { known: FIX.known, on: FIX.on } } })
    expect(r.columns.n[5]).toBe(1)
    expect(r.columns.avg[5]).toBeCloseTo(100 * (106 - 102) / 102, 9)      // Monday's 15:30 close, not its after-hours one
  })
  it('the list is the held document\'s, oldest first, and empty where UCT holds no report', () => {
    const doc = (field) => ({ secondary: new Map([[FINANCIAL_KEY, { financial: { fields: { 'UCT_EARNINGS_DAYS_SINCE:D': field } } }]]) })
    const points = FIX.known.map((knownFrom, i) => ({ knownFrom, periodEnd: FIX.on[i], v: 1 })).reverse()
    expect(reportSessions(doc({ state: 'ok', points }))).toEqual({ known: FIX.known, on: FIX.on })
    expect(reportSessions(doc({ state: 'none', points: [] }))).toEqual({ known: [], on: [] })
    expect(reportSessions(null)).toEqual({ known: [], on: [] })
  })
})
