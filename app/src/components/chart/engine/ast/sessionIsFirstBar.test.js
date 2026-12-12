// app/src/components/chart/engine/ast/sessionIsFirstBar.test.js
//
// ENGINE NUMBER PENDING (session-isfirstbar): `session.isfirstbar` is the `sessionfirst` clock column, the first
// bar of each New York trading day IN THE BARS THE CHART HOLDS. Captures Q-BI-SFB (probe
// `vw-bi-session-isfirstbar.pine`): on AMEX:SPY 5 with extended hours ON TradingView answers 1 on the 04:00 bar
// (the first bar of the chart's own session), not the 09:30 one `session.isfirstbar_regular` answers; on AMEX:SPY 1D
// it is 1 on every bar. Graded here on every bar but the oldest, which has no previous day to differ from
// (blank, never a guess). ⛔ `session.islastbar` stays refused: it is decided by the session's END, which the bars
// before it cannot show.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { translatePine } from './pine.js'
import { interpret } from './interpret.js'
import { parseFormula } from './parse.js'

const HARNESS = path.join(path.resolve(process.cwd(), '..'), 'tests', 'fixtures', 'vendor', 'harness')
const V6 = '//@version=6\nindicator("p")\n'
const capture = (id) => JSON.parse(fs.readFileSync(path.join(HARNESS, `${id}.json`), 'utf8'))

function grade(id, tf, expr, title) {
  const d = capture(id)
  const t = translatePine(`${V6}plot(${expr})`, { strict: true, basePeriod: tf })
  expect(t.ok, t.ok ? '' : `${t.refusal && t.refusal.guard}: ${t.refusal && t.refusal.message}`).toBe(true)
  const [o] = t.outputs
  expect(o.refusal, o.refusal && o.refusal.message).toBeFalsy()
  const bars = d.bars.rows.map((r) => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4], v: r[5] }))
  const ours = interpret(parseFormula(o.formula).ast, bars, {}, undefined, undefined, { tf })
  const titles = d.study.plots.map((p) => p.title)
  const col = 1 + titles.indexOf(title)
  expect(col).toBeGreaterThan(0)
  const index = new Map(d.bars.rows.map((r, i) => [r[0], i]))
  let n = 0; let bad = 0; let ones = 0; let first = null
  for (const r of d.plotValues.rows) {
    const i = index.get(r[0])
    if (i === undefined || i === 0 || r[col] === null) continue
    n += 1
    if (r[col] === 1) ones += 1
    if (ours[i] !== r[col]) { bad += 1; if (!first) first = { t: r[0], want: r[col], got: ours[i] } }
  }
  return { n, bad, ones, first, d }
}

describe('session.isfirstbar is the first bar of each trading day the chart holds', () => {
  it('AMEX:SPY 5, extended hours ON: the 04:00 bar, every bar graded', () => {
    const r = grade('vw-bi-session-isfirstbar-spy-5-2026-11-19', '5', 'session.isfirstbar ? 1 : 0', 'F1_isfirstbar')
    expect(r.d.symbol.session).toBe('0400-2000')
    expect(r.n).toBeGreaterThan(20000)
    expect(r.bad, JSON.stringify(r.first)).toBe(0)
    expect(r.ones).toBeGreaterThan(100)
  })
  it('AMEX:SPY 1D: every bar', () => {
    const r = grade('vw-bi-session-isfirstbar-spy-1d-2026-11-19', 'D', 'session.isfirstbar ? 1 : 0', 'F1_isfirstbar')
    expect(r.n).toBeGreaterThan(8000)
    expect(r.bad, JSON.stringify(r.first)).toBe(0)
  })
  it('CONTROL: on the extended 5m chart it is NOT session.isfirstbar_regular (09:30)', () => {
    const r = grade('vw-bi-session-isfirstbar-spy-5-2026-11-19', '5', 'session.isfirstbar_regular ? 1 : 0', 'F1_isfirstbar')
    expect(r.bad).toBeGreaterThan(100)
  })
  it('CONTROL: session.islastbar stays refused by name', () => {
    const t = translatePine(`${V6}plot(session.islastbar ? 1 : 0)`, { strict: true, basePeriod: '5' })
    const ref = t.ok ? t.outputs.map((o) => o.refusal).find(Boolean) : t.refusal
    expect(ref).toBeTruthy()
    expect(String(ref.message)).toMatch(/session\.islastbar/)
  })
})
