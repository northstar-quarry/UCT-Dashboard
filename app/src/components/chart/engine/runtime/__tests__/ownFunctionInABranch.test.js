// app/src/components/chart/engine/runtime/__tests__/ownFunctionInABranch.test.js
//
// ─── A SCRIPT'S OWN FUNCTION, CALLED WHERE IT DOES NOT RUN ON EVERY BAR ───
//
// Its `var`s and its `ta.*` count the runs of that call, its `x[k]` is k bars back with a skipped bar holding the last run's value, and
// a global's `close[1]` is the chart's. Graded on our probes `vw-cond-own-function-v5` / `-v6` (nine functions, in an `if` and in a
// `?:`, NYSE:RDDT and AMEX:SPY daily), and on `vw-cond-builtins-v6`: a built-in called through a function of one line answers what
// TradingView answers for the same built-in called there directly. Both builds.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const FIX = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor')
const read = (...p) => JSON.parse(fs.readFileSync(path.join(FIX, ...p), 'utf8'))
const barsOf = (cap) => cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v: v == null ? 0 : v }))
const BUILDS = [['plot build', { objectTrees: [] }], ['drawing build', { objectsInRun: true }]]
const build = (source, bars, more) => buildRuntimeIr(source, { bars, inputs: {}, pane: true, newestBarIsForming: false, tf: 'D', basePeriod: 'D', ...more })
/** The first plot, `refused` or `stopped`. */
const draw = (source, bars, more) => {
  const b = build(source, bars, more)
  if (!b.ok) return `refused ${b.refusal.guard}`
  const p = lowerIrProgram(b.ir, { historyFromListing: true })
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((x) => x[k])))
  try {
    return Array.from(execute(p, { bars: bars.length, series, columns: p.columns, confirmed: true, barTimes: bars.map((x) => x.t) }).outputs[0])
  } catch { return 'stopped' }
}
const misses = (got, want) => (typeof got === 'string' ? got : want.filter((w, i) => (w == null || Number.isNaN(w)
  ? !Number.isNaN(got[i]) : !(Math.abs(got[i] - w) <= 1e-6 * Math.max(1, Math.abs(w))))).length)
const column = (cap, bars, title, titles = cap.plotValues.fields.slice(1)) => {
  const k = titles.indexOf(title) + 1; expect(k, title).toBeGreaterThan(0)
  const at = new Map(cap.plotValues.rows.map((r) => [r[0], r[k]]))
  return bars.map((b) => at.get(b.t) ?? null)
}
const inBranch = (form, call) => (form === 'if' ? `float b = na\nif up\n    b := ${call}\nplot(b)\n` : `plot(up ? ${call} : na)\n`)
const T = 300000

describe('nine functions of a script, in an if and in an arm', () => {
  const files = fs.readdirSync(path.join(FIX, 'own-function')).filter((f) => f.endsWith('.json')).sort()
  it('the captures are all here: v5 and v6, two symbols', () => { expect(files.length).toBe(4) })
  it.each(files)('%s', (file) => {
    const cap = read('own-function', file)
    const bars = barsOf(cap)
    const lines = cap.source.text.split('\n').filter((l) => !/^\/\/ /.test(l))
    const head = lines.slice(0, lines.findIndex((l) => /^float b0/.test(l))).join('\n')
    const calls = lines.filter((l) => /^ {4}b\d := /.test(l)).map((l) => l.replace(/^ {4}b\d := /, ''))
    expect(calls.length).toBe(9)
    for (const [name, more] of BUILDS) {
      for (const [form, row] of [['if', 'B'], ['arm', 'A']]) {
        calls.forEach((call, k) => expect(misses(draw(`${head}\n${inBranch(form, call)}`, bars, more), column(cap, bars, `${row}${k}`)), `${call} in an ${form}, ${name}`).toBe(0))
      }
    }
  }, T)
})

