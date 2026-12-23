// app/src/components/chart/engine/runtime/__tests__/fracLength.test.js
//
// ─── A LENGTH THAT IS AN INEXACT DIVISION IS CUT TO A WHOLE NUMBER, AS TRADINGVIEW CUTS IT ───
//
// `ta.wma(close, len / 3)` with `len = 40` is `ta.wma(close, 13)`, and v3's `t / 3 - 1` is cut AFTER the subtraction. Graded on
// our probes `vw-hist-frac-length` (Pine v3 to v6) and `vw-w4-int-div-window` (v4 to v6), NYSE:RDDT from its first bar and
// AMEX:SPY, 1D: every plot that divides, on every bar, in the ordinary lane and bar by bar.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { translatePine, truncatedDivision } from '../../ast/pine.js'
import { interpret } from '../../ast/interpret.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const DIR = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/frac-length')
const FILES = fs.readdirSync(DIR).filter((f) => f.endsWith('.json')).sort()
const T = 240000
const barsOf = (cap) => cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v: v == null ? 0 : v }))
// ⛔ `close[21 / 2 + 1]`, the division written inside the brackets with bare numbers, is still refused where it is parsed
const WRITTEN_OFFSET = /LIT_21div2p1/
const programOf = (cap) => {
  const lines = cap.source.text.split('\n').filter((l) => l.trim() && !/^\/\/(?!@)/.test(l))
  const plots = lines.filter((l) => /^plot\(.*"R\d\d_/.test(l) && !WRITTEN_OFFSET.test(l))
  return { source: [...lines.filter((l) => !/^plot\(/.test(l)), ...plots].join('\n'), titles: plots.map((l) => l.match(/"(R\d\d_[^"]*)"/)[1]) }
}
function runLane(source, bars) {
  const b = buildRuntimeIr(source, { bars, inputs: {}, objectTrees: [], tf: 'D', basePeriod: 'D' })
  if (!b.ok) throw new Error(`${b.refusal.guard}: ${b.refusal.message} (line ${b.refusal.line})`)
  const p = lowerIrProgram(b.ir, { historyFromListing: true })
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((x) => x[k])))
  return execute(p, { bars: bars.length, series, columns: p.columns, confirmed: true, barTimes: bars.map((x) => x.t) }).outputs.map((o) => Array.from(o))
}
const hostLane = (source, bars) => translatePine(source, { strict: true }).outputs
  .map((o) => Array.from(interpret(o.ast, bars, { historyFromListing: true })))
const misses = (got, want) => want.filter((w, i) => {
  const g = got[i]
  return w === null || Number.isNaN(w) ? !Number.isNaN(g) : !(Math.abs(g - w) <= 1e-8 * Math.max(1, Math.abs(w)))
}).length

describe('an inexact division as a length equals TradingView on every bar', () => {
  it('the captures are all here: v3 to v6, two symbols', () => { expect(FILES.length).toBe(14) })
  it.each(FILES)('%s', (file) => {
    const cap = JSON.parse(fs.readFileSync(path.join(DIR, file), 'utf8'))
    const bars = barsOf(cap)
    const { source, titles } = programOf(cap)
    expect(titles.length).toBeGreaterThan(3)
    const at = new Map(cap.plotValues.rows.map((r) => [r[0], r]))
    for (const [lane, outs] of [['bar by bar', runLane(source, bars)], ['ordinary', hostLane(source, bars)]]) {
      expect(outs.length, lane).toBe(titles.length)
      titles.forEach((title, i) => {
        const k = cap.plotValues.fields.indexOf(title)
        expect(k).toBeGreaterThan(0)
        expect(misses(outs[i], bars.map((b) => (at.get(b.t) || [])[k] ?? null)), `${title}, ${lane}`).toBe(0)
      })
    }
  }, T)
})

describe('⛔ what no capture proves still refuses', () => {
  const guard = (version, call) => {
    const t = translatePine(`//@version=${version}\n${version > 4 ? 'indicator' : 'study'}("t")\nlen = input(9)\nplot(${call})\n`, { strict: true })
    const host = ((t.refusals || [])[0] || t.refusal || {}).guard || null
    const b = buildRuntimeIr(`//@version=${version}\n${version > 4 ? 'indicator' : 'study'}("t")\nlen = input(9)\nvar float x = 0.0\nx := nz(x[1]) + close\nplot(${call.replace('close', 'x')})\n`, { bars: [], inputs: {}, objectTrees: [], tf: 'D', basePeriod: 'D' })
    return [host !== null || !(t.outputs || []).length, !b.ok]
  }
  it.each([
    [6, 'ta.stdev(close, len / 2)'], [6, 'ta.lowest(close, len / 2)'], [4, 'rma(close, len / 2)'], [6, 'ta.sma(close, len * 0.5)'],
    [6, 'ta.sma(close, 4.5)'], [6, 'ta.sma(close, len / 2 * 3)'], [6, 'ta.sma(close, (len + 1) / 2 / 2)'], [6, 'ta.sma(close, 1 / len)'],
  ])('Pine v%s: %s', (version, call) => { expect(guard(version, call)).toEqual([true, true]) })
  it.each([[6, 'ta.sma(close, len / 2)'], [3, 'sma(close, len / 2)'], [4, 'close[len / 2 + 1]']])('CONTROL: Pine v%s: %s is served', (version, call) => {
    expect(guard(version, call)).toEqual([false, false])
  })
  // ⚰️ refused at build; a look-back below the current bar stops the run, as TradingView's RE10008 does (`hist-check-14`)
  it('Pine v6: x[-len / 2] stops the run by name', () => {
    expect(guard(6, 'close[-len / 2]')).toEqual([true, false])
    const bars = Array.from({ length: 20 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 1, h: 2, l: 1, c: 1 + i, v: 1 }))
    const b = buildRuntimeIr('//@version=6\nindicator("t")\nlen = input(9)\nvar float x = 0.0\nx := nz(x[1]) + close\nplot(x[-len / 2])\n', { bars, inputs: {} })
    const p = lowerIrProgram(b.ir)
    expect(() => execute(p, { bars: 20, series: ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((z) => z[k]))), columns: p.columns, confirmed: true })).toThrow(/negative|below/i)
  })
  it('the cut is toward zero and never below the least length', () => {
    const num = (value) => ({ type: 'num', value }); const op = (name, ...args) => ({ type: 'op', name, args })
    expect(truncatedDivision(op('-', op('/', num(26), num(3)), num(1)), 3, 'sma')).toMatchObject({ type: 'num', value: 7 })
    expect(truncatedDivision(op('/', num(1), num(2)), 6, 'sma')).toBeNull()
    expect(truncatedDivision(op('/', num(1), num(2)), 6, 'offset', 0)).toMatchObject({ value: 0 })
    expect(truncatedDivision(op('/', num(9), num(2)), 7, 'sma')).toBeNull()
  })
})
