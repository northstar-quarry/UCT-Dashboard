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

// `ta.range` and `ta.mode` answer `na` one bar longer than a written 4 (left
// refused: `FRACTION_LENGTH_ARGS`), and the ordinary lane has no `ta.variance`
const V5 = ['b7 ordinary', 'b17 bar by bar', 'b17 ordinary', 'b18 bar by bar', 'b18 ordinary']
const KNOWN = { 46: V5, 47: V5 }
const DIR = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/frac-length')
const FILES = fs.readdirSync(DIR).filter((f) => f.endsWith('.json')).sort()
const T = 240000
const barsOf = (cap) => cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v: v == null ? 0 : v }))
const programOf = (cap) => {
  const lines = cap.source.text.split('\n').filter((l) => l.trim() && !/^\/\/(?!@)/.test(l))
  const plots = lines.filter((l) => /^plot\(.*"R\d\d_/.test(l))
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

// ⭐⭐⭐ ENGINE 135 — every length function, every version: `hist-check-42` (v4), `-43` (no version line), `-44` (v3), `-45` (v2),
// `-46` (v5), `-47` (v6), NYSE:RDDT 1D from its first bar. One plot at a time, each lane by itself.
describe('⭐⭐⭐ every length function of versions 1 to 6 takes the division cut to a whole number', () => {
  const HARNESS = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness')
  it.each([42, 43, 44, 45, 46, 47])('hist-check-%s', (n) => {
    const cap = JSON.parse(fs.readFileSync(path.join(HARNESS, `hist-check-${n}-rddt-1d-2026-12-22.json`), 'utf8'))
    const bars = barsOf(cap)
    const lines = cap.source.text.split('\n').filter((l) => l.trim())
    const head = lines.filter((l) => !/^plot\(/.test(l) && !/^(up|dn) = /.test(l))
    const col = new Map(cap.study.plots.map((p, i) => [p.title, cap.plotValues.fields.indexOf(`plot_${i}`) > 0 ? cap.plotValues.fields.indexOf(`plot_${i}`) : cap.plotValues.fields.indexOf(p.title)]))
    const at = new Map(cap.plotValues.rows.map((r) => [r[0], r]))
    const off = []
    let same = 0
    for (const l of lines.filter((x) => /^plot\(/.test(x) && !/security|rsi\(up/.test(x))) {
      const title = /title ?= ?"(\w+)"/.exec(l)[1]
      const want = bars.map((b) => (at.get(b.t) || [])[col.get(title)] ?? null)
      for (const [lane, fn] of [['bar by bar', runLane], ['ordinary', hostLane]]) {
        let why
        try { const m = misses(fn([...head, l].join('\n'), bars)[0], want); why = m ? `${m} bars differ` : null } catch (err) { why = String(err.guard || err.message).slice(0, 90) }
        if (why) off.push(`${title} ${lane}: ${why}`); else same += 1
      }
    }
    expect(off.map((x) => x.replace(/: .*/, ''))).toEqual(KNOWN[n] || [])
    expect(same).toBe({ 42: 58, 43: 8, 44: 90, 45: 88, 46: 103, 47: 103 }[n])
  }, T)
})

describe('⭐⭐ the same cut where the source is a value the script carries from bar to bar', () => {
  const bars = Array.from({ length: 60 }, (_, i) => { const c = 100 + 9 * Math.sin(i / 3) + i / 7; return { t: 1700000000 + i * 86400, o: c - 1, h: c + 2, l: c - 2, c, v: 1000 + 37 * (i % 11) } })
  const CALLS = ['ta.wma(x, @)', 'ta.sma(x, @)', 'ta.ema(x, @)', 'ta.rma(x, @)', 'ta.stdev(x, @)', 'ta.dev(x, @)', 'ta.vwma(x, @)', 'ta.cci(x, @)', 'ta.mom(x, @)', 'ta.rsi(x, @)',
    'ta.change(x, @)', 'ta.roc(x, @)', 'ta.percentrank(x, @)', 'ta.highest(x, @)', 'ta.lowest(x, @)', 'ta.highestbars(x, @)', 'ta.lowestbars(x, @)', 'ta.linreg(x, @, 0)', 'ta.linreg(x, 9, @)',
    'math.sum(x, @)', 'ta.pivothigh(x, @, @)', 'ta.pivotlow(x, @, @)', 'ta.alma(x, @, 0.85, 6)', 'ta.median(x, @)', 'x[@]', '(x > 3 ? ta.sma(close, @) : 0.0)', '(x > 3 ? ta.wma(close, length = @) : 0.0)']
  it.each(CALLS)('%s', (call) => {
    const run = (n) => runLane(`//@version=6\nindicator("t")\nlen = input.int(9)\np = len / 2\nvar float x = 0.0\nx := nz(x[1]) * 0.5 + close\nplot(${call.replaceAll('@', n)})\n`, bars)[0]
    const want = run('4')
    expect(want.filter(Number.isFinite).length).toBeGreaterThan(2)
    // (a written 4 may be read off the bars where a computed one is stepped: the last decimal may differ)
    for (const n of ['len / 2', 'p']) expect(misses(run(n), want), n).toBe(0)
  })
})

describe('⛔ what no capture proves still refuses', () => {
  const guard = (version, call) => {
    const t = translatePine(`//@version=${version}\n${version > 4 ? 'indicator' : 'study'}("t")\nlen = input(9)\nplot(${call})\n`, { strict: true })
    const host = ((t.refusals || [])[0] || t.refusal || {}).guard || null
    const b = buildRuntimeIr(`//@version=${version}\n${version > 4 ? 'indicator' : 'study'}("t")\nlen = input(9)\nvar float x = 0.0\nx := nz(x[1]) + close\nplot(${call.replace('close', 'x')})\n`, { bars: [], inputs: {}, objectTrees: [], tf: 'D', basePeriod: 'D' })
    return [host !== null || !(t.outputs || []).length, !b.ok]
  }
  it.each([
    [6, 'ta.sma(close, len * 0.5)'], [6, 'ta.sma(close, 4.5)'], [6, 'ta.wma(close, math.sqrt(len + 1) / 1)'],
  ])('Pine v%s: %s', (version, call) => { expect(guard(version, call)).toEqual([true, true]) })
  // (`hist-check-583`: a length cut to 0 stops the script where the call runs, "Invalid value of the 'length' argument (0)")
  it('Pine v6: ta.sma(close, 1 / len) runs and stops at the call', () => {
    const TEN = Array.from({ length: 10 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 10, h: 12, l: 9, c: 11, v: 5 }))
    expect(guard(6, 'ta.sma(close, 1 / len)')).toEqual([true, false])
    expect(() => runLane('//@version=6\nindicator("t")\nlen = input(9)\nvar float x = 0.0\nx := nz(x[1]) + close\nplot(ta.sma(x, 1 / len))\n', TEN)).toThrow(/length/)
  })
  it.each([[6, 'ta.sma(close, len / 2)'], [6, 'ta.stdev(close, len / 2)'], [6, 'ta.sma(close, len / 2 * 3)'], [4, 'rma(close, len / 2)'], [2, 'lowest(close, len / 2)'], [3, 'sma(close, len / 2)'], [4, 'close[len / 2 + 1]']])('CONTROL: Pine v%s: %s is served', (version, call) => {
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