describe('a built-in through a function of one line', () => {
  const cap = (sym) => read('cond-history', fs.readdirSync(path.join(FIX, 'cond-history')).find((f) => f.startsWith(`vw-cond-builtins-v6-${sym}`)))
  const HEAD = '//@version=6\nindicator("t")\nup = close > open\n'
  // this fixture's rows follow the probe's own plots, in order
  const rows = (c) => [...c.source.text.matchAll(/^plot\(.*"([A-Z]\d\d_\w+)"\)/gm)].map((m) => m[1])
  const titleOf = (c, name, form) => rows(c).find((f) => new RegExp(`^[BT]\\d\\d_${name}_${form === 'if' ? 'block' : 'arm'}$`).test(f))
  it.each(['rddt', 'spy'])('served: equal to the direct call on every bar (%s)', (sym) => {
    const c = cap(sym); const bars = barsOf(c)
    for (const [name, body, arg] of [['sma', 'ta.sma(x, 4)', 'close'], ['ema', 'ta.ema(x, 4)', 'close'], ['rma', 'ta.rma(x, 4)', 'close'], ['stdev', 'ta.stdev(x, 4)', 'close'],
      ['median', 'ta.median(x, 4)', 'close'], ['sum', 'math.sum(x, 4)', 'close'], ['cum', 'ta.cum(x)', 'volume']]) {
      for (const [bname, more] of BUILDS) {
        for (const form of ['if', 'arm']) {
          expect(misses(draw(`${HEAD}own(x) => ${body}\n${inBranch(form, `own(${arg})`)}`, bars, more), column(c, bars, titleOf(c, name, form), rows(c))), `${body}, ${form}, ${bname}`).toBe(0)
        }
      }
    }
  }, T)
  // ⭐ (engine 133) ⚰️ each of these was refused: TradingView's own column for the direct call is what the function answers
  it.each(['rddt', 'spy'])('and every other captured built-in, through a function (%s)', (sym) => {
    const c = cap(sym); const bars = barsOf(c)
    for (const [name, body, arg, params = 'x'] of [['pivothigh', 'ta.pivothigh(x, 2, 2)', 'high'], ['pivotlow', 'ta.pivotlow(x, 2, 2)', 'low'], ['stoch', 'ta.stoch(x, high, low, 5)', 'close'],
      ['cross', 'ta.cross(x, m) ? 1 : 0', 'close, m3', 'x, m'], ['atr', 'ta.atr(5)', 'close'], ['vwma', 'ta.vwma(x, 4)', 'close'], ['linreg', 'ta.linreg(x, 4, 0)', 'close'],
      ['highest4', 'ta.highest(x, 4)', 'high'], ['hma', 'ta.hma(x, 4)', 'close'], ['cci', 'ta.cci(x, 5)', 'close'], ['sma', 'ta.sma(close, 4)', 'close']]) {
      for (const [bname, more] of BUILDS) {
        for (const form of ['if', 'arm']) {
          expect(misses(draw(`${HEAD}m3 = ta.sma(close, 3)\nown(${params}) => ${body}\n${inBranch(form, `own(${arg})`)}`, bars, more), column(c, bars, titleOf(c, name, form), rows(c))), `${name}, ${form}, ${bname}`).toBe(0)
        }
      }
    }
  }, T)
  it('the past of an expression is the call\'s own, as a name\'s is; so is a running offset', () => {
    const bars = barsOf(cap('rddt'))
    const arm = (body, v = 6) => draw(`${v === 6 ? HEAD : HEAD.replace('=6', `=${v}`)}own(x) => ${body}\n${inBranch('arm', 'own(close)')}`, bars, { objectTrees: [] })
    // ⚰️ refused until engine 135: a look-back known only while the script runs counts bars, a skipped one holding the last run (`hist-check-11` / `-12`)
    const back = bars.map((b, i) => { let j = i - (i % 3); while (j >= 0 && !(bars[j].c > bars[j].o)) j -= 1; return b.c > b.o && j >= 0 ? bars[j].c : NaN })
    expect(misses(arm('x[bar_index % 3]'), back)).toBe(0)
    // (engine 133: `bar_index[1]` in a function is the bar of the call before, a skipped bar carrying it; `(x * 2)[1]` is `y = x * 2` then `y[1]`)
    let held = NaN
    const before = (of) => { held = NaN; return bars.map((b, i) => { const v = held; if (b.c > b.o) held = of(b, i); return b.c > b.o ? v : NaN }) }
    for (const [body, of] of [['(x * 2)[1]', (b) => b.c * 2], ['bar_index[1]', (_b, i) => i]]) expect(misses(arm(body), before(of)), body).toBe(0)
    expect(Array.isArray(arm('x[1]'))).toBe(true)
    // an offset fixed before the first bar by an input is that many bars back, as one written as a number is
    const fromInput = draw(`${HEAD}k = input.int(3)\nown(x) => x[k]\n${inBranch('arm', 'own(close)')}`, bars, { objectTrees: [] })
    const three = bars.map((b, i) => { let j = i - 3; while (j >= 0 && !(bars[j].c > bars[j].o)) j -= 1; return b.c > b.o && j >= 0 ? bars[j].c : NaN })
    expect(misses(fromInput, three), 'x[k], k an input').toBe(0)
    const loop = `${HEAD}own(x) => x[1]\nfloat s = 0.0\nfor i = 0 to 2\n    s += own(close)\nplot(s)\n`
    // (engine 133: in a loop the call reads what the last pass of an earlier bar left, `hist-check-1` / `-2` K5)
    expect(misses(draw(loop, bars, { objectsInRun: true }), bars.map((_, i) => (i ? 3 * bars[i - 1].c : NaN)))).toBe(0)
  })
})
