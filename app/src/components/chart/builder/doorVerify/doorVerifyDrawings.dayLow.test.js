// ⭐⭐ (2026-12-12, the owner's table) the spellings the writer is given for the day's low and high (`door_build_rules.DAY_RANGE_SPELLING`),
// run by the chart's own engine: the regular session's so far on a 5-minute chart with extended hours, the bar's own on a daily one.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { answer } from './doorVerifyDrawings.js'
import { parseFormula } from '../../engine/ast/parse.js'
import { __resetRuntimePanePermission } from '../../engine/runtimePaneGate'
import { __allowEveryRuntimeScriptForTests, __resetRuntimeAllowList } from '../../engine/runtimeKill'

const RULES = fs.readFileSync(path.resolve(process.cwd(), '../api/services/door_build_rules.py'), 'utf8')
const FLAGS = ['VITE_PINE_MEMBER_PANE_ENABLED', 'VITE_PINE_RUNTIME_PANE_ENABLED', 'VITE_PINE_STRATEGY_BROKER_ENABLED']
beforeEach(() => { for (const f of FLAGS) vi.stubEnv(f, '1'); __allowEveryRuntimeScriptForTests() })
afterEach(() => { vi.unstubAllEnvs(); __resetRuntimeAllowList(); __resetRuntimePanePermission() })

const INTRADAY = []
const WANT = []
let lo = null
let hi = null
for (const [n, day] of ['2026-12-09', '2026-12-10', '2026-12-11'].entries()) {
  const from = Date.parse(`${day}T04:00:00-05:00`) / 1000
  for (let k = 0; k < 192; k++) {
    const m = 240 + k * 5
    const c = 400 + 9 * Math.sin((n * 192 + k) / 17) + ((k * 7) % 5) / 10
    INTRADAY.push({ t: from + k * 300, o: c, h: c + 0.4 + ((k * 3) % 4) / 10, l: c - 0.4 - ((k * 5) % 3) / 10, c, v: 100 })
    const b = INTRADAY[INTRADAY.length - 1]
    if (m >= 570 && m < 960) { lo = m === 570 ? b.l : Math.min(lo, b.l); hi = m === 570 ? b.h : Math.max(hi, b.h) }
    WANT.push([lo, hi])
  }
}
const DAILY = Array.from({ length: 40 }, (_, i) => ({ t: new Date(Date.UTC(2026, 8, 1 + i)).toISOString().slice(0, 10), o: 100 + i, h: 102 + i, l: 98 + i, c: 101 + i, v: 5 }))
const PINE = '//@version=5\nindicator("x", overlay=true)\ninDay = not timeframe.isintraday or session.ismarket\nnewDay = not timeframe.isintraday or session.isfirstbar_regular\n'
  + 'var float dayLow = na\ndayLow := newDay ? low : inDay ? math.min(dayLow, low) : dayLow\nvar float dayHigh = na\ndayHigh := newDay ? high : inDay ? math.max(dayHigh, high) : dayHigh\n'
  + 'plot(dayLow, "lo")\nplot(dayHigh, "hi")\n'
const run = (lane, body, bars, tf) => {
  const a = answer({ lane, ...body, bars, sym: 'TSLA', tf, cut: 0, runtimePermitted: true })
  expect(a.ok, JSON.stringify(a).slice(0, 300)).toBe(true)
  const key = (label) => Object.keys(a.meta.outputs).find((k) => a.meta.outputs[k].label === label)
  return a.columns[key('lo')].map((v, i) => [v, a.columns[key('hi')][i]])
}
const same = (got, want) => got.filter(([a, b], i) => (want[i][0] === null ? a !== null : Math.abs(a - want[i][0]) > 1e-9 || Math.abs(b - want[i][1]) > 1e-9)).length

describe("the day's low and high", () => {
  it('Pine: the lines of the rule, on a 5-minute and on a daily chart', () => {
    for (const line of ['inDay = not timeframe.isintraday or session.ismarket', 'session.isfirstbar_regular`', 'dayLow := newDay ? low : inDay ? math.min(dayLow, low) : dayLow']) {
      expect(RULES.replace(/"\s*\n\s*"/g, '')).toContain(line)
    }
    expect(same(run('pine', { source: PINE }, INTRADAY, '5'), WANT)).toBe(0)
    expect(same(run('pine', { source: PINE }, DAILY, 'D'), DAILY.map((b) => [b.l, b.h]))).toBe(0)
  })
  it('a formula: the same', () => {
    const forms = ['isintraday ? sessionLow() : low', 'isintraday ? sessionHigh() : high']
    for (const f of forms) expect(RULES).toContain(f)
    const [a, b] = forms.map((f) => parseFormula(f))
    expect([a.ok, b.ok]).toEqual([true, true])
    const envelope = { contract: 'uct.authoring.patch/1', baseRevision: 0, disposition: 'change', reply: 'r', ops: [{ op: 'create', name: 'x', placement: 'price', outputs: [
      { key: 'lo', label: 'lo', tree: a.ast }, { key: 'hi', label: 'hi', tree: b.ast }] }] }
    expect(same(run('formula', { envelope }, INTRADAY, '5'), WANT)).toBe(0)
    expect(same(run('formula', { envelope }, DAILY, 'D'), DAILY.map((x) => [x.l, x.h]))).toBe(0)
  })
})
